import type { SchedulerWorkletHost } from './scheduler-worklet-host';
import type { GridState } from '../types';
import { MAX_STEPS, DEFAULT_STEP_COUNT } from '../types';
import { audioEngine } from './engine';
import { logger } from '../utils/logger';
import { registerHmrDispose } from '../utils/hmr';
import { SCHEDULE_AHEAD_SEC, type IScheduler } from './scheduler-types';
import { features } from '../config/features';
import { supportsAudioWorklet } from './worklet-support';
import { parseInstrumentId } from './instrument-types';
import {
  registerSchedulerInstance,
  resetSchedulerTracking,
  instrumentSchedulerStart,
  instrumentSchedulerStop,
  instrumentScheduleLoop,
  instrumentNoteSchedule,
  verifySchedulerInvariants,
  assertPlaybackStopped,
  logStateSnapshot,
} from './playback-state-debug';
import {
  advanceStep,
  calculateStepTime,
  getStepDuration,
  STEPS_PER_BEAT,
} from './timing-calculations';
import { setMediaSessionPlaybackState } from './media-session';
import { resolveHumanizedNoteDynamics } from './note-dynamics';
import { computeJoinOffset } from './scheduler-multiplayer-sync';
import { shouldTrackPlay, shouldTrackTrigger } from './track-step';
import { audioTime, seconds, serverTimeMs } from './audio-time';
import { dispatchResolvedNote } from './note-dispatcher';
import type { ResolvedNoteEvent } from './resolved-note-event';
import { audioMetrics } from './metrics/audio-metrics';
import { PresentationClock } from './presentation-clock';
import { DEFAULT_TRACK_GATE } from '../shared/envelope';
import {
  resolveNoteEventV2,
  type ActiveNoteCursorV2,
  type ResolvedNoteEventV2,
  type SchedulerTrackV2,
} from './resolved-note-event-v2';
import { getEnvelopeCapability } from '../shared/envelope-capabilities';

// =============================================================================
// Constants
// =============================================================================

const LOOKAHEAD_MS = 25; // How often to check (ms)

// =============================================================================
// Types for Note Scheduling
// =============================================================================

export class Scheduler implements IScheduler {
  private timerId: number | null = null;
  private clockWake: ConstantSourceNode | null = null;
  private readonly visibilityChanged = () => {
    if (!this.isRunning) return;
    this.cancelWake();
    this.scheduleLoop();
  };
  private nextStepTime: number = 0;
  private currentStep: number = 0; // Global step counter (0-63 for 4 bars)
  private isRunning: boolean = false;
  private onStepChange: ((step: number) => void) | null = null;
  private onBeat: ((beat: number) => void) | null = null; // Phase 31A: Beat callback for metronome pulse
  private getState: (() => GridState) | null = null;
  private lastNotifiedStep: number = -1; // Track last UI update to prevent flickering
  private lastNotifiedBeat: number = -1; // Phase 31A: Track last beat to prevent duplicate callbacks
  private loopIteration: number = 0;

  // Phase 10: Multiplayer clock sync
  private isMultiplayerMode: boolean = false;
  private getServerTime: (() => number) | null = null;
  private audioStartTime: number = 0;

  private readonly presentationClock = new PresentationClock({
    now: () => audioTime(audioEngine.getCurrentTime()),
  });

  // Phase 13B: Track total steps scheduled to compute drift-free timing
  // Instead of accumulating nextStepTime += stepDuration (which drifts),
  // we compute: nextStepTime = audioStartTime + (totalStepsScheduled * stepDuration)
  private totalStepsScheduled: number = 0;

  // Phase 22: Track previous tempo to detect BPM changes during playback
  private lastTempo: number = 0;

  // The shared resolver uses the monotonic scheduling ordinal, rather than a
  // wrapped grid index, so ties survive page/custom-loop boundaries correctly.
  private activeNotes: Map<string, ActiveNoteCursorV2> = new Map();
  private playbackEpoch = 0;

  constructor() {
    this.scheduleLoop = this.scheduleLoop.bind(this);
    // Debug: Track singleton instances
    registerSchedulerInstance(this);
  }

  /** bug_005: expose registered callbacks so upgradeToWorkletScheduler can copy them. */
  getOnBeat(): ((beat: number) => void) | null {
    return this.onBeat;
  }
  getOnStepChange(): ((step: number) => void) | null {
    return this.onStepChange;
  }

  setOnStepChange(callback: (step: number) => void): void {
    this.onStepChange = callback;
  }

  /**
   * Phase 31A: Set callback for beat events (every 4 steps = quarter note)
   * Used for metronome pulse visual feedback
   */
  setOnBeat(callback: (beat: number) => void): void {
    this.onBeat = callback;
  }

  /**
   * Phase 10: Enable multiplayer mode with server clock sync
   */
  setMultiplayerMode(enabled: boolean, getServerTime?: () => number): void {
    this.isMultiplayerMode = enabled;
    this.getServerTime = getServerTime ?? null;
  }

  getMultiplayerMode() {
    return { enabled: this.isMultiplayerMode, getServerTime: this.getServerTime };
  }

  /** Resume at the first unsent step, including across a tied note. */
  resumePlayback(playback: NonNullable<ReturnType<SchedulerWorkletHost['getPlaybackState']>>): void {
    this.isRunning = true;
    this.getState = playback.getState;
    this.playbackEpoch = playback.playbackEpoch;
    this.totalStepsScheduled = playback.totalStepsScheduled;
    this.currentStep = playback.currentStep;
    this.nextStepTime = playback.nextStepTime;
    this.loopIteration = playback.loopIteration;
    this.activeNotes = playback.activeNotes;
    this.lastTempo = playback.getState().tempo;
    this.audioStartTime = this.nextStepTime - this.totalStepsScheduled * getStepDuration(this.lastTempo);
    this.lastNotifiedBeat = playback.lastBeat;
    this.lastNotifiedStep = playback.lastStep;
    for (const { channel, at, value } of playback.pending) {
      this.presentationClock.schedule(channel, at, () => {
        if (channel === 'beat') this.onBeat?.(value);
        else this.onStepChange?.(value);
      }, value);
    }
    globalThis.document?.addEventListener('visibilitychange', this.visibilityChanged);
    this.scheduleLoop();
    setMediaSessionPlaybackState('playing');
  }

  /**
   * Start playback
   * @param getState - Function to get current grid state
   * @param serverStartTime - For multiplayer: server timestamp when playback started
   */
  start(getState: () => GridState, serverStartTime?: number): void {
    // Debug: Track state before start
    instrumentSchedulerStart(this, () => this.isRunning, this.timerId);
    logStateSnapshot(this, this.presentationClock.pendingCount, this.timerId);

    if (this.isRunning) return;
    if (!audioEngine.isInitialized()) {
      logger.audio.warn('AudioEngine not initialized');
      return;
    }

    this.isRunning = true;
    this.playbackEpoch += 1;
    this.lastNotifiedStep = -1;
    this.totalStepsScheduled = 0; // Phase 13B: Reset step counter for drift-free timing
    this.loopIteration = 0;
    this.activeNotes.clear(); // Phase 29B: Reset active notes for tie tracking
    this.getState = getState;

    // Phase 31G: Start from loop start if loop region is set
    const initialState = getState();
    if (initialState.loopRegion) {
      this.currentStep = initialState.loopRegion.start;
    } else {
      this.currentStep = 0;
    }

    // Get current audio context time
    this.audioStartTime = audioEngine.getCurrentTime();

    if (this.isMultiplayerMode && serverStartTime !== undefined && this.getServerTime) {
      const state = getState();
      const { currentStep, nextStepTime, loopIteration } = computeJoinOffset({
        audioStartTime: audioTime(this.audioStartTime),
        serverStartTime: serverTimeMs(serverStartTime),
        currentServerTime: serverTimeMs(this.getServerTime()),
        tempo: state.tempo,
        maxSteps: MAX_STEPS,
        loopStart: state.loopRegion?.start ?? 0,
        loopEnd: state.loopRegion?.end,
      });
      this.currentStep = currentStep;
      this.loopIteration = loopIteration;
      this.audioStartTime = this.nextStepTime = nextStepTime;
      logger.multiplayer.log(`Joining at step ${this.currentStep}`);
    } else {
      // Single player mode - start from beginning
      this.nextStepTime = this.audioStartTime;
    }

    // Debug: log initial state
    const state = getState();
    logger.audio.log('Scheduler starting with tracks:', state.tracks.map(t => ({ name: t.name, sampleId: t.sampleId, stepsActive: t.steps.filter(Boolean).length })));

    // Phase 22: Initialize lastTempo to prevent false BPM change detection on first loop
    this.lastTempo = state.tempo;

    globalThis.document?.addEventListener('visibilitychange', this.visibilityChanged);
    this.scheduleLoop();
    setMediaSessionPlaybackState('playing');
  }

  stop(): void {
    setMediaSessionPlaybackState('paused');
    // Debug: Capture state BEFORE stop
    const isRunningBefore = this.isRunning;
    const timerIdBefore = this.timerId;
    const pendingTimersCountBefore = this.presentationClock.pendingCount;
    instrumentSchedulerStop(this, isRunningBefore, timerIdBefore, pendingTimersCountBefore);

    this.isRunning = false;
    this.getState = null;
    this.lastTempo = 0; // Phase 22: Reset tempo tracking for clean restart
    this.lastNotifiedBeat = -1; // Phase 31A: Reset beat tracking
    this.activeNotes.clear(); // Phase 29B: Clear tied note tracking
    globalThis.document?.removeEventListener('visibilitychange', this.visibilityChanged);
    this.cancelWake();
    this.presentationClock.clear();

    // Debug: Verify invariants and assert clean stop
    verifySchedulerInvariants(this.isRunning, this.timerId, this.presentationClock.pendingCount, this.getState);
    assertPlaybackStopped(this.isRunning, this.timerId, this.presentationClock.pendingCount);
    logStateSnapshot(this, this.presentationClock.pendingCount, this.timerId);
  }

  private cancelWake(): void {
    if (this.timerId !== null) {
      clearTimeout(this.timerId);
      this.timerId = null;
    }
    if (this.clockWake) {
      this.clockWake.onended = null;
      this.clockWake.disconnect();
      this.clockWake = null;
    }
  }

  // WebKit can batch hidden DOM timers at intervals much longer than our
  // 150 ms scheduling window. When the worklet is unavailable, request the
  // next pass with a silent node's audio-clock completion instead. This
  // also parks the wakeup with the context when WebKit suspends audio.
  private armAudioWake(): boolean {
    const context = audioEngine.getAudioContext();
    if (!context?.createConstantSource || context.state === 'closed') return false;
    try {
      const wake = context.createConstantSource();
      this.clockWake = wake;
      wake.offset.value = 0;
      wake.connect(context.destination);
      wake.onended = () => {
        if (this.clockWake !== wake) return;
        this.cancelWake();
        this.scheduleLoop();
      };
      const now = context.currentTime;
      wake.start(now);
      wake.stop(now + LOOKAHEAD_MS / 1000);
      return true;
    } catch {
      // Keep the ordinary timer alive when node allocation is unavailable.
      this.cancelWake();
      return false;
    }
  }

  private scheduleLoop(): void {
    // Debug: Verify isRunning check is working
    instrumentScheduleLoop(
      this.isRunning,
      this.currentStep,
      this.nextStepTime,
      audioEngine.getCurrentTime()
    );

    if (!this.isRunning || !this.getState) return;

    const state = this.getState();
    this.scheduler(state);
    if (!this.isRunning) return;
    if (globalThis.document?.visibilityState === 'hidden' && this.armAudioWake()) return;
    this.timerId = window.setTimeout(this.scheduleLoop, LOOKAHEAD_MS);
  }

  private scheduler(state: GridState): void {
    const currentTime = audioEngine.getCurrentTime();
    const stepDuration = getStepDuration(state.tempo);

    // Preserve the next uncommitted boundary. Rebasing on the callback's
    // wall time can schedule a new hit on top of one already sent to Web Audio.
    if (this.lastTempo !== state.tempo) {
      this.audioStartTime = this.nextStepTime - this.totalStepsScheduled * stepDuration;
      this.lastTempo = state.tempo;
    }
    const loop = state.loopRegion;
    if (loop && (this.currentStep < loop.start || this.currentStep > loop.end)) {
      this.currentStep = loop.start;
      this.activeNotes.clear();
    }

    // Schedule all steps that fall within the lookahead window
    while (this.nextStepTime < currentTime + SCHEDULE_AHEAD_SEC) {
      // Phase 29F: Swing is now applied per-track in scheduleStep() based on local step position
      // This enables proper polyrhythm support where each track's swing follows its own loop cycle
      this.scheduleStep(state, this.currentStep, this.nextStepTime, stepDuration);

      // Notify UI of step change (for playhead) - only if step actually changed
      // Note: We use nextStepTime here (not swung) because playhead shows grid position
      if (this.onStepChange && this.currentStep !== this.lastNotifiedStep) {
        const step = this.currentStep;
        this.lastNotifiedStep = step;
        this.presentationClock.schedule('step', audioTime(this.nextStepTime), () => {
          if (this.isRunning) {
            this.onStepChange?.(step);
          }
        });
      }

      // Phase 31A: Notify UI of beat changes (every 4 steps = quarter note)
      // Used for metronome pulse visual feedback on play button
      const currentBeat = Math.floor(this.currentStep / STEPS_PER_BEAT);
      if (this.onBeat && currentBeat !== this.lastNotifiedBeat) {
        const beat = currentBeat;
        this.lastNotifiedBeat = beat;
        this.presentationClock.schedule('beat', audioTime(this.nextStepTime), () => {
          if (this.isRunning) {
            this.onBeat?.(beat);
          }
        });
      }

      // Phase 31G: Advance to next step - respect loop region if set
      // If loopRegion is defined, playhead stays within [start, end]
      const previousStep = this.currentStep;
      this.currentStep = advanceStep(this.currentStep, state.loopRegion ?? null, MAX_STEPS);
      if (this.currentStep <= previousStep) this.loopIteration++;
      this.totalStepsScheduled++;

      // Phase 13B: Use multiplicative timing to prevent drift
      // Instead of: this.nextStepTime += stepDuration (accumulates floating-point errors)
      // We compute: nextStepTime = startTime + (stepCount * stepDuration)
      this.nextStepTime = calculateStepTime(
        seconds(this.audioStartTime),
        this.totalStepsScheduled,
        state.tempo,
      );
    }
  }

  // ===========================================================================
  // Helper Methods for scheduleStep (H-03 refactoring)
  // ===========================================================================

  /**
   * Play a note on the appropriate instrument.
   * Replaces the large switch statement with a cleaner dispatch.
   */
  private playInstrumentNote(event: ResolvedNoteEvent): void {
    dispatchResolvedNote(
      event,
      audioTime(audioEngine.getCurrentTime()),
      audioMetrics,
    );
  }

  // ===========================================================================
  // Main Step Scheduling
  // ===========================================================================

  /**
   * Schedule all notes for a single step across all tracks.
   * Refactored from 170 lines to use helper methods.
   */
  private scheduleStep(
    _state: GridState,
    globalStep: number,
    time: number,
    duration: number
  ): ResolvedNoteEventV2[] {
    const state = this.getState?.();
    if (!state) return [];

    const anySoloed = state.tracks.some(t => t.soloed);
    const globalSwing = state.swing / 100;
    const resolvedEvents: ResolvedNoteEventV2[] = [];

    // DEBUG: Log solo state on first step of each bar
    if (globalStep === 0 && anySoloed) {
      const soloedTracks = state.tracks.filter(t => t.soloed).map(t => t.sampleId);
      logger.audio.log(`[SOLO DEBUG] anySoloed=${anySoloed}, soloedTracks:`, soloedTracks);
    }

    for (const track of state.tracks) {
      // Keep debug-only mute/solo reporting outside the pure event resolver.
      if (!shouldTrackTrigger(track, globalStep, anySoloed)) {
        if (anySoloed && globalStep === 0 && !shouldTrackPlay(track, anySoloed)) {
          logger.audio.log(`[SOLO DEBUG] Track "${track.sampleId}" NOT playing (soloed=${track.soloed}, muted=${track.muted})`);
        }
      }

      const latencyProbe = (audioEngine as typeof audioEngine & {
        getAudibleOutputLatencySeconds?: (sampleId: string, pitchSemitones: number) => number;
      }).getAudibleOutputLatencySeconds;
      const schedulerTrack: SchedulerTrackV2 = {
        ...track,
        largePitchShiftLatencySeconds: latencyProbe?.call(audioEngine, track.sampleId, 7) ?? 0,
      };
      const resolution = resolveNoteEventV2({
        track: schedulerTrack,
        globalStep,
        scheduleOrdinal: this.totalStepsScheduled,
        playbackEpoch: this.playbackEpoch,
        stepTimeSeconds: time,
        stepDurationSeconds: duration,
        globalSwing,
        anySoloed,
        activeNote: this.activeNotes.get(track.id),
        loopRegion: state.loopRegion ?? null,
        maxSteps: MAX_STEPS,
        defaultStepCount: DEFAULT_STEP_COUNT,
        defaultGatePercent: DEFAULT_TRACK_GATE,
        defaultPlaybackMode: getEnvelopeCapability(track.sampleId).defaultPlaybackMode ?? 'gate',
        tempoBpm: state.tempo,
      });

      if (resolution.kind === 'silent') continue;
      this.activeNotes.set(track.id, resolution.activeNote);
      if (resolution.kind === 'tie-continuation') {
        logger.audio.log(`Tied note on ${track.sampleId}, continuing voice ${resolution.activeNote.voiceId}`);
        continue;
      }

      const event = resolution.event;
      resolvedEvents.push(event);

      // Debug: Track note scheduling
      instrumentNoteSchedule(track.sampleId, event.trackStep, event.time, this.isRunning);

      const pLock = track.parameterLocks[event.trackStep];
      const dynamics = resolveHumanizedNoteDynamics(
        pLock?.volume,
        track.sampleId,
        track.id,
        globalStep,
        this.loopIteration,
      );

      // Parse instrument and build note params
      const { type: instrumentType, presetId } = parseInstrumentId(track.sampleId);
      const noteParams: ResolvedNoteEvent = {
        type: 'note',
        trackId: event.trackId,
        noteId: event.noteId,
        sampleId: event.sampleId,
        instrumentType,
        presetId,
        pitchSemitones: event.pitchSemitones,
        when: audioTime(event.time),
        duration: seconds(event.duration),
        playbackMode: event.playbackMode,
        resolvedEnvelope: event.resolvedEnvelope,
        authoredEnvelope: event.authoredEnvelope,
        envelopeLock: event.envelopeLock,
        ...dynamics,
        hasExplicitLock: pLock !== null,
        loopIteration: this.loopIteration,
      };

      // Play the note
      this.playInstrumentNote(noteParams);
    }
    return resolvedEvents;
  }

  getCurrentStep(): number {
    return this.currentStep;
  }

  isPlaying(): boolean {
    return this.isRunning;
  }

  // No-op: the main-thread scheduler calls this.getState() every tick,
  // so updated grid state is picked up implicitly. Present only to satisfy
  // the IScheduler interface shared with the worklet host.
  updateState(_state: GridState): void {
    void _state;
  }
}

// Reuse one timer across audio contexts. A replacement worklet can only take
// ownership before playback starts. An old import may finish after teardown.
const timer = new Scheduler();
export let scheduler: Scheduler | SchedulerWorkletHost = timer;
interface SchedulerOwner {
  context: AudioContext;
  ready: Promise<boolean>;
}
let owner: SchedulerOwner | undefined;

function activate(next: typeof scheduler): void {
  const beat = scheduler.getOnBeat();
  const step = scheduler.getOnStepChange();
  const room = scheduler.getMultiplayerMode();
  if (beat) next.setOnBeat(beat);
  if (step) next.setOnStepChange(step);
  next.setMultiplayerMode(room.enabled, room.getServerTime ?? undefined);
  scheduler = next;
  audioMetrics.setImplementation(next === timer ? 'main-thread' : 'worklet');
}

/** Invalidate pending imports before disconnecting the current context. */
export function releaseWorkletScheduler(continuePlayback = false): void {
  owner = undefined;
  const previous = scheduler;
  if (previous instanceof Scheduler) {
    if (previous.isPlaying()) previous.stop();
    return;
  }
  activate(timer);
  previous.dispose(continuePlayback);
}

export function upgradeToWorkletScheduler(ctx: AudioContext): Promise<boolean> {
  if (owner?.context === ctx) return owner.ready;
  if (scheduler.isPlaying() || !features.workletScheduler || !supportsAudioWorklet(ctx)) {
    return Promise.resolve(false);
  }
  if (owner) releaseWorkletScheduler();
  const request: SchedulerOwner = {
    context: ctx,
    ready: Promise.resolve().then(() => selectScheduler(request)),
  };
  owner = request;
  return request.ready;
}

// A stalled network fetch or addModule must not strand Play or preview.
// The deadline bounds the caller's wait. A module that finishes during
// instrument preload can still take over before Play on this context.
async function selectScheduler(request: SchedulerOwner): Promise<boolean> {
  if (owner !== request) return false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      loadScheduler(request),
      new Promise<false>(resolve => {
        deadline = setTimeout(() => resolve(false), 1000);
      }),
    ]);
  } finally {
    clearTimeout(deadline);
  }
}

async function loadScheduler(request: SchedulerOwner): Promise<boolean> {
  const ctx = request.context;
  let host: SchedulerWorkletHost | undefined;
  try {
    const { SchedulerWorkletHost } = await import('./scheduler-worklet-host');
    if (owner !== request) return false;
    const candidate = new SchedulerWorkletHost();
    host = candidate;
    const ok = await candidate.initialize(ctx, () => {
      if (scheduler !== candidate) return;
      const playback = candidate.getPlaybackState();
      // Releasing Safari's playback session here can interrupt the very
      // context the timer is about to inherit while the page is hidden.
      const resume = playback && ctx.state !== 'closed';
      releaseWorkletScheduler(!!resume);
      if (resume) timer.resumePlayback(playback);
      logger.audio.warn('Scheduler processor failed, using the timer');
    });
    if (!ok || owner !== request || ctx.state === 'closed' || scheduler.isPlaying()) return false;
    activate(candidate);
    // The original caller may already have received the timeout result.
    request.ready = Promise.resolve(true);
    return true;
  } catch (err) {
    logger.audio.warn('Worklet scheduler upgrade failed, keeping main-thread scheduler:', err);
    return false;
  } finally {
    if (!host || scheduler !== host) {
      if (owner === request) owner = undefined;
      host?.dispose();
    }
  }
}

registerHmrDispose('Scheduler', () => {
  releaseWorkletScheduler();
  resetSchedulerTracking();
});

/**
 * SchedulerWorkletHost — Main-thread host for the scheduler AudioWorklet.
 *
 * Receives note/step/beat events from the worklet and dispatches them
 * to the audio engine and UI callbacks. Implements the same IScheduler
 * interface as the main-thread Scheduler for seamless swapping.
 */

import { dispatchFirstStep } from './scheduler-first-step';
import { SchedulerWindow } from './scheduler-window';
import type { GridState } from '../types';
import type { IScheduler, WorkletCheckpoint, WorkletEvent, WorkletNoteEvent, WorkletSchedulerState, WorkletTrack } from './scheduler-types';
import { MAX_STEPS, DEFAULT_STEP_COUNT } from '../shared/constants';
import { audioEngine } from './engine';
import { setMediaSessionPlaybackState } from './media-session';
import { parseInstrumentId, type InstrumentType } from './instrument-types';
import { loadWorkletModule } from './worklet-support';
import { audioMetrics } from './metrics/audio-metrics';
import { computeJoinOffset } from './scheduler-multiplayer-sync';
import { logger } from '../utils/logger';
import { startScheduling } from './playback-start';
import { DEFAULT_TRACK_GATE } from '../shared/envelope';
import schedulerWorkletUrl from './worklets/scheduler.worklet.ts?worker&url';
import {
  audioContextClock,
  audioTime,
  seconds,
  serverTimeMs,
  type AudioClock,
} from './audio-time';
import { dispatchResolvedNote } from './note-dispatcher';
import type { ResolvedNoteEvent } from './resolved-note-event';
import { PresentationClock } from './presentation-clock';

// ─── Host ────────────────────────────────────────────────────────────────

export class SchedulerWorkletHost implements IScheduler {
  private node: AudioWorkletNode | null = null;
  private audioContext: AudioContext | null = null;
  private audioClock: AudioClock | null = null;
  private isRunning = false;
  private currentStep = 0;
  private checkpoint: WorkletCheckpoint | null = null;
  private getState: (() => GridState) | null = null;
  private lastNotifiedStep = -1;
  private readonly presentationClock = new PresentationClock({
    now: () => this.audioClock?.now() ?? audioTime(0),
  });
  private playbackEpoch = 0;

  // Callbacks
  private onStepChange: ((step: number) => void) | null = null;
  private onBeat: ((beat: number) => void) | null = null;

  private multiplayerConfig: { enabled: boolean; getServerTime: (() => number) | null } = { enabled: false, getServerTime: null };

  /**
   * Initialize the worklet. Must be called before start().
   * Returns false if the worklet couldn't be loaded (fallback needed).
   */
  async initialize(audioContext: AudioContext, onProcessorError?: () => void): Promise<boolean> {
    this.audioContext = audioContext;
    this.audioClock = audioContextClock(audioContext);

    const loaded = await loadWorkletModule(audioContext, schedulerWorkletUrl, 'scheduler-worklet');
    if (!loaded || this.audioContext !== audioContext) return false;

    this.node = new AudioWorkletNode(audioContext, 'scheduler-worklet', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [1],
    });

    this.node.port.onmessage = (e: MessageEvent<WorkletEvent>) => {
      this.handleEvent(e.data);
    };

    // The IDL handler covers Chromium's 'error' and WebKit's
    // 'processorerror' when the processor actually throws.
    this.node.onprocessorerror = onProcessorError ?? null;
    // The silent output keeps the scheduler in the graph.
    this.node.connect(audioContext.destination);
    logger.audio.log('SchedulerWorkletHost initialized');
    return true;
  }

  // ─── IScheduler implementation ─────────────────────────────────────────

  setOnStepChange(callback: (step: number) => void): void {
    this.onStepChange = callback;
  }

  setOnBeat(callback: (beat: number) => void): void {
    this.onBeat = callback;
  }

  /** bug_005: expose registered callbacks so any future swap can re-apply them. */
  getOnBeat(): ((beat: number) => void) | null {
    return this.onBeat;
  }
  getOnStepChange(): ((step: number) => void) | null {
    return this.onStepChange;
  }

  setMultiplayerMode(enabled: boolean, getServerTime?: () => number): void {
    this.multiplayerConfig = { enabled, getServerTime: getServerTime ?? null };
  }

  getMultiplayerMode() {
    return this.multiplayerConfig;
  }

  /** Recover at the first unsent step, independently of the UI frame clock. */
  getPlaybackState() {
    if (!this.checkpoint || !this.getState) return null;
    const { nextStepTime, currentStep, totalStepsScheduled, loopIteration, playbackEpoch, ties } = this.checkpoint;
    return {
      nextStepTime, currentStep, totalStepsScheduled, loopIteration, playbackEpoch,
      getState: this.getState,
      activeNotes: new Map(ties),
      lastStep: this.lastNotifiedStep,
      lastBeat: this.checkpoint.lastBeat,
      pending: this.presentationClock.snapshot(),
    };
  }

  start(getState: () => GridState, serverStartTime?: number): void {
    if (this.isRunning || !this.node || !this.audioContext) return;
    if (!audioEngine.isInitialized()) {
      logger.audio.warn('AudioEngine not initialized');
      return;
    }

    const state = getState();
    const startTime = this.audioContext.currentTime;

    // Compute join-in-progress offsets on the host so the worklet just
    // follows instructions. Matches the main-thread scheduler's behaviour
    // (see scheduler.ts:152-177) and uses the same shared helper.
    let initialStep = state.loopRegion?.start ?? 0;
    let initialNextStepTime = startTime;
    let loopIteration = 0;
    if (this.multiplayerConfig.enabled && serverStartTime !== undefined && this.multiplayerConfig.getServerTime) {
      const offset = computeJoinOffset({
        audioStartTime: audioTime(startTime),
        serverStartTime: serverTimeMs(serverStartTime),
        currentServerTime: serverTimeMs(this.multiplayerConfig.getServerTime()),
        tempo: state.tempo,
        maxSteps: MAX_STEPS,
        loopStart: state.loopRegion?.start ?? 0,
        loopEnd: state.loopRegion?.end,
      });
      initialStep = offset.currentStep;
      initialNextStepTime = offset.nextStepTime;
      loopIteration = offset.loopIteration;
      logger.multiplayer.log(`Worklet joining at step ${initialStep}`);
    }

    this.playbackEpoch++;
    this.getState = getState;
    this.currentStep = initialStep;
    this.lastNotifiedStep = -1;
    this.checkpoint = {
      nextStepTime: initialNextStepTime, currentStep: initialStep, totalStepsScheduled: 0,
      loopIteration, playbackEpoch: this.playbackEpoch, lastBeat: -1,
    };
    this.isRunning = true;
    const node = this.node;
    startScheduling(this, () => {
      const sent = serverStartTime === undefined
        ? dispatchFirstStep(state, this.playbackEpoch, startTime, () => this.audioContext!.currentTime)
        : undefined;
      const workletState = this.serializeState(state);
      const first = new SchedulerWindow(event => this.handleEvent(event));
      first.start(workletState, startTime, initialStep, initialNextStepTime, this.playbackEpoch, loopIteration);
      first.schedule(startTime, sent);
      node.port.postMessage({
        type: 'start',
        state: workletState,
        startTime,
        initialStep,
        initialNextStepTime,
        loopIteration,
        primed: this.checkpoint,
        multiplayer: this.multiplayerConfig.enabled,
        playbackEpoch: this.playbackEpoch,
      });
      setMediaSessionPlaybackState('playing');
    });
    logger.audio.log('SchedulerWorkletHost started');
  }

  stop(continuePlayback = false): void {
    if (!this.isRunning) return;
    this.isRunning = false;
    this.checkpoint = null;
    this.getState = null;
    if (!continuePlayback) setMediaSessionPlaybackState('paused');
    this.presentationClock.clear();
    this.node?.port.postMessage({ type: 'stop' });

    logger.audio.log('SchedulerWorkletHost stopped');
  }

  getCurrentStep(): number {
    return this.currentStep;
  }

  isPlaying(): boolean {
    return this.isRunning;
  }

  // ─── State updates ─────────────────────────────────────────────────────

  /**
   * Send updated state to the worklet.
   * Call this when tracks, tempo, swing, or loop region changes.
   */
  updateState(gridState: GridState): void {
    if (!this.isRunning || !this.node) return;
    this.node.port.postMessage({
      type: 'updateState',
      state: this.serializeState(gridState),
    });
  }

  // ─── Event handling ────────────────────────────────────────────────────

  private handleEvent(event: WorkletEvent): void {
    // A stop and restart can overtake already posted audio-thread messages.
    if (!this.isRunning || event.playbackEpoch !== this.playbackEpoch) return;

    switch (event.type) {
      case 'note':
        this.handleNoteEvent(event);
        break;
      case 'step': {
        // Do not retain or copy dispatched voices back into the priming message.
        const { notes, ...checkpoint } = event;
        this.checkpoint = checkpoint;
        if (notes) for (const note of notes) this.handleNoteEvent(note);
        if (this.lastNotifiedStep === checkpoint.step) break;
        this.lastNotifiedStep = checkpoint.step;
        this.scheduleUiCallback('step', checkpoint.time, checkpoint.step, () => {
          this.currentStep = checkpoint.step;
          this.onStepChange?.(checkpoint.step);
        });
        break;
      }
      case 'beat':
        this.scheduleUiCallback('beat', event.time, event.beat, () => {
          this.onBeat?.(event.beat);
        });
        break;
    }
  }

  /**
   * Defer a UI-side callback (playhead, metronome) until the audio time
   * the worklet emitted. Without this, UI runs ~SCHEDULE_AHEAD_SEC ahead
   * of audio (review finding #1). Presentation is lossy and frame-driven;
   * audio scheduling never depends on it.
   */
  private scheduleUiCallback(channel: string, eventTime: number, value: number, fn: () => void): void {
    this.presentationClock.schedule(channel, audioTime(eventTime), () => {
      if (this.isRunning) fn();
    }, value);
  }

  private handleNoteEvent(event: WorkletNoteEvent): void {
    const { type: instrumentType, presetId } = parseInstrumentId(event.sampleId);
    this.playInstrumentNote(instrumentType, presetId, event);
  }

  private playInstrumentNote(
    instrumentType: InstrumentType,
    presetId: string,
    event: WorkletNoteEvent,
  ): void {
    const resolved: ResolvedNoteEvent = {
      type: 'note',
      trackId: event.trackId,
      noteId: event.noteId,
      sampleId: event.sampleId,
      instrumentType,
      presetId,
      pitchSemitones: event.pitchSemitones,
      when: audioTime(event.time),
      duration: seconds(event.duration),
      midiVelocity: event.midiVelocity,
      noteGain: event.noteGain,
      hasExplicitLock: event.hasExplicitLock,
      loopIteration: event.loopIteration,
      playbackMode: event.playbackMode,
      resolvedEnvelope: event.resolvedEnvelope,
      authoredEnvelope: event.authoredEnvelope,
      envelopeLock: event.envelopeLock,
    };
    dispatchResolvedNote(
      resolved,
      this.audioClock?.now() ?? audioTime(event.time),
      audioMetrics,
    );
  }

  // ─── Serialization ─────────────────────────────────────────────────────

  private serializeState(state: GridState): WorkletSchedulerState {
    const latencyProbe = (audioEngine as typeof audioEngine & {
      getAudibleOutputLatencySeconds?: (sampleId: string, pitchSemitones: number) => number;
    }).getAudibleOutputLatencySeconds;
    return {
      tempo: state.tempo,
      swing: state.swing,
      loopRegion: state.loopRegion ?? null,
      maxSteps: MAX_STEPS,
      defaultStepCount: DEFAULT_STEP_COUNT,
      tracks: state.tracks.map((t): WorkletTrack => ({
        id: t.id,
        sampleId: t.sampleId,
        // postMessage already takes a structured clone of the snapshot.
        steps: t.steps,
        stepCount: t.stepCount ?? DEFAULT_STEP_COUNT,
        muted: t.muted,
        soloed: t.soloed,
        transpose: t.transpose ?? 0,
        swing: t.swing ?? 0,
        gate: t.gate ?? DEFAULT_TRACK_GATE,
        envelopeTimeUnit: t.envelopeTimeUnit ?? 'seconds',
        envelope: t.envelope,
        envelopeV2: t.envelopeV2,
        samplePlaybackMode: t.samplePlaybackMode,
        largePitchShiftLatencySeconds: latencyProbe?.call(audioEngine, t.sampleId, 7) ?? 0,
        parameterLocks: t.parameterLocks,
      })),
    };
  }

  // ─── Cleanup ───────────────────────────────────────────────────────────

  dispose(continuePlayback = false): void {
    this.stop(continuePlayback);
    if (this.node) {
      this.node.onprocessorerror = null;
      this.node.port.onmessage = null;
      this.node.port.postMessage({ type: 'dispose' });
      this.node.port.close();
      this.node.disconnect();
      this.node = null;
    }
    this.audioContext = null;
    this.audioClock = null;
  }
}

import type { WorkletCheckpoint, WorkletEvent, WorkletNoteEvent, WorkletSchedulerState as SchedulerState } from './scheduler-types';
import { SCHEDULE_AHEAD_SEC } from './scheduler-types';
import {
  advanceStep,
  calculateStepTime,
  getStepDuration,
  STEPS_PER_BEAT,
} from './timing-calculations';
import { resolveHumanizedNoteDynamics } from './note-dynamics';
import { seconds } from './audio-time';
import {
  resolveNoteEventV2,
  type ActiveNoteCursorV2,
} from './resolved-note-event-v2';

/**
 * The host fills the first lookahead synchronously. The processor then
 * continues the same timeline from its first unsent step. A cold port
 * round trip can exceed the dispatcher's lateness budget on WebKit.
 */
export class SchedulerWindow {
  private state: SchedulerState | null = null;
  private isRunning = false;
  private nextStepTime = 0;
  private currentStep = 0;
  private totalStepsScheduled = 0;
  private audioStartTime = 0;
  private lastTempo = 0;
  private activeNotes = new Map<string, ActiveNoteCursorV2>();
  private playbackEpoch = 0;
  private lastNotifiedBeat = -1;
  private loopIteration = 0;

  private readonly emit: (event: WorkletEvent) => void;

  constructor(emit: (event: WorkletEvent) => void) {
    this.emit = emit;
  }

  updateState(state: SchedulerState): void {
    this.state = state;
  }

  start(
    state: SchedulerState,
    startTime: number,
    initialStep?: number,
    initialNextStepTime?: number,
    playbackEpoch?: number,
    loopIteration = 0,
    primed?: WorkletCheckpoint,
  ): void {
    this.state = state;
    this.isRunning = true;
    // #2: anchor audioStartTime to initialNextStepTime so the per-iteration
    // formula `audioStartTime + N*stepDuration` naturally preserves the
    // multiplayer join offset for every subsequent step. Previously
    // `audioStartTime = startTime` discarded the offset after step 0.
    this.audioStartTime = initialNextStepTime ?? startTime;
    this.nextStepTime = initialNextStepTime ?? startTime;
    this.totalStepsScheduled = 0;
    this.lastTempo = state.tempo;
    this.lastNotifiedBeat = -1;
    this.loopIteration = loopIteration;
    this.activeNotes.clear();
    this.playbackEpoch = playbackEpoch ?? this.playbackEpoch + 1;
    this.currentStep = initialStep ?? state.loopRegion?.start ?? 0;
    if (primed) {
      this.nextStepTime = primed.nextStepTime;
      this.currentStep = primed.currentStep;
      this.totalStepsScheduled = primed.totalStepsScheduled;
      this.loopIteration = primed.loopIteration;
      this.lastNotifiedBeat = primed.lastBeat;
      if (primed.ties) this.activeNotes = new Map(primed.ties);
    }
  }

  stop(): void {
    this.isRunning = false;
    this.state = null;
    this.activeNotes.clear();
  }

  schedule(now: number, sent?: WorkletCheckpoint['ties']): void {
    const state = this.state;
    if (!this.isRunning || !state) return;
    const stepDuration = getStepDuration(state.tempo);

    // Keep the first unsent boundary. Rebasing on now can insert an onset
    // before a previously scheduled note still inside the lookahead.
    if (this.lastTempo !== state.tempo) {
      this.audioStartTime = this.nextStepTime - this.totalStepsScheduled * stepDuration;
      this.lastTempo = state.tempo;
    }

    while (this.nextStepTime < now + SCHEDULE_AHEAD_SEC) {
      const loop = state.loopRegion;
      if (loop && (this.currentStep < loop.start || this.currentStep > loop.end)) {
        this.currentStep = loop.start;
        this.activeNotes.clear();
      }
      const step = this.currentStep;
      const time = this.nextStepTime;
      // The host can dispatch a prepared opening chord before entering
      // the timeline. Still publish its checkpoint and presentation events.
      const firstSent = sent && !this.totalStepsScheduled;
      if (firstSent) this.activeNotes = new Map(sent);
      const { notes, ties } = firstSent ? { notes: undefined, ties: sent }
        : this.scheduleStep(state, step, time, stepDuration);
      this.currentStep = advanceStep(step, loop, state.maxSteps);
      if (this.currentStep <= step) this.loopIteration++;
      this.totalStepsScheduled++;
      this.nextStepTime = calculateStepTime(
        seconds(this.audioStartTime),
        this.totalStepsScheduled,
        state.tempo,
      );

      // Publish the entire step in one message. If a later voice throws,
      // the timer can replay this step without duplicating earlier voices.
      this.emit({
        type: 'step', step, time, notes, ties, lastBeat: Math.floor(step / STEPS_PER_BEAT),
        playbackEpoch: this.playbackEpoch,
        currentStep: this.currentStep,
        nextStepTime: this.nextStepTime,
        totalStepsScheduled: this.totalStepsScheduled,
        loopIteration: this.loopIteration,
      } satisfies WorkletEvent);

      const beat = Math.floor(step / STEPS_PER_BEAT);
      if (beat !== this.lastNotifiedBeat) {
        this.lastNotifiedBeat = beat;
        this.emit({
          type: 'beat', beat, time, playbackEpoch: this.playbackEpoch,
        } satisfies WorkletEvent);
      }
    }
  }

  private scheduleStep(
    state: SchedulerState,
    globalStep: number,
    time: number,
    duration: number
  ): { notes?: WorkletNoteEvent[]; ties?: WorkletCheckpoint['ties'] } {
    const anySoloed = state.tracks.some(t => t.soloed);
    const globalSwing = state.swing / 100;
    let ties: WorkletCheckpoint['ties'];
    let notes: WorkletNoteEvent[] | undefined;

    for (const track of state.tracks) {
      const resolution = resolveNoteEventV2({
        track,
        globalStep,
        scheduleOrdinal: this.totalStepsScheduled,
        playbackEpoch: this.playbackEpoch,
        stepTimeSeconds: time,
        stepDurationSeconds: duration,
        globalSwing,
        anySoloed,
        activeNote: this.activeNotes.get(track.id),
        loopRegion: state.loopRegion,
        maxSteps: state.maxSteps,
        defaultStepCount: state.defaultStepCount,
        defaultPlaybackMode: 'gate',
        tempoBpm: state.tempo,
      });
      if (resolution.kind === 'silent') continue;
      if (resolution.activeNote.continuationsRemaining > 0) {
        (ties ??= []).push([track.id, resolution.activeNote]);
      }
      if (resolution.kind === 'tie-continuation') continue;

      const event = resolution.event;
      const pLock = track.parameterLocks[event.trackStep];
      const dynamics = resolveHumanizedNoteDynamics(
        pLock?.volume,
        track.sampleId,
        track.id,
        globalStep,
        this.loopIteration,
      );
      (notes ??= []).push({
        ...event,
        ...dynamics,
        // As in the timer, any authored lock pins the sample variation.
        // Only volume locks pin gain and velocity.
        hasExplicitLock: pLock !== null,
        loopIteration: this.loopIteration,
      });
    }
    this.activeNotes.clear();
    if (ties) for (const [id, cursor] of ties) this.activeNotes.set(id, cursor);
    return { notes, ties };
  }
}

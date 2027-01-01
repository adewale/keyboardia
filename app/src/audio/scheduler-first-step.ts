import type { GridState, Track } from '../types';
import { DEFAULT_STEP_COUNT } from '../shared/constants';
import { audioTime, seconds } from './audio-time';
import type { PlaybackTrack } from './audio-runtime-readiness';
import { parseInstrumentId } from './instrument-types';
import { resolveHumanizedNoteDynamics } from './note-dynamics';
import { dispatchResolvedNote, getRendererRegistry } from './note-dispatcher';
import { audioMetrics } from './metrics/audio-metrics';
import type { ResolvedNoteEvent } from './resolved-note-event';
import { makeVoiceIdV2, resolveNoteEventV2, type ActiveNoteCursorV2, type ResolvedNoteEventV2 } from './resolved-note-event-v2';
import { getStepDuration } from './timing-calculations';

export function rendererNote(
  event: ResolvedNoteEventV2,
  track: Track,
  loopIteration: number,
): ResolvedNoteEvent {
  const lock = track.parameterLocks[event.trackStep];
  const { type: instrumentType, presetId } = parseInstrumentId(event.sampleId);
  return {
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
    ...resolveHumanizedNoteDynamics(lock?.volume, event.sampleId, track.id, event.globalStep, loopIteration),
    hasExplicitLock: lock != null,
    globalStep: event.globalStep,
    loopIteration,
  };
}

interface Downbeat {
  tempo: number;
  snapshot: string;
  notes: { event: ResolvedNoteEvent; cursor: ActiveNoteCursorV2 }[];
}

const prepared = new WeakMap<readonly PlaybackTrack[], Downbeat>();

/**
 * Resolve the opening chord while the track limiters and instruments are
 * warming up. Step zero is unswung. No clock reads, audio nodes, scheduled
 * voices or transport side effects belong to this phase.
 */
export function prepareFirstStep(tracks: readonly PlaybackTrack[], tempo: number): Downbeat['notes'] {
  if (!tracks.length || !tracks.every((t): t is Track =>
    !!t.id && 'steps' in t && Array.isArray(t.steps)
    && 'parameterLocks' in t && Array.isArray(t.parameterLocks))) return [];
  getRendererRegistry();
  const anySoloed = tracks.some(t => t.soloed);
  const notes: Downbeat['notes'] = [];
  const duration = getStepDuration(tempo);
  for (const track of tracks) {
    const onset = resolveNoteEventV2({
      track, globalStep: 0, scheduleOrdinal: 0, playbackEpoch: 0,
      stepTimeSeconds: 0, stepDurationSeconds: duration, tempoBpm: tempo,
      globalSwing: 0, anySoloed, defaultStepCount: DEFAULT_STEP_COUNT,
    });
    if (onset.kind === 'note') {
      notes.push({ event: rendererNote(onset.event, track, 0), cursor: onset.activeNote });
    }
  }
  // Track arrays normally change identity on edits. Retain a value check
  // too, since non-React consumers may mutate steps, ties or locks in place.
  prepared.set(tracks, { tempo, snapshot: JSON.stringify(tracks), notes });
  return notes;
}

/**
 * Consume once. A new snapshot, edits during preload, joins and loop starts
 * go through the live resolver. Keep each voice's real dispatch clock and
 * minimum control lead, even if an earlier renderer blocked the main thread.
 */
export function dispatchFirstStep(
  state: GridState,
  epoch: number,
  time: number,
  now: () => number,
): [string, ActiveNoteCursorV2][] | undefined {
  const plan = prepared.get(state.tracks);
  if (!plan) return;
  prepared.delete(state.tracks);
  if (state.loopRegion || plan.tempo !== state.tempo || plan.snapshot !== JSON.stringify(state.tracks)) return;
  const ties: [string, ActiveNoteCursorV2][] = [];
  for (const { event, cursor } of plan.notes) {
    event.when = audioTime(time);
    event.noteId = cursor.voiceId = makeVoiceIdV2(event.trackId, epoch, 0);
    if (cursor.continuationsRemaining) ties.push([event.trackId, cursor]);
    dispatchResolvedNote(event, audioTime(now()), audioMetrics);
  }
  return ties;
}

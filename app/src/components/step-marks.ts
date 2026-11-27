/**
 * Lock marks for step cells (specs/PIANO-ROLL-DOCK.md, Shared colour, state
 * and typography contract).
 *
 * A cell carries its parameter lock as marks, one mark per kind:
 *
 * - volume is the cell's level: accent from the bottom up to the volume;
 * - pitch is a corner badge with an arrow and the semitones, on a note's
 *   first cell only;
 * - a tie fuses the tied cell with the one before it across the gutter;
 * - an envelope-only lock is a corner fold;
 * - a lock kept on a step that is off shows a dashed border.
 *
 * A tied continuation plays its attack's pitch and volume, as playback does,
 * so the fused shape carries one level and only its first cell a badge. The
 * marks describe the stored lock relative to the track: transpose and the
 * pattern's other notes never change them.
 */
import type { ParameterLock } from '../types';
import { computeBars, trackLength, type BarSource } from './piano-roll-bars';

export interface StepMark {
  /**
   * The level an active cell draws, 0..1: its attack's volume lock, or 1 with
   * none. A stored volume above 1 draws as 1. Null on a step that is off.
   */
  level: number | null;
  /** Semitones for the pitch badge, never 0; null when the cell shows none. */
  pitch: number | null;
  /** This cell continues the note in the cell before it. */
  tieFromPrevious: boolean;
  /** The next cell continues this cell's note. */
  tieToNext: boolean;
  /** The lock holds only envelope fields: no pitch, volume or tie. */
  envelopeOnly: boolean;
  /** A lock stored on a step that is off. */
  keptLock: boolean;
}

const ENVELOPE_FIELDS = [
  'attack', 'decay', 'release',
  'attackDuration', 'holdDuration', 'decayDuration', 'releaseDuration',
] as const satisfies ReadonlyArray<keyof ParameterLock>;

const clampLevel = (volume: number | undefined): number =>
  (volume === undefined || !Number.isFinite(volume) ? 1 : Math.min(1, Math.max(0, volume)));

/** True when the lock stores at least one value. */
function holdsAnything(lock: ParameterLock | null | undefined): lock is ParameterLock {
  return !!lock && Object.values(lock).some(value => value !== undefined);
}

function isEnvelopeOnly(lock: ParameterLock | null | undefined): boolean {
  if (!lock || lock.pitch !== undefined || lock.volume !== undefined || lock.tie !== undefined) return false;
  return ENVELOPE_FIELDS.some(field => lock[field] !== undefined);
}

const badgePitch = (lock: ParameterLock | null | undefined): number | null =>
  (lock?.pitch !== undefined && lock.pitch !== 0 ? lock.pitch : null);

/** The marks for every step up to `length`. */
export function computeStepMarks(track: BarSource, length: number = trackLength(track)): StepMark[] {
  const marks: StepMark[] = Array.from({ length }, (_, step) => {
    const lock = track.parameterLocks[step];
    const kept = !track.steps[step] && holdsAnything(lock);
    return {
      level: null,
      // A kept lock still shows its pitch; the cell dims it.
      pitch: kept ? badgePitch(lock) : null,
      tieFromPrevious: false,
      tieToNext: false,
      envelopeOnly: isEnvelopeOnly(lock),
      keptLock: kept,
    };
  });

  for (const bar of computeBars(track, length)) {
    const attack = track.parameterLocks[bar.start];
    const level = clampLevel(attack?.volume);
    const last = bar.start + bar.len - 1;
    for (let step = bar.start; step <= last; step++) {
      const mark = marks[step];
      mark.level = level;
      mark.pitch = step === bar.start ? badgePitch(attack) : null;
      mark.tieFromPrevious = step > bar.start;
      mark.tieToNext = step < last;
    }
  }
  return marks;
}

/** The pitch badge's text: an arrow and the semitones, `↑7` or `↓5`. */
export function pitchBadgeText(pitch: number): string {
  return `${pitch > 0 ? '↑' : '↓'}${Math.abs(pitch)}`;
}

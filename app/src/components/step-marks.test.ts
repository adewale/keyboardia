import { describe, expect, it } from 'vitest';
import type { ParameterLock } from '../types';
import { computeStepMarks, pitchBadgeText } from './step-marks';

function source(active: number[], locks: Record<number, ParameterLock> = {}, stepCount = 16) {
  const steps = Array(128).fill(false);
  for (const step of active) steps[step] = true;
  const parameterLocks: (ParameterLock | null)[] = Array(128).fill(null);
  for (const [step, lock] of Object.entries(locks)) parameterLocks[Number(step)] = lock;
  return { steps, parameterLocks, transpose: 0, stepCount };
}

describe('computeStepMarks', () => {
  it('gives every step a mark, with no level on a step that is off', () => {
    const marks = computeStepMarks(source([0, 4]));
    expect(marks).toHaveLength(16);
    expect(marks[0]).toEqual({
      level: 1, pitch: null, tieFromPrevious: false, tieToNext: false, envelopeOnly: false, keptLock: false,
    });
    expect(marks[1]).toEqual({
      level: null, pitch: null, tieFromPrevious: false, tieToNext: false, envelopeOnly: false, keptLock: false,
    });
  });

  it('draws the level from the volume lock: none and 1.0 are the same full cell, above 1 draws as 1', () => {
    const marks = computeStepMarks(source([0, 1, 2, 3, 4, 5], {
      1: { volume: 1 }, 2: { volume: 0.3 }, 3: { volume: 0 }, 4: { volume: 1.4 }, 5: { volume: Number.NaN },
    }));
    expect(marks.slice(0, 6).map(mark => mark.level)).toEqual([1, 1, 0.3, 0, 1, 1]);
  });

  it('badges a pitch lock with its semitones, and shows none for 0 or no lock', () => {
    const marks = computeStepMarks(source([0, 1, 2, 3], { 0: { pitch: 7 }, 1: { pitch: -5 }, 2: { pitch: 0 } }));
    expect(marks.slice(0, 4).map(mark => mark.pitch)).toEqual([7, -5, null, null]);
  });

  it('does not let transpose or the pattern\'s other notes change a badge', () => {
    const base = source([0, 4], { 0: { pitch: 7 } });
    const transposed = { ...base, transpose: 12 };
    const wider = source([0, 4, 8], { 0: { pitch: 7 }, 8: { pitch: -24 } });
    expect(computeStepMarks(transposed)[0].pitch).toBe(7);
    expect(computeStepMarks(wider)[0].pitch).toBe(7);
  });

  it('fuses a tied run: the attack carries the badge and the level, continuations inherit', () => {
    // Step 2 attacks at +3 and 0.5; steps 3 and 4 are tied and store their own
    // pitch and volume, which playback ignores while they are tied.
    const marks = computeStepMarks(source([2, 3, 4, 6], {
      2: { pitch: 3, volume: 0.5 },
      3: { tie: true, pitch: 12, volume: 0.9 },
      4: { tie: true },
    }));
    expect(marks[2]).toMatchObject({ level: 0.5, pitch: 3, tieFromPrevious: false, tieToNext: true });
    expect(marks[3]).toMatchObject({ level: 0.5, pitch: null, tieFromPrevious: true, tieToNext: true });
    expect(marks[4]).toMatchObject({ level: 0.5, pitch: null, tieFromPrevious: true, tieToNext: false });
    expect(marks[6]).toMatchObject({ level: 1, tieFromPrevious: false, tieToNext: false });
  });

  it('treats a tie with nothing to continue as a new attack', () => {
    // Step 0 has no step before it; step 5 follows a step that is off.
    const marks = computeStepMarks(source([0, 5], { 0: { tie: true, pitch: 2 }, 5: { tie: true, volume: 0.4 } }));
    expect(marks[0]).toMatchObject({ pitch: 2, tieFromPrevious: false, tieToNext: false });
    expect(marks[5]).toMatchObject({ level: 0.4, tieFromPrevious: false });
  });

  it('carries a tie across the page boundary', () => {
    const marks = computeStepMarks(source([15, 16], { 16: { tie: true } }, 32));
    expect(marks[15].tieToNext).toBe(true);
    expect(marks[16].tieFromPrevious).toBe(true);
  });

  it('stops at the track length: a tie past the end is not reached', () => {
    const marks = computeStepMarks(source([15, 16], { 16: { tie: true } }, 16));
    expect(marks).toHaveLength(16);
    expect(marks[15].tieToNext).toBe(false);
  });

  it('marks an envelope-only lock, and not one that also holds pitch, volume or tie', () => {
    const marks = computeStepMarks(source([0, 1, 2, 3, 4], {
      0: { attack: 0.2 },
      1: { releaseDuration: { unit: 'seconds', value: 0.4 } as ParameterLock['releaseDuration'] },
      2: { attack: 0.2, pitch: 3 },
      3: { decay: 0.1, volume: 0.5 },
      4: { release: 0.3, tie: false },
    }));
    expect(marks.slice(0, 5).map(mark => mark.envelopeOnly)).toEqual([true, true, false, false, false]);
  });

  it('keeps a lock on a step that is off, with its pitch for the dimmed badge', () => {
    const marks = computeStepMarks(source([0], {
      3: { pitch: -12 }, 4: { volume: 0.5 }, 5: {}, 6: { pitch: undefined },
    }));
    expect(marks[3]).toMatchObject({ keptLock: true, pitch: -12, level: null });
    expect(marks[4]).toMatchObject({ keptLock: true, pitch: null, level: null });
    // An empty lock object stores nothing.
    expect(marks[5].keptLock).toBe(false);
    expect(marks[6].keptLock).toBe(false);
    // An active step's lock is not "kept".
    expect(marks[0].keptLock).toBe(false);
  });
});

describe('pitchBadgeText', () => {
  it('writes an arrow and the semitones', () => {
    expect(pitchBadgeText(7)).toBe('↑7');
    expect(pitchBadgeText(-5)).toBe('↓5');
    expect(pitchBadgeText(24)).toBe('↑24');
  });
});

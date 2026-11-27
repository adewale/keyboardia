import { describe, expect, it } from 'vitest';
import {
  barHeight,
  buildRows,
  fitRowHeight,
  frameRows,
  ghostHeight,
  isScalePitch,
  nearestRowIndex,
  openingRowHeight,
  zoomStop,
  ZOOM_STOPS,
} from './piano-roll-view';

const cMinorPentatonic = { root: 'C', scaleId: 'minor-pentatonic', locked: true };

describe('buildRows', () => {
  it('shows all 97 rows unfolded, C8 down to C0', () => {
    const rows = buildRows('none', cMinorPentatonic, [60]);
    expect(rows).toHaveLength(97);
    expect(rows[0]).toBe(108);
    expect(rows[96]).toBe(12);
  });

  it('folds to the scale across the whole range, locked or not', () => {
    // C minor pentatonic: C, D#, F, G, A#. Five of twelve, plus the top C.
    const rows = buildRows('scale', cMinorPentatonic, []);
    expect(rows).toHaveLength(8 * 5 + 1);
    expect(rows.every(midi => [0, 3, 5, 7, 10].includes(midi % 12))).toBe(true);
    expect(rows[0]).toBe(108);
    expect(buildRows('scale', { ...cMinorPentatonic, locked: false }, [])).toEqual(rows);
  });

  it('keeps every row that holds a note or ghost, so an out-of-scale note is never hidden', () => {
    // E4 (64) is not in C minor pentatonic.
    const rows = buildRows('scale', cMinorPentatonic, [64]);
    expect(rows).toContain(64);
    expect(rows).toHaveLength(8 * 5 + 2);
    // Still highest first.
    expect([...rows].sort((a, b) => b - a)).toEqual(rows);
  });

  it('folds Used to exactly the pitches in use', () => {
    expect(buildRows('used', cMinorPentatonic, [60, 67, 67, 55, 72])).toEqual([72, 67, 60, 55]);
    expect(buildRows('used', cMinorPentatonic, [])).toEqual([]);
  });

  it('keeps rows an edit has emptied until the next rebuild', () => {
    expect(buildRows('used', cMinorPentatonic, [60], [67, 60])).toEqual([67, 60]);
  });
});

describe('isScalePitch', () => {
  it('reads the scale, not the lock', () => {
    expect(isScalePitch(60, cMinorPentatonic)).toBe(true);
    expect(isScalePitch(61, cMinorPentatonic)).toBe(false);
    expect(isScalePitch(61, { ...cMinorPentatonic, locked: false })).toBe(false);
    expect(isScalePitch(61, undefined)).toBe(true);
  });
});

describe('nearestRowIndex', () => {
  it('finds the row, or the nearest shown one, the lower pitch on a tie', () => {
    const rows = [72, 67, 60, 55];
    expect(nearestRowIndex(rows, 67)).toBe(1);
    expect(nearestRowIndex(rows, 66)).toBe(1);
    expect(nearestRowIndex(rows, 100)).toBe(0);
    expect(nearestRowIndex(rows, 12)).toBe(3);
    // 63.5 rounds down: 63 is three from 60 and four from 67.
    expect(nearestRowIndex(rows, 63)).toBe(2);
    // 57.5: 58 is two from 60 and three from 55; 57 is three from 60 and two from 55.
    expect(nearestRowIndex([62, 60], 61)).toBe(1);
  });
});

describe('frameRows', () => {
  const all = buildRows('none', undefined, []);

  it('budgets hi - lo + 5 rows unfolded: two of padding at each end', () => {
    const frame = frameRows(all, 60, 67, false);
    expect(frame.budget).toBe(12);
    expect(all[frame.first]).toBe(69);
    expect(all[frame.last]).toBe(58);
  });

  it('keeps the budget at the grid\'s edge, where the padding is clipped', () => {
    const frame = frameRows(all, 105, 108, false);
    expect(frame.first).toBe(0);
    expect(frame.budget).toBe(8);
    const low = frameRows(all, 12, 14, false);
    expect(low.last).toBe(96);
    expect(low.budget).toBe(7);
  });

  it('counts a fold in its own rows: Used has no rows beyond its notes', () => {
    // Seven used pitches need seven rows, not eleven.
    const used = buildRows('used', undefined, [48, 52, 55, 60, 64, 67, 72]);
    expect(frameRows(used, 48, 72, true)).toEqual({ first: 0, last: 6, budget: 7 });
  });

  it('pads a Scale fold with its own neighbouring rows where it has them', () => {
    const scale = buildRows('scale', cMinorPentatonic, []);
    const frame = frameRows(scale, 60, 67, true);
    // C4, D#4, F4, G4 and two scale rows each side.
    expect(scale.slice(frame.first, frame.last + 1)).toEqual([72, 70, 67, 65, 63, 60, 58, 55]);
    expect(frame.budget).toBe(8);
  });
});

describe('row heights', () => {
  it('opens unfolded at 18px whatever the part needs', () => {
    expect(openingRowHeight(false, 5, 252)).toBe(18);
    expect(openingRowHeight(false, 40, 252)).toBe(18);
  });

  it('opens a fold at min(36, max(18, floor(body / rows)))', () => {
    // Seven rows fill the 252px body exactly at 36px: square cells.
    expect(openingRowHeight(true, 7, 252)).toBe(36);
    expect(openingRowHeight(true, 3, 252)).toBe(36);
    expect(openingRowHeight(true, 10, 252)).toBe(25);
    expect(openingRowHeight(true, 20, 432)).toBe(21);
    // Never below the default: the rest is a scroll away.
    expect(openingRowHeight(true, 41, 432)).toBe(18);
  });

  it('fits fractionally between 2 and 36', () => {
    expect(fitRowHeight(41, 432)).toBeCloseTo(10.537, 3);
    expect(fitRowHeight(5, 252)).toBe(36);
    expect(fitRowHeight(97, 100)).toBe(2);
    expect(fitRowHeight(0, 252)).toBe(18);
  });

  it('steps zoom through its stops and stops at the ends', () => {
    expect(ZOOM_STOPS).toEqual([2, 4, 6, 9, 12, 18, 24, 36]);
    expect(zoomStop(18, 1)).toBe(24);
    expect(zoomStop(18, -1)).toBe(12);
    // From a fractional Fit height, to the stops either side.
    expect(zoomStop(10.54, 1)).toBe(12);
    expect(zoomStop(10.54, -1)).toBe(9);
    expect(zoomStop(36, 1)).toBe(36);
    expect(zoomStop(2, -1)).toBe(2);
  });

  it('sizes bars and ghosts from the row height, never under 1px', () => {
    expect(barHeight(18)).toBe(14);
    expect(ghostHeight(18)).toBe(12);
    expect(barHeight(36)).toBe(28);
    expect(barHeight(1)).toBe(1);
    expect(ghostHeight(1)).toBe(1);
  });
});

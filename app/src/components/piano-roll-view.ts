/**
 * Piano roll dock: which pitch rows show, and how tall they are.
 *
 * One row height, H, is the roll's only vertical input: keys, grid, bars,
 * ghosts and hit testing all read it (specs/PIANO-ROLL-DOCK.md, Shared pitch
 * zoom and Fit). Unfolded, the roll shows all 97 rows. A fold is a view that
 * filters rows and never notes: Scale shows the selected scale's rows, Used
 * the pitches in use, and either always keeps a row that holds a note or a
 * ghost.
 */
import type { ScaleState } from '../types';
import { isInScale, type NoteName, type ScaleId } from '../music/music-theory';
import { BASE_MIDI, MIDI_MAX, MIDI_MIN, VIEW_PADDING_ROWS } from './piano-roll-bars';

export type RollFold = 'none' | 'scale' | 'used';

/** The default row height: a 36 x 18px cell with a 14px bar. */
export const DEFAULT_ROW_HEIGHT = 18;
export const MIN_ROW_HEIGHT = 2;
export const MAX_ROW_HEIGHT = 36;
/** The heights manual zoom steps through. */
export const ZOOM_STOPS: readonly number[] = [2, 4, 6, 9, 12, 18, 24, 36];
/** Below this the roll draws an overview: bar and crowded key labels hide. */
export const OVERVIEW_BELOW = 12;

const ALL_ROWS: readonly number[] = Array.from({ length: MIDI_MAX - MIDI_MIN + 1 }, (_, i) => MIDI_MAX - i);

/** True when `midi` is a note of the session's scale, locked or not. */
export function isScalePitch(midi: number, scale: ScaleState | undefined): boolean {
  if (!scale) return true;
  return isInScale(midi - BASE_MIDI, scale.root as NoteName, scale.scaleId as ScaleId);
}

/**
 * The rows a fold shows, highest first. `content` is every pitch holding a
 * note of the active track or an enabled ghost; `kept` is rows an earlier
 * build showed that an edit has since emptied, which stay so the grid does
 * not jump under the pointer. Both are always included.
 */
export function buildRows(
  fold: RollFold,
  scale: ScaleState | undefined,
  content: Iterable<number>,
  kept: Iterable<number> = [],
): readonly number[] {
  if (fold === 'none') return ALL_ROWS;
  const shown = new Set<number>();
  for (const midi of content) shown.add(midi);
  for (const midi of kept) shown.add(midi);
  if (fold === 'scale') {
    for (const midi of ALL_ROWS) if (isScalePitch(midi, scale)) shown.add(midi);
  }
  return ALL_ROWS.filter(midi => shown.has(midi));
}

/** Index of the shown row nearest `midi`; the lower pitch wins a tie. */
export function nearestRowIndex(rows: readonly number[], midi: number): number {
  let best = 0;
  let distance = Infinity;
  rows.forEach((row, index) => {
    const d = Math.abs(row - midi);
    // Rows run high to low, so a later row at the same distance is the lower pitch.
    if (d <= distance) {
      best = index;
      distance = d;
    }
  });
  return best;
}

/**
 * The rows a view frames, as indices into `rows`: from the highest note to
 * the lowest with up to two rows of padding at each end where the view has
 * them. `budget` is the row count the zoom formula uses: unfolded it is
 * always hi - lo + 5, even where the padding is clipped at the grid's edge;
 * folded it is the fold's own rows.
 */
export function frameRows(
  rows: readonly number[],
  lo: number,
  hi: number,
  folded: boolean,
): { first: number; last: number; budget: number } {
  const top = nearestRowIndex(rows, hi);
  const bottom = nearestRowIndex(rows, lo);
  const first = Math.max(0, top - VIEW_PADDING_ROWS);
  const last = Math.min(rows.length - 1, bottom + VIEW_PADDING_ROWS);
  return { first, last, budget: folded ? last - first + 1 : hi - lo + 1 + 2 * VIEW_PADDING_ROWS };
}

/**
 * The opening view's row height: the default unfolded, never lower; a short
 * fold gets taller rows, up to square 36 x 36 cells. Always whole pixels.
 */
export function openingRowHeight(folded: boolean, budget: number, body: number): number {
  if (!folded || budget <= 0) return DEFAULT_ROW_HEIGHT;
  return Math.min(MAX_ROW_HEIGHT, Math.max(DEFAULT_ROW_HEIGHT, Math.floor(body / budget)));
}

/** Fit comparison's row height: the largest that fits, fractional, 2..36. */
export function fitRowHeight(budget: number, body: number): number {
  if (budget <= 0 || body <= 0) return DEFAULT_ROW_HEIGHT;
  return Math.min(MAX_ROW_HEIGHT, Math.max(MIN_ROW_HEIGHT, body / budget));
}

/** The next zoom stop above or below `height`, or `height` at the ends. */
export function zoomStop(height: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_STOPS.find(stop => stop > height + 1e-6) ?? MAX_ROW_HEIGHT;
  return [...ZOOM_STOPS].reverse().find(stop => stop < height - 1e-6) ?? MIN_ROW_HEIGHT;
}

/** A bar's height in a row of height `h`: 14/18 of it, at least 1px. */
export const barHeight = (h: number): number => Math.max(1, (14 / 18) * h);
/** A ghost's height in a row of height `h`: 12/18 of it, at least 1px. */
export const ghostHeight = (h: number): number => Math.max(1, (12 / 18) * h);

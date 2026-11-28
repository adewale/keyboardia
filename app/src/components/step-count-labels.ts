/**
 * What a step count is called (issue #118).
 *
 * A step is always a sixteenth note, so a step count is a loop length and
 * nothing else: 12 steps is a bar of 3/4, not triplets, and 5 steps is 5/16,
 * not a quintuplet. Every label is derived from the count so it cannot say
 * something the scheduler does not play.
 */
import { STEPS_PER_PAGE } from '../types';

/** Step counts grouped for the menu. Every valid count appears exactly once. */
export const STEP_COUNT_GROUPS = [
  { key: 'standard', label: 'Standard', values: [4, 8, 16, 32, 64, 128] },
  { key: 'threes', label: 'Groups of 3', values: [3, 6, 12, 24, 48, 96] },
  { key: 'odd', label: 'Odd lengths', values: [5, 7, 9, 10, 11, 13, 14, 15, 18, 20, 21, 27, 28, 36] },
] as const;

const HALVES: Record<number, string> = { 0.25: '¼', 0.5: '½' };

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/**
 * The length of `steps` sixteenths. A power of two, or a whole number of half
 * bars, reads in bars of 4/4 ("½ bar", "1½ bars"). Any other length reads as
 * the time signature whose bar it fills ("3/4", "5/16").
 */
export function stepCountLabel(steps: number): string {
  const powerOfTwo = (steps & (steps - 1)) === 0;
  if (powerOfTwo || steps % (STEPS_PER_PAGE / 2) === 0) {
    const bars = steps / STEPS_PER_PAGE;
    const whole = Math.floor(bars);
    const part = HALVES[bars - whole] ?? '';
    return `${whole > 0 ? whole : ''}${part} ${bars > 1 ? 'bars' : 'bar'}`;
  }
  const divisor = gcd(steps, STEPS_PER_PAGE);
  return `${steps / divisor}/${STEPS_PER_PAGE / divisor}`;
}

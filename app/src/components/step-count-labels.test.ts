import { describe, expect, it } from 'vitest';
import { STEP_COUNT_OPTIONS } from '../types';
import { STEP_COUNT_GROUPS, stepCountLabel } from './step-count-labels';

describe('step count labels (issue #118)', () => {
  it('names every valid step count by its length in sixteenths', () => {
    const labels = Object.fromEntries(STEP_COUNT_OPTIONS.map(steps => [steps, stepCountLabel(steps)]));
    expect(labels).toEqual({
      3: '3/16', 4: '¼ bar', 5: '5/16', 6: '3/8', 7: '7/16', 8: '½ bar', 9: '9/16', 10: '5/8',
      11: '11/16', 12: '3/4', 13: '13/16', 14: '7/8', 15: '15/16', 16: '1 bar', 18: '9/8',
      20: '5/4', 21: '21/16', 24: '1½ bars', 27: '27/16', 28: '7/4', 32: '2 bars', 36: '9/4',
      48: '3 bars', 64: '4 bars', 96: '6 bars', 128: '8 bars',
    });
  });

  it('never calls a length a tuplet', () => {
    const words = [...STEP_COUNT_GROUPS.map(group => group.label), ...STEP_COUNT_OPTIONS.map(stepCountLabel)].join(' ');
    expect(words).not.toMatch(/triplet|-let|trap/i);
  });

  it('puts every valid step count in exactly one group', () => {
    const grouped = STEP_COUNT_GROUPS.flatMap(group => [...group.values]).sort((a, b) => a - b);
    expect(grouped).toEqual([...STEP_COUNT_OPTIONS].sort((a, b) => a - b));
  });
});

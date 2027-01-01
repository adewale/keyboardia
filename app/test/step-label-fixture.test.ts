import { describe, expect, it } from 'vitest';
import { stepLabelFixture } from '../scripts/step-label-fixture.mjs';

const baseSource = [
  "  triplet: { label: 'Triplet', values: [3, 12, 24] },",
  '  // Triplet',
  "  3: 'triplet',",
  "  12: '1 bar',",
  "  24: 'trap hats',",
  "  16: '1 bar',",
  '  title={`${value} steps (${currentLabel})`}',
  '  role="option"',
].join('\n');
const headSource = [
  "  groupsOfThree: { label: 'Groups of 3', values: [3, 12, 24] },",
  '  // Groups of 3',
  "  3: '¾ beat',",
  "  12: '3 beats',",
  "  24: '6 beats',",
  "  16: '1 bar',",
  '  aria-label={`${value} steps, ${currentLabel}`}',
  '  title={`${value} steps (${currentLabel})`}',
  '  role="option"',
  '  aria-label={`${stepValue} steps, ${label}`}',
].join('\n');
const migration = { baseSha: 'ed696e1fb048914be65ee31c3f5deb50d62931ee', baseSource, headSource, writeEvidence: false };

describe('step duration reference for visual identity', () => {
  it('derives the corrected names from the old menu at exactly one merge base', () => {
    expect(stepLabelFixture(migration)).toBe(headSource);
    expect(stepLabelFixture({ ...migration, baseSha: 'a'.repeat(40) })).toBeNull();
  });

  it('cannot write historical receipts', () => {
    expect(() => stepLabelFixture({ ...migration, writeEvidence: true })).toThrow(/historical evidence/);
  });

  it.each([
    ['old menu', baseSource],
    ['different duration', headSource.replace('3 beats', '4 beats')],
    ['reordered presets', headSource.replace('3, 12, 24', '3, 24, 12')],
    ['different accessible name', headSource.replace('steps,', 'beats,')],
    ['additional logic', headSource + '\nselect(24)'],
  ])('rejects %s', (_, candidate) => {
    expect(() => stepLabelFixture({ ...migration, headSource: candidate })).toThrow(/Only the reviewed/);
  });
});

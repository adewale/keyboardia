import { expect, it } from 'vitest';
import { matchBoundaries } from '../scripts/pitch-boundaries';

const step = {
  fromMidi: 75, toMidi: 76, fromRoot: 74, toRoot: 77,
  split: null, lowerVariant: 0, upperVariant: 0, velocity: 90,
  monoDb: 1, stereoDb: 1, attackDb: 4, bodyDb: .2,
};

it('retains a soft horn failure after the 89–90 controls pass and counts each velocity once', () => {
  const soft = { ...step, velocity: 20, attackDb: 20 };
  const loud = { ...step, attackDb: 2 };
  const measured = matchBoundaries([step], [{ ...loud, split: 80 }], {
    before: [step, soft], after: [loud, { ...soft, attackDb: 15 }],
  });
  expect(measured.comparisons).toBe(2);
  expect(measured.findings.map(f => [f.velocity, f.beforeDb, f.afterDb])).toEqual([[90, 4, 2], [20, 20, 15]]);
  expect(() => matchBoundaries([step], [loud], {
    before: [step, soft], after: [step, soft],
  })).toThrow(/Inconsistent/);
});

it('distinguishes takes, missing decays and new crossings, including jumps within one root', () => {
  const a = { ...step, fromRoot: 77, attackDb: 1, bodyDb: 4 };
  const b = { ...a, lowerVariant: 1, bodyDb: 1 };
  expect(matchBoundaries([a, b], [b, a]).findings).toHaveLength(1);
  expect(() => matchBoundaries([a, b], [a])).toThrow(/Incomplete/);
  expect(() => matchBoundaries([a, b], [a, { ...b, bodyDb: null }])).toThrow(/body coverage/);
  expect(() => matchBoundaries([a, b], [{ ...a, bodyDb: 1 }, { ...b, bodyDb: 3 }])).toThrow(/New body/);
});

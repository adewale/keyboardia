import { expect, it } from 'vitest';
import { measureDynamicTransitions } from '../../scripts/sample-dynamic-transition';

// Full native decode + 1,480 production voices (~6 s locally) belongs to the
// audio-render lane. The separate control test disables blend compensation.
it.each([44_100, 48_000])('keeps all saxophone velocity transitions audible and increasing at %i Hz', async rate => {
  const { rows, summary } = await measureDynamicTransitions('alto-sax', rate);
  expect(rows.map(r => r.midi)).toEqual(Array.from({ length: 37 }, (_, i) => i + 47));
  for (const row of rows) {
    expect(row.points.map(p => p.velocity)).toEqual(Array.from({ length: 20 }, (_, i) => i + 71));
    expect(row.levelRatio).toBeGreaterThan(1);
  }
  expect(summary.renders).toBe(740);
  expect(summary.inversions).toBe(0);
  expect(summary.minUnityStepDb).toBeGreaterThan(0);
  expect(summary.minStepDb).toBeGreaterThan(.3);
  expect(summary.maxStepDb).toBeLessThan(1);
  expect(summary.maxDipDb).toBe(0);
  expect(summary.maxAdjacentNoteStepDb).toBeLessThan(2.5);
  expect(summary.maxUnityPeakDbfs).toBeLessThan(-3);
  expect(summary.maxCentroidStepPct).toBeLessThan(20);
  expect(summary.minAttackStepDb).toBeGreaterThan(0);
  expect(summary.minBodyStepDb).toBeGreaterThan(0);
});

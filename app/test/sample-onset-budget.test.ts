import { expect, it } from 'vitest';
import { remainingOnsetNs } from '../scripts/sample-onset-budget';
import { compensatedSampleStartOffset } from '../src/audio/sample-onset';

it.each([[44100, 781], [48000, 779]])('distinguishes roundoff from a late onset at %i Hz', (rate, frame) => {
  const leadingMs = frame / rate * 1000;
  const start = compensatedSampleStartOffset(undefined, leadingMs / 1000, true)!;
  expect(leadingMs - start * 1000).toBeGreaterThan(5);
  expect(remainingOnsetNs(leadingMs, start)).toBe(5_000_000);
  expect(remainingOnsetNs(leadingMs, start - 1 / rate)).toBeGreaterThan(5_000_000);
  expect(remainingOnsetNs(leadingMs, start - 1e-9)).toBe(5_000_001);
  expect(remainingOnsetNs(leadingMs, leadingMs / 1000)).toBe(0);
});

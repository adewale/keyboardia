import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { verifyOrchestralDelivery } from '../scripts/orchestral-samples';
import { getInstrumentRange } from '../src/audio/instrument-ranges';

const root = path.resolve(import.meta.dirname, '../public/instruments');
const counts = { flute: 20, clarinet: 33, harp: 23 };

describe('VSCO and TinySOL orchestral sample delivery', () => {
  it('binds every MIDI root and encoded note to the pinned source recipe', () => {
    expect(verifyOrchestralDelivery()).toEqual(counts);
  });

  it('rejects changed bytes even when the manifest matches', () => {
    const candidate = mkdtempSync(path.join(tmpdir(), 'orchestral-candidate-'));
    try {
      for (const id of Object.keys(counts)) {
        cpSync(path.join(root, id), path.join(candidate, id), { recursive: true });
      }
      verifyOrchestralDelivery(candidate);
      writeFileSync(path.join(candidate, 'harp', '28-1.m4a'), 'damaged');
      expect(() => verifyOrchestralDelivery(candidate)).toThrow(/SHA-256 mismatch.*28-1\.m4a/);
    } finally {
      rmSync(candidate, { recursive: true, force: true });
    }
  });

  for (const [id, count] of Object.entries(counts)) {
    it(`covers the full ${id} range at every velocity within two semitones of a recorded root`, () => {
      const { samples, playableRange } = JSON.parse(readFileSync(path.join(root, id, 'manifest.json'), 'utf8')) as {
        samples: { note: number; velocityMin?: number; velocityMax?: number }[];
        playableRange: { min: number; max: number };
      };
      const { minMidi, maxMidi } = getInstrumentRange(`sampled:${id}`);
      expect(playableRange).toEqual({ min: minMidi, max: maxMidi });
      expect(samples).toHaveLength(count);
      for (let velocity = 0; velocity <= 127; velocity++) {
        const roots = samples
          .filter(s => (s.velocityMin ?? 0) <= velocity && velocity <= (s.velocityMax ?? 127))
          .map(s => s.note);
        expect(new Set(roots).size).toBe(roots.length);
        for (let note = minMidi; note <= maxMidi; note++) {
          const distance = Math.min(...roots.map(rootNote => Math.abs(rootNote - note)));
          if (distance > 2) throw new Error(`${id} MIDI ${note} at velocity ${velocity} is uncovered`);
        }
      }
    });
  }
});

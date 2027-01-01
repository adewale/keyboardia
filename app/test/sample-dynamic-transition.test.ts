import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import sax from '../public/instruments/alto-sax/manifest.json';
import { measureDynamicTransitions, verifyVelocitySweep } from '../scripts/sample-dynamic-transition';
import { measureVelocityBlend, velocityBlendGain } from '../src/audio/sample-selection';

function layer(samples: number[], offset = 0, right?: number[]) {
  const channels = [Float32Array.from(samples)];
  if (right) channels.push(Float32Array.from(right));
  return {
    buffer: {
      length: samples.length,
      numberOfChannels: channels.length,
      sampleRate: 20,
      getChannelData: (index: number) => channels[index],
    },
    gainDb: 0, offset,
  };
}

it('measures aligned PCM and per-sample trims, including mono AAC decoded into two channels', () => {
  const pulse = [1, ...Array(12).fill(0)];
  const soft = layer(pulse, 0, pulse);
  const loud = layer([0, ...pulse], .05);
  loud.gainDb = 20 * Math.log10(2);
  const pair = measureVelocityBlend(soft, loud);
  expect(pair?.correlation).toBe(1);
  expect(pair?.levelRatio).toBeCloseTo(2);
  expect(velocityBlendGain(pair, 0)).toBe(1);
  expect(velocityBlendGain(pair, 1)).toBe(1);
  expect(velocityBlendGain(pair, .5) * 1.5).toBeCloseTo(Math.SQRT2);
  const orthogonal = measureVelocityBlend(soft, layer([0, ...pulse]));
  expect(orthogonal?.correlation).toBe(0);
  expect(velocityBlendGain(orthogonal, .5)).toBeCloseTo(Math.SQRT2);
  const opposite = measureVelocityBlend(soft, layer(pulse.map(x => -x)));
  expect(opposite?.correlation).toBe(-1);
  expect(velocityBlendGain(opposite, .5)).toBe(2);
});

it('retains linear playback on silence, true stereo, invalid PCM and truncated measurements', () => {
  const pulse = [1, ...Array(12).fill(0)];
  const soft = layer(pulse);
  for (const loud of [
    layer(Array(13).fill(0)), layer(Array(13).fill(.00001)), layer([NaN, ...pulse]),
    layer(pulse, 0, Array(13).fill(0)), layer(pulse, .05), layer([1]),
  ]) {
    expect(measureVelocityBlend(soft, loud)).toBeUndefined();
  }
  expect(velocityBlendGain(undefined, .5)).toBe(1);
});

it('detects a real C4 reversal with compensation disabled, then fixes it without changing either endpoint', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'sax-crossfade-'));
  const samples = sax.samples.filter(s => s.note === 60);
  const manifest = { ...sax, playableRange: { min: 60, max: 60 }, samples };
  const render = async (velocityBlend?: string) => {
    writeFileSync(join(directory, 'manifest.json'), JSON.stringify({ ...manifest, velocityBlend }));
    return measureDynamicTransitions(sax.id, 44_100, directory);
  };
  try {
    for (const sample of samples) copyFileSync(join('public/instruments/alto-sax', sample.file), join(directory, sample.file));
    const control = await render();
    expect(() => verifyVelocitySweep(control)).toThrow(/Velocity sweep failed/);
    expect(control.summary.inversions).toBeGreaterThan(0);
    expect(control.summary.maxDipDb).toBeGreaterThan(1);
    const fixed = await render(sax.velocityBlend);
    verifyVelocitySweep(fixed);
    expect(fixed.summary.inversions).toBe(0);
    expect(fixed.summary.maxDipDb).toBe(0);
    expect(fixed.rows[0].points[0]).toEqual(control.rows[0].points[0]);
    expect(fixed.rows[0].points.at(-1)).toEqual(control.rows[0].points.at(-1));
    // Compensation changes both gains together so the mixture stays intact.
    for (const [i, point] of fixed.rows[0].points.entries()) {
      expect(point.centroidHz).toBeCloseTo(control.rows[0].points[i].centroidHz, 1);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

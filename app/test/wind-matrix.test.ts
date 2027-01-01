import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  buildDryPcmMatrixPlan, expectedMatrixFrameCount, type DryPcmMatrixCase, type DryPcmMatrixReport,
} from '../scripts/instrument-quality-matrix';
import { measureCase, measureMatrix } from '../scripts/wind-matrix';
import { midiToFrequency } from '../src/audio/instrument-ranges';
import { checkTuning } from '../scripts/sample-tuning-check';
import { requireOfflineAudio } from '../src/test/session-render';

const plan = buildDryPcmMatrixPlan();

function tone(id: string, family = 'canonical', transpose = 0) {
  const c = plan.find(test => test.instrumentId === id && test.family === family)!;
  const frames = expectedMatrixFrameCount(c, c.sampleRate);
  const hz = midiToFrequency(c.notes[0].targetMidi + transpose);
  const channel = Float32Array.from({ length: frames }, (_, i) => 0.2 * Math.sin(i * 2 * Math.PI * hz / c.sampleRate));
  return {
    c, capture: {
      channels: [channel, channel], sampleRate: c.sampleRate, frameCount: frames, capturedFrameCount: frames,
      captureAttemptId: c.id, maxRenderFrameDrift: 0,
    },
  };
}

it('measures the gated mono note and respects a declared octave offset', () => {
  const { c, capture } = tone('sampled:hammond-organ', 'canonical', -12);
  const result = measureCase(c, capture)!;
  expect(result.pitch?.pitchMedianCents).toBeCloseTo(-1200, 0);
  expect(result.pitch?.medianRelativeCents).toBeCloseTo(0, 0);
  expect(result.sustainMs).toBeLessThanOrEqual(c.notes[0].gateSeconds * 1000);
  const opposite = Float32Array.from(capture.channels[0], x => -x);
  expect(measureCase(c, { ...capture, channels: [capture.channels[0], opposite] })?.pitch).toBeNull();
});

it.each(['sampled:steel-drums', 'chord', 'kick'])('retains envelope but withholds pitch for %s', id => {
  const { c, capture } = tone(id);
  const result = measureCase(c, capture)!;
  expect(result.sustainMs).toBeGreaterThan(0);
  expect(result.pitch).toBeNull();
  expect(result.reason).toBeTruthy();
});

it('distinguishes multi-note captures from missing evidence and rejects partial matrices', () => {
  const { c, capture } = tone('sampled:flute', 'polyphony');
  expect(measureCase(c, capture)).toBeNull();
  const unknown: DryPcmMatrixCase = { ...c, instrumentId: 'unknown' };
  expect(() => measureCase(unknown, capture)).toThrow(/Unknown instrument/);
  expect(() => measureCase(c, { ...capture, capturedFrameCount: 0 })).toThrow(/incomplete capture/);
  expect(() => measureMatrix({ complete: false } as DryPcmMatrixReport, '.')).toThrow(/complete dry matrix/);
});

it.each([44100, 48000])('requires improvement in held pitch as well as onset and spectral controls at %i', async rate => {
  const { OfflineAudioContext } = await requireOfflineAudio();
  const decoder = new OfflineAudioContext(1, 1, rate);
  async function source(file: string, note: number) {
    const raw = readFileSync('public/instruments/acoustic-guitar/' + file);
    const original = await decoder.decodeAudioData(Uint8Array.from(raw).buffer);
    return { id: 'acoustic-guitar', note, original };
  }
  const guitar = await source('Db3.wav', 49);
  const accepted = await checkTuning(guitar, 9.97, false, true);
  expect(accepted.correction).toBe(9.97);
  expect(Math.abs(accepted.median!.from)).toBeGreaterThan(10);
  expect(Math.abs(accepted.median!.to)).toBeLessThan(1);
  expect((await checkTuning(guitar, -9.97, false, true)).rejection).toBeTruthy();
  const raw = readFileSync('public/instruments/clean-guitar/E4.mp3');
  const original = await decoder.decodeAudioData(Uint8Array.from(raw).buffer);
  const within = await checkTuning({ id: 'clean-guitar', note: 64, original }, 0, false, true);
  expect(within.rejection).toMatch(/below five cents/);
  const piano = readFileSync('public/instruments/piano/F2-mf.mp3');
  const stretched = await decoder.decodeAudioData(Uint8Array.from(piano).buffer);
  const conflicting = await checkTuning({ id: 'piano', note: 41, original: stretched }, 0, false, true);
  expect(conflicting.rejection).toMatch(/sustained median/);
});

import { readFileSync } from 'node:fs';
import { requireOfflineAudio } from '../src/test/session-render';
import { describe, expect, it } from 'vitest';

import {
  analyzeDecodedSample,
  classifySampleIssues,
  estimatePitch,
  type DecodedAudioLike,
  type SampleContext,
} from '../scripts/sample-quality-core';

function fakeDecoded(channels: Float32Array[], sampleRate = 44100): DecodedAudioLike {
  return {
    numberOfChannels: channels.length,
    sampleRate,
    length: channels[0].length,
    duration: channels[0].length / sampleRate,
    getChannelData: (channel: number) => channels[channel],
  };
}

function sine(midi: number, seconds = 0.5, sampleRate = 44100): Float32Array {
  const frequency = 440 * 2 ** ((midi - 69) / 12);
  const out = new Float32Array(Math.floor(seconds * sampleRate));
  for (let i = 0; i < out.length; i++) {
    out[i] = 0.5 * Math.sin((2 * Math.PI * frequency * i) / sampleRate);
  }
  return out;
}

function baseContext(overrides: Partial<SampleContext> = {}): SampleContext {
  return {
    instrumentId: 'test-instrument',
    instrumentName: 'Test Instrument',
    file: 'C4.wav',
    note: 60,
    pitched: true,
    ...overrides,
  };
}

describe('sample quality core', () => {
  it('measures leading silence and active RMS from decoded PCM', () => {
    const sampleRate = 1000;
    const data = new Float32Array(1000);
    data.fill(0, 0, 100);
    data.fill(0.25, 100, 400);

    const metrics = analyzeDecodedSample(baseContext({ pitched: false }), fakeDecoded([data], sampleRate));

    expect(metrics.leadingSilenceMs).toBeCloseTo(100, 0);
    expect(metrics.activeRmsDb).toBeCloseTo(-12.0, 1);
    expect(metrics.peakDb).toBeCloseTo(-12.0, 1);
  });

  it('uses first audible frame in any channel for onset despite mono cancellation', () => {
    const sampleRate = 1000;
    const left = new Float32Array(1000);
    const right = new Float32Array(1000);
    left[0] = 0.5;
    right[0] = -0.5;
    left.fill(0.2, 100, 300);
    right.fill(0.2, 100, 300);

    const metrics = analyzeDecodedSample(baseContext({ pitched: false }), fakeDecoded([left, right], sampleRate));

    expect(metrics.leadingSilenceMs).toBe(0);
    expect(metrics.activeStartMs).toBeCloseTo(100, 0);
    expect(classifySampleIssues(metrics).map(issue => issue.code)).not.toContain('LEADING_SILENCE');
  });

  it('estimates pitch cents for a steady sine wave', () => {
    const data = sine(69, 0.5);
    const pitch = estimatePitch(data, 44100, 69, 0, data.length - 1);

    expect(pitch.confidence).toBeGreaterThan(0.8);
    expect(pitch.foldedCents).not.toBeNull();
    expect(Math.abs(pitch.foldedCents ?? 999)).toBeLessThan(8);
  });

  it('checks loop seams that omit loopEnd against the extrapolated buffer endpoint', () => {
    const sampleRate = 10000;
    const data = new Float32Array(10000);
    for (let i = 0; i < data.length; i++) {
      data[i] = 0.25 * Math.sin((2 * Math.PI * 10 * i) / sampleRate);
    }

    const metrics = analyzeDecodedSample(
      baseContext({ loop: true, loopStart: 0.1, loopEnd: undefined, pitched: false }),
      fakeDecoded([data], sampleRate)
    );

    expect(metrics.loop).not.toBeNull();
    expect(metrics.loop?.checked).toBe(true);
    expect(metrics.loop?.derivativeDiscontinuityRatio).not.toBeNull();
  });

  it('accepts a phase-correct loop without comparing unrelated seam windows', () => {
    const sampleRate = 10000;
    const data = new Float32Array(5000);
    // The 5ms window is half a cycle, so the retired window-correlation metric
    // would report -1 even though both the value and slope join exactly.
    for (let i = 0; i < data.length; i++) {
      data[i] = 0.5 * Math.sin((2 * Math.PI * 100 * i) / sampleRate);
    }

    const metrics = analyzeDecodedSample(
      baseContext({ loop: true, loopStart: 0.1, loopEnd: 0.4, pitched: false }),
      fakeDecoded([data], sampleRate),
    );
    const issues = classifySampleIssues(metrics);

    expect(metrics.loop?.seamJumpDb).toBeLessThanOrEqual(-100);
    expect(metrics.loop?.derivativeDiscontinuityRatio).toBeLessThan(0.01);
    expect(issues.some(issue => issue.code.startsWith('LOOP_'))).toBe(false);
  });

  it('reports loop boundary value and derivative discontinuities', () => {
    const sampleRate = 10000;
    const data = new Float32Array(5000);
    for (let i = 0; i < data.length; i++) {
      data[i] = 0.5 * Math.sin((2 * Math.PI * 100 * i) / sampleRate);
    }
    data[1000] += 0.3;

    const metrics = analyzeDecodedSample(
      baseContext({ loop: true, loopStart: 0.1, loopEnd: 0.4, pitched: false }),
      fakeDecoded([data], sampleRate),
    );
    const codes = classifySampleIssues(metrics).map(issue => issue.code);

    expect(codes).toContain('LOOP_VALUE_DISCONTINUITY');
    expect(codes).toContain('LOOP_DERIVATIVE_DISCONTINUITY');
  });

  it('does not let a value-matched but slope-broken loop game the seam gate', () => {
    const sampleRate = 10000;
    const data = new Float32Array(5000);
    for (let i = 0; i < data.length; i++) {
      data[i] = 0.5 * Math.sin((2 * Math.PI * 100 * i) / sampleRate);
    }
    data[1001] = data[1000] - 0.3;

    const metrics = analyzeDecodedSample(
      baseContext({ loop: true, loopStart: 0.1, loopEnd: 0.4, pitched: false }),
      fakeDecoded([data], sampleRate),
    );
    const codes = classifySampleIssues(metrics).map(issue => issue.code);

    expect(metrics.loop?.seamJumpDb).toBeLessThanOrEqual(-100);
    expect(codes).not.toContain('LOOP_VALUE_DISCONTINUITY');
    expect(codes).toContain('LOOP_DERIVATIVE_DISCONTINUITY');
  });

  it('classifies flat-top clipping as a hard error', () => {
    const data = new Float32Array(1000);
    data.fill(1, 100, 130);
    data.fill(1, 200, 230);
    data.fill(1, 300, 330);
    data.fill(1, 400, 430);

    const metrics = analyzeDecodedSample(baseContext({ pitched: false }), fakeDecoded([data], 1000));
    const issues = classifySampleIssues(metrics);

    expect(issues.some(issue => issue.severity === 'error' && issue.code === 'FLAT_TOP_CLIPPING')).toBe(true);
  });

  it('keeps flat-top shape detection invariant under attenuation', () => {
    const data = new Float32Array(1000);
    for (const start of [100, 300, 500, 700]) {
      data[start - 1] = 0.4;
      data.fill(0.8, start, start + 6);
      data[start + 6] = 0.35;
    }
    const attenuated = Float32Array.from(data, sample => sample * 0.125);

    const original = analyzeDecodedSample(baseContext({ pitched: false }), fakeDecoded([data], 1000));
    const quiet = analyzeDecodedSample(baseContext({ pitched: false }), fakeDecoded([attenuated], 1000));

    expect(original.flatTopRuns).toBe(4);
    expect(quiet.flatTopRuns).toBe(original.flatTopRuns);
    expect(classifySampleIssues(quiet).map(issue => issue.code)).toContain('FLAT_TOP_CLIPPING');
  });

  it('does not call ordinary smooth near-peak samples flat-topped', () => {
    const sampleRate = 44100;
    const data = new Float32Array(sampleRate);
    for (let i = 0; i < data.length; i++) {
      data[i] = 0.9965 * Math.sin((2 * Math.PI * 82.4 * i) / sampleRate);
    }

    const metrics = analyzeDecodedSample(baseContext({ pitched: false }), fakeDecoded([data], sampleRate));

    expect(metrics.flatTopRuns).toBe(0);
  });

  it('scopes raw crest-margin review to lossy delivery rather than inferring the delivered bus', () => {
    const data = sine(69, 0.5);
    for (let i = 0; i < data.length; i++) data[i] *= 1.998;

    const lossless = analyzeDecodedSample(baseContext({ pitched: false, file: 'C4.wav' }), fakeDecoded([data]));
    const lossy = analyzeDecodedSample(
      baseContext({ pitched: false, file: 'C4.m4a', playbackGainDb: -3 }),
      fakeDecoded([data]),
    );

    expect(lossless.peakDb).toBeCloseTo(0, 1);
    expect(classifySampleIssues(lossless).map(issue => issue.code)).not.toContain('HOT_PEAK');
    expect(classifySampleIssues(lossy).map(issue => issue.code)).toContain('HOT_PEAK');
  });
});

it.each([36, 52, 69, 86, 89, 94])('resolves fractional periods without hiding detuning for MIDI %i', midi => {
  for (const detune of [-18, 0, 26]) {
    const data = sine(midi + detune / 100);
    const pitch = estimatePitch(data, 44100, midi, 0, data.length - 1);
    expect(pitch.confidence).toBeGreaterThan(0.8);
    expect(Math.abs((pitch.rawCents ?? 999) - detune)).toBeLessThan(1);
  }
});

it.each([-18, 3, 26])('tracks a steel pan mode offset by %i cents independently of a stronger overtone', offset => {
  const midi = 69 + offset / 100;
  const data = sine(midi);
  for (let i = 0; i < data.length; i++) {
    data[i] = 0.3 * data[i] + 0.5 * Math.sin(2 * Math.PI * 2.16 * 440 * i / 44100);
  }
  const measure = (tuneCents: number) => analyzeDecodedSample(
    baseContext({instrumentId:'steel-drums', note:69, tuneCents}), fakeDecoded([data]),
  );
  const measured = measure(0);
  expect(Math.abs((measured.pitch.rawCents ?? 999) - offset)).toBeLessThan(1);
  expect(Math.abs(measure(-offset).pitch.rawCents ?? 999)).toBeLessThan(1);
});

describe.each([44100, 48000])('pitched recordings with dominant overtones at %i Hz', rate => {
  // Use the archived marimba takes with rumble. A null result or a drop in
  // confidence must not count as fixing the old correlation finding.
  it.each([
    ['finger-bass', 'source-0033.m4a', 45, 'harmonic-consensus'],
    ['finger-bass', 'source-0035.m4a', 45, 'harmonic-consensus'],
    ['french-horn', 'G2-loud.m4a', 43, 'harmonic-consensus'],
    ['marimba', 'F6-pp.mp3', 89, 'modal-phase'],
    ['marimba', 'C7-pp.mp3', 96, 'modal-phase'],
    ['piano', 'F2-mf.mp3', 41, 'harmonic-consensus'],
    ['piano', 'F2-ff.mp3', 41, 'harmonic-consensus'],
    ['piano', 'F3-ff.mp3', 53, 'harmonic-consensus'],
    ['piano', 'F4-ff.mp3', 65, 'harmonic-consensus'],
    ['steel-drums', 'source-0359.m4a', 83, 'modal-phase'],
    ['steel-drums', 'source-0201.m4a', 69, 'modal-phase'],
    ['steel-drums', 'source-0365.m4a', 83, 'modal-phase'],
    ['steel-drums', 'source-0368.m4a', 83, 'modal-phase'],
    ['string-section', 'D6.mp3', 86, 'harmonic-consensus'],
    ['vibraphone', 'F3-mf.mp3', 53, 'modal-phase'],
    ['vibraphone', 'F3-ff.mp3', 53, 'modal-phase'],
  ] as const)('resolves %s/%s without shifting playback', async (id, file, note, method) => {
    const { OfflineAudioContext } = await requireOfflineAudio();
    const decoder = new OfflineAudioContext(1, 1, rate);
    const folder = id === 'marimba' ? 'sample-pipeline/remediation-receipts/controls' : 'public/instruments';
    const bytes = readFileSync(folder + '/' + id + '/' + file);
    const buffer = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
    const { pitch } = analyzeDecodedSample({ instrumentId: id, instrumentName: id, file, note, pitched: true }, buffer);
    expect(pitch.method).toBe(method);
    expect(pitch.confidence).toBeGreaterThanOrEqual(0.65);
    expect(Math.abs(pitch.rawCents ?? Infinity)).toBeLessThan(10);
  });
});

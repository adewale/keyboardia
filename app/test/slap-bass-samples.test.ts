import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import manifest from '../public/instruments/slap-bass/manifest.json';
import recipe from '../sample-pipeline/slap-bass-sources.json';
import { fft } from '../scripts/sample-analysis-fft';
import { analyzeDecodedSample, classifySampleIssues } from '../scripts/sample-quality-core';
import { renderCorrection } from '../scripts/sample-tuning-check';
import { trackRoot } from '../scripts/sample-tuning-spectrum';
import { synthesizeLowRoot, verifySlapBassDelivery } from '../scripts/slap-bass-samples';
import { getInstrumentRange, getPitchShiftAmount, midiToFrequency } from '../src/audio/instrument-ranges';
import { nearestSampleNote } from '../src/audio/sample-selection';
import { hitCorrelation, spectralCentroidHz } from '../src/test/audio-measures';
import { requireOfflineAudio } from '../src/test/session-render';

const roots = [...new Set(manifest.samples.map(s => s.note))];

// The low take has a weak fundamental and a short decay. Infer its pitch from
// strong overtones, each observed for at least 22 cycles. Only allow adjacent
// harmonics to corroborate the octave. Growlybass sounds one octave below MIDI.
function staccatoError(frame: Float32Array, rate: number, note: number) {
  const root = midiToFrequency(note - 12);
  const size = 32768;
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  for (let i = 0; i < frame.length; i++) {
    re[i] = frame[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (frame.length - 1)));
  }
  fft(re, im);
  const power = re.subarray(0, size / 2).map((v, i) => v ** 2 + im[i] ** 2);
  const peak = Math.max(...power);
  const partials = new Map<number, number>();
  for (let h = 1; h <= 10; h++) {
    if (frame.length * root * h < 22 * rate) continue;
    const bin = h * root * size / rate;
    const width = Math.min(bin * 0.12, 0.45 * bin / h);
    const lo = Math.floor(bin - width);
    const hi = Math.ceil(bin + width);
    let k = lo;
    for (let i = lo + 1; i <= hi; i++) if (power[i] > power[k]) k = i;
    if (k === lo || k === hi || power[k] < peak / 16) continue;
    const l = Math.log(power[k - 1] / power[k]);
    const r = Math.log(power[k + 1] / power[k]);
    const interpolated = k + 0.5 * (l - r) / (l + r);
    partials.set(h, 1200 * Math.log2(interpolated / bin));
  }
  if (partials.size < 3 || ![...partials.keys()].some(h => partials.has(h + 1))) return Infinity;
  const cents = [...partials.values()].sort((a, b) => a - b);
  const mid = Math.floor(cents.length / 2);
  const median = (cents[mid] + cents[cents.length - mid - 1]) / 2;
  if (cents.some(value => Math.abs(value - median) > 10)) return Infinity;
  return Math.abs(median);
}

// A second, pre-transposed copy of D2 could pass a pitch test but would
// preserve the slow attack and decay of rate-shifted playback. Measure the
// waveform in the first 8 ms, the decay time and the brightness separately.
function articulation(samples: Float32Array, reference: Float32Array, rate: number) {
  const onset = Math.ceil(rate * 0.008);
  const total = samples.reduce((sum, value) => sum + value ** 2, 0);
  let running = 0;
  const end = samples.findIndex(v => (running += v ** 2) > 0.95 * total);
  return {
    transient: hitCorrelation(samples.subarray(0, onset), reference.subarray(0, onset)),
    decayMs: 1000 * end / rate,
    brightnessHz: spectralCentroidHz(samples.subarray(0, Math.floor(rate * 0.22)), rate),
  };
}

async function decodeRootPair(rate: number) {
  const { OfflineAudioContext } = await requireOfflineAudio();
  const decoder = new OfflineAudioContext(1, 1, rate);
  const decode = (file: string) => decoder.decodeAudioData(
    Uint8Array.from(readFileSync('public/instruments/slap-bass/' + file)).buffer,
  );
  const root = recipe.modalRoot;
  const donor = recipe.samples.find(s => s.note === root.donorNote)!;
  return { root, donor, reference: await decode(donor.file), extension: await decode(root.file) };
}

describe('Growlybass staccato coverage', () => {
  it('covers all 45 playable notes within four semitones', () => {
    verifySlapBassDelivery();
    expect(recipe.samples.map(s => s.note)).toEqual([38, 69]);
    expect(recipe.modalRoot.note).toBe(32);
    expect(roots).toEqual([32, 38, 40, 48, 57, 60, 69]);
    const id = 'sampled:slap-bass';
    expect(manifest.playableRange).toEqual({ min: 28, max: 72 });
    expect(getInstrumentRange(id)).toMatchObject({ minMidi: 28, maxMidi: 72 });
    const improvedByExtension: number[] = [];
    let improved = 0;
    for (let midi = 28; midi <= 72; midi++) {
      const prior = Math.abs(midi - nearestSampleNote([40, 48, 57, 60], midi)!);
      const now = Math.abs(midi - nearestSampleNote(roots, midi)!);
      expect(getPitchShiftAmount(midi, id)).toBe(now);
      expect(now).toBeLessThanOrEqual(prior);
      if (now < prior) improved++;
      expect(now).toBeLessThanOrEqual(4);
      const recordedOnly = Math.abs(midi - nearestSampleNote(roots.slice(1), midi)!);
      if (now < recordedOnly) improvedByExtension.push(midi);
    }
    expect(improved).toBe(19);
    expect(improvedByExtension).toEqual([28, 29, 30, 31, 32, 33, 34]);
  });

  it.each([44_100, 48_000])('checks all three added attacks and every affected pitch at %i Hz', async rate => {
    const { OfflineAudioContext } = await requireOfflineAudio();
    const decoder = new OfflineAudioContext(1, 1, rate);
    for (const sample of [...recipe.samples, recipe.modalRoot]) {
      const { note, file } = sample;
      const bytes = readFileSync('public/instruments/slap-bass/' + file);
      const decoded = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
      const metrics = analyzeDecodedSample({
        instrumentId: manifest.id, instrumentName: manifest.name, note, file, pitched: true,
      }, decoded);
      expect(classifySampleIssues(metrics)).toEqual([]);
      const pcm = decoded.getChannelData(0);
      const energy = (x: Float32Array) => x.reduce((sum, value) => sum + value ** 2, 0);
      // Match the existing short articulation. A sustained sample would fail.
      expect(energy(pcm.subarray(0, Math.floor(0.33 * rate))) / energy(pcm)).toBeGreaterThan(0.95);
      if ('sourceKey' in sample && note !== sample.sourceKey) {
        // The original SFZ pitch_keycenter would put this take a semitone off.
        expect(staccatoError(pcm.slice(0.035 * rate, 0.145 * rate), rate, sample.sourceKey)).toBeGreaterThan(50);
      }
      for (let midi = 28; midi <= 72; midi++) {
        if (nearestSampleNote(roots, midi) !== note) continue;
        const ratio = 2 ** ((midi - note) / 12);
        const rendered = (await renderCorrection(decoded, (midi - note) * 100)).getChannelData(0);
        // The A4 is long enough for the independent three-window root check.
        // The lower notes cannot resolve 22 fundamental cycles and rely on overtones.
        if (note === 69) {
          const peaks = trackRoot(rendered, rate, midi - 12);
          expect(peaks).toHaveLength(3);
          for (const peak of peaks!) expect(Math.abs(peak.cents)).toBeLessThan(5);
        }
        // Follow the same post-attack portions as the playback speed changes.
        for (const start of [0.035, 0.055]) {
          const frame = rendered.subarray(start * rate / ratio, (start + 0.11) * rate / ratio);
          expect(staccatoError(frame, rate, midi), file + ' @ ' + midi).toBeLessThan(10);
        }
      }
    }
  });

  it('reconstructs the published string modes from the delivered D2 even without the original WAV', async () => {
    // Production uses the 24-bit recording. A fresh reconstruction using the
    // lossy donor should still track the published waveform after the attack.
    const { reference, extension } = await decodeRootPair(44_100);
    const modeled = synthesizeLowRoot(reference.getChannelData(0));
    const published = extension.getChannelData(0);
    const body = (pcm: Float32Array) => pcm.subarray(44_100 * 0.04, 44_100 * 0.35);
    expect(hitCorrelation(body(modeled), body(published))).toBeGreaterThan(0.99);
  });

  it.each([44_100, 48_000])('restores the D2 articulation across the low extension at %i Hz', async rate => {
    const { root, donor, reference, extension } = await decodeRootPair(rate);
    const attack = reference.getChannelData(0);
    const target = articulation(attack, attack, rate);
    expect(extension.length).toBe(reference.length);
    for (let midi = 28; midi <= 34; midi++) {
      const before = await renderCorrection(reference, (midi - donor.note) * 100);
      const after = await renderCorrection(extension, (midi - root.note) * 100);
      const context = { instrumentId: manifest.id, instrumentName: manifest.name, note: midi, pitched: true };
      const oldMetrics = analyzeDecodedSample({ ...context, file: donor.file }, before);
      const metrics = analyzeDecodedSample({ ...context, file: root.file }, after);
      expect(classifySampleIssues(metrics)).toEqual([]);
      expect(metrics.peakDb).toBeLessThan(-3);
      expect(metrics.attackMs).toBeLessThan(0.25);
      expect(Math.abs(metrics.activeRmsDb - oldMetrics.activeRmsDb)).toBeLessThan(0.1);
      const old = articulation(before.getChannelData(0), attack, rate);
      const now = articulation(after.getChannelData(0), attack, rate);
      expect(now.transient).toBeGreaterThan(old.transient);
      for (const key of ['decayMs', 'brightnessHz'] as const) {
        expect(Math.abs(now[key] - target[key])).toBeLessThan(Math.abs(old[key] - target[key]));
      }
      if (midi === root.note) {
        expect(now.transient).toBeGreaterThan(0.995);
        expect(Math.abs(now.decayMs - target.decayMs)).toBeLessThan(3);
      }
    }
  });
});

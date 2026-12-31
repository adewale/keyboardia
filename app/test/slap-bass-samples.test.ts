import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import manifest from '../public/instruments/slap-bass/manifest.json';
import recipe from '../sample-pipeline/slap-bass-sources.json';
import { fft } from '../scripts/sample-analysis-fft';
import { analyzeDecodedSample, classifySampleIssues } from '../scripts/sample-quality-core';
import { trackRoot } from '../scripts/sample-tuning-spectrum';
import { verifySlapBassDelivery } from '../scripts/slap-bass-samples';
import { getInstrumentRange, getPitchShiftAmount, midiToFrequency } from '../src/audio/instrument-ranges';
import { nearestSampleNote } from '../src/audio/sample-selection';
import { requireOfflineAudio } from '../src/test/session-render';

const roots = manifest.samples.map(s => s.note);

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

describe('Growlybass staccato coverage', () => {
  it('preserves 45 playable notes and reduces excessive shifts from twelve to four', () => {
    verifySlapBassDelivery();
    expect(recipe.samples.map(s => s.note)).toEqual([38, 69]);
    expect(roots).toEqual([38, 40, 48, 57, 60, 69]);
    const id = 'sampled:slap-bass';
    expect(manifest.playableRange).toEqual({ min: 28, max: 72 });
    expect(getInstrumentRange(id)).toMatchObject({ minMidi: 28, maxMidi: 72 });
    const overextended: number[] = [];
    let improved = 0;
    for (let midi = 28; midi <= 72; midi++) {
      const prior = Math.abs(midi - nearestSampleNote([40, 48, 57, 60], midi)!);
      const now = Math.abs(midi - nearestSampleNote(roots, midi)!);
      expect(getPitchShiftAmount(midi, id)).toBe(now);
      expect(now).toBeLessThanOrEqual(prior);
      if (now < prior) improved++;
      if (now > 6) overextended.push(midi);
    }
    expect(improved).toBe(19);
    expect(overextended).toEqual([28, 29, 30, 31]);
  });

  it.each([44_100, 48_000])('checks both added attacks and every affected pitch at %i Hz', async rate => {
    const { OfflineAudioContext } = await requireOfflineAudio();
    const decoder = new OfflineAudioContext(1, 1, rate);
    for (const { note, file, sourceKey } of recipe.samples) {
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
      if (note !== sourceKey) {
        // The original SFZ pitch_keycenter would put this take a semitone off.
        expect(staccatoError(pcm.slice(0.035 * rate, 0.145 * rate), rate, sourceKey)).toBeGreaterThan(50);
      }
      for (let midi = 28; midi <= 72; midi++) {
        if (nearestSampleNote(roots, midi) !== note) continue;
        const ratio = 2 ** ((midi - note) / 12);
        const audio = new OfflineAudioContext(1, Math.ceil(decoded.length / ratio), rate);
        const source = audio.createBufferSource();
        source.buffer = decoded;
        source.playbackRate.value = ratio;
        source.connect(audio.destination);
        source.start();
        const rendered = (await audio.startRendering()).getChannelData(0);
        // The A4 is long enough for the independent three-window root check.
        // D2 cannot resolve 22 fundamental cycles and relies on overtones.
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
});

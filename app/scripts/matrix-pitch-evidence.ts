import { midiToFrequency } from '../src/audio/instrument-ranges';
import { fft } from './sample-analysis-fft';
import { estimateModalEvidence } from './modal-pitch-evidence';
import { estimateAbsolutePitch } from './sample-quality-core';

interface Peak { hz: number; power: number }
interface Observation { hz: number; confidence: number }

const cents = (ratio: number) => 1200 * Math.log2(ratio);

// A periodicity detector hears the common divisor of a chord or the sub
// oscillator of a layered voice. Look for the actual oscillator intervals.
// The requested note never enters the peak search, fit, or confidence score.
const intervals = new Map<string, number[]>([
  ['chord', [2 ** (3 / 12), 2 ** (7 / 12)]],
  ['synth:hoover', [2 ** (-1160 / 1200)]],
  ['synth:organphase', [0.5]],
  ['advanced:sub-bass', [0.5]],
  ['tone:duo-lead', [1.5]],
]);
const movingFilters = new Set(['synth:stab', 'synth:wobble', 'advanced:wobble-bass']);

function spectrum(samples: Float32Array, rate: number): Peak[] {
  const n = Math.min(samples.length, rate);
  if (n < rate / 10) return [];
  const size = 2 ** Math.ceil(Math.log2(2 * n));
  const re = new Float64Array(size);
  const im = new Float64Array(size);
  let energy = 0;
  for (let i = 0; i < n; i++) {
    // Taper both edges while retaining short, rapidly decaying attacks.
    re[i] = samples[i] * Math.sin(Math.PI * i / n) ** 0.6;
    energy += re[i] ** 2;
  }
  if (energy < 1e-9) return [];
  fft(re, im);
  const peaks: Peak[] = [];
  for (let k = 0; k <= size / 2; k++) re[k] = (re[k] ** 2 + im[k] ** 2) * 2 / (n * energy);
  for (let k = Math.ceil(14 * size / rate); k < size / 2; k++) {
    if (re[k] < 0.00005 || re[k] <= re[k-1] || re[k] < re[k+1]) continue;
    const left = Math.log(re[k-1] / re[k]);
    const right = Math.log(re[k+1] / re[k]);
    const offset = 0.5 * (left - right) / (left + right);
    peaks.push({ hz: (k + offset) * rate / size, power: re[k] });
  }
  peaks.sort((a, b) => b.power - a.power);
  return peaks.slice(0, 64);
}

function layered(peaks: Peak[], ratios: number[]): Observation | null {
  let best = 0;
  let result: Observation | null = null;
  for (const root of peaks) {
    if (root.power < 0.012) break;
    const parts = [root];
    let spread = 0;
    for (const ratio of ratios) {
      const pair = peaks.find(p => p.power >= 0.008 && Math.abs(cents(p.hz / root.hz / ratio)) <= 40);
      if (!pair) break;
      parts.push(pair);
      spread = Math.max(spread, Math.abs(cents(pair.hz / root.hz / ratio)));
    }
    if (parts.length !== ratios.length + 1 || !parts.includes(peaks[0])) continue;
    const score = parts.reduce((product, p) => product * p.power, 1);
    if (score > best) {
      best = score;
      result = { hz: root.hz, confidence: 1 - spread / 160 };
    }
  }
  return result;
}

// Infer a missing fundamental only from a series of strong partials, including
// adjacent orders. For example 2, 4 and 6 alone cannot establish the octave.
function harmonicSeries(peaks: Peak[]): Observation | null {
  const strong = peaks.filter(p => p.power >= Math.max(0.002, peaks[0].power * 0.04));
  let best = 0;
  let result: Observation | null = null;
  for (let order = 1; order <= 12; order++) {
    const root = strong[0].hz / order;
    if (root < 14) break;
    const parts = new Map<number, Peak>();
    for (const peak of strong) {
      const h = Math.round(peak.hz / root);
      if (h < 1 || h > 12 || parts.has(h) || Math.abs(cents(peak.hz / h / root)) > 30) continue;
      parts.set(h, peak);
    }
    if (parts.size < 3 || ![...parts.keys()].some(h => parts.has(h + 1))) continue;
    const roots = [...parts].map(([h, p]) => p.hz / h).sort((a,b) => a-b);
    const center = roots[Math.floor(roots.length / 2)];
    const spread = Math.max(...roots.map(hz => Math.abs(cents(hz / center))));
    const score = [...parts.values()].reduce((sum, p) => sum + p.power, 0);
    if (score > best) {
      best = score;
      result = { hz: center, confidence: 1 - spread / 130 };
    }
  }
  return result;
}

export function observeBass(pcm: Float32Array, rate: number): Observation | null {
  const peaks = spectrum(pcm, rate);
  return peaks[0]?.power >= 0.02 ? harmonicSeries(peaks) : null;
}

function spectralPitch(id: string, pcm: Float32Array, rate: number): Observation | null {
  const peaks = spectrum(pcm, rate);
  const main = peaks[0];
  if (!main || main.power < 0.02) return null;
  const ratios = intervals.get(id);
  if (ratios) return layered(peaks, ratios);
  // Do not replace a periodicity estimate with its louder overtone when
  // the lower fundamental itself is clearly present in the spectrum.
  const lower = peaks.some(p => p.power >= 0.2 * main.power &&
    [2, 3, 4, 5, 6].some(h => Math.abs(cents(main.hz / p.hz / h)) < 30));
  if (lower) return null;
  if (id === 'sampled:steel-drums') {
    // The requested key must not decide which ringing mode to follow. Seed
    // phase tracking with the strongest measured line. Demand a resolved
    // octave, then recheck that line in three independently shifted windows.
    const octave = peaks.find(p => p.power >= 0.002 && Math.abs(cents(p.hz / (2 * main.hz))) < 20);
    if (!octave) return null;
    const observedMidi = 69 + 12 * Math.log2(main.hz / 440);
    const phase = estimateModalEvidence(pcm, rate, observedMidi);
    if (phase?.method !== 'modal-phase' || !phase.frequencyHz ||
        Math.abs(cents(phase.frequencyHz / main.hz)) >= 8) return null;
    const error = Math.abs(cents(octave.hz / (2 * phase.frequencyHz)));
    return { hz: phase.frequencyHz, confidence: Math.min(phase.confidence, 1 - error / 100) };
  }
  if (movingFilters.has(id)) {
    // A moving cutoff and sidebands can disrupt cycle correlation. Require
    // the strongest line and a separate resolved overtone at 2x or 3x.
    const partial = peaks.find(p => p.power >= 0.002 &&
      [2, 3].some(h => Math.abs(cents(p.hz / main.hz / h)) < 20));
    if (partial) {
      const ratio = partial.hz / main.hz;
      return { hz: main.hz, confidence: 1 - Math.abs(cents(ratio / Math.round(ratio))) / 100 };
    }
  }
  if (id === 'sampled:vibraphone') {
    // The lowest bar has a quiet fundamental under its dominant bending
    // mode. Require two further measured bar resonances to disambiguate it.
    const low = peaks.find(p => Math.abs(cents(main.hz / p.hz / 10.94)) < 15 &&
      [20, 25.75].every(ratio => peaks.some(q => Math.abs(cents(q.hz / p.hz / ratio)) < 15)));
    if (low) return { hz: low.hz, confidence: 1 - Math.abs(cents(main.hz / low.hz / 10.94)) / 80 };
  }
  if (id === 'sampled:kalimba' || id === 'sampled:vibraphone') {
    // Independent agreement between the attack and sustain on a dominant
    // mode. A noisy or transient-only peak cannot overrule periodicity.
    const tail = spectrum(pcm.subarray(Math.floor(pcm.length * 0.25)), rate)[0];
    if (main.power > 0.15 && tail?.power > 0.15 && Math.abs(cents(main.hz / tail.hz)) < 8) {
      return { hz: main.hz, confidence: 1 - Math.abs(cents(main.hz / tail.hz)) / 40 };
    }
  }
  return null;
}

export function matrixPitch(id: string, mono: Float32Array, rate: number, midi: number,
  start: number | null, end: number | null) {
  const baseline = estimateAbsolutePitch(mono, rate, midi, start, end);
  if (start === null || end === null) return baseline;
  const active = mono.subarray(start, end + 1);
  if (id === 'sampled:steel-drums' && baseline.frequencyHz && baseline.confidence < 0.8) {
    // An inharmonic decay can obscure periodicity. Only corroborate a
    // frequency the time-domain estimator already found in the same octave.
    const mode = spectralPitch(id, active, rate);
    if (mode && mode.confidence >= 0.8 && Math.abs(cents(mode.hz / baseline.frequencyHz)) < 20) {
      return { rawCents: cents(mode.hz / midiToFrequency(midi)), confidence: mode.confidence };
    }
    return baseline;
  }
  const bass = id === 'sampled:finger-bass' || id === 'sampled:slap-bass';
  const bar = id === 'sampled:vibraphone' || id === 'sampled:kalimba';
  if (!intervals.has(id) && !movingFilters.has(id) && !bar && !(bass && baseline.confidence < 0.8)) {
    return baseline;
  }
  const fit = bass ? observeBass(active, rate) : spectralPitch(id, active, rate);
  if (!fit) return intervals.has(id) ? null : baseline;
  return { rawCents: cents(fit.hz / midiToFrequency(midi)), confidence: fit.confidence };
}

import type { PitchMetrics } from './sample-quality-core';
import { fft } from './sample-analysis-fft';

interface Partial {
  harmonic: number;
  cents: number;
  strength: number;
}

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return (sorted[middle] + sorted[sorted.length - middle - 1]) / 2;
}

// Select the loudest resolved peak per partial, never the one closest to
// equal temperament. Search beyond a semitone so neighboring notes retain
// their measured error. At higher harmonics disjoint search bands are vital.
function observe(
  pcm: Float32Array, root: number, rate: number, real: Float64Array, imag: Float64Array,
): Partial[] {
  real.fill(0);
  imag.fill(0);
  let energy = 0;
  for (let i = 0; i < pcm.length; i++) {
    real[i] = pcm[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (pcm.length - 1)));
    energy += real[i] ** 2;
  }
  if (!Number.isFinite(energy) || energy < 1e-8) return [];
  fft(real, imag);
  const bin = root * real.length / rate;
  const partials: Partial[] = [];
  const power = (i: number) => real[i] ** 2 + imag[i] ** 2;
  for (let harmonic = 1; harmonic <= 8; harmonic++) {
    const expected = bin * harmonic;
    const radius = Math.min(bin * 0.45, expected * 0.15);
    const low = Math.floor(expected - radius);
    const high = Math.ceil(expected + radius);
    if (high >= real.length / 2) break;
    let k = low;
    for (let i = low + 1; i <= high; i++) if (power(i) > power(k)) k = i;
    const strength = power(k) / (energy * pcm.length);
    if (k === low || k === high || strength < 1e-4) continue;
    const left = Math.log(power(k - 1) / power(k));
    const right = Math.log(power(k + 1) / power(k));
    const offset = (left - right) / (2 * (left + right));
    const cents = 1200 * Math.log2((k + offset) / expected);
    if (!Number.isFinite(cents)) continue;
    // When the band spans enough bins, average nearby vibrato sidebands
    // by energy over ±2.5% (less than half a semitone) around the peak.
    let total = 0;
    let sum = 0;
    const width = k * 0.025 > 12 ? k * 0.025 : 0;
    for (let i = Math.ceil(k - width); i <= Math.floor(k + width); i++) {
      total += power(i);
      sum += i * power(i);
    }
    const offsetCents = width ? 1200 * Math.log2(sum / total / expected) : cents;
    partials.push({ harmonic, cents: offsetCents, strength });
  }
  return partials;
}

function framePitch(partials: Partial[]): number | null {
  const first = partials[0];
  // A stretched piano string's upper partials pull autocorrelation sharp.
  // Require a strong root, or a weaker one supported by a low partial.
  if (first?.harmonic === 1 && first.strength >= 0.006) {
    const support = partials.slice(1).some(p => p.harmonic <= 4 && Math.abs(p.cents - first.cents) <= 15);
    if (support || first.strength >= 0.08) return first.cents;
    return null;
  }

  // When the octave dominates a low string, the root can be >18 dB
  // quieter. Require two corroborating octaves, both within five cents,
  // before trusting this weak peak. Octaves alone do not establish a root.
  const second = partials.find(p => p.harmonic === 2);
  const fourth = partials.find(p => p.harmonic === 4);
  if (first?.harmonic === 1 && first.strength >= 0.003 &&
      second && second.strength >= 0.12 && Math.abs(second.cents - first.cents) <= 5 &&
      fourth && Math.abs(fourth.cents - first.cents) <= 5) {
    return first.cents;
  }

  // Brass can have a virtually absent fundamental. Require several loud
  // partials in agreement, including adjacent numbers to disambiguate octaves.
  const strong = partials.filter(p => p.strength >= 0.003);
  if (strong.length < 3) return null;
  const center = median(strong.map(p => p.cents));
  const aligned = strong.filter(p => Math.abs(p.cents - center) <= 8);
  if (aligned.length < 3 || !aligned.some((p, i) => aligned[i + 1]?.harmonic === p.harmonic + 1)) return null;
  return median(aligned.map(p => p.cents));
}

/**
 * Measure the sustained pitch in multiple frames. A single short correlation
 * window can follow string stiffness, transient resonances or a vibrato peak.
 * Abstain if too few frames agree. A separate playback check tests the
 * attack and decay before any permanent change is allowed.
 */
export function estimateHarmonicPitch(
  pcm: Float32Array, rate: number, note: number, start = 0, end = pcm.length - 1,
): PitchMetrics | null {
  const root = 440 * 2 ** ((note - 69) / 12);
  const length = end - start + 1;
  const size = Math.floor(Math.min(1.25 * rate, length * 0.45));
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end >= pcm.length ||
      !Number.isFinite(rate) || !Number.isFinite(note) || root >= rate / 2 ||
      size * root < 22 * rate) return null;
  const bins = 2 ** Math.ceil(Math.log2(size * 2));
  const real = new Float64Array(bins);
  const imag = new Float64Array(bins);
  const cents: number[] = [];
  for (const fraction of [0.08, 0.16, 0.24, 0.32, 0.40]) {
    const from = start + Math.floor(length * fraction);
    const estimate = framePitch(observe(pcm.subarray(from, from + size), root, rate, real, imag));
    if (estimate !== null) cents.push(estimate);
  }
  let method = 'harmonic-consensus';
  // A short pluck can end in a long unpitched body resonance. If too
  // few frames contain sustained pitch, measure only the part where the
  // fundamental AND octave are present and agree. Include every such
  // frame across the original active region, without favoring the target.
  if (cents.length < 4) {
    method = 'harmonic-voiced';
    cents.length = 0;
    const frame = Math.floor(rate * 0.2);
    if (frame < 8 || frame >= size || frame * root < 22 * rate) return null;
    const n = 2 ** Math.ceil(Math.log2(frame * 2));
    for (let from = start; from + frame <= end + 1; from += Math.floor(frame / 8)) {
      const [f0, octave] = observe(pcm.subarray(from, from + frame), root, rate,
        real.subarray(0, n), imag.subarray(0, n));
      if (f0?.harmonic === 1 && f0.strength >= 0.006 && octave?.harmonic === 2 &&
          Math.abs(f0.cents - octave.cents) <= 8) {
        cents.push((f0.cents + octave.cents) / 2);
      }
    }
  }
  if (cents.length < 4) return null;
  const rawCents = median(cents);
  const deviations = cents.map(c => Math.abs(c - rawCents));
  if (Math.max(...deviations) > 12 || deviations.filter(delta => delta <= 5).length < Math.max(4, cents.length * 0.8)) return null;
  return {
    method,
    confidence: 1 - median(deviations) / 20,
    frequencyHz: root * 2 ** (rawCents / 1200),
    midi: note + rawCents / 100,
    rawCents,
    foldedCents: rawCents,
  };
}

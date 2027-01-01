import type { PitchMetrics } from './sample-quality-core';
import { fft } from './sample-analysis-fft';

const tau = 2 * Math.PI;

// A Hann-weighted sinusoid at an FFT bin would concentrate 2/3 of its
// one-sided power there (after accounting for zero padding). Measure the
// peak against its neighbourhood as well as against the entire signal.
// On bars the strongest sound can be rumble or a much higher resonance.
function observe(
  frame: Float32Array, root: number, rate: number, real: Float64Array, imag: Float64Array,
): number | null {
  const size = frame.length;
  const bins = real.length;
  real.fill(0);
  imag.fill(0);
  let energy = 0;
  for (let i = 0; i < size; i++) {
    real[i] = frame[i] * (0.5 - 0.5 * Math.cos(tau * i / (size - 1)));
    energy += real[i] ** 2;
  }
  if (!Number.isFinite(energy) || energy < 1e-8) return null;
  fft(real, imag);

  // Search a little beyond a semitone in either direction. An unresolved
  // peak, including one at the boundary, is never a pitch observation.
  const center = root * bins / rate;
  const low = Math.floor(center / 2 ** (1 / 10));
  const high = Math.ceil(center * 2 ** (1 / 10));
  if (low < 1 || high >= bins / 2) return null;
  let bandPower = 0;
  let strongest = 0;
  let bin = low;
  for (let k = low; k <= high; k++) {
    const power = real[k] ** 2 + imag[k] ** 2;
    bandPower += power;
    if (power > strongest) {
      strongest = power;
      bin = k;
    }
  }
  if (bin === low || bin === high) return null;
  // Beyond the first Hann null (~two native bins), a second mode
  // within 1 dB makes the choice depend on tiny recording-level changes.
  for (let k = low; k <= high; k++) {
    if (Math.abs(k - bin) * size < 2 * bins) continue;
    if (real[k] ** 2 + imag[k] ** 2 >= strongest * 10 ** (-1 / 10)) return null;
  }
  const concentration = strongest * bins / (bandPower * size);
  const strength = strongest / (energy * size);
  // Retain the playback verifier's absolute spectral floor. A weak peak
  // must account for nearly half the concentration of an isolated tone.
  if (strength < 1e-4 || concentration < (strength < 0.006 ? 0.30 : 0.25)) return null;

  // The FFT only locates a mode. Mix it down and measure its residual
  // phase advance between the same two offset tapers. This avoids rounding
  // the answer to FFT bins or selecting whichever peak is nearest the note.
  const lag = Math.floor(size * 0.15);
  const width = size - lag;
  const omega = tau * bin / bins;
  let ar = 0, ai = 0, br = 0, bi = 0;
  for (let i = 0; i < width; i++) {
    const window = 0.5 - 0.5 * Math.cos(tau * i / (width - 1));
    const a = frame[i] * window;
    const b = frame[i + lag] * window;
    ar += a * Math.cos(omega * i);
    ai -= a * Math.sin(omega * i);
    br += b * Math.cos(omega * (i + lag));
    bi -= b * Math.sin(omega * (i + lag));
  }
  const advance = Math.atan2(ar * bi - ai * br, ar * br + ai * bi);
  const offset = advance / (lag * tau);
  if (Math.abs(offset) > 0.5 / size) return null;
  const hz = rate * (bin / bins + offset);
  return 1200 * Math.log2(hz / root);
}

/**
 * Fallback for the attack and early sustain of a pitched percussion note.
 * A fixed time window can miss a short high bar, or follow a ringing
 * neighbour after the struck mode fades. Observe up to 256 periods instead,
 * and retain the existing eight-cent spread limit over three observations.
 */
function steadyMode(
  mono: Float32Array, rate: number, note: number, start: number, end: number,
): PitchMetrics | null {
  const root = 440 * 2 ** ((note - 69) / 12);
  const size = Math.floor(Math.min(256 * rate / root, 0.68 * rate, (end - start + 1) * 0.68));
  if (size * root < 48 * rate) return null;
  const bins = 2 ** Math.ceil(Math.log2(size * 3));
  const real = new Float64Array(bins);
  const imag = new Float64Array(bins);
  const cents: number[] = [];
  for (const fraction of [0.075, 0.1875, 0.375]) {
    const from = start + Math.floor(size * fraction);
    const value = observe(mono.subarray(from, from + size), root, rate, real, imag);
    if (value === null || !Number.isFinite(value)) return null;
    cents.push(value);
  }
  cents.sort((a, b) => a - b);
  const spread = cents[2] - cents[0];
  if (spread > 8) return null;
  const rawCents = cents[1];
  return {
    method: 'modal-phase',
    confidence: 1 - spread / 25,
    midi: note + rawCents / 100,
    frequencyHz: root * 2 ** (rawCents / 1200),
    rawCents,
    foldedCents: rawCents,
  };
}

/**
 * A hard strike can bend the fundamental and octave sharp together before
 * they settle. Require both modes during the strike and the following 200 ms,
 * then repeat the three-frame phase check separately on both sustained modes.
 * Never infer a missing root from an isolated octave or from a late resonance.
 */
function settlingMode(
  mono: Float32Array, rate: number, note: number, start: number, end: number,
): PitchMetrics | null {
  const root = 440 * 2 ** ((note - 69) / 12);
  const width = Math.floor(rate / 5);
  if (width * root < 48 * rate || end - start + 1 < rate) return null;
  const bins = 2 ** Math.ceil(Math.log2(width * 3));
  const real = new Float64Array(bins);
  const imag = new Float64Array(bins);
  const strikes: number[] = [];
  let spread = 0;
  for (const from of [start, start + width]) {
    const frame = mono.subarray(from, from + width);
    const base = observe(frame, root, rate, real, imag);
    const upper = observe(frame, root * 2, rate, real, imag);
    if (base === null || upper === null || Math.abs(base - upper) > 8) return null;
    spread = Math.max(spread, Math.abs(base - upper));
    strikes.push(base);
  }
  const fall = strikes[0] - strikes[1];
  if (fall <= 8) return null;
  const until = start + Math.floor(rate) - 1;
  const base = steadyMode(mono, rate, note, start + width, until);
  const upper = steadyMode(mono, rate, note + 12, start + width, until);
  if (base?.rawCents == null || upper?.rawCents == null) return null;
  const remaining = strikes[1] - base.rawCents;
  if (remaining <= 5 || remaining >= fall) return null;
  spread = Math.max(spread, Math.abs(base.rawCents - upper.rawCents));
  if (spread > 8) return null;
  const rawCents = (base.rawCents + upper.rawCents) / 2;
  return {
    method: 'modal-settling',
    confidence: Math.min(base.confidence, upper.confidence, 1 - spread / 25),
    midi: note + rawCents / 100,
    frequencyHz: root * 2 ** (rawCents / 1200),
    rawCents,
    foldedCents: rawCents,
  };
}

export function estimateModalEvidence(
  mono: Float32Array, rate: number, note: number, start = 0, end = mono.length - 1,
): PitchMetrics | null {
  const root = 440 * 2 ** ((note - 69) / 12);
  if (!Number.isInteger(start) || !Number.isInteger(end) || !Number.isFinite(root) || !Number.isFinite(rate) || rate <= 0 || root <= 0 ||
      start < 0 || end >= mono.length || start >= end) return null;
  return steadyMode(mono, rate, note, start, end) ?? settlingMode(mono, rate, note, start, end);
}

/**
 * Cross-check playback corrections independently of the pitch estimator used
 * to propose them. Measure resolved spectral peaks over long, overlapping
 * sections of the note. A change of the loudest partial is recorded even
 * when both modes remain visible.
 */
interface Peak {
  cents: number;
  power: number;
}

interface TrackedPeak {
  cents: number;
  strongestCents: number;
  relativeDb: number;
}

// Goertzel evaluates just the one-semitone band around the expected root.
// The Hann window reduces leakage from nearby overtones.
function peaks(pcm: Float32Array, sampleRate: number, root: number): Peak[] {
  const n = pcm.length;
  if (n * root < 22 * sampleRate) return [];
  const window = new Float64Array(n);
  let energy = 0;
  for (let i = 0; i < n; i++) {
    window[i] = pcm[i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / (n - 1)));
    energy += window[i] ** 2;
  }
  if (!Number.isFinite(energy) || energy < 1e-8) return [];
  const step = sampleRate / (4 * n);
  const low = root * 2 ** (-1 / 12);
  const high = root * 2 ** (1 / 12);
  const powers = new Float64Array(1 + Math.ceil((high - low) / step));
  for (let bin = 0; bin < powers.length; bin++) {
    const coefficient = 2 * Math.cos(2 * Math.PI * (low + bin * step) / sampleRate);
    let p = 0;
    let q = 0;
    for (let i = 0; i < n; i++) {
      const s = window[i] + coefficient * p - q;
      q = p;
      p = s;
    }
    powers[bin] = p * p + q * q - coefficient * p * q;
  }

  const result: Peak[] = [];
  for (let k = 1; k < powers.length - 1; k++) {
    const power = powers[k];
    if (power < 0.0001 * n * energy || power < powers[k - 1] || power <= powers[k + 1]) continue;
    const left = Math.log(powers[k - 1] / power);
    const right = Math.log(powers[k + 1] / power);
    const offset = 0.5 * (left - right) / (left + right);
    const hz = low + (k + offset) * step;
    if (Number.isFinite(hz)) result.push({ cents: 1200 * Math.log2(hz / root), power });
  }
  return result.sort((a, b) => b.power - a.power);
}

export function trackRoot(pcm: Float32Array, rate: number, note: number): TrackedPeak[] | null {
  let peak = 0;
  for (const v of pcm) peak = Math.max(peak, Math.abs(v));
  const active = (v: number) => Math.abs(v) > peak * 0.005;
  const start = pcm.findIndex(active);
  const length = pcm.findLastIndex(active) - start;
  const size = Math.floor(Math.min(1.25 * rate, length * 0.65));
  if (size < rate * 0.12) return null;
  const root = 440 * 2 ** ((note - 69) / 12);
  const windows = [0.03, 0.15, 0.3].map(fraction => {
    const from = start + Math.floor(length * fraction);
    return peaks(pcm.subarray(from, from + size), rate, root);
  });
  if (windows.some(window => window.length === 0)) return null;
  const first = windows[0][0];
  const tracked: TrackedPeak[] = [];
  for (const window of windows) {
    const strongest = window[0];
    let mode = strongest;
    // Only follow a quieter mode when two distinct peaks coexist in both
    // observations. A jump of over half a semitone must still show the
    // original peak within 8 cents and 18 dB of the louder one.
    if (Math.abs(strongest.cents - first.cents) > 50) {
      const initial = windows[0].find(p => Math.abs(p.cents - strongest.cents) <= 8);
      const continuing = window.find(p => Math.abs(p.cents - first.cents) <= 8);
      if (!initial || !continuing || initial.power < first.power / 64 ||
          continuing.power < strongest.power / 64) return null;
      mode = continuing;
    }
    tracked.push({
      cents: mode.cents,
      strongestCents: strongest.cents,
      relativeDb: 10 * Math.log10(mode.power / strongest.power),
    });
  }
  return tracked;
}

// A shift of twice the measured error overshoots by the original distance.
// Leave one cent of improvement in every window, including the attack.
export function limitCorrection(proposed: number, before: TrackedPeak[]): number | null {
  if (!Number.isFinite(proposed) || Math.abs(proposed) < 1) return null;
  const direction = Math.sign(proposed);
  const limit = Math.min(...before.map(p => -2 * direction * p.cents - 1));
  if (before.length !== 3 || !(limit > 0)) return null;
  if (limit >= Math.abs(proposed)) return proposed;
  // Do not search for a smaller adjustment unless most independent
  // observations also exceed the 10-cent pitch review threshold.
  if (before.filter(p => Math.abs(p.cents) > 10).length < 2) return null;
  return direction * Math.floor(limit * 100) / 100;
}

// A plucked bass string can start sharper than its sustain. Even a shift
// that improves every window can leave the attack outside tolerance.
// Intersect the acceptable shift ranges in the proposed direction, using
// both native estimates (±5 cents) and all three tracked peaks (±10).
export function limitBassCorrection(
  proposed: number, before: TrackedPeak[], first: number, second: number,
): number | null {
  const limited = limitCorrection(proposed, before);
  if (limited === null) return null;
  const direction = Math.sign(limited);
  let low = 1;
  let high = Math.abs(limited);
  function constrain(cents: number, tolerance: number) {
    const center = -direction * cents;
    low = Math.max(low, center - tolerance);
    high = Math.min(high, center + tolerance);
  }
  constrain(first, 5);
  constrain(second, 5);
  for (const peak of before) constrain(peak.cents, 10);
  if (!(low <= high)) return null;
  if (high === Math.abs(limited)) return limited;

  // Center the adjustment to allow for resampling error on both sides.
  // If no hundredth of a cent fits the interval, abstain.
  const midpoint = Math.round((low + high) * 50) / 100;
  return midpoint >= low && midpoint <= high ? direction * midpoint : null;
}

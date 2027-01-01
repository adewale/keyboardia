import { fft } from './sample-analysis-fft';
import { estimateAbsolutePitch, midiToFrequency } from './sample-quality-core';

/** Measurements of a single, decoded note. No target tone or expressive style is assumed. */
export interface WindExpression {
  /** 10–90% RMS rise relative to the first 250 ms, excluding leading silence. */
  attackMs: number | null;
  /** Continuous hold from the 90% crossing until the first drop below 10%. */
  sustainMs: number;
  /** Sustain power centroid, not a loudness or a perceived brightness score. */
  spectralCentroidHz: number | null;
  /** Power outside the harmonics of accepted pitch frames. Includes other sources besides breath. */
  noiseFraction: number | null;
  /** First periodicity estimate at the 10% crossing, without octave folding. */
  initialPitchCents: number | null;
  /** Attack root power in dB relative to the strongest of the first six partials. */
  initialRootRelativeDb: number | null;
  /** Start of three frames within 10 cents of the median at 20 ms hops, all starting within 250 ms of onset. */
  pitchSettleMs: number | null;
  /** Sustain pitch relative to the declared root, without octave folding. */
  pitchMedianCents: number | null;
  /** Sustain 95th minus 5th percentile in cents. */
  pitchSpreadCents: number | null;
  /** Fitted change over the observed pitch track. */
  pitchDriftCents: number | null;
  /** Mean periodicity, counting missing and inconsistent frames as zero. */
  pitchConfidence: number;
  vibratoRateHz: number | null;
  /** Peak modulation of the measured track in cents, smoothed by the pitch window. */
  vibratoDepthCents: number | null;
  /** Fraction of detrended variance explained by one sinusoid, weighted by pitch confidence. */
  vibratoConfidence: number;
}

const MIN_PERIODICITY = 0.8;
const noVibrato = { vibratoRateHz: null, vibratoDepthCents: null, vibratoConfidence: 0 };
const noPitch = {
  pitchMedianCents: null, pitchSpreadCents: null, pitchDriftCents: null,
  pitchConfidence: 0, noiseFraction: null, ...noVibrato,
};
const noSignal = {
  attackMs: null, sustainMs: 0, spectralCentroidHz: null,
  initialPitchCents: null, initialRootRelativeDb: null, pitchSettleMs: null, ...noPitch,
};

function percentile(sorted: number[], fraction: number): number {
  return sorted[Math.round((sorted.length - 1) * fraction)];
}

function envelope(mono: Float32Array, rate: number) {
  const block = Math.round(0.005 * rate);
  const levels: number[] = [];
  let peak = 0;
  for (let start = 0; start + block <= mono.length; start += block) {
    let energy = 0;
    for (let i = start; i < start + block; i++) energy += mono[i] ** 2;
    const rms = Math.sqrt(energy / block);
    levels.push(rms);
    peak = Math.max(peak, rms);
  }
  if (!Number.isFinite(peak) || peak < 1e-6) return null;
  // Require 20 ms of activity to exclude isolated clicks. A later crescendo
  // must not move the attack into the middle of the sustain.
  const gate = peak * 0.03;
  const first = levels.findIndex((v, i) => v >= gate && levels[i + 1] >= gate
    && levels[i + 2] >= gate && levels[i + 3] >= gate);
  if (first < 0) return null;
  let stop = first;
  while (stop < first + 50 && levels[stop] >= gate) stop++;
  const reference = percentile(levels.slice(first, stop).sort((a, b) => a - b), 0.9);
  const onset = levels.findIndex((value, i) => i >= first && value >= reference * 0.1);
  const hold = levels.findIndex((value, i) => i >= first && value >= reference * 0.9);
  let end = hold;
  while (end < levels.length && levels[end] >= reference * 0.1) end++;
  return { onset: onset * block, hold: hold * block, end: end * block };
}

function windowPower(mono: Float32Array, start: number, size: number) {
  const n = 2 ** Math.ceil(Math.log2(size));
  const real = new Float64Array(n);
  const imag = new Float64Array(n);
  for (let i = 0; i < size; i++) {
    const phase = 2 * Math.PI * i / (size - 1);
    real[i] = mono[start + i] * (0.42 - 0.5 * Math.cos(phase) + 0.08 * Math.cos(2 * phase));
  }
  fft(real, imag);
  for (let i = 1; i <= n / 2; i++) real[i] = real[i] ** 2 + imag[i] ** 2;
  return real.subarray(0, n / 2 + 1);
}

function spectrum(mono: Float32Array, start: number, size: number, rate: number, fundamental: number | null) {
  const bins = windowPower(mono, start, size);
  // Include each Blackman main lobe up to its first zeros. At least eight
  // periods per frame leave room between adjacent lobes for residuals.
  const width = 3 * rate / size;
  let total = 0;
  let moment = 0;
  let residual = 0;
  for (let i = 1; i < bins.length; i++) {
    const hz = i * rate / (2 * (bins.length - 1));
    const power = bins[i];
    total += power;
    moment += power * hz;
    if (fundamental !== null) {
      const harmonic = Math.max(1, Math.round(hz / fundamental));
      if (Math.abs(hz - harmonic * fundamental) > width) residual += power;
    }
  }
  return { total, moment, residual };
}

// The initial pitch tracker may lock onto a prominent octave or twelfth.
// Evaluate disjoint bands around the measured sustain's harmonics instead.
// Allow up to a semitone of attack bend without treating it as a missing root.
function attackRootLevel(mono: Float32Array, onset: number, size: number, rate: number, root: number) {
  const bins = windowPower(mono, onset, size);
  const step = rate / (2 * (bins.length - 1));
  const partials: number[] = [];
  for (let h = 1; h <= 6; h++) {
    const center = root * h;
    const radius = Math.min(0.45 * root, Math.max(3 * rate / size, 0.06 * center));
    if (center + radius >= rate / 2) break;
    let power = 0;
    for (let i = Math.ceil((center - radius) / step); i <= (center + radius) / step; i++) power += bins[i];
    partials.push(power);
  }
  return partials.length >= 2 && partials[0] > 0
    ? 10 * Math.log10(partials[0] / Math.max(...partials)) : null;
}

interface Frame {
  time: number;
  cents: number;
  confidence: number;
  spectrum?: ReturnType<typeof spectrum>;
}

function pitchTrack(frames: Frame[], count: number) {
  if (frames.length < 5) return noPitch;
  const sorted = frames.map(frame => frame.cents).sort((a, b) => a - b);
  const center = percentile(sorted, 0.5);
  // A dominant overtone can briefly take over the wide-band tracker.
  // Preserve time gaps and penalize missing evidence instead of folding it.
  const track = frames.filter(frame => Math.abs(frame.cents - center) < 150);
  const pitchConfidence = track.reduce((sum, frame) => sum + frame.confidence, 0) / count;
  if (pitchConfidence < 0.75 || track.length < 5) return { ...noPitch, pitchConfidence };
  const cents = track.map(frame => frame.cents).sort((a, b) => a - b);
  const duration = track[track.length - 1].time - track[0].time;
  const meanT = track.reduce((sum, f) => sum + f.time, 0) / track.length;
  const meanY = track.reduce((sum, f) => sum + f.cents, 0) / track.length;
  const tt = track.reduce((sum, f) => sum + (f.time - meanT) ** 2, 0);
  const slope = track.reduce((sum, f) => sum + (f.time - meanT) * (f.cents - meanY), 0) / tt;
  // If a frame locked onto an octave, its missing odd harmonics would
  // masquerade as broadband energy. Use the same accepted frames for both.
  const voiced = track.reduce((sum, f) => sum + (f.spectrum?.total ?? 0), 0);
  const noise = track.reduce((sum, f) => sum + (f.spectrum?.residual ?? 0), 0);
  const pitch = {
    noiseFraction: voiced > 0 ? noise / voiced : null,
    pitchMedianCents: percentile(cents, 0.5),
    pitchSpreadCents: percentile(cents, 0.95) - percentile(cents, 0.05),
    pitchDriftCents: slope * duration, pitchConfidence,
  };
  const residual = track.map(f => f.cents - meanY - slope * (f.time - meanT));
  const energy = residual.reduce((sum, y) => sum + y ** 2, 0);
  if (duration < 0.5 || energy < track.length) return { ...pitch, ...noVibrato };

  // Fit both quadratures, retaining actual frame times even for patchy tracks.
  // Require three full cycles and an unambiguous component above pitch jitter.
  let best = { rate: 0, depth: 0, score: 0, slope: 0 };
  for (let step = 70; step <= 180; step++) {
    const rate = step / 20;
    if (duration * rate < 3) continue;
    let ss = 0, cc = 0, sc = 0, sy = 0, cy = 0;
    let sumS = 0, sumC = 0, st = 0, ct = 0;
    for (let i = 0; i < track.length; i++) {
      const phase = 2 * Math.PI * rate * track[i].time;
      const s = Math.sin(phase), c = Math.cos(phase);
      ss += s * s;
      cc += c * c;
      sc += s * c;
      sy += s * residual[i];
      cy += c * residual[i];
      sumS += s;
      sumC += c;
      st += s * (track[i].time - meanT);
      ct += c * (track[i].time - meanT);
    }
    // Remove the same line from the sine and cosine bases as from pitch.
    // Otherwise partial cycles masquerade as drift in shorter samples.
    ss -= sumS ** 2 / track.length + st ** 2 / tt;
    cc -= sumC ** 2 / track.length + ct ** 2 / tt;
    sc -= sumS * sumC / track.length + st * ct / tt;
    const determinant = ss * cc - sc * sc;
    if (determinant <= 1e-8) continue;
    const a = (sy * cc - cy * sc) / determinant;
    const b = (cy * ss - sy * sc) / determinant;
    const score = Math.min(1, (a * sy + b * cy) / energy);
    if (score > best.score) best = { rate, depth: Math.hypot(a, b), score, slope: slope - (a * st + b * ct) / tt };
  }
  if (best.depth < 3 || best.score < 0.6) return { ...pitch, ...noVibrato };
  return {
    ...pitch, pitchDriftCents: best.slope * duration,
    vibratoRateHz: best.rate, vibratoDepthCents: best.depth,
    vibratoConfidence: best.score * pitchConfidence,
  };
}

/**
 * Compare monophonic wind layers at the same root and sample rate.
 * Null indicates insufficient evidence, including irregular or intermittent
 * modulation that cannot be described by one steady vibrato rate.
 */
export function analyzeWindExpression(mono: Float32Array, sampleRate: number, midiNote: number): WindExpression {
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || !Number.isFinite(midiNote)
      || midiNote < 0 || midiNote > 127 || midiToFrequency(midiNote) >= sampleRate / 2) {
    throw new RangeError('Expected a PCM sample rate of at least 8 kHz and a MIDI note below Nyquist');
  }
  const region = envelope(mono, sampleRate);
  if (!region) return { ...noSignal };
  const { onset, hold, end } = region;
  const size = Math.max(513, Math.ceil(sampleRate * Math.max(0.04, 8 / midiToFrequency(midiNote))));
  const hop = Math.round(0.02 * sampleRate);
  const observe = (start: number) => estimateAbsolutePitch(mono, sampleRate, midiNote, start, start + size - 1);
  const initial = onset + size <= end ? observe(onset) : null;
  const frames: Frame[] = [];
  let count = 0;
  let total = 0, moment = 0;
  for (let start = hold; start + size <= end; start += hop) {
    const pitch = observe(start);
    // A lower cadence is sufficient for the time-averaged spectrum.
    const frame = count % 3 === 0 ? spectrum(mono, start, size, sampleRate, pitch.frequencyHz) : undefined;
    if (frame) {
      total += frame.total;
      moment += frame.moment;
    }
    if (pitch.confidence >= MIN_PERIODICITY && pitch.rawCents !== null) {
      frames.push({
        time: (start - hold) / sampleRate, cents: pitch.rawCents, confidence: pitch.confidence, spectrum: frame,
      });
    }
    count++;
  }
  const track = pitchTrack(frames, count);
  let initialRootRelativeDb = null;
  let pitchSettleMs = null;
  if (track.pitchMedianCents !== null) {
    const root = midiToFrequency(midiNote + track.pitchMedianCents / 100);
    initialRootRelativeDb = attackRootLevel(mono, onset, size, sampleRate, root);
    let stable = 0;
    const last = Math.min(end - size, onset + 0.25 * sampleRate);
    for (let start = onset; start <= last; start += hop) {
      const pitch = start === onset && initial ? initial : observe(start);
      stable = pitch.confidence >= MIN_PERIODICITY && pitch.rawCents !== null
        && Math.abs(pitch.rawCents - track.pitchMedianCents) <= 10 ? stable + 1 : 0;
      if (stable === 3) {
        pitchSettleMs = (start - 2 * hop - onset) * 1000 / sampleRate;
        break;
      }
    }
  }
  return {
    attackMs: (hold - onset) * 1000 / sampleRate,
    sustainMs: (end - hold) * 1000 / sampleRate,
    initialPitchCents: initial && initial.confidence >= MIN_PERIODICITY ? initial.rawCents : null,
    initialRootRelativeDb, pitchSettleMs,
    spectralCentroidHz: total > 0 ? moment / total : null,
    ...track,
  };
}

import { OfflineAudioContext, type AudioBuffer } from 'node-web-audio-api';
import { midiToFrequency } from '../src/audio/instrument-ranges';
import { analyzeWindExpression } from './wind-expression';
import { observeBass } from './matrix-pitch-evidence';
import { estimateAbsolutePitch, estimatePitch, estimateSourcePitch, mixToMono } from './sample-quality-core';
import { limitBassCorrection, limitCorrection, trackRoot } from './sample-tuning-spectrum';

interface Source {
  id: string;
  note: number;
  original: AudioBuffer;
}

function observe({ id, note, original }: Source, pcm: Float32Array, historical = false) {
  const rate = original.sampleRate;
  let peak = 0;
  for (const value of pcm) peak = Math.max(peak, Math.abs(value));
  const threshold = Math.max(10 ** (-70 / 20), peak * 10 ** (-50 / 20));
  const audible = (v: number) => Math.abs(v) > threshold;
  const start = pcm.findIndex(audible);
  const end = pcm.findLastIndex(audible);
  if (start < 0 || end - start < rate / 10) return null;
  function at(from: number) {
    const pitch = historical
      ? estimatePitch(pcm, rate, note, from, end)
      : estimateSourcePitch(id, pcm, rate, note, from, end);
    if (!pitch || pitch.confidence < 0.65) return null;
    return pitch;
  }
  const onset = at(start);
  const first = onset?.rawCents ?? null;
  const second = at(start + Math.floor((end - start) * 0.1))?.rawCents ?? null;
  if (first === null || second === null || Math.max(Math.abs(first), Math.abs(second)) > 50 ||
      Math.abs(first - second) > 5) return null;
  return { first, second, method: onset?.method, proposed: Math.round(-(first + second) * 50) / 100 };
}

export async function renderCorrection(original: AudioBuffer, cents: number) {
  const ratio = 2 ** (cents / 1200);
  const context = new OfflineAudioContext(original.numberOfChannels, Math.ceil(original.length / ratio), original.sampleRate);
  const source = context.createBufferSource();
  source.buffer = original;
  source.playbackRate.value = ratio;
  source.connect(context.destination);
  source.start();
  return context.startRendering();
}

// Derive the correction at 44.1 kHz. Replay those exact cents at 48 kHz,
// where the decoder, observation boundaries and FFT bins can all differ.
export async function checkTuning(source: Source, prior: number, exchanged: boolean, expressive = false) {
  const { original, note, id } = source;
  const rate = original.sampleRate;
  const pcm = mixToMono(original);
  const native = observe(source, pcm);
  if (!native) return { rejection: 'native observations missing, divergent or out of range' };
  const { first, second, proposed } = native;
  // For a settling strike, the native pitch describes the sustain. A
  // separately measured sharp attack can still merit a correction, provided
  // the same shift improves the sustain and every other observation too.
  const inRange = !prior && !exchanged && !expressive && Math.abs(first) <= 10;
  if (inRange && native.method !== 'modal-settling') return { rejection: 'within tolerance' };
  const before = trackRoot(pcm, rate, note);
  if (inRange && before && Math.abs(before[0].cents) <= 10) return { rejection: 'within tolerance' };
  const correction = before && (id === 'finger-bass'
    ? limitBassCorrection(proposed, before, first, second)
    : limitCorrection(proposed, before));
  if (!before || correction === null) return { rejection: 'no common spectral correction' };
  // Keep earlier bass calibrations only when their original proposal is
  // reproducible AND the new estimator independently passes every render gate.
  if (rate === 44100 && prior && Math.abs(prior - correction) > 0.01) {
    const legacy = id === 'finger-bass' && observe(source, pcm, true);
    if (!legacy || limitCorrection(legacy.proposed, before) !== prior) {
      return { rejection: 'unreproducible correction' };
    }
  }
  const applied = prior || correction;
  const rendered = mixToMono(await renderCorrection(original, applied));
  const measured = observe(source, rendered);
  if (!measured || Math.max(Math.abs(measured.first), Math.abs(measured.second)) > 5 ||
      Math.abs(measured.first) >= Math.abs(first) || Math.abs(measured.second) >= Math.abs(second)) {
    return { rejection: 'rendered native pitch did not improve within 5 cents' };
  }
  const after = trackRoot(rendered, rate, note);
  if (!after || before.some((peak, index) => {
    const actual = after[index].cents;
    if (id === 'finger-bass' && Math.abs(actual) > 10) return true;
    return Math.abs(actual) >= Math.abs(peak.cents) || Math.abs(actual - peak.cents - applied) > 1;
  })) return { rejection: 'rendered partial failed independent verification' };
  // A finer adjustment also needs agreement across the entire held note,
  // independently of the two onset observations and three spectral windows.
  let median;
  if (expressive) {
    if (Math.abs(applied) < 5) return { rejection: 'adjustment below five cents' };
    const from = analyzeWindExpression(pcm, rate, note).pitchMedianCents;
    const to = analyzeWindExpression(rendered, rate, note).pitchMedianCents;
    if (from === null || to === null || !(Math.abs(from) >= 5 && Math.abs(to) < 5)) {
      return { rejection: 'sustained median did not move from outside to inside five cents' };
    }
    median = { from, to };
  }
  return {
    median, rate, method: native.method, first, second, correction: applied, result: measured.first, control: measured.second, before, after,
  };
}

// Short staccato bass notes decay before 22 cycles of the fundamental.
// Instead verify the entire harmonic series and two post-attack windows
// against an independent time-domain observation, before and after replay.
export async function checkStaccatoCorrection(source: Source, correction: number) {
  const { original, note } = source;
  const rate = original.sampleRate;
  const measure = (audio: AudioBuffer) => {
    const data = mixToMono(audio);
    const active = data.slice(data.findIndex(v => Math.abs(v) > 0.001),
      data.findLastIndex(v => Math.abs(v) > 0.001) + 1);
    const time = estimateAbsolutePitch(active, rate, note - 12, 0, active.length - 1);
    const readings = [[0, 1], [0.02, 0.17], [0.04, 0.24]].map(([start, end]) => {
      const fit = observeBass(active.subarray(start * rate, end * rate), rate);
      return fit && fit.confidence >= 0.8
        ? 1200 * Math.log2(fit.hz / midiToFrequency(note - 12))
        : NaN;
    });
    return { readings, time: time.confidence >= 0.65 ? time.rawCents ?? NaN : NaN };
  };
  const before = measure(original);
  const after = measure(await renderCorrection(original, correction));
  if (!before.readings.every((value, i) =>
    Math.abs(after.readings[i]) < 5 && Math.abs(after.readings[i]) < Math.abs(value)
      && Math.abs(after.readings[i] - value - correction) < 1.5)
    || !(Math.abs(after.time) < Math.abs(before.time))) {
    return { rejection: 'staccato correction failed time-domain or spectral control' };
  }
  return { rate, correction, before, after };
}

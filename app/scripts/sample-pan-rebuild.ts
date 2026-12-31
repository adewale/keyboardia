/**
 * Offline, on the seven pinned lossless stereo masters only. From app/
 * node --import tsx scripts/sample-pan-rebuild.ts PATH_TO_jSteelDrum-flac-sfz NEW_DIRECTORY
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import receipt from '../sample-pipeline/remediation-receipts/steel-pan-rebuilds.json';
import recipe from '../sample-pipeline/enrichment/recipes/steel-drums.json';
import { trackRoot } from './sample-tuning-spectrum';
import { fft } from './sample-analysis-fft';
import { sha256File } from './sample-quality-baseline-core';

const rate = 44100;
const tau = 2 * Math.PI;
const fade = (x: number) => (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, x)))) / 2;

// Analytic band of the original recording. Keep the entire semitone on
// either side of the nominal mode, with a raised-cosine skirt. Padding
// keeps ringing at the end of the take away from the strike.
function isolate(stereo: Float32Array, channel: number, root: number) {
  const frames = stereo.length / 2;
  const size = 2 ** Math.ceil(Math.log2(frames + rate));
  const real = new Float64Array(size);
  const imag = new Float64Array(size);
  for (let i = 0; i < frames; i++) real[i] = stereo[i * 2 + channel];
  fft(real, imag);
  const width = Math.max(20, root * 0.06);
  for (let i = 0; i < size; i++) {
    const distance = Math.abs(i * rate / size - root) / width;
    const gain = 2 * fade(2 - distance) / size;
    // Inverse transform via conjugation. Double the positive frequencies
    // because the negative-frequency image is absent.
    real[i] *= gain;
    imag[i] *= -gain;
  }
  fft(real, imag);
  for (let i = 0; i < frames; i++) imag[i] = -imag[i];
  return { real, imag };
}

export function stabilizePan(stereo: Float32Array, note: number): Float32Array {
  const root = 440 * 2 ** ((note - 69) / 12);
  const frames = stereo.length / 2;
  if (!Number.isInteger(frames) || frames < rate || ![61, 76].includes(note)) {
    throw new Error('Expected a stereo C#4 or E5 pan master');
  }
  let peak = 0;
  for (const value of stereo) peak = Math.max(peak, Math.abs(value));
  if (!Number.isFinite(peak) || peak === 0) throw new Error('Invalid pan master');
  const onset = Math.floor(stereo.findIndex(v => Math.abs(v) > peak * 10 ** (-50 / 20)) / 2);
  // The strongest peak can switch sides of the intended pitch. Require
  // independent evidence for the mapped note from a stable octave, and
  // actual root energy, before touching either channel.
  const mono = Float32Array.from({ length: frames }, (_, i) => (stereo[i*2] + stereo[i*2+1]) / 2);
  const octave = trackRoot(mono, rate, note + 12);
  if (!octave || octave.some(p => Math.abs(p.cents) > 15)) throw new Error('Unconfirmed pan octave');
  const left = isolate(stereo, 0, root);
  const right = isolate(stereo, 1, root);
  let signal = 0;
  let fundamental = 0;
  for (let i = 0; i < frames; i++) {
    signal += mono[i] ** 2;
    fundamental += ((left.real[i] + right.real[i]) / 2) ** 2;
  }
  if (fundamental < signal * 0.01) throw new Error('Missing pan root');
  const result = stereo.slice();
  const step = tau * root / rate;
  const first = onset + Math.round(rate * 0.012);
  const phase = (i: number) => Math.atan2(left.imag[i] + right.imag[i], left.real[i] + right.real[i]);
  let previous = phase(first);
  let drift = 0;
  for (let i = first + 1; i < frames; i++) {
    const angle = phase(i);
    const residual = angle - previous - step;
    drift += residual - tau * Math.round(residual / tau);
    previous = angle;
    // Compress the pitch excursion inside the root band, retaining 1/16
    // of the original movement. Rotate both channels equally to keep the
    // recorded amplitude envelope, beating and inter-channel phase.
    const turn = -15 / 16 * drift;
    const mix = fade((i - first) / (0.025 * rate)) * fade((frames - 1 - i) / (0.045 * rate));
    const re = (Math.cos(turn) - 1) * mix;
    const im = Math.sin(turn) * mix;
    result[2 * i] += re * left.real[i] - im * left.imag[i];
    result[2 * i + 1] += re * right.real[i] - im * right.imag[i];
  }
  return result;
}

function rebuild(root: string, directory: string) {
  if (sha256File(path.resolve(root, '..', 'LICENSE')) !== receipt.licenseSha256) {
    throw new Error('Unexpected license for pan masters');
  }
  mkdirSync(directory);
  for (const sample of receipt.samples) {
    const source = path.join(root, sample.source);
    const mapping = recipe.mapping.samples.find(entry => entry.output === sample.file);
    if (!mapping || sha256File(source) !== sample.sourceSha256) throw new Error('Invalid master ' + sample.file);
    const raw = execFileSync('ffmpeg', [
      '-nostdin', '-v', 'error', '-i', source, '-f', 'f32le', '-',
    ], { maxBuffer: 4_000_000 });
    const stereo = new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4);
    const rendered = stabilizePan(stereo, mapping.rootMidi);
    const output = path.join(directory, sample.file);
    execFileSync('ffmpeg', [
      '-nostdin', '-v', 'error', '-n', '-f', 'f32le', '-ar', String(rate), '-ac', '2', '-i', '-',
      '-af', 'volume=' + recipe.leveling.groupGainDb + 'dB', '-map_metadata', '-1',
      '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-flags:a', '+bitexact', '-fflags', '+bitexact', output,
    ], { input: Buffer.from(rendered.buffer) });
    if (sha256File(output) !== sample.deliverySha256) throw new Error('Delivery hash mismatch ' + output);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , source, directory] = process.argv;
  if (!source || !directory) throw new Error('Expected a master directory and a new output directory');
  rebuild(source, directory);
}

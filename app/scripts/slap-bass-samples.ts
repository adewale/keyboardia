/**
 * Verify the two recordings and the modeled low staccato root, or rebuild them outside public/ from
 * the pinned CC0 Growlybass tree using the encoder in the receipt.
 * node --import tsx scripts/slap-bass-samples.ts [SOURCE_ROOT NEW_OUTPUT_DIR]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import recipe from '../sample-pipeline/slap-bass-sources.json';
import { sha256File } from './sample-quality-baseline-core';

const published = path.resolve(import.meta.dirname, '../public/instruments/slap-bass');

function verify(file: string, expected: string) {
  if (sha256File(file) !== expected) throw new Error(`SHA-256 mismatch for ${file}`);
}

export function verifySlapBassDelivery(root = published) {
  if (!recipe.samples.some(sample => sample.note === recipe.modalRoot.donorNote)) {
    throw new Error('Unknown donor recording for the low bass extension');
  }
  const manifest = path.join(root, 'manifest.json');
  verify(manifest, recipe.manifestSha256);
  const { samples } = JSON.parse(readFileSync(manifest, 'utf8')) as {
    samples: { file: string; note: number }[];
  };
  for (const sample of [...recipe.samples, recipe.modalRoot]) {
    const mapping = samples.find(s => s.note === sample.note && s.file === sample.file);
    if (!mapping) throw new Error(`Unexpected mapping at ${sample.note}`);
    verify(path.join(root, sample.file), sample.outputSha256);
  }
}

const rate = 44100;
const tau = 2 * Math.PI;
const raisedCosine = (x: number) => 0.5 - 0.5 * Math.cos(Math.PI * Math.max(0, Math.min(x, 1)));

// Separate the pitched string from the recorded fret and pick noise. A
// symmetric Blackman-windowed sinc leaves transients at their original time.
function lowBand(input: Float32Array, cutoff: number): Float64Array {
  const radius = 144;
  const kernel = Float64Array.from({ length: 2 * radius + 1 }, (_, i) => {
    const k = i - radius;
    const phase = Math.PI * k / radius;
    const taper = 0.42 + 0.5 * Math.cos(phase) + 0.08 * Math.cos(2 * phase);
    return taper * (k === 0 ? 2 * cutoff / rate : Math.sin(tau * cutoff * k / rate) / (Math.PI * k));
  });
  const sum = kernel.reduce((a, b) => a + b, 0);
  return Float64Array.from(input, (_, i) => {
    let value = 0;
    for (let j = Math.max(i - radius, 0); j <= Math.min(i + radius, input.length - 1); j++) {
      value += input[j] * kernel[j - i + radius];
    }
    return value / sum;
  });
}

// Measure the complex amplitude of each source mode in overlapping 110 ms
// windows. Each window covers four full cycles of the low D string.
function modeFrames(low: Float64Array, fundamental: number, modes: number) {
  const frames: { amplitude: number[]; phase: number[] }[] = [];
  for (let frame = 0; frame <= Math.ceil(low.length / (rate * 0.025)); frame++) {
    const center = frame * rate * 0.025;
    const half = rate * 0.055;
    const start = Math.max(0, Math.round(center - half));
    const end = Math.min(low.length, Math.round(center + half));
    const framePcm = low.slice(start, end);
    let weight = 0;
    for (let k = 0; k < framePcm.length; k++) {
      const taper = 0.5 - 0.5 * Math.cos(tau * k / (framePcm.length - 1));
      weight += taper;
      framePcm[k] *= taper;
    }
    const amplitude: number[] = [0];
    const phase: number[] = [0];
    for (let h = 1; h <= modes; h++) {
      const omega = tau * fundamental * h / rate;
      let real = 0, imag = 0;
      for (let k = 0; k < framePcm.length; k++) {
        real += framePcm[k] * Math.cos(omega * (k + start));
        imag -= framePcm[k] * Math.sin(omega * (k + start));
      }
      amplitude.push(2 * Math.hypot(real, imag) / weight);
      phase.push(Math.atan2(imag, real));
    }
    frames.push({ amplitude, phase });
  }
  return frames;
}

// Use the original spectral envelope at each *frequency*, redistributing
// energy across the denser harmonic grid of the lower note. Copying the
// original harmonic indices would shift the formants down with the pitch.
function modalString(low: Float64Array, donor: number, target: number, cutoff: number): Float64Array {
  const edge = cutoff + 180; // include the crossover band's upper skirt
  const frames = modeFrames(low, donor, Math.ceil(edge / donor));
  const body = new Float64Array(low.length);
  for (let h = 1; h * target <= edge; h++) {
    const fractional = h * target / donor;
    const k = Math.floor(fractional);
    const blend = fractional - k;
    const phase = frames[3].phase[Math.round(fractional)]; // half-energy point at 75 ms
    const envelope = frames.map(({ amplitude }) =>
      amplitude[Math.max(1, k)] * (1 - blend) + amplitude[k + 1] * blend);
    for (let i = 0; i < body.length; i++) {
      const position = i / (rate * 0.025);
      const j = Math.floor(position);
      const level = envelope[j] + (envelope[j + 1] - envelope[j]) * (position - j);
      body[i] += level * Math.cos(tau * h * target * i / rate + phase);
    }
  }
  return body;
}

// Match the moving energy of the source, including its short staccato decay.
// A 105 ms Hann envelope spans more than two cycles of the new fundamental.
export function synthesizeLowRoot(input: Float32Array): Float32Array {
  const { note, crossoverHz, donorNote } = recipe.modalRoot;
  const soundingHz = (midi: number) => 440 * 2 ** ((midi - 12 - 69) / 12);
  const low = lowBand(input, crossoverHz);
  const body = modalString(low, soundingHz(donorNote), soundingHz(note), crossoverHz);
  const half = Math.round(rate * 0.105 / 2);
  const taper = Float64Array.from({ length: 2 * half + 1 }, (_, i) =>
    0.5 - 0.5 * Math.cos(Math.PI * i / half));
  return input.map((sample, i) => {
    let sourcePower = 0, targetPower = 0;
    const until = Math.min(i + half, low.length - 1);
    for (let j = Math.max(i - half, 0); j <= until; j++) {
      const w = taper[j - i + half];
      sourcePower += w * low[j] ** 2;
      targetPower += w * body[j] ** 2;
    }
    const level = Math.sqrt(sourcePower / Math.max(1e-12, targetPower));
    // Keep the first 10 ms intact. Fade the two bass bands across 20 ms.
    const blend = raisedCosine((i / rate - 0.010) / 0.020);
    const release = raisedCosine((input.length - 1 - i) / (rate * 0.04));
    return sample + blend * (body[i] * level * release - low[i]);
  });
}

function rebuild(sourceRoot: string, destination: string) {
  verify(path.join(sourceRoot, 'LICENSE'), recipe.licenseSha256);
  verify(path.join(sourceRoot, 'readme.txt'), recipe.readmeSha256);
  const sfz = path.join(sourceRoot, recipe.mapping);
  verify(sfz, recipe.mappingSha256);
  const regions = readFileSync(sfz, 'utf8').replaceAll('\\', '/').split('<region>');
  mkdirSync(destination);
  for (const sample of recipe.samples) {
    if (!regions.some(region => region.includes(`sample=${sample.source}`)
      && region.includes(`pitch_keycenter=${sample.sourceKey}`))) {
      throw new Error(`Missing source mapping for ${sample.file}`);
    }
    const source = path.join(sourceRoot, sample.source);
    const output = path.join(destination, sample.file);
    verify(source, sample.sha256);
    execFileSync('ffmpeg', [
      '-v', 'error', '-nostdin', '-n', '-i', source, '-af', `volume=${sample.volumeDb}dB`,
      '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '128k',
      '-flags:a', '+bitexact', '-fflags', '+bitexact', output,
    ]);
    verify(output, sample.outputSha256);
    if (sample.note === recipe.modalRoot.donorNote) {
      const raw = execFileSync('ffmpeg', [
        '-v', 'error', '-nostdin', '-i', source, '-ac', '1', '-ar', String(rate), '-f', 'f32le', '-',
      ]);
      const modeled = synthesizeLowRoot(new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4));
      const lowFile = path.join(destination, recipe.modalRoot.file);
      execFileSync('ffmpeg', [
        '-v', 'error', '-nostdin', '-n', '-f', 'f32le', '-ar', String(rate), '-ac', '1', '-i', '-',
        '-af', `volume=${recipe.modalRoot.volumeDb}dB`, '-map_metadata', '-1',
        '-c:a', 'libmp3lame', '-b:a', '128k', '-flags:a', '+bitexact', '-fflags', '+bitexact', lowFile,
      ], { input: Buffer.from(modeled.buffer) });
      verify(lowFile, recipe.modalRoot.outputSha256);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , sourceRoot, destination] = process.argv;
  if (sourceRoot && destination) rebuild(sourceRoot, destination);
  else if (sourceRoot) throw new Error('Expected a source root and a new output directory');
  verifySlapBassDelivery();
}

/**
 * Run from app/ with a checkout of the pinned CC0 VCSL revision.
 * node --import tsx scripts/kalimba-sample.ts VCSL_ROOT NEW_OUTPUT.mp3
 * With no arguments, check the shipped and archived bytes offline.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import recipe from '../sample-pipeline/kalimba-source.json';
import { sha256File } from './sample-quality-baseline-core';

function verify(filename: string, digest: string): void {
  if (sha256File(filename) !== digest) throw new Error(`SHA-256 mismatch for ${filename}`);
}

export function verifyKalimbaDelivery(): void {
  verify(recipe.control, recipe.controlSha256);
  verify(recipe.delivery, recipe.deliverySha256);
}

function raisedCosine(x: number): number {
  return x <= 0 ? 0 : x >= 1 ? 1 : 0.5 - 0.5 * Math.cos(x * Math.PI);
}

export function kalimbaOffset(seconds: number): number {
  let previous = recipe.sustainCents;
  for (const { startMs, durationMs, targetCents } of recipe.ramps) {
    const position = (seconds - startMs / 1000) / (durationMs / 1000);
    if (position < 1) return previous + (targetCents - previous) * raisedCosine(position);
    previous = targetCents;
  }
  return previous;
}

// Integrate the playback rate continuously. Both channels use the same
// source position and 96-tap Blackman-windowed sinc. Limit bandwidth to
// 94% of output Nyquist at each rate, including when the note speeds up.
function resample(stereo: Float32Array): Float32Array {
  const outputRate = 44_100;
  const frames = recipe.frames;
  const result = new Float32Array(frames * 2);
  const gain = 10 ** (recipe.gainDb / 20);
  const fadeFrames = recipe.fadeOutMs / 1000 * outputRate;
  const half = 48;
  let position = 0;
  for (let i = 0; i < frames; i++) {
    const speed = 48_000 / outputRate * 2 ** (kalimbaOffset(i / outputRate) / 1200);
    const cutoff = 0.94 / speed;
    const center = Math.floor(position);
    let weight = 0, left = 0, right = 0;
    for (let k = Math.max(0, center - half + 1); k <= center + half; k++) {
      const a = Math.PI * (k - position);
      const window = 0.42 + 0.5 * Math.cos(a / half) + 0.08 * Math.cos(2 * a / half);
      const w = window * (a === 0 ? cutoff : Math.sin(a * cutoff) / a);
      weight += w;
      left += stereo[2 * k] * w;
      right += stereo[2 * k + 1] * w;
    }
    const scale = gain * raisedCosine((frames - 1 - i) / fadeFrames) / weight;
    result[2 * i] = scale * left;
    result[2 * i + 1] = scale * right;
    position += speed;
  }
  return result;
}

function rebuild(root: string, output: string): void {
  verify(path.join(root, 'LICENSE'), recipe.licenseSha256);
  const wav = path.join(root, recipe.source);
  verify(wav, recipe.sha256);
  const raw = execFileSync('ffmpeg', [
    '-v', 'error', '-nostdin', '-i', wav, '-f', 'f32le', '-',
  ], { maxBuffer: 5_000_000 });
  const rendered = resample(new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4));
  execFileSync('ffmpeg', [
    '-v', 'error', '-nostdin', '-n', '-f', 'f32le', '-ar', '44100', '-ac', '2', '-i', '-',
    '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '128k',
    '-flags:a', '+bitexact', '-fflags', '+bitexact', output,
  ], { input: Buffer.from(rendered.buffer) });
  verify(output, recipe.deliverySha256);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , root, output] = process.argv;
  if (root && output) rebuild(root, output);
  else if (root) throw new Error('Expected a VCSL root and new output filename');
  verifyKalimbaDelivery();
}

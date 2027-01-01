/**
 * Rebuild two quiet marimba strikes from the pinned VCSL masters.
 * node --import tsx scripts/sample-marimba-strikes.ts [VCSL_ROOT NEW_DIRECTORY]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import recipe from '../sample-pipeline/marimba-strikes.json';
import { fft } from './sample-analysis-fft';
import { sha256File } from './sample-quality-baseline-core';

function verify(file: string, expected: string) {
  if (sha256File(file) !== expected) throw new Error(`SHA-256 mismatch for ${file}`);
}

export function verifyMarimbaStrikes() {
  for (const row of recipe.samples) {
    verify(path.join('sample-pipeline/remediation-receipts/controls/marimba', row.file), row.controlSha256);
    verify(path.join('public/instruments/marimba', row.file), row.outputSha256);
  }
}

/** Fraction of total mono energy below 500 Hz for the upper marimba bars.
 * This cutoff is well below the 1397 Hz and 2093 Hz fundamentals here.
 * Integrate the entire file, including tails masked by a strong attack. */
export function lowBandFraction(mono: Float32Array, rate: number) {
  const size = 2 ** Math.ceil(Math.log2(mono.length));
  const real = new Float64Array(size);
  const imag = new Float64Array(size);
  real.set(mono);
  fft(real, imag);
  let low = 0;
  let total = 0;
  for (let i = 0; i <= size / 2; i++) {
    const power = (real[i] ** 2 + imag[i] ** 2) * (i === 0 || i === size / 2 ? 1 : 2);
    if (i * rate < 500 * size) low += power;
    total += power;
  }
  if (!(total > 0) || !Number.isFinite(total)) throw new Error('Unmeasurable marimba strike');
  return low / total;
}

function rebuild(root: string, destination: string) {
  verify(path.join(root, 'LICENSE'), recipe.licenseSha256);
  mkdirSync(destination);
  for (const row of recipe.samples) {
    const source = path.join(root, row.source);
    const output = path.join(destination, row.file);
    verify(source, row.sourceSha256);
    // The 25 Hz peak is stronger than the bar itself. Cascade two 2-pole
    // filters and match the original attack level over the first 100 ms.
    const filters = [
      'highpass=f=420', 'highpass=f=420', `atrim=duration=${row.seconds}`,
      `afade=t=out:st=${(row.seconds - 0.08).toFixed(3)}:d=0.08`,
    ];
    // At C7 the two microphones are partially out of phase above the rumble.
    if (row.note === 96) filters.push('pan=stereo|c0=0.87*c0+0.13*c1|c1=0.87*c1+0.13*c0');
    filters.push(`volume=${row.gainDb.toFixed(1)}dB`);
    execFileSync('ffmpeg', [
      '-v', 'error', '-nostdin', '-n', '-i', source, '-af', filters.join(','),
      '-map_metadata', '-1', '-c:a', 'libmp3lame', '-b:a', '144k',
      '-flags:a', '+bitexact', '-fflags', '+bitexact', output,
    ]);
    verify(output, row.outputSha256);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , source, destination] = process.argv;
  if (source && destination) rebuild(source, destination);
  else if (source) throw new Error('Expected a VCSL root and a new output directory');
  verifyMarimbaStrikes();
}

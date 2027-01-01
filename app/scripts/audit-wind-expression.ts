/** File-level evidence for single-note wind recordings, independent of the
 * played-note sweep. Retain raw pitch estimates as well as delivered tuning. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { InstrumentManifest } from '../src/audio/sampled-instrument';
import { conditionSample } from '../src/audio/sample-conditioning';
import { nearestSampleNote } from '../src/audio/sample-selection';
import { requireOfflineAudio } from '../src/test/session-render';
import { sha256File } from './sample-quality-baseline-core';
import { mixToMono } from './sample-quality-core';
import { analyzeWindExpression } from './wind-expression';

export function windCoverage({ playableRange, samples }: InstrumentManifest) {
  const roots = [...new Set(samples.map(s => s.note))].sort((a, b) => a - b);
  if (!playableRange || !roots.length || ![playableRange.min, playableRange.max, ...roots].every(
    n => Number.isInteger(n) && n >= 0 && n <= 127,
  ) || playableRange.min > playableRange.max) throw Error('Expected a populated MIDI range');
  const notes = [];
  for (let midi = playableRange.min; midi <= playableRange.max; midi++) {
    const root = nearestSampleNote(roots, midi)!;
    notes.push({ midi, root, semitones: midi - root });
  }
  const distances = notes.map(note => Math.abs(note.semitones));
  return {
    roots, notes,
    maxDistance: Math.max(...distances),
    meanDistance: distances.reduce((sum, d) => sum + d) / distances.length,
    withinOneSemitone: distances.filter(d => d <= 1).length,
  };
}

export async function auditWindRecordings(directory: string, sampleRate: number) {
  const file = path.join(directory, 'manifest.json');
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as InstrumentManifest;
  const coverage = windCoverage(manifest);
  const { OfflineAudioContext } = await requireOfflineAudio();
  const decoder = new OfflineAudioContext(1, 1, sampleRate);
  const recordings = [];
  for (const mapping of manifest.samples) {
    if (!mapping.file || path.basename(mapping.file) !== mapping.file || manifest.sprite) {
      throw Error('Expected individual recording files');
    }
    const filename = path.join(directory, mapping.file);
    const bytes = readFileSync(filename);
    const decoded = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
    conditionSample(decoded, mapping.conditioning);
    const features = analyzeWindExpression(mixToMono(decoded), decoded.sampleRate, mapping.note);
    recordings.push({
      file: mapping.file, note: mapping.note, velocityMin: mapping.velocityMin ?? 0,
      velocityMax: mapping.velocityMax ?? 127, variant: mapping.roundRobinIndex ?? 0,
      bytes: bytes.length, sha256: sha256File(filename), ...features,
      tunedMedianCents: features.pitchMedianCents === null
        ? null : features.pitchMedianCents + (mapping.tuneCents ?? 0),
    });
  }
  const summary = {
    files: new Set(recordings.map(s => s.file)).size,
    missingPitch: recordings.filter(s => s.tunedMedianCents === null).map(s => s.file),
    shortestSustainMs: Math.min(...recordings.map(s => s.sustainMs)),
    detectedVibrato: recordings.filter(s => s.vibratoRateHz !== null).map(s => s.file),
    maxMedianErrorCents: recordings.every(s => s.tunedMedianCents !== null)
      ? Math.max(...recordings.map(s => Math.abs(s.tunedMedianCents!))) : null,
    maxSpreadCents: recordings.every(s => s.pitchSpreadCents !== null)
      ? Math.max(...recordings.map(s => s.pitchSpreadCents!)) : null,
  };
  return {
    instrumentId: manifest.id, sampleRate, manifestSha256: sha256File(file),
    coverage, summary, recordings,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const directory = process.argv[2] ?? 'public/instruments/alto-sax';
  const reports = [];
  for (const rate of [44100, 48000]) reports.push(await auditWindRecordings(directory, rate));
  console.log(JSON.stringify(reports, null, 2));
}

#!/usr/bin/env npx tsx

/**
 * Velocity Timbre and Sustain Measurement
 *
 * `report-velocity-coverage.ts` reports how many velocity layers each sampled
 * instrument *declares*. This script reports what those layers actually
 * deliver acoustically, plus how long each instrument can hold a note before
 * its sample runs out.
 *
 * Two measurements per instrument:
 *
 * 1. `centroidSpreadPct` — the mean within-note spread of post-onset spectral
 *    centroid across velocity layers. Comparisons are paired at one sample root;
 *    a brighter high note can never be mistaken for velocity response at a low
 *    note. Single-layer notes contribute zero to a partially layered instrument.
 *
 * 2. `usableSeconds` — time until the sample sits below -60 dBFS relative to
 *    its own peak. A note held longer than this goes silent mid-note, because
 *    only mappings carrying a LoopSpec repeat (see sampled-instrument.ts).
 *
 * Run: npx tsx scripts/measure-velocity-timbre.ts [--output path.json]
 */

import fs from 'node:fs';
import path from 'node:path';
import { OfflineAudioContext } from 'node-web-audio-api';
import {
  hasCodecPriming,
  compensatedSampleStartOffset,
  measureDecodedLeadingSilenceSeconds,
} from '../src/audio/sample-onset';
import { rmsDb, spectralCentroidHz } from '../src/test/audio-measures';
import { isDrumInstrument } from '../src/shared/instrument-classification';

const INSTRUMENTS_DIR = 'public/instruments';
const SAMPLE_RATE = 48_000;
/** Fixed window after the production-equivalent decoded-buffer start offset. */
const CENTROID_WINDOW_SEC = 0.25;
const ONSET_SKIP_SEC = 0.02;
const SILENCE_FLOOR_DB = -60;
/** Below this the window is treated as silence rather than measured. */
const MEASURABLE_FLOOR_DB = -70;

interface ManifestSampleMapping {
  note: number;
  file?: string;
  offset?: number;
  duration?: number;
  startOffset?: number;
  endOffset?: number;
  velocityMin?: number;
  velocityMax?: number;
  articulation?: string;
}

interface MeasurementManifest {
  id: string;
  sprite?: string;
  startOffset?: number;
  samples: ManifestSampleMapping[];
}

export interface ManifestMeasurementTarget {
  file: string;
  note: number;
  layer: string;
  articulation: string;
  startSeconds: number;
  endSeconds?: number;
}

export interface InstrumentMeasurement {
  id: string;
  files: number;
  layers: string[];
  centroidByLayerHz: Record<string, number>;
  centroidSpreadByNotePct: Record<string, number>;
  centroidSpreadPct: number | null;
  usableSeconds: { min: number; median: number; max: number };
}

function decodeContext() {
  return new OfflineAudioContext(1, 128, SAMPLE_RATE) as unknown as {
    decodeAudioData(buffer: ArrayBuffer): Promise<AudioBuffer>;
  };
}

async function decode(file: string): Promise<AudioBuffer> {
  const raw = fs.readFileSync(file);
  const view = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);
  return decodeContext().decodeAudioData(view as ArrayBuffer);
}

function toMono(buffer: AudioBuffer): Float32Array {
  const out = new Float32Array(buffer.length);
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const data = new Float32Array(buffer.length);
    buffer.copyFromChannel(data, channel);
    for (let i = 0; i < buffer.length; i++) out[i] += data[i] / buffer.numberOfChannels;
  }
  return out;
}

/** Last moment a 20 ms window still exceeds the floor, relative to peak. */
function usableSeconds(samples: Float32Array, sampleRate: number): number {
  const window = Math.floor(sampleRate * 0.02);
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (peak === 0) return 0;
  const threshold = peak * 10 ** (SILENCE_FLOOR_DB / 20);
  let last = 0;
  for (let start = 0; start + window < samples.length; start += window) {
    let localPeak = 0;
    for (let i = start; i < start + window; i++) {
      localPeak = Math.max(localPeak, Math.abs(samples[i]));
    }
    if (localPeak > threshold) last = start + window;
  }
  return last / sampleRate;
}

function postOnsetCentroid(samples: Float32Array, sampleRate: number): number | null {
  const start = Math.floor(sampleRate * ONSET_SKIP_SEC);
  const end = Math.min(samples.length, start + Math.floor(sampleRate * CENTROID_WINDOW_SEC));
  if (end - start < 1024) return null;
  const window = samples.subarray(start, end);
  if (rmsDb(window) <= MEASURABLE_FLOOR_DB) return null;
  return spectralCentroidHz(window, sampleRate);
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export interface VelocityCentroidObservation {
  note: number;
  articulation: string;
  layer: string;
  centroidHz: number;
}

/**
 * Summarize a paired acoustic experiment. Each distinct note root has equal
 * weight; round-robin observations within one note/layer are averaged before
 * comparing that note's layers. Notes with only one layer contribute zero.
 */
export function summarizeVelocityCentroids(observations: VelocityCentroidObservation[]): {
  centroidByLayerHz: Record<string, number>;
  centroidSpreadByNotePct: Record<string, number>;
  centroidSpreadPct: number | null;
} {
  const globalLayers = new Map<string, number[]>();
  const byNoteAndArticulation = new Map<
    string,
    { note: number; articulation: string; layers: Map<string, number[]> }
  >();
  for (const observation of observations) {
    if (!globalLayers.has(observation.layer)) globalLayers.set(observation.layer, []);
    globalLayers.get(observation.layer)!.push(observation.centroidHz);
    const key = `${observation.note}\u0000${observation.articulation}`;
    if (!byNoteAndArticulation.has(key)) {
      byNoteAndArticulation.set(key, {
        note: observation.note,
        articulation: observation.articulation,
        layers: new Map(),
      });
    }
    const layers = byNoteAndArticulation.get(key)!.layers;
    if (!layers.has(observation.layer)) layers.set(observation.layer, []);
    layers.get(observation.layer)!.push(observation.centroidHz);
  }

  const centroidByLayerHz = Object.fromEntries(
    [...globalLayers].map(([layer, values]) => [layer, mean(values)]),
  );
  const centroidSpreadByNotePct: Record<string, number> = {};
  const articulationCountByNote = new Map<number, number>();
  for (const { note } of byNoteAndArticulation.values()) {
    articulationCountByNote.set(note, (articulationCountByNote.get(note) ?? 0) + 1);
  }
  let hasPairedLayer = false;
  const pairedGroups = [...byNoteAndArticulation.values()].sort((left, right) =>
    left.note - right.note || left.articulation.localeCompare(right.articulation)
  );
  for (const { note, articulation, layers } of pairedGroups) {
    const centroids = [...layers.values()].map(mean);
    if (centroids.length > 1) hasPairedLayer = true;
    const resultKey = articulationCountByNote.get(note) === 1
      ? String(note)
      : `${note}/${articulation}`;
    centroidSpreadByNotePct[resultKey] = centroids.length > 1
      ? (Math.max(...centroids) - Math.min(...centroids)) / Math.max(...centroids) * 100
      : 0;
  }
  const pairedSpreads = Object.values(centroidSpreadByNotePct);
  return {
    centroidByLayerHz,
    centroidSpreadByNotePct,
    centroidSpreadPct: hasPairedLayer && pairedSpreads.length > 0 ? mean(pairedSpreads) : null,
  };
}

/**
 * Turn the authoritative playback manifest into acoustic measurement targets.
 * Filename spelling and unreferenced files are deliberately irrelevant.
 */
export function manifestMeasurementTargets(
  manifest: MeasurementManifest,
): ManifestMeasurementTarget[] {
  return manifest.samples.map((mapping) => {
    const startSeconds = manifest.sprite
      ? mapping.offset ?? 0
      : mapping.startOffset ?? manifest.startOffset ?? 0;
    const endSeconds = manifest.sprite
      ? (mapping.duration === undefined ? undefined : startSeconds + mapping.duration)
      : mapping.endOffset;
    return {
      file: manifest.sprite ?? (() => {
        if (!mapping.file) throw new Error(`${manifest.id}: sample at note ${mapping.note} has no file`);
        return mapping.file;
      })(),
      note: mapping.note,
      layer: `${mapping.velocityMin ?? 0}-${mapping.velocityMax ?? 127}`,
      articulation: mapping.articulation ?? 'default',
      startSeconds,
      endSeconds,
    };
  });
}

function mappedSamples(
  buffer: AudioBuffer,
  target: ManifestMeasurementTarget,
  adaptCodecDelay: boolean,
): Float32Array {
  const full = toMono(buffer);
  const startSeconds = compensatedSampleStartOffset(
    target.startSeconds,
    adaptCodecDelay ? measureDecodedLeadingSilenceSeconds(buffer) : 0,
    adaptCodecDelay,
  ) ?? 0;
  const start = Math.max(0, Math.floor(startSeconds * buffer.sampleRate));
  const end = target.endSeconds === undefined
    ? full.length
    : Math.min(full.length, Math.ceil(target.endSeconds * buffer.sampleRate));
  return full.subarray(start, Math.max(start, end));
}

export async function measureInstrument(id: string): Promise<InstrumentMeasurement | null> {
  const dir = path.join(INSTRUMENTS_DIR, id);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'),
  ) as MeasurementManifest;
  const targets = manifestMeasurementTargets(manifest);
  if (!targets.length) return null;

  const usable: number[] = [];
  const centroidObservations: VelocityCentroidObservation[] = [];
  const decoded = new Map<string, AudioBuffer>();
  for (const target of targets) {
    let buffer = decoded.get(target.file);
    if (!buffer) {
      buffer = await decode(path.join(dir, target.file));
      decoded.set(target.file, buffer);
    }
    // Match SampledInstrument's individual-file onset treatment. Audio sprites
    // use authored segment offsets directly and are intentionally not adapted.
    const adaptCodecDelay = manifest.sprite === undefined && (
      isDrumInstrument(`sampled:${manifest.id}`)
      || hasCodecPriming(target.file)
    );
    const samples = mappedSamples(buffer, target, adaptCodecDelay);
    usable.push(usableSeconds(samples, buffer.sampleRate));
    const centroid = postOnsetCentroid(samples, buffer.sampleRate);
    if (centroid === null) continue;
    centroidObservations.push({
      note: target.note,
      articulation: target.articulation,
      layer: target.layer,
      centroidHz: centroid,
    });
  }

  usable.sort((a, b) => a - b);
  const centroidSummary = summarizeVelocityCentroids(centroidObservations);

  return {
    id,
    files: decoded.size,
    layers: [...new Set(centroidObservations.map(observation => observation.layer))].sort(),
    ...centroidSummary,
    usableSeconds: {
      min: usable[0],
      median: usable[Math.floor(usable.length / 2)],
      max: usable[usable.length - 1],
    },
  };
}

async function main(): Promise<void> {
  const ids = fs.readdirSync(INSTRUMENTS_DIR)
    .filter((entry) => fs.statSync(path.join(INSTRUMENTS_DIR, entry)).isDirectory())
    .sort();

  const measurements: InstrumentMeasurement[] = [];
  for (const id of ids) {
    const measurement = await measureInstrument(id);
    if (measurement) measurements.push(measurement);
  }

  const gainOnly = measurements.filter((m) => m.centroidSpreadPct === null);
  const result = {
    measuredAt: new Date().toISOString().slice(0, 10),
    sampleRate: SAMPLE_RATE,
    centroidWindowSec: CENTROID_WINDOW_SEC,
    silenceFloorDb: SILENCE_FLOOR_DB,
    summary: {
      instruments: measurements.length,
      gainOnlyInstruments: gainOnly.length,
      gainOnlyIds: gainOnly.map((m) => m.id),
    },
    instruments: measurements,
  };

  const outputIndex = process.argv.indexOf('--output');
  const outputPath = outputIndex === -1 ? null : process.argv[outputIndex + 1];
  if (outputIndex !== -1 && !outputPath) throw new Error('--output requires a path');
  if (outputPath) {
    fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
    fs.writeFileSync(path.resolve(outputPath), `${JSON.stringify(result, null, 2)}\n`);
    return;
  }

  const pad = (value: string, width: number) => value.padEnd(width);
  console.log(`${pad('instrument', 24)}${pad('layers', 14)}${pad('spread%', 11)}${pad('usable s (min/med/max)', 24)}`);
  for (const m of measurements) {
    console.log(
      pad(m.id, 24)
      + pad(m.layers.join('|'), 14)
      + pad(m.centroidSpreadPct === null ? 'gain-only' : m.centroidSpreadPct.toFixed(1), 11)
      + pad(`${m.usableSeconds.min.toFixed(2)}/${m.usableSeconds.median.toFixed(2)}/${m.usableSeconds.max.toFixed(2)}`, 24),
    );
  }
  console.log(`\n${gainOnly.length}/${measurements.length} instruments respond to velocity with gain only.`);
}

// Run only when invoked directly; validate-sustain-ceiling.ts imports the
// measurement core above without triggering a full-library sweep.
import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

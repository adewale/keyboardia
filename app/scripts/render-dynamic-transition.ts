/**
 * Render each MIDI velocity spanning a two-recording crossfade, including
 * the first unblended strike at either end. Shared by Node and browser runs.
 * Each output channel is one independent, simultaneous mono-folded strike.
 */
import { sampleCache } from '../src/audio/lru-sample-cache';
import { resolveNoteDynamics } from '../src/audio/note-dynamics';
import { nearestSampleNote } from '../src/audio/sample-selection';
import { SampledInstrument, type InstrumentManifest } from '../src/audio/sampled-instrument';
import { peakDbfs, rmsDb, spectralCentroidHz } from '../src/test/audio-measures';

const HELD_SECONDS = .65;
const ATTACK_SECONDS = .125;

interface Strike {
  velocity: number;
  rmsDb: number;
  attackDb: number;
  bodyDb: number;
  unityDb: number;
  unityPeakDbfs: number;
  centroidHz: number;
}

interface Row {
  midi: number;
  root: number;
  correlation: number;
  levelRatio: number;
  points: Strike[];
}

function measure(pcm: Float32Array, velocity: number, rate: number): Strike {
  const attack = Math.round(rate * ATTACK_SECONDS);
  const gainDb = 20 * Math.log10(resolveNoteDynamics(velocity / 127).noteGain);
  const level = rmsDb(pcm);
  const result = {
    velocity,
    rmsDb: level,
    attackDb: rmsDb(pcm, { end: attack }),
    bodyDb: rmsDb(pcm, { start: attack }),
    unityDb: level - gainDb,
    unityPeakDbfs: peakDbfs(pcm) - gainDb,
    // An 80 ms sustained segment, outside the initial attack.
    centroidHz: spectralCentroidHz(pcm.subarray(rate * .15, rate * .23), rate),
  };
  if (!Object.values(result).every(Number.isFinite) || result.centroidHz <= 0) {
    throw new Error('Missing or invalid signal at velocity ' + velocity);
  }
  return result;
}

/** Zero-lag normalized inner product. Use aligned, production-trimmed PCM. */
function correlation(soft: Float32Array, loud: Float32Array): number {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < soft.length; i++) {
    dot += soft[i] * loud[i];
    aa += soft[i] ** 2;
    bb += loud[i] ** 2;
  }
  return dot / Math.sqrt(aa * bb);
}

/** Compare unblended endpoint measurements by root, independent of the current curve. */
function describeVelocityBlend(rows: readonly Row[]) {
  const median = (values: number[]) => {
    values.sort((a, b) => a - b);
    return Number(((values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2).toFixed(3));
  };
  return Object.fromEntries([...new Set(rows.map(r => r.root))].map(root => {
    const group = rows.filter(r => r.root === root);
    return [root, {
      correlation: median(group.map(r => r.correlation)),
      levelRatio: median(group.map(r => r.levelRatio)),
    }];
  }));
}

export function summarizeDynamicTransitions(rows: readonly Row[]) {
  if (!rows.length) throw new Error('No velocity measurements');
  const noteSteps = rows.slice(1).flatMap(({ points }, i) =>
    points.flatMap(p => {
      const neighbor = rows[i].points.find(n => n.velocity === p.velocity);
      return neighbor ? [Math.abs(p.rmsDb - neighbor.rmsDb)] : [];
    }));
  const steps = rows.flatMap(({ midi, points }) => points.slice(1).map((next, i) => ({
    midi,
    rms: next.rmsDb - points[i].rmsDb,
    attack: next.attackDb - points[i].attackDb,
    body: next.bodyDb - points[i].bodyDb,
    unity: next.unityDb - points[i].unityDb,
    centroid: 100 * Math.abs(next.centroidHz / points[i].centroidHz - 1),
  })));
  const inversions = steps.filter(s => s.rms < 0);
  return {
    notes: rows.length,
    renders: rows.length + steps.length,
    invertedNotes: new Set(inversions.map(s => s.midi)).size,
    inversions: inversions.length,
    minStepDb: Math.min(...steps.map(s => s.rms)),
    maxStepDb: Math.max(...steps.map(s => s.rms)),
    maxAdjacentNoteStepDb: noteSteps.length ? Math.max(...noteSteps) : null,
    maxDipDb: Math.max(...rows.map(({ points }) =>
      Math.min(points[0].rmsDb, points.at(-1)!.rmsDb) - Math.min(...points.map(p => p.rmsDb)))),
    minAttackStepDb: Math.min(...steps.map(s => s.attack)),
    minBodyStepDb: Math.min(...steps.map(s => s.body)),
    minUnityStepDb: Math.min(...steps.map(s => s.unity)),
    maxCentroidStepPct: Math.max(...steps.map(s => s.centroid)),
    maxUnityPeakDbfs: Math.max(...rows.flatMap(r => r.points.map(p => p.unityPeakDbfs))),
  };
}

/** Run serially in an isolated measurement context. Cache keys omit decode rate. */
export async function renderDynamicTransitions(
  manifest: InstrumentManifest,
  sampleRate: number,
  AudioOffline = OfflineAudioContext,
  baseUrl = '/instruments',
) {
  const { id, playableRange, samples, velocityCrossfade: width } = manifest;
  if (!playableRange || !Number.isInteger(playableRange.min) || !Number.isInteger(playableRange.max)
      || playableRange.min < 0 || playableRange.max > 127 || playableRange.min > playableRange.max
      || !width || !Number.isFinite(width) || width < 1 || width > 32) {
    throw new Error('Expected a playable range and a positive velocity crossfade');
  }
  const roots = [...new Set(samples.map(s => s.note))];
  const instrument = new SampledInstrument(id, baseUrl);
  sampleCache.clear();
  const rows: Row[] = [];
  try {
    for (let midi = playableRange.min; midi <= playableRange.max; midi++) {
      const root = nearestSampleNote(roots, midi);
      const layers = samples.filter(s => s.note === root).sort((a, b) => (a.velocityMin ?? 0) - (b.velocityMin ?? 0));
      const split = layers[0]?.velocityMax;
      if (root === undefined || layers.length !== 2 || split === undefined || layers[1].velocityMin !== split + 1
          || layers.some(s => s.roundRobinGroup || (s.articulation ?? 'default') !== 'default')) {
        throw new Error('Expected exactly two adjacent velocity layers at MIDI ' + midi);
      }
      const first = Math.floor(split + .5 - width / 2);
      const last = Math.ceil(split + .5 + width / 2);
      if (first < 1 || last > 127) throw new Error('Cannot render both endpoints at MIDI ' + midi);
      const channels: Float32Array[] = [];
      // Stay under the Web Audio channel limit even at a width of 32.
      for (let start = first; start <= last; start += 20) {
        const count = Math.min(20, last + 1 - start);
        const context = new AudioOffline(count, Math.round(sampleRate * HELD_SECONDS), sampleRate);
        instrument.initialize(context as unknown as AudioContext, context.destination);
        if (!instrument.isReady() && (!await instrument.ensureLoaded() || await instrument.waitForBackgroundLoad() !== 'complete')) {
          throw new Error('Incomplete sample set for ' + id);
        }
        const merger = context.createChannelMerger(count);
        merger.connect(context.destination);
        for (let i = 0; i < count; i++) {
          const dest = context.createGain();
          dest.connect(merger, 0, i);
          const { noteGain, midiVelocity } = resolveNoteDynamics((start + i) / 127);
          const voice = instrument.playNote(midi + '-' + midiVelocity, midi, 0, HELD_SECONDS, noteGain, midiVelocity, dest);
          if (!voice || voice.buffer?.sampleRate !== sampleRate) throw new Error('Invalid source for MIDI ' + midi);
        }
        const rendered = await context.startRendering();
        for (let i = 0; i < count; i++) channels.push(rendered.getChannelData(i));
      }
      const points = channels.map((pcm, i) => measure(pcm, first + i, sampleRate));
      rows.push({
        midi, root, points,
        correlation: correlation(channels[0], channels.at(-1)!),
        levelRatio: 10 ** ((points.at(-1)!.unityDb - points[0].unityDb) / 20),
      });
    }
  } finally {
    instrument.dispose();
    sampleCache.clear();
  }
  return { instrumentId: id, sampleRate, rows, summary: summarizeDynamicTransitions(rows), velocityBlend: describeVelocityBlend(rows) };
}

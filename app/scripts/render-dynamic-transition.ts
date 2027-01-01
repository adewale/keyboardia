/**
 * Render production sampler strikes on both sides of every layer boundary,
 * including each unblended endpoint. Each stereo channel pair is one strike.
 * The historical sax metrics are measured on the mono fold. Stereo RMS and
 * channel peaks catch cancellations and overloads that a fold could hide.
 */
import { ChokeGroupRegistry } from '../src/audio/choke-groups';
import { SCHEDULER_BASE_MIDI_NOTE } from '../src/audio/constants';
import { sampleCache } from '../src/audio/lru-sample-cache';
import { resolveNoteDynamics } from '../src/audio/note-dynamics';
import { nearestSampleNote } from '../src/audio/sample-selection';
import { ManagedSampleVoice } from '../src/audio/sample-voice';
import {
  SampledInstrument, stableSelectionIndex, velocityVariantKey, type InstrumentManifest,
} from '../src/audio/sampled-instrument';
import { VELOCITY_FILTER_BYPASS_VELOCITY } from '../src/audio/velocity-sample-filter';
import { spectralCentroidHz } from '../src/test/audio-measures';

const HELD_SECONDS = .65;
const ATTACK_SECONDS = .125;
const CHANNEL_PAIRS = 16;

interface Strike {
  velocity: number;
  rmsDb: number;
  stereoRmsDb: number;
  peakDbfs: number;
  attackDb: number;
  bodyDb: number | null;
  unityDb: number;
  unityPeakDbfs: number;
  centroidHz: number;
  /** Energy-weighted means of t and t², in mono, stereo, attack and body
   * order. These predict the exact power of a linear gain ramp without
   * retaining the complete PCM of every note. */
  moments?: (number | null)[];
}

interface Sweep {
  midi: number;
  root: number;
  split: number | null;
  /** A single-layer key measured at its neighbor's split, not a blend. */
  neighborReference?: true;
  variant: number;
  lowerVariant: number;
  upperVariant: number;
  first: number;
  ids: string[];
}

interface Row extends Omit<Sweep, 'first' | 'ids'> {
  /** Dense sweeps of a single pair need distinct tests for the crossfade
   * itself and for the changing low-pass filter outside the crossfade. */
  fade?: { first: number; last: number; excessRadians: number; minOutsideCorrelation: number };
  correlation: number;
  minAdjacentCorrelation: number;
  angularExcessRadians: number;
  minAdjacentCorrelationVelocity: number;
  levelRatio: number;
  points: Strike[];
}

function measure(l: Float32Array, r: Float32Array, velocity: number, rate: number, percussion: boolean) {
  const attack = Math.round(rate * ATTACK_SECONDS);
  const gainDb = 20 * Math.log10(resolveNoteDynamics(velocity / 127).noteGain);
  const pcm = new Float32Array(l.length);
  let total = 0, initial = 0, body = 0, stereo = 0, peak = 0;
  let attackT = 0, attackT2 = 0, bodyT = 0, bodyT2 = 0, stereoT = 0, stereoT2 = 0;
  for (let i = 0; i < l.length; i++) {
    pcm[i] = (l[i] + r[i]) / 2;
    const power = pcm[i] ** 2;
    const pairPower = (l[i] ** 2 + r[i] ** 2) / 2;
    const t = Math.min(1, Math.max(0, (i - rate * .075) / (rate * .1)));
    total += power;
    if (i < attack) {
      initial += power;
      attackT += t * power;
      attackT2 += t * t * power;
    } else {
      body += power;
      bodyT += t * power;
      bodyT2 += t * t * power;
    }
    stereo += pairPower;
    stereoT += t * pairPower;
    stereoT2 += t * t * pairPower;
    peak = Math.max(peak, Math.abs(l[i]), Math.abs(r[i]));
  }
  const level = 10 * Math.log10(total / l.length);
  // A short hi-hat can end before the sustained-note spectrum window.
  const start = percussion ? 0 : .15;
  const point: Strike = {
    velocity,
    rmsDb: level,
    stereoRmsDb: 10 * Math.log10(stereo / l.length),
    attackDb: 10 * Math.log10(initial / attack),
    bodyDb: body === 0 ? null : 10 * Math.log10(body / (l.length - attack)),
    unityDb: level - gainDb,
    peakDbfs: 20 * Math.log10(peak),
    unityPeakDbfs: 20 * Math.log10(peak) - gainDb,
    centroidHz: spectralCentroidHz(pcm.subarray(rate * start, rate * (start + .08)), rate),
  };
  if (!Object.values(point).every(v => v === null || Number.isFinite(v)) || point.centroidHz <= 0) {
    throw new Error('Missing or invalid signal at velocity ' + velocity);
  }
  point.moments = [
    (attackT + bodyT) / total, (attackT2 + bodyT2) / total,
    stereoT / stereo, stereoT2 / stereo, attackT / initial, attackT2 / initial,
    body ? bodyT / body : null, body ? bodyT2 / body : null,
  ];
  return { pcm, point };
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

function angle(cosine: number) {
  return Math.acos(Math.max(-1, Math.min(1, cosine)));
}

/**
 * A monotone fade between two fixed takes follows the shortest arc between
 * their normalized PCM vectors. A delayed layer can take the mixed waveform
 * off that arc even when every level rises. Keep only two buffers per sweep,
 * including when consecutive strikes span different offline contexts.
 */
export class VelocityArc {
  private first?: Float32Array;
  private last?: Float32Array;
  private radians = 0;
  private minimum = Infinity;
  private velocity = 0;

  add(velocity: number, pcm: Float32Array) {
    this.first ??= pcm;
    if (this.last) {
      const adjacent = correlation(this.last, pcm);
      this.radians += angle(adjacent);
      if (adjacent < this.minimum) {
        this.minimum = adjacent;
        this.velocity = velocity;
      }
    }
    this.last = pcm;
  }

  metrics() {
    if (!this.first || !this.last || !Number.isFinite(this.minimum)) throw Error('Incomplete velocity arc');
    const endpoints = correlation(this.first, this.last);
    return {
      correlation: endpoints,
      minAdjacentCorrelation: this.minimum,
      minAdjacentCorrelationVelocity: this.velocity,
      angularExcessRadians: Math.max(0, this.radians - angle(endpoints)),
    };
  }
}

interface Layer {
  min: number;
  max: number;
  key: string;
  variants: number;
}

/**
 * The production selector hashes the voice ID and a layer-specific suffix.
 * Generate distinct IDs mapping to the same pair for the entire sweep. For
 * powers of two, FNV's low bits are permuted by each suffix, so only the
 * larger variant count is reachable. Otherwise require the full product.
 */
function variantPairs(midi: number, lower: Layer, upper: Layer, length: number, prefix = 'sweep-') {
  const a = lower.variants, b = upper.variants;
  const required = lower === upper || ((a & (a - 1)) === 0 && (b & (b - 1)) === 0)
    ? Math.max(a, b) : a * b;
  const pairs = new Map<number, { lowerVariant: number; upperVariant: number; ids: string[] }>();
  let full = 0;
  for (let seed = 0; seed < 100_000 && full < required; seed++) {
    const id = prefix + midi + '-' + lower.max + '-' + seed;
    const lowerVariant = stableSelectionIndex(id + ':' + lower.key, a);
    const upperVariant = stableSelectionIndex(id + ':' + upper.key, b);
    const key = lowerVariant * b + upperVariant;
    const pair = pairs.get(key) ?? { lowerVariant, upperVariant, ids: [] };
    if (pair.ids.length >= length) continue;
    pair.ids.push(id);
    pairs.set(key, pair);
    if (pair.ids.length === length) full++;
  }
  if (full !== required || pairs.size !== required) throw Error('Incomplete round-robin sweep at MIDI ' + midi);
  return [...pairs.values()].sort((x, y) => x.lowerVariant - y.lowerVariant || x.upperVariant - y.upperVariant);
}

export function planDynamicTransitions(manifest: InstrumentManifest, onlyMidi?: number, fullVelocity = false): Sweep[] {
  const { playableRange, samples, velocityCrossfade: width = 0 } = manifest;
  if (!playableRange || !Number.isInteger(playableRange.min) || !Number.isInteger(playableRange.max)
      || playableRange.min < 0 || playableRange.max > 127 || playableRange.min > playableRange.max
      || !Number.isFinite(width) || width < 0 || width > 32) {
    throw new Error('Expected a playable range and a valid velocity crossfade');
  }
  if (onlyMidi !== undefined && (!Number.isInteger(onlyMidi) || onlyMidi < playableRange.min || onlyMidi > playableRange.max)) {
    throw new Error('MIDI ' + onlyMidi + ' outside playable range for ' + manifest.id);
  }
  const roots = [...new Set(samples.map(s => s.note))];
  const plan: Sweep[] = [];
  const singleLayers = new Map<number, { root: number; layer: Layer }>();
  for (let midi = onlyMidi ?? playableRange.min; midi <= (onlyMidi ?? playableRange.max); midi++) {
    const root = nearestSampleNote(roots, midi);
    if (root === undefined) throw Error('Missing root at MIDI ' + midi);
    const layers = new Map<number, Layer>();
    const group = samples.filter(s => s.note === root);
    if (new Set(group.map(s => s.articulation ?? 'default')).size !== 1) throw Error('Expected one articulation per root');
    for (const s of group) {
      const min = s.velocityMin ?? 0, max = s.velocityMax ?? 127;
      const key = velocityVariantKey(root, min, max, s.articulation ?? 'default', s.roundRobinGroup);
      const layer = layers.get(min) ?? { min, max, key, variants: 0 };
      if (key !== layer.key || (layer.variants && !s.roundRobinGroup)) throw Error('Ambiguous velocity layer at MIDI ' + midi);
      layer.variants++;
      layers.set(min, layer);
    }
    const zones = [...layers.values()].sort((a, b) => a.min - b.min);
    if (zones[0].min > 1 || zones.at(-1)!.max !== 127) throw Error('Incomplete velocity map at MIDI ' + midi);
    if (fullVelocity && zones.length !== 1) {
      if (zones.length !== 2 || manifest.velocityBlend !== 'paired' || !width ||
          zones.some(z => z.variants !== 1) || zones[1].min !== zones[0].max + 1 ||
          zones[0].max <= width / 2 || zones[1].min + width / 2 > 127) {
        throw Error('Full velocity requires a single layer or two paired single takes at MIDI ' + midi);
      }
      const [pair] = variantPairs(midi, zones[0], zones[1], 127);
      plan.push({ midi, root, split: null, first: 1, variant: 0, ...pair });
      continue;
    }
    if (zones.length === 1) singleLayers.set(midi, { root, layer: zones[0] });
    for (let i = 0; i < Math.max(1, zones.length - 1); i++) {
      const lower = zones[i], upper = zones[i + 1] ?? lower;
      const split = upper === lower ? null : lower.max;
      // Single-layer notes have no crossfade. Exercise the sequencer's
      // filter bypass step separately and mark it explicitly in the report.
      const first = split === null
        ? (fullVelocity ? 1 : VELOCITY_FILTER_BYPASS_VELOCITY - 1) : Math.floor(split + .5 - width / 2);
      const last = split === null
        ? (fullVelocity ? 127 : VELOCITY_FILTER_BYPASS_VELOCITY) : Math.ceil(split + .5 + width / 2);
      if (first < 1 || last > 127 || (split !== null && (upper.min !== split + 1 ||
          (i > 0 && first < lower.min - .5 + width / 2) ||
          (i + 2 < zones.length && last > upper.max + .5 - width / 2)))) {
        throw Error('No isolated velocity endpoints at MIDI ' + midi);
      }
      variantPairs(midi, lower, upper, last - first + 1).forEach((pair, variant) => {
        plan.push({ midi, root, split, first, variant, ...pair });
      });
    }
  }
  // A bypass-only sweep cannot show how loud the first single-layer note
  // is against the last layered note at soft velocities. Render a matched
  // reference on either side without replacing the independent bypass test.
  const references: Sweep[] = [];
  const seen = new Set<string>();
  for (const sweep of plan) {
    if (sweep.split === null || sweep.variant !== 0) continue;
    for (const midi of [sweep.midi - 1, sweep.midi + 1]) {
      const single = singleLayers.get(midi);
      const key = midi + '/' + sweep.split;
      if (!single || seen.has(key)) continue;
      seen.add(key);
      const { root, layer } = single;
      const prefix = 'reference-' + sweep.split + '-';
      variantPairs(midi, layer, layer, sweep.ids.length, prefix).forEach((pair, variant) => {
        references.push({ midi, root, split: sweep.split, first: sweep.first, neighborReference: true, variant, ...pair });
      });
    }
  }
  return plan.concat(references).sort((a, b) => a.midi - b.midi);
}

/** Keep each split and take pairing separate on multilevel banks. */
function describeVelocityBlend(rows: readonly Row[]) {
  const median = (values: number[]) => {
    values.sort((a, b) => a - b);
    return Number(((values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2).toFixed(3));
  };
  const blends = rows.filter(r => r.split !== null && !r.neighborReference);
  const simple = new Set(blends.map(r => r.split)).size === 1 && blends.every(r => r.variant === 0);
  const groups = new Map<string, Row[]>();
  for (const r of blends) {
    const key = simple ? String(r.root) : [r.root, r.split, r.lowerVariant, r.upperVariant].join('/');
    const group = groups.get(key) ?? [];
    group.push(r);
    groups.set(key, group);
  }
  return Object.fromEntries([...groups].map(([key, group]) => [key, {
    correlation: median(group.map(r => r.correlation)),
    levelRatio: median(group.map(r => r.levelRatio)),
  }]));
}

/** Match pitches by split, take and velocity, independently of report totals. */
export function adjacentNoteSteps(rows: readonly Row[]) {
  if (!rows.length) throw new Error('No velocity measurements');
  const neighbors = new Map<string, Row>();
  const signatures = new Map<string, number>();
  const noteSteps = [];
  for (const row of rows) {
    // A shared endpoint can legitimately repeat at the same pitch. The
    // same exact PCM statistics at a different pitch indicate a stale
    // batch or a pitch-routing failure. Never score such a sweep.
    for (const p of row.points) {
      const signature = [p.rmsDb, p.stereoRmsDb, p.peakDbfs, p.centroidHz].join('/');
      const prior = signatures.get(signature);
      if (prior !== undefined && prior !== row.midi) {
        throw new Error('Repeated PCM across MIDI ' + prior + ' and ' + row.midi);
      }
      signatures.set(signature, row.midi);
    }
    // A root can have fewer takes than its neighbors (steel drums MIDI 82).
    // An ordinal position need not refer to the same lower/upper pair.
    const key = [row.split, row.lowerVariant, row.upperVariant].join('/');
    const previous = neighbors.get(key);
    if (previous && previous.midi === row.midi - 1 && !(previous.neighborReference && row.neighborReference)) {
      for (const p of row.points) {
        const neighbor = previous.points.find(n => n.velocity === p.velocity);
        if (!neighbor) continue;
        noteSteps.push({
          fromMidi: previous.midi, toMidi: row.midi, fromRoot: previous.root, toRoot: row.root,
          velocity: p.velocity, split: row.split, lowerVariant: row.lowerVariant, upperVariant: row.upperVariant,
          monoDb: Math.abs(p.rmsDb - neighbor.rmsDb),
          stereoDb: Math.abs(p.stereoRmsDb - neighbor.stereoRmsDb),
          attackDb: Math.abs(p.attackDb - neighbor.attackDb),
          bodyDb: p.bodyDb === null || neighbor.bodyDb === null ? null : Math.abs(p.bodyDb - neighbor.bodyDb),
        });
      }
    }
    neighbors.set(key, row);
  }
  return noteSteps;
}

export function summarizeDynamicTransitions(rows: readonly Row[]) {
  const noteSteps = adjacentNoteSteps(rows);
  const steps = rows.flatMap(({ midi, points }) => points.slice(1).map((next, i) => {
    const prev = points[i];
    return {
      midi,
      rms: next.rmsDb - prev.rmsDb,
      stereo: next.stereoRmsDb - prev.stereoRmsDb,
      attack: next.attackDb - prev.attackDb,
      body: next.bodyDb === null || prev.bodyDb === null ? null : next.bodyDb - prev.bodyDb,
      unity: next.unityDb - prev.unityDb,
      centroid: 100 * Math.abs(next.centroidHz / prev.centroidHz - 1),
    };
  }));
  const bodies = steps.flatMap(s => s.body === null ? [] : [s.body]);
  const peaks = rows.flatMap(r => r.points.map(p => p.peakDbfs));
  const inversions = steps.filter(s => s.rms < 0);
  const worstMono = noteSteps.length ? noteSteps.reduce((a, b) => a.monoDb >= b.monoDb ? a : b) : null;
  const worstStereo = noteSteps.length ? noteSteps.reduce((a, b) => a.stereoDb >= b.stereoDb ? a : b) : null;
  return {
    notes: new Set(rows.map(r => r.midi)).size,
    sweeps: rows.length,
    bypassSweeps: rows.filter(row => row.split === null).length,
    referenceSweeps: rows.filter(row => row.neighborReference).length,
    renders: rows.length + steps.length,
    invertedNotes: new Set(inversions.map(s => s.midi)).size,
    inversions: inversions.length,
    stereoInversions: steps.filter(s => s.stereo < 0).length,
    minAdjacentCorrelation: Math.min(...rows.map(r => r.minAdjacentCorrelation)),
    maxAngularExcessRadians: Math.max(...rows.map(r => r.angularExcessRadians)),
    minStepDb: Math.min(...steps.map(s => s.rms)),
    minStereoStepDb: Math.min(...steps.map(s => s.stereo)),
    maxStepDb: Math.max(...steps.map(s => s.rms)),
    maxStereoStepDb: Math.max(...steps.map(s => s.stereo)),
    adjacentKeyPairs: new Set(noteSteps.map(s => s.toMidi)).size,
    adjacentNoteComparisons: noteSteps.length,
    adjacentNoteStepsAtLeast3Db: noteSteps.filter(s => s.monoDb >= 3).length,
    adjacentStereoStepsAtLeast3Db: noteSteps.filter(s => s.stereoDb >= 3).length,
    maxAdjacentNoteStepDb: worstMono?.monoDb ?? null,
    maxAdjacentStereoStepDb: worstStereo?.stereoDb ?? null,
    worstAdjacentNote: worstMono,
    worstAdjacentStereo: worstStereo,
    maxDipDb: Math.max(...rows.map(({ points }) =>
      Math.min(points[0].rmsDb, points.at(-1)!.rmsDb) - Math.min(...points.map(p => p.rmsDb)))),
    minAttackStepDb: Math.min(...steps.map(s => s.attack)),
    silentBodySteps: steps.length - bodies.length,
    minBodyStepDb: bodies.length ? Math.min(...bodies) : null,
    minUnityStepDb: Math.min(...steps.map(s => s.unity)),
    maxCentroidStepPct: Math.max(...steps.map(s => s.centroid)),
    maxPeakDbfs: Math.max(...peaks),
    overFullScale: peaks.filter(p => p > 0).length,
    maxUnityPeakDbfs: Math.max(...rows.flatMap(r => r.points.map(p => p.unityPeakDbfs))),
  };
}

/**
 * Compare raw stereo samples before doing any averaging. In WebKit a single
 * source can pause for a render quantum then continue at the old cursor.
 * Independent voices in the same render must agree, including natural rests.
 */
export function verifyOfflineChannel(
  measured: Float32Array, witness: Float32Array, voice: string, channel: number,
) {
  if (measured.length !== witness.length) throw Error('Offline channel length mismatch for ' + voice);
  for (let i = 0; i < measured.length; i++) {
    if (measured[i] !== witness[i] || !Number.isFinite(measured[i])) {
      throw Error(`Offline source mismatch for ${voice}, channel ${channel}, frame ${i}: ${measured[i]} vs ${witness[i]}`);
    }
  }
}

/** Run serially in an isolated measurement context. Cache keys omit decode rate. */
export async function renderDynamicTransitions(
  manifest: InstrumentManifest,
  sampleRate: number,
  AudioOffline = OfflineAudioContext,
  baseUrl = '/instruments',
  onlyMidi?: number,
  mode: 'single' | 'webkit-paired' = 'single',
  fullVelocity = false,
) {
  const { id, playbackNote, chokeGroup } = manifest;
  const plan = planDynamicTransitions(manifest, onlyMidi, fullVelocity);
  const registry = new ChokeGroupRegistry();
  // Two independent instruments share the decoder cache. The same voice ID
  // selects the same take on both, with separate voice and source lifetimes.
  const copies = mode === 'webkit-paired' ? 2 : 1;
  const instruments = Array.from({ length: copies }, () =>
    new SampledInstrument(id, baseUrl, { chokeRegistry: registry }));
  const batchSize = CHANNEL_PAIRS / copies;
  sampleCache.clear();
  const rows: Row[] = [];
  try {
    const strikes = plan.flatMap(sweep => sweep.ids.map((voiceId, i) => ({
      sweep, voiceId, velocity: sweep.first + i,
    })));
    let arc = new VelocityArc();
    let transition: VelocityArc | undefined;
    let previous: Float32Array | undefined;
    let outside = 1;
    let points: Strike[] = [];
    for (let start = 0; start < strikes.length; start += batchSize) {
      const batch = strikes.slice(start, start + batchSize);
      const channels = batch.length * 2 * copies;
      const context = new AudioOffline(channels, Math.round(sampleRate * HELD_SECONDS), sampleRate);
      for (const instrument of instruments) {
        instrument.initialize(context as unknown as AudioContext, context.destination);
        if (!instrument.isReady() && (!await instrument.ensureLoaded() || await instrument.waitForBackgroundLoad() !== 'complete')) {
          throw new Error('Incomplete sample set for ' + id);
        }
      }
      const merger = context.createChannelMerger(channels);
      merger.connect(context.destination);
      for (let i = 0; i < batch.length * copies; i++) {
        const { sweep, voiceId, velocity } = batch[i % batch.length];
        const instrument = instruments[Math.floor(i / batch.length)];
        const dest = context.createGain();
        dest.channelCountMode = 'explicit';
        dest.channelCount = 2;
        const split = context.createChannelSplitter(2);
        dest.connect(split);
        split.connect(merger, 0, i * 2);
        split.connect(merger, 1, i * 2 + 1);
        const { noteGain, midiVelocity } = resolveNoteDynamics(velocity / 127);
        const midiNote = playbackNote === undefined ? sweep.midi : SCHEDULER_BASE_MIDI_NOTE + sweep.midi - playbackNote;
        const voice = instrument.playVoice({
          id: voiceId, midiNote, time: 0, duration: HELD_SECONDS,
          volume: noteGain, velocity: midiVelocity, destination: dest, mode: 'loop',
        });
        if (!(voice instanceof ManagedSampleVoice) || voice.primarySource?.buffer?.sampleRate !== sampleRate) {
          throw Error('Invalid source for MIDI ' + sweep.midi);
        }
        // These are independent strikes, not a simultaneous hi-hat pattern.
        if (chokeGroup) registry.remove(chokeGroup, voice);
        if (mode === 'webkit-paired') voice.handoffToOfflineContext(context);
      }
      const rendered = await context.startRendering();
      // In long WebKit sweeps a hot getChannelData callback could return a
      // previous batch's samples. Read each pair into owned storage.
      const left = new Float32Array(rendered.length);
      const right = new Float32Array(rendered.length);
      const witness = mode === 'webkit-paired' ? new Float32Array(rendered.length) : null;
      for (const [i, { sweep, voiceId, velocity }] of batch.entries()) {
        rendered.copyFromChannel(left, i * 2);
        rendered.copyFromChannel(right, i * 2 + 1);
        if (witness) {
          const index = (batch.length + i) * 2;
          rendered.copyFromChannel(witness, index);
          verifyOfflineChannel(left, witness, voiceId, 0);
          rendered.copyFromChannel(witness, index + 1);
          verifyOfflineChannel(right, witness, voiceId, 1);
        }
        const { point, pcm } = measure(left, right, velocity, sampleRate, playbackNote !== undefined);
        const lower = fullVelocity && manifest.velocityBlend === 'paired'
          ? manifest.samples.find(s => s.note === sweep.root && (s.velocityMin ?? 0) <= 1)?.velocityMax
          : undefined;
        const width = manifest.velocityCrossfade ?? 0;
        const first = Math.floor((lower ?? 127) + .5 - width / 2);
        const last = Math.ceil((lower ?? 127) + .5 + width / 2);
        if (lower !== undefined && lower < 127) {
          if (velocity >= first && velocity <= last) (transition ??= new VelocityArc()).add(velocity, pcm);
          if (previous && (velocity <= first || velocity > last)) outside = Math.min(outside, correlation(previous, pcm));
          previous = pcm;
        }
        arc.add(velocity, pcm);
        points.push(point);
        if (points.length === sweep.ids.length) {
          rows.push({
            midi: sweep.midi, root: sweep.root, split: sweep.split, variant: sweep.variant,
            ...(sweep.neighborReference ? { neighborReference: true as const } : {}),
            lowerVariant: sweep.lowerVariant, upperVariant: sweep.upperVariant,
            points, ...arc.metrics(),
            ...(transition && { fade: { first, last, excessRadians: transition.metrics().angularExcessRadians,
              minOutsideCorrelation: outside } }),
            levelRatio: 10 ** ((point.unityDb - points[0].unityDb) / 20),
          });
          points = [];
          arc = new VelocityArc();
          transition = undefined;
          previous = undefined;
          outside = 1;
        }
      }
    }
  } finally {
    for (const instrument of instruments) instrument.dispose();
    sampleCache.clear();
  }
  if (rows.length !== plan.length) throw Error('Incomplete sweep');
  const summary = {
    ...summarizeDynamicTransitions(rows),
    ...(fullVelocity ? { fullVelocity: true as const } : {}),
    ...(mode === 'webkit-paired' ? { verifiedStereoPairs: plan.reduce((n, row) => n + row.ids.length, 0) } : {}),
    ...(onlyMidi === undefined ? {} : { scope: 'key-only', midi: onlyMidi }),
  };
  return { instrumentId: id, sampleRate, rows, summary, velocityBlend: describeVelocityBlend(rows) };
}

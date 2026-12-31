/**
 * Audit pitched mappings against the actual decoded note. A proposed change
 * must improve both native pitch observations and the tracked root in
 * three independent spectral windows. Only qualifying candidates reach --write.
 * Usage from app/ with Node 24
 *   node --import tsx scripts/verify-sampled-tuning.ts [--write] [instrument ...]
 *   node --import tsx scripts/verify-sampled-tuning.ts --verify
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { OfflineAudioContext } from 'node-web-audio-api';
import playback from '../sample-pipeline/remediation-receipts/playback-calibrations.json';
import { limitCorrection, trackRoot } from './sample-tuning-spectrum';
import { estimateModalPitch, estimatePitch, mixToMono } from './sample-quality-core';

interface Mapping {
  note: number;
  file: string;
  tuneCents?: number;
}
const write = process.argv.includes('--write');
const verify = process.argv.includes('--verify');
if (write && verify) throw new Error('Cannot rewrite the calibration during verification');
const baseline: Record<string, number> = { 'steel-drums': 72, 'finger-bass': 15, 'acoustic-guitar': 10 };
const root = 'public/instruments';
const requested = process.argv.slice(2).filter((arg) => arg !== '--write' && arg !== '--verify');
const instruments = requested.length
  ? requested
  : readdirSync(root, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name);
const rate = 44100;
const decoder = new OfflineAudioContext(1, 1, rate);

function measure(pcm: Float32Array, note: number, modal: boolean, shift = 0) {
  let peak = 0;
  for (const value of pcm) peak = Math.max(peak, Math.abs(value));
  const threshold = Math.max(10 ** (-70 / 20), peak * 10 ** (-50 / 20));
  const audible = (v: number) => Math.abs(v) > threshold;
  const start = pcm.findIndex(audible);
  const end = pcm.findLastIndex(audible);
  if (start < 0 || end - start < rate / 10) return null;
  const first = start + Math.floor((end - start) * shift);
  const pitch = modal
    ? estimateModalPitch(pcm, rate, note, first, end)
    : estimatePitch(pcm, rate, note, first, end);
  if (!pitch || pitch.confidence < 0.65) return null;
  return pitch.rawCents;
}

async function audit(id: string) {
  const folder = join(root, id);
  const file = join(folder, 'manifest.json');
  const manifestBytes = readFileSync(file);
  const manifest = JSON.parse(manifestBytes.toString('utf8')) as {
    unpitched?: boolean;
    playbackNote?: number;
    samples: Mapping[];
  };
  const expected = baseline[id] ?? 0;
  const count = manifest.samples.filter(s => s.tuneCents).length;
  if (verify && count !== expected) throw new Error(id + ' has missing or extra tuning corrections');
  if (verify && count) {
    // The receipt binds file, note, velocity and round-robin identities as well
    // as the exact correction. An equal-count substitution must fail too.
    const approved = playback.instruments.find(entry => entry.id === id);
    if (createHash('sha256').update(manifestBytes).digest('hex') !== approved?.manifestSha256) {
      throw new Error(id + ' has an unrecorded calibration manifest');
    }
  }
  if (manifest.unpitched || manifest.playbackNote !== undefined) {
    if (count) throw new Error(id + ' has corrections on an unpitched instrument');
    return;
  }
  const modal = ['steel-drums', 'kalimba', 'marimba', 'vibraphone'].includes(id);
  let changed = 0;
  let verified = 0;
  for (const mapping of manifest.samples) {
    if (verify && !mapping.tuneCents) continue;
    const bytes = readFileSync(join(folder, mapping.file));
    const original = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
    const pcm = mixToMono(original);
    const first = measure(pcm, mapping.note, modal);
    if (first === null || Math.abs(first) > 50) continue;
    const prior = mapping.tuneCents ?? 0;
    if (Math.abs(first + prior) <= 10 && !prior) continue;
    const second = measure(pcm, mapping.note, modal, 0.1);
    if (second === null || Math.abs(second) > 50 || Math.abs(second - first) > 5) continue;
    const proposed = Math.round(-(first + second) * 50) / 100;
    const before = trackRoot(pcm, rate, mapping.note);
    const correction = before && limitCorrection(proposed, before);
    if (!before || correction === null) {
      console.error(id + '/' + mapping.file + ': no common correction across independent windows');
      continue;
    }
    const applied = verify ? prior : correction;
    const ratio = 2 ** (applied / 1200);
    const context = new OfflineAudioContext(1, Math.ceil(original.length / ratio), rate);
    const source = context.createBufferSource();
    source.buffer = original;
    source.playbackRate.value = ratio;
    source.connect(context.destination);
    source.start();
    const rendered = (await context.startRendering()).getChannelData(0);
    const result = measure(rendered, mapping.note, modal);
    const control = measure(rendered, mapping.note, modal, 0.1);
    if (result === null || control === null || Math.max(Math.abs(result), Math.abs(control)) > 5) continue;
    if (Math.abs(result) >= Math.abs(first) || Math.abs(control) >= Math.abs(second)) continue;
    const after = trackRoot(rendered, rate, mapping.note);
    if (!after || before.some((source, index) => {
      const actual = after[index].cents;
      return Math.abs(actual) >= Math.abs(source.cents) || Math.abs(actual - source.cents - applied) > 1;
    })) {
      console.error(id + '/' + mapping.file + ': rendered partial failed independent verification');
      continue;
    }
    if (verify && Math.abs(prior - correction) <= 0.01) verified++;
    if (prior && correction !== prior && !verify && Math.abs(first + prior) <= 10) continue;
    if (prior !== correction) changed++;
    if (write) mapping.tuneCents = correction;
    console.log(
      JSON.stringify({
        id,
        file: mapping.file,
        note: mapping.note,
        first,
        second,
        prior,
        correction,
        result,
        control,
        before,
        after,
      }),
    );
  }
  if (verify && verified !== expected) {
    throw new Error(`${id}: independently verified ${verified}/${expected} delivered mappings`);
  }
  if (write && changed) writeFileSync(file, JSON.stringify(manifest, null, 2) + '\n');
}

async function main() {
  if (verify && !requested.length) {
    for (const id of Object.keys(baseline)) {
      if (!instruments.includes(id)) throw new Error('Missing calibrated instrument ' + id);
    }
  }
  for (const id of instruments) await audit(id);
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

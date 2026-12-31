// From app/: node --import tsx scripts/sample-finding-delta.ts before.json control.json after.json
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import takes from '../sample-pipeline/remediation-receipts/take-exchanges.json';
import type { QualityIssue, QualityThresholds, SampleQualityMetrics } from './sample-quality-core';

type Sample = Pick<SampleQualityMetrics, 'instrumentId' | 'file' | 'note' | 'velocityMin' | 'velocityMax'
  | 'durationSec' | 'sampleRate' | 'channels' | 'peak' | 'rmsDb' | 'pitch'>;
interface Report {
  version: number;
  baseline?: string;
  baselineSha256: string | null;
  evaluatorBundleSha256: string;
  thresholds: Pick<QualityThresholds, 'minPitchConfidence' | 'pitchReviewCents' | 'rangeOverextensionSemitones'>;
  totals: { waivedIssues: number; errors: number; reviewFlags: number; samples: number };
  waivedIssues: unknown[];
  issues: Pick<QualityIssue, 'instrumentId' | 'code' | 'file' | 'value' | 'threshold'>[];
  samples: Sample[];
  instruments: { id: string; rangeOverextensions: number; rangeOverextensionSemitones?: number | null }[];
}

function index(report: Report) {
  const { totals, samples, issues, thresholds } = report;
  if (report.baseline !== undefined || report.baselineSha256 !== null ||
      totals.waivedIssues !== 0 || report.waivedIssues.length !== 0) throw Error('Require unwaived reports');
  if (report.version !== 1 || totals.errors !== 0 || totals.reviewFlags !== issues.length ||
      totals.samples !== samples.length || !/^[a-f0-9]{64}$/.test(report.evaluatorBundleSha256) ||
      !(thresholds.minPitchConfidence > 0) || !(thresholds.pitchReviewCents > 0) ||
      !(thresholds.rangeOverextensionSemitones >= 0)) throw Error('Incomplete or invalid raw audit');

  const flags = new Map<string, typeof issues[number]>();
  for (const issue of issues) {
    const { code, instrumentId, file } = issue;
    const key = JSON.stringify([instrumentId, code, file]);
    if (!file || flags.has(key) || !['PITCH_DEVIATION', 'RANGE_OVEREXTENSION'].includes(code)) {
      throw Error('Ambiguous or unsupported finding ' + key);
    }
    flags.set(key, issue);
  }
  return flags;
}

const mapping = (s: Sample, file = s.file) => JSON.stringify([s.instrumentId, file, s.note, s.velocityMin, s.velocityMax]);
const source = (s: Sample) => [s.durationSec, s.sampleRate, s.channels, s.peak, s.rmsDb];

export function findingDelta(before: Report, control: Report, after: Report) {
  const reports = [before, control, after];
  const [old, measured, delivered] = reports.map(index);
  if (!reports.every(r => isDeepStrictEqual(before.thresholds, r.thresholds))) throw Error('Thresholds differ');
  if (control.evaluatorBundleSha256 !== after.evaluatorBundleSha256) throw Error('Evaluator fingerprints differ');

  // Preserve all original velocity layers, including files reused by two layers.
  // Check decoded attributes too, since a Git commit alone cannot identify a dirty control tree.
  const files = new Map(after.samples.map(s => [mapping(s), s]));
  const original = new Map(before.samples.map(s => [mapping(s), s]));
  if (original.size !== before.samples.length || files.size !== after.samples.length ||
      control.samples.length !== original.size) throw Error('Inconsistent sample mappings');
  const changes = new Map<string, { file: string; kind: string }>();
  for (const sample of control.samples) {
    const key = mapping(sample);
    const prior = original.get(key);
    if (!prior || !isDeepStrictEqual(source(prior), source(sample))) throw Error('Control subject changed ' + key);
    original.delete(key);
    const identity = JSON.stringify([sample.instrumentId, sample.file]);
    const next = files.get(key);
    if (next) {
      files.delete(key);
      const from = sample.pitch.foldedCents;
      const to = next.pitch.foldedCents;
      if (!isDeepStrictEqual(source(sample), source(next))) {
        changes.set(identity, { file: sample.file, kind: 'decoded-source' });
      } else if (from !== null && to !== null && Math.abs(from - to) > 1e-6) {
        changes.set(identity, { file: sample.file, kind: 'playback-pitch' });
      }
      continue;
    }
    const swap = takes.exchanges.find(x => x.id === sample.instrumentId && x.previous === sample.file);
    if (!swap || !files.delete(mapping(sample, swap.replacement))) throw Error('Missing delivered sample ' + key);
    changes.set(identity, { file: swap.replacement, kind: 'take-exchange' });
  }

  const findings = [];
  for (const key of new Set([...old.keys(), ...measured.keys(), ...delivered.keys()])) {
    const issue = old.get(key) ?? measured.get(key) ?? delivered.get(key);
    if (!issue) continue; // A delivered flag already joined to its exchanged take.
    const { instrumentId, code, file } = issue;
    const change = changes.get(JSON.stringify([instrumentId, file]));
    const deliveredFile = change?.file ?? file;
    const finalKey = JSON.stringify([instrumentId, code, deliveredFile]);
    const flags = [old.get(key), measured.get(key), delivered.get(finalKey)];
    delivered.delete(finalKey);
    const observations = reports.map((report, i) => {
      const flag = flags[i];
      const name = i === 2 ? deliveredFile : file;
      const { thresholds } = report;
      if (code === 'RANGE_OVEREXTENSION') {
        const summary = report.instruments.find(s => s.id === instrumentId);
        const notes = report.samples.filter(s => s.instrumentId === instrumentId).map(s => s.note);
        if (name !== 'manifest.json' || summary?.rangeOverextensions !== Number(Boolean(flag)) || !notes.length ||
            (flag && (flag.threshold !== thresholds.rangeOverextensionSemitones ||
              !(Number(flag.value) > thresholds.rangeOverextensionSemitones)))) throw Error('Invalid range ' + key);
        // Older reports supplied a value only when the range exceeded the limit.
        const value = summary.rangeOverextensionSemitones ?? flag?.value ?? null;
        if (value !== null && (typeof value !== 'number' || !Number.isInteger(value) || value < 0 ||
            (value > thresholds.rangeOverextensionSemitones) !== Boolean(flag) ||
            (flag && flag.value !== value))) throw Error('Range disagrees with measurement ' + key);
        return { value, method: 'manifest-range', sampledRange: [Math.min(...notes), Math.max(...notes)] };
      }
      const samples = report.samples.filter(s => s.instrumentId === instrumentId && s.file === name);
      if (!samples.length && i < 2 && !flags[0] && !flags[1]) return null; // entirely new asset
      const pitch = samples[0]?.pitch;
      if (!pitch || samples.some(s => !isDeepStrictEqual(s.pitch, pitch))) throw Error('Ambiguous sample ' + key);
      const { foldedCents: value, confidence, method } = pitch;
      const reliable = value !== null && Number.isFinite(value) && Number.isFinite(confidence) &&
        confidence >= thresholds.minPitchConfidence;
      // New detections may have had no measurable pitch under the old evaluator.
      if (!reliable && (flag || i !== 0)) throw Error('Missing confident measurement ' + key);
      if ((reliable && Math.abs(value) > thresholds.pitchReviewCents) !== Boolean(flag) ||
          (flag && (flag.value !== value || flag.threshold !== thresholds.pitchReviewCents))) {
        throw Error('Pitch finding disagrees with measurement ' + key);
      }
      return { value, confidence, method: method ?? null };
    });
    const [a, b, c] = flags;
    const status = c ? (a ? 'unresolved' : b ? 'new-unresolved' : 'regression')
      : !a ? 'new-finding-fixed' : b ? 'audio-changed' : 'analyzer-improved';
    // A fresh measurement can clear a flag even where playback was also improved.
    const coverageChanged = !isDeepStrictEqual(observations[1]?.sampledRange, observations[2]?.sampledRange);
    const audioChange = coverageChanged ? 'sample-coverage' : change?.kind ?? null;
    findings.push({ instrumentId, code, originalFile: file, deliveredFile, status, audioChange,
      before: observations[0], control: observations[1], after: observations[2] });
  }
  if (delivered.size) throw Error('Unmatched findings on a retired take');
  const counts: Record<string, number> = {};
  for (const { status } of findings) counts[status] = (counts[status] ?? 0) + 1;
  return { before: old.size, control: measured.size, after: after.issues.length, counts, findings };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = process.argv.slice(2);
  if (paths.length !== 3) throw Error('Expected before.json control.json after.json');
  const [before, control, after] = paths.map(path => JSON.parse(readFileSync(path, 'utf8')));
  console.log(JSON.stringify(findingDelta(before, control, after), null, 2));
}

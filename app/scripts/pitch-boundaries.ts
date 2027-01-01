/**
 * Count distinct source-root boundaries for the eight banks calibrated from
 * b760cfc. Render both upper wind controls at all velocities. A new split can
 * remove a velocity from the default sweep without fixing the actual jump.
 * Run from app/ with BEFORE AFTER UPPER_BEFORE UPPER_AFTER.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { adjacentNoteSteps } from './render-dynamic-transition';
import { checkPlan, checkUpperWinds, checkWindows, deliveredVelocitySource, verifyRenderedSource } from './check-layer-calibration';
import { beforeWindDynamics } from './wind-dynamics';
import { beforeRootTrims } from './expression-calibration';

type Report = Parameters<typeof checkPlan>[0];
type Step = ReturnType<typeof adjacentNoteSteps>[number];
const windows = ['monoDb', 'stereoDb', 'attackDb', 'bodyDb'] as const;

function indexSteps(steps: Step[], winds: boolean) {
  const indexed = new Map<string, Step>();
  for (const step of steps) {
    // Wind banks here have one take per layer, and at most two layers.
    // Other banks may reuse a velocity at two distinct fades.
    const key = [step.fromMidi, step.toMidi, step.fromRoot, step.toRoot, step.velocity,
      step.lowerVariant, step.upperVariant, winds ? null : step.split].join('/');
    const prior = indexed.get(key);
    if (prior && (!winds || windows.some(w => {
      const a = prior[w], b = step[w];
      return a === null || b === null ? a !== b : Math.abs(a - b) > .001;
    }))) throw Error('Inconsistent or duplicate measurements at ' + key);
    indexed.set(key, step);
  }
  return indexed;
}

export function matchBoundaries(before: Step[], after: Step[], upper?: { before: Step[]; after: Step[] }) {
  const previous = indexSteps([...before, ...(upper?.before ?? [])], !!upper);
  const current = indexSteps([...after, ...(upper?.after ?? [])], !!upper);
  if (previous.size !== current.size || !previous.size) throw Error('Incomplete boundary coverage');
  const findings = [];
  for (const [key, old] of previous) {
    const next = current.get(key);
    if (!next) throw Error('Missing measurement at ' + key);
    for (const window of windows) {
      const a = old[window], b = next[window];
      if ((a === null) !== (b === null)) throw Error('Different body coverage at ' + key);
      if (a === null || b === null) continue;
      if (!Number.isFinite(a) || !Number.isFinite(b)) throw Error('Invalid boundary at ' + key);
      if (a < 3 && b >= 3) throw Error('New ' + window + ' crossing at ' + key);
      if (a >= 3) {
        const { fromMidi, toMidi, fromRoot, toRoot, velocity, lowerVariant, upperVariant } = old;
        findings.push({ fromRoot, toRoot, fromMidi, toMidi, velocity, lowerVariant, upperVariant, window, beforeDb: a, afterDb: b });
      }
    }
  }
  return { comparisons: previous.size, findings };
}

function summarizeBank(id: string, before: string, after: string, upperBefore: string, upperAfter: string) {
  const text = readFileSync(join('public/instruments', id, 'manifest.json'), 'utf8');
  beforeRootTrims(id, text);
  const bank = JSON.parse(text);
  const old = structuredClone(bank);
  const winds = id === 'flute' || id === 'french-horn';
  if (winds) {
    delete old.keyBalanceDb;
    delete old.velocityBalanceDb;
    beforeWindDynamics(old);
  }
  const source = deliveredVelocitySource(bank, false);
  const upperSource = winds ? deliveredVelocitySource(bank, true) : undefined;
  let comparisons = 0;
  const observations: (ReturnType<typeof matchBoundaries>['findings'][number] & { engine: string; rate: number })[] = [];
  for (const engine of ['native', 'chromium', 'webkit']) {
    for (const rate of [44100, 48000]) {
      const read = (root: string, full = id === 'kalimba'): Report => {
        const file = join(root, engine, id + (full ? '-full-velocity' : '') + '-' + rate + '.json');
        const r: Report = JSON.parse(readFileSync(file, 'utf8'));
        if (r.instrumentId !== id || r.sampleRate !== rate || (r.browser ?? 'native') !== engine ||
            !!r.summary.fullVelocity !== full) throw Error('Unexpected report ' + file);
        return r;
      };
      const prior = read(before), delivered = read(after);
      verifyRenderedSource(delivered, source);
      checkPlan(prior, old);
      checkPlan(delivered, bank);
      let upper;
      if (upperSource) {
        const a = read(upperBefore, true), b = read(upperAfter, true);
        verifyRenderedSource(b, upperSource);
        checkUpperWinds(a, b, bank);
        if (a.version !== prior.version || b.version !== delivered.version) throw Error('Different wind browser versions');
        upper = { before: adjacentNoteSteps(a.rows), after: adjacentNoteSteps(b.rows) };
      } else {
        checkWindows(prior, delivered);
      }
      const result = matchBoundaries(adjacentNoteSteps(prior.rows), adjacentNoteSteps(delivered.rows), upper);
      comparisons += result.comparisons;
      observations.push(...result.findings.map(f => ({ ...f, engine, rate })));
    }
  }
  const groups = new Map<string, typeof observations>();
  for (const finding of observations) {
    const key = finding.fromRoot + '/' + finding.toRoot;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(finding);
  }
  const pairs = [...groups.values()].map(rows => ({
    before: rows.length, after: rows.filter(r => r.afterDb >= 3).length,
    worstBeforeDb: Math.max(...rows.map(r => r.beforeDb)),
    worstAfter: rows.reduce((a, b) => b.afterDb > a.afterDb ? b : a),
  }));
  return {
    id, comparisons, before: pairs.length, after: pairs.filter(p => p.after).length,
    flagsBefore: observations.length, flagsAfter: observations.filter(f => f.afterDb >= 3).length, pairs,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [before, after, upperBefore, upperAfter] = process.argv.slice(2);
  if (!upperAfter || process.argv.length !== 6) throw Error('Expected BEFORE AFTER UPPER_BEFORE UPPER_AFTER');
  const ids = ['clarinet', 'finger-bass', 'flute', 'french-horn', 'kalimba', 'marimba', 'slap-bass', 'string-section'];
  console.log(JSON.stringify(ids.map(id => summarizeBank(id, before, after, upperBefore, upperAfter)), null, 2));
}

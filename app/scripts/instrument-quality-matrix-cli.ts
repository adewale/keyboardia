#!/usr/bin/env npx tsx

import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import {
  buildDryPcmMatrixPlan,
  matrixPlanSha256,
  qualityProfileSha256,
  validateDryPcmMatrixReport,
  type DryPcmMatrixReport,
} from './instrument-quality-matrix';
import { INSTRUMENT_QUALITY_PROFILES } from './instrument-quality-profiles';
import {
  instrumentQualityEvaluatorDiffersFromCommit,
  instrumentQualityEvaluatorTreeSha256,
  instrumentQualityHeadCommit,
  instrumentQualitySubjectTreeStatus,
  resolveInstrumentQualityCommit,
} from './instrument-quality-provenance';

const DEFAULT_PLAN = path.resolve('reports/instrument-quality/dry-pcm-matrix-plan.json');
const DEFAULT_ROOT = path.resolve('reports/instrument-quality/dry-pcm-matrix');

/** Capture and verification must select the same profile independently of the receipt. */
export function parseMatrixScope(args: readonly string[]) {
  const { values } = parseArgs({ args, options: {
    instrument: { type: 'string', multiple: true },
    report: { type: 'string' },
    'pcm-root': { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  } });
  if (values.instrument && values.instrument.length !== 1) {
    throw new Error('Specify --instrument only once');
  }
  const id = values.instrument?.[0];
  const profiles = id === undefined ? INSTRUMENT_QUALITY_PROFILES
    : INSTRUMENT_QUALITY_PROFILES.filter(profile => profile.id === id);
  if (id !== undefined && profiles.length !== 1) throw new Error(`Unknown instrument profile: ${id}`);
  const root = id === undefined ? DEFAULT_ROOT : `${DEFAULT_ROOT}-${id.replaceAll(':', '-')}`;
  const reportPath = path.resolve(values.report ?? root + '.json');
  const pcmArtifactRoot = path.resolve(values['pcm-root'] ?? root + '-pcm');
  const reserved = [DEFAULT_ROOT + '.json', DEFAULT_ROOT + '-pcm', DEFAULT_PLAN];
  if (id !== undefined && (reserved.includes(reportPath) || reserved.includes(pcmArtifactRoot))) {
    throw new Error('Single-instrument runs require separate report and PCM paths from the full matrix');
  }
  return { profiles, reportPath, pcmArtifactRoot, help: values.help };
}

function writeJson(filename: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, `${JSON.stringify(value, null, 2)}\n`);
}

function printHelp(): void {
  console.log('Usage: tsx scripts/instrument-quality-matrix-cli.ts <plan|verify> [options]');
  console.log('  plan [--output <path>]  Emit all dry capture instructions; this is not audio evidence');
  console.log('  verify [--instrument <profile-id>] [--report <path>] [--pcm-root <path>]');
  console.log('    Recompute a complete pinned receipt from canonical raw PCM and require zero failures/gaps');
}

function main(argv: readonly string[]): void {
  const command = argv[0];
  if (command === 'plan') {
    const { values } = parseArgs({ args: argv.slice(1), options: { output: { type: 'string' } } });
    const output = path.resolve(values.output ?? DEFAULT_PLAN);
    const cases = buildDryPcmMatrixPlan();
    writeJson(output, {
      schemaVersion: 1,
      claim: 'capture-instructions-not-a-measurement',
      profileCount: INSTRUMENT_QUALITY_PROFILES.length,
      expectedCaseCount: cases.length,
      profileSha256: qualityProfileSha256(),
      planSha256: matrixPlanSha256(cases),
      cases,
    });
    console.log(`Wrote ${cases.length} dry capture instructions to ${output}`);
    console.log('Run npm run audit:instrument-quality:matrix:capture to capture PCM.');
    return;
  }
  if (command === 'verify') {
    const { profiles, reportPath, pcmArtifactRoot, help } = parseMatrixScope(argv.slice(1));
    if (help) return printHelp();
    if (!fs.existsSync(reportPath)) throw new Error(`Dry PCM matrix receipt missing: ${reportPath}`);
    const report = JSON.parse(fs.readFileSync(reportPath, 'utf8')) as DryPcmMatrixReport;
    const evaluatorCommit = resolveInstrumentQualityCommit(
      report.provenance?.evaluatorCommit,
      'Matrix evaluator commit',
    );
    const subjectCommit = resolveInstrumentQualityCommit(
      report.provenance?.subjectCommit,
      'Matrix subject commit',
    );
    const headCommit = instrumentQualityHeadCommit();
    const treeStatus = instrumentQualitySubjectTreeStatus();
    if (headCommit !== subjectCommit || treeStatus.length > 0) {
      throw new Error(
        `Matrix verification requires the subject commit in a clean tree; `
        + `HEAD=${headCommit}, subject=${subjectCommit}${treeStatus ? `, changes:\n${treeStatus}` : ''}`,
      );
    }
    validateDryPcmMatrixReport(report, profiles, {
      pcmArtifactRoot,
      expectedBinding: {
        evaluatorCommit,
        subjectCommit,
        evaluatorTreeSha256: instrumentQualityEvaluatorTreeSha256(),
        evaluatorDirty: instrumentQualityEvaluatorDiffersFromCommit(evaluatorCommit),
      },
      requirePass: true,
    });
    console.log(
      `Verified ${report.capturedCaseCount}/${report.expectedCaseCount} dry PCM captures `
      + (profiles.length === 1 ? `for ${profiles[0].id} ` : '')
      + `from canonical raw sidecars at ${report.sampleRates.join(', ')} Hz `
      + `(${report.provenance.browser?.name ?? 'browser unreported'}).`,
    );
    return;
  }
  printHelp();
  if (command && command !== '--help' && command !== '-h') process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2));
}

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { beforeAll, describe, expect, it, vi } from 'vitest';
import {
  firstStableSampleQualityReceiptMismatch,
  runInstrumentQualityAudit,
  stableSampleQualityReceiptsEqual,
  summarizeStableSampleQualityReceiptNumericMismatches,
} from '../scripts/audit-instrument-quality';
import { LIVE_RECEIPT_SCHEMA_VERSION } from '../scripts/instrument-quality-live-receipt';
import { liveReceiptFixture } from './fixtures/live-receipt';
import {
  sampleQualityEvaluatorBundleSha256,
  sha256File,
} from '../scripts/sample-quality-baseline-core';

// Calls use the real executable except for the single replay scoped below.
vi.mock('node:child_process', async importOriginal => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return { ...original, spawnSync: vi.fn(original.spawnSync) };
});

const APP_ROOT = path.resolve(import.meta.dirname, '..');
const REPOSITORY_ROOT = path.resolve(APP_ROOT, '..');
const EVIDENCE_ROOT = path.resolve(REPOSITORY_ROOT, 'docs/evidence');
const CURRENT_EVIDENCE_INDEX_PATH = path.resolve(
  EVIDENCE_ROOT,
  'current-instrument-quality-evidence.json',
);

interface CurrentEvidenceArtifact {
  path: string;
  sha256: string;
}

interface CurrentEvidenceIndex {
  schemaVersion: number;
  subjectCommit: string;
  artifacts: Record<string, CurrentEvidenceArtifact>;
}

function currentEvidenceIndex(): CurrentEvidenceIndex {
  const index = JSON.parse(fs.readFileSync(
    CURRENT_EVIDENCE_INDEX_PATH,
    'utf8',
  )) as CurrentEvidenceIndex;
  if (index.schemaVersion !== 1) {
    throw new Error(`Unsupported current evidence index schema ${index.schemaVersion}`);
  }
  if (!/^[0-9a-f]{40}$/.test(index.subjectCommit)) {
    throw new Error('Current evidence index has no exact subject commit');
  }
  return index;
}

function currentEvidenceArtifactPath(key: string): string {
  const artifact = currentEvidenceIndex().artifacts[key];
  if (artifact === undefined) {
    throw new Error(`Current evidence index omits ${key}`);
  }
  const artifactPath = path.resolve(EVIDENCE_ROOT, artifact.path);
  const relativePath = path.relative(EVIDENCE_ROOT, artifactPath);
  if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    throw new Error(`Current evidence artifact escapes evidence root: ${artifact.path}`);
  }
  if (!fs.existsSync(artifactPath)) {
    throw new Error(`Current evidence artifact is missing: ${artifact.path}`);
  }
  const actualSha256 = sha256File(artifactPath);
  if (actualSha256 !== artifact.sha256) {
    throw new Error(
      `Current evidence artifact hash differs for ${artifact.path}: `
      + `expected ${artifact.sha256}, found ${actualSha256}`,
    );
  }
  return artifactPath;
}

function currentSubjectCommit(): string {
  return execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: APP_ROOT,
    encoding: 'utf8',
  }).trim();
}

// The evidence archive describes its original commit. Never relabel its
// measurements for a new catalogue, evaluator or waiver set. Capture a fresh
// report for the accept and tamper cases, then let the CLI decode independently.
function currentCandidateSampleReport(): Record<string, unknown> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'keyboardia-sample-capture-'));
  try {
    const report = path.join(root, 'metrics.json');
    execFileSync(process.execPath, [
      '--import', 'tsx', 'scripts/validate-sample-quality.ts',
      '--strict', '--require-clean-subject', '--json', report,
      '--markdown', path.join(root, 'report.md'),
    ], { cwd: APP_ROOT, timeout: 90_000 });
    return JSON.parse(fs.readFileSync(report, 'utf8')) as Record<string, unknown>;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function filteredSampleReport(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const manifest = JSON.parse(
    fs.readFileSync(path.resolve(APP_ROOT, 'public/instruments/piano/manifest.json'), 'utf8'),
  ) as { id: string; samples: Array<{ file: string; note: number; velocityMin?: number; velocityMax?: number }> };
  const uniqueFiles = new Set(manifest.samples.map(sample => sample.file));
  return {
    version: 1,
    generatedAt: '2026-08-22T00:00:00.000Z',
    subjectCommit: currentSubjectCommit(),
    subjectTreeClean: true,
    evaluatorBundleSha256: sampleQualityEvaluatorBundleSha256(APP_ROOT),
    baselineSha256: sha256File(path.resolve(APP_ROOT, 'scripts/sample-quality-baseline.json')),
    totals: {
      instruments: 1,
      samples: manifest.samples.length,
      files: uniqueFiles.size,
      errors: 0,
      reviewFlags: 0,
      waivedIssues: 0,
    },
    issues: [],
    waivedIssues: [],
    instruments: [{ id: manifest.id, sampleCount: manifest.samples.length, fileCount: uniqueFiles.size }],
    samples: manifest.samples.map(sample => ({ instrumentId: manifest.id, ...sample, sampleRate: 44_100 })),
    ...overrides,
  };
}

function withAuditInputs<T>(
  report: Record<string, unknown>,
  liveReport: ReturnType<typeof liveReceiptFixture> | null,
  run: (args: string[]) => T,
): T {
  const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'keyboardia-sample-report-'));
  try {
    const reportPath = path.join(temporaryRoot, 'sample.json');
    const liveReportPath = path.join(temporaryRoot, 'live.json');
    fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    if (liveReport !== null) {
      fs.writeFileSync(liveReportPath, `${JSON.stringify(liveReport, null, 2)}\n`);
    }
    return run([
      '--sample-report',
      reportPath,
      '--live-report',
      liveReportPath,
      '--matrix-report',
      path.join(temporaryRoot, 'missing-matrix.json'),
      '--json',
      path.join(temporaryRoot, 'audit.json'),
      '--markdown',
      path.join(temporaryRoot, 'audit.md'),
      '--subject-commit',
      currentSubjectCommit(),
      '--require-evidence',
    ]);
  } finally {
    fs.rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

function runRequiredAudit(
  report: Record<string, unknown>,
  liveReport: ReturnType<typeof liveReceiptFixture> | null = null,
): ReturnType<typeof spawnSync> {
  return withAuditInputs(report, liveReport, args => spawnSync(process.execPath, [
    '--import', 'tsx', 'scripts/audit-instrument-quality.ts', ...args,
  ], {
    cwd: APP_ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 90_000,
  }));
}

describe('instrument quality audit evidence coverage', () => {
  it('binds every current evidence artifact to one explicit subject and SHA-256', () => {
    const index = currentEvidenceIndex();
    expect(Object.keys(index.artifacts).sort()).toEqual([
      'browserCapacityCapture',
      'browserDecodeChromium',
      'browserDecodeWebKit',
      'browserMasterCapture',
      'candidateInstrumentQualityConfirmation',
      'candidateInstrumentQualityPrimary',
      'candidateLiveConfirmation',
      'candidateLivePrimary',
      'candidateSampleQuality',
      'sampleLoadNetworkReadiness',
      'trackBusDynamicsChromium',
      'trackBusDynamicsWebKit',
    ]);
    for (const key of Object.keys(index.artifacts)) {
      expect(currentEvidenceArtifactPath(key)).toBeTruthy();
    }
    const liveReport = JSON.parse(fs.readFileSync(
      currentEvidenceArtifactPath('candidateLivePrimary'),
      'utf8',
    )) as Record<string, unknown>;
    expect(liveReport.schemaVersion).toBe(LIVE_RECEIPT_SCHEMA_VERSION);
    expect(liveReport.subjectCommit).toBe(index.subjectCommit);
  });

  it.each([
    {
      field: 'spectral centroid Hz',
      reference: 625.8194832834929,
      linux: 625.8175307919722,
      tolerance: 0.002,
      immediatelyOverTolerance: 0.0020001,
      receipt: (value: number) => ({ samples: [{ spectral: { centroidHz: value } }] }),
    },
    {
      field: 'DC offset dB',
      reference: -119.93878298377948,
      linux: -119.93864312458714,
      tolerance: 0.001,
      receipt: (value: number) => ({ samples: [{ dcOffsetDb: value }] }),
    },
    {
      field: 'tail level relative to peak dB',
      reference: -112.68891042503908,
      linux: -112.68888706718243,
      tolerance: 0.001,
      receipt: (value: number) => ({ samples: [{ tailLevelDbRelPeak: value }] }),
    },
    {
      field: 'peak dB',
      reference: -21.247780306784954,
      linux: -21.247781801035668,
      tolerance: 0.00001,
      receipt: (value: number) => ({ samples: [{ peakDb: value }] }),
    },
    {
      field: 'crest factor dB',
      reference: 19.600960177019825,
      linux: 19.600958693254725,
      tolerance: 0.00001,
      receipt: (value: number) => ({ samples: [{ crestFactorDb: value }] }),
    },
    {
      field: 'instrument max peak dB',
      reference: -8.371171668872284,
      linux: -8.371170311643814,
      tolerance: 0.00001,
      receipt: (value: number) => ({ instruments: [{ maxPeakDb: value }] }),
    },
  ])('bounds the $field cross-platform receipt tolerance', ({
    reference,
    linux,
    tolerance,
    immediatelyOverTolerance,
    receipt,
  }) => {
    expect(stableSampleQualityReceiptsEqual(receipt(reference), receipt(linux))).toBe(true);
    expect(stableSampleQualityReceiptsEqual(receipt(0), receipt(tolerance))).toBe(true);
    expect(stableSampleQualityReceiptsEqual(
      receipt(0),
      receipt(immediatelyOverTolerance ?? tolerance * 1.1),
    )).toBe(false);
    expect(stableSampleQualityReceiptsEqual(receipt(reference), receipt(reference + 0.01))).toBe(false);
  });

  it('keeps other decoder-derived values at 0.000001 and thresholds exact', () => {
    const rawMeasurement = (value: number) => ({ samples: [{ rmsDb: value }] });
    expect(stableSampleQualityReceiptsEqual(
      rawMeasurement(0),
      rawMeasurement(0.000001),
    )).toBe(true);
    expect(stableSampleQualityReceiptsEqual(
      rawMeasurement(0),
      rawMeasurement(0.00001),
    )).toBe(false);

    const threshold = (value: number) => ({
      waivedIssues: [{ issue: { threshold: value } }],
    });
    expect(stableSampleQualityReceiptsEqual(threshold(1), threshold(1.0000001))).toBe(false);
  });

  it('reports the first numeric mismatch with its indexed path, delta, and effective tolerance', () => {
    const pathSpecific = firstStableSampleQualityReceiptMismatch(
      { samples: [{ rmsDb: -20 }, { spectral: { centroidHz: 625 } }] },
      { samples: [{ rmsDb: -20 }, { spectral: { centroidHz: 625.01 } }] },
    );
    expect(pathSpecific).toContain('numeric mismatch at $.samples[1].spectral.centroidHz');
    expect(pathSpecific).toContain('supplied=625, recomputed=625.01');
    expect(pathSpecific).toContain('absoluteDelta=');
    expect(pathSpecific).toContain('tolerance=0.002');

    const defaultTolerance = firstStableSampleQualityReceiptMismatch(
      { samples: [{ rmsDb: -20 }] },
      { samples: [{ rmsDb: -19.99999 }] },
    );
    expect(defaultTolerance).toContain('numeric mismatch at $.samples[0].rmsDb');
    expect(defaultTolerance).toContain('supplied=-20, recomputed=-19.99999');
    expect(defaultTolerance).toContain('absoluteDelta=');
    expect(defaultTolerance).toContain('tolerance=0.000001');
  });

  it('reports one concise structural mismatch without serializing the receipt', () => {
    expect(firstStableSampleQualityReceiptMismatch(
      { samples: [{ file: 'C4.mp3' }] },
      { samples: [{ file: 'C4.mp3', spectral: { centroidHz: 625 } }] },
    )).toBe('structural mismatch at $.samples[0].spectral: missing from supplied receipt');
  });

  it('summarizes all out-of-bound numerics by canonical path and maximum delta', () => {
    const summary = summarizeStableSampleQualityReceiptNumericMismatches(
      {
        samples: [
          { rmsDb: -20, peakDb: -8, spectral: { centroidHz: 100 } },
          { rmsDb: -30, peakDb: -9, spectral: { centroidHz: 200 } },
        ],
        totals: { waivedIssues: 0 },
      },
      {
        samples: [
          { rmsDb: -19.9999995, peakDb: -7.999995, spectral: { centroidHz: 100.002 } },
          { rmsDb: -29.999998, peakDb: -8.999995, spectral: { centroidHz: 200.003 } },
        ],
        totals: { waivedIssues: 203 },
      },
    );
    expect(summary).toContain('numeric mismatch summary (3 canonical paths; showing 3)');
    expect(summary).toContain(
      '$.samples.rmsDb: count=1, maxAbsoluteDelta=0.000001999999998503199, '
      + 'tolerance=0.000001, representative=$.samples[1].rmsDb, '
      + 'supplied=-30, recomputed=-29.999998',
    );
    expect(summary).toContain(
      '$.samples.spectral.centroidHz: count=1, maxAbsoluteDelta=0.002999999999985903, '
      + 'tolerance=0.002, representative=$.samples[1].spectral.centroidHz, '
      + 'supplied=200, recomputed=200.003',
    );
    expect(summary).toContain(
      '$.totals.waivedIssues: count=1, maxAbsoluteDelta=203, tolerance=0, '
      + 'representative=$.totals.waivedIssues, supplied=0, recomputed=203',
    );
    expect(summary).not.toContain('$.samples.peakDb');
  });

  it('caps numeric mismatch diagnostics without skipping traversal counts', () => {
    const supplied = Object.fromEntries(
      Array.from({ length: 40 }, (_, index) => [`field${String(index).padStart(2, '0')}`, 0]),
    );
    const recomputed = Object.fromEntries(
      Object.keys(supplied).map(key => [key, 1]),
    );
    const summary = summarizeStableSampleQualityReceiptNumericMismatches(supplied, recomputed);
    expect(summary).toContain('numeric mismatch summary (40 canonical paths; showing 32)');
    expect(summary).toContain('omittedCanonicalPaths=8');
    expect(summary?.length).toBeLessThan(8_000);
  });

  it('rejects a filtered sample report in required-evidence mode', () => {
    const result = runRequiredAudit(filteredSampleReport());
    expect(result.status).not.toBe(0);
    expect(`${result.stdout}\n${result.stderr}`).toContain('filtered/incomplete; missing instrument summaries');
  });

  it('rejects stale subject, dirty-tree, and evaluator identities before evidence credit', () => {
    const cases = [
      {
        report: filteredSampleReport({ subjectCommit: '0'.repeat(40) }),
        expected: /subject commit does not match/,
      },
      {
        report: filteredSampleReport({ subjectTreeClean: false }),
        expected: /dirty subject tree/,
      },
      {
        report: filteredSampleReport({ evaluatorBundleSha256: '0'.repeat(64) }),
        expected: /evaluator or canonical baseline identity differs/,
      },
    ];
    for (const { report, expected } of cases) {
      const result = runRequiredAudit(report);
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toMatch(expected);
    }
  });

  describe('canonical decoded evidence', () => {
    let captured: Record<string, unknown>;
    beforeAll(() => {
      captured = currentCandidateSampleReport();
    }, 90_000);

    it('accepts a complete receipt after independent canonical decoded recomputation', () => {
      const baseline = JSON.parse(fs.readFileSync(
        path.join(APP_ROOT, 'scripts/sample-quality-baseline.json'), 'utf8',
      )) as { waivers: unknown[] };
      expect(captured.waivedIssues).toHaveLength(baseline.waivers.length);
      const result = runRequiredAudit(captured, liveReceiptFixture(currentSubjectCommit()));
      const diagnostic = `${result.stdout}\n${result.stderr}`;
      expect(diagnostic).toContain('JSON report:');
      expect(result.status, diagnostic).toBe(0);
    }, 90_000);

    it('rejects a missing decoded mapping even with every instrument summary present', () => {
      const tampered = structuredClone(captured);
      (tampered.samples as unknown[]).pop();
      const result = runRequiredAudit(tampered);
      expect(result.status).not.toBe(0);
      expect(`${result.stdout}\n${result.stderr}`).toContain('decoded mapping coverage differs: missing=1');
    });

    it('rejects a fabricated waiver even when dependent totals match', () => {
      const tampered = structuredClone(captured);
      expect(tampered.waivedIssues).toEqual([]);
      tampered.waivedIssues = [{ issue: {
        instrumentId: 'slap-bass', file: 'manifest.json', code: 'RANGE_OVEREXTENSION',
        severity: 'review', value: 10, threshold: 6,
      } }];
      tampered.totals = { ...(tampered.totals as Record<string, unknown>), waivedIssues: 1 };
      // Exercise the same CLI entry point, including its call to the verifier.
      // Only the decoder process replays the pristine capture. Any other child
      // request, skipped comparison or silent fallback must fail this test.
      const decode = vi.mocked(spawnSync).mockClear();
      decode.mockImplementation((file, args) => {
        expect(file).toBe(process.execPath);
        if (!Array.isArray(args)) throw new Error('Expected sample decoder arguments');
        expect(args.slice(0, 6)).toEqual([
          '--import', 'tsx', path.join(APP_ROOT, 'scripts/validate-sample-quality.ts'),
          '--strict', '--require-clean-subject', '--json',
        ]);
        fs.writeFileSync(args[6], JSON.stringify(captured));
        return { pid: 0, status: 0, signal: null, output: [], stdout: '', stderr: '' };
      });
      try {
        const live = liveReceiptFixture(currentSubjectCommit());
        expect(() => withAuditInputs(tampered, live, runInstrumentQualityAudit)).toThrow(
          /does not match canonical decoded recomputation; .*\$\.totals\.waivedIssues: count=1, maxAbsoluteDelta=1, tolerance=0, representative=\$\.totals\.waivedIssues, supplied=1, recomputed=0/,
        );
        expect(decode).toHaveBeenCalledTimes(1);
      } finally {
        decode.mockReset();
      }
    });
  });
});

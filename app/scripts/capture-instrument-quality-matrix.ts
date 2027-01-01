#!/usr/bin/env npx tsx

/**
 * Render the entire plan in Chromium's OfflineAudioContext. Browser modules
 * come from the same clean checkout as the Node evaluator and sample bank.
 * The live AudioWorklet smoke separately exercises device-clock capture.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, type Page } from '@playwright/test';
import { createServer } from 'vite';

import {
  buildDryPcmMatrixPlan,
  MATRIX_PCM_ARTIFACT_FORMAT,
  runDryPcmMatrix,
  type DryPcmCapture,
  type DryPcmMatrixCase,
  type DryPcmMatrixReport,
} from './instrument-quality-matrix';
import { parseMatrixScope } from './instrument-quality-matrix-cli';
import {
  INSTRUMENT_QUALITY_APP_ROOT,
  instrumentQualityEvaluatorDiffersFromCommit,
  instrumentQualityEvaluatorTreeSha256,
  instrumentQualityHeadCommit,
  instrumentQualitySha256File,
  instrumentQualitySubjectTreeStatus,
} from './instrument-quality-provenance';

const ADAPTER = 'e2e/dry-pcm-offline-adapter.ts';

function assertClean(commit: string) {
  const status = instrumentQualitySubjectTreeStatus();
  if (status || instrumentQualityHeadCommit() !== commit || instrumentQualityEvaluatorDiffersFromCommit(commit)) {
    throw Error(`Matrix capture requires a clean, unchanged checkout of ${commit}.\n${status}`);
  }
}

async function capture(page: Page, plan: DryPcmMatrixCase): Promise<DryPcmCapture> {
  const captureAttemptId = randomUUID();
  const result = await page.evaluate(async ({ plan, adapter }) => {
    const module: typeof import('../e2e/dry-pcm-offline-adapter') = await import(adapter);
    return module.renderOffline(plan);
  }, { plan, adapter: '/' + ADAPTER });
  const bytes = Buffer.from(result.data, 'base64');
  const frames = Math.round(plan.durationSeconds * plan.sampleRate);
  if (bytes.byteLength !== frames * 8 || result.frames !== frames || result.sampleRate !== plan.sampleRate) {
    throw Error(`Invalid stereo PCM geometry for ${plan.id}`);
  }
  return {
    captureAttemptId,
    sampleRate: result.sampleRate,
    channels: [
      new Float32Array(bytes.buffer, bytes.byteOffset, frames),
      new Float32Array(bytes.buffer, bytes.byteOffset + frames * 4, frames),
    ],
    frameCount: frames,
    capturedFrameCount: result.frames,
    maxRenderFrameDrift: Math.abs(result.frames - frames),
  };
}

async function main() {
  const { profiles, reportPath, pcmArtifactRoot, help } = parseMatrixScope(process.argv.slice(2));
  if (help) {
    console.log('Usage: npm run audit:instrument-quality:matrix:capture -- [--instrument <profile-id>] [--report <path>] [--pcm-root <path>]');
    return;
  }
  const commit = instrumentQualityHeadCommit();
  assertClean(commit);
  if (profiles.length === 1 && existsSync(reportPath)) {
    const previous = JSON.parse(readFileSync(reportPath, 'utf8')) as DryPcmMatrixReport;
    if (previous.profileCount !== 1 || previous.results[0]?.instrumentId !== profiles[0].id) {
      throw Error(`Refusing to overwrite a different matrix at ${reportPath}`);
    }
  }
  const plan = buildDryPcmMatrixPlan(profiles);
  const cacheDir = mkdtempSync(path.join(tmpdir(), 'keyboardia-matrix-'));
  const server = await createServer({
    configFile: false, root: INSTRUMENT_QUALITY_APP_ROOT, cacheDir, appType: 'custom', logLevel: 'warn',
    server: { host: '127.0.0.1', port: 0, hmr: false },
    optimizeDeps: { include: ['tone'] },
  });
  try {
    // No app boot, real-time transport, service worker, or stale remote assets.
    server.middlewares.use((req, res, next) => {
      if (req.url !== '/') return next();
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><title>Keyboardia dry PCM matrix</title>');
    });
    await server.listen();
    const address = server.httpServer?.address();
    if (!address || typeof address === 'string') throw Error('No local matrix server address');
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.goto(`http://127.0.0.1:${address.port}/`);
      const provenance = {
        subjectCommit: commit,
        evaluatorCommit: commit,
        evaluatorTreeSha256: instrumentQualityEvaluatorTreeSha256(),
        generatedAt: new Date().toISOString(),
        runtime: { node: process.version, platform: process.platform, arch: process.arch },
        capture: {
          mode: 'offline' as const,
          adapter: ADAPTER,
          adapterSha256: instrumentQualitySha256File(path.join(INSTRUMENT_QUALITY_APP_ROOT, ADAPTER)),
          artifactFormat: MATRIX_PCM_ARTIFACT_FORMAT,
        },
        browser: {
          name: 'chromium', version: browser.version(), userAgent: await page.evaluate(() => navigator.userAgent),
        },
      };
      console.log(`Rendering ${plan.length} cases in Chromium ${browser.version()} at ${commit}`);
      // Start the next independent render while Node analyses this one.
      // Keep at most one pending capture, without sharing any audio graph.
      let index = 0;
      let pending = capture(page, plan[index]);
      const report = await runDryPcmMatrix({
        provenance,
        profiles,
        pcmArtifactRoot,
        async capture(row) {
          if (row.id !== plan[index].id) throw Error(`Unexpected capture order at ${row.id}`);
          const result = await pending;
          if (errors.length) throw Error(`Browser error during ${row.id}: ${errors.join('\n')}`);
          if (++index < plan.length) pending = capture(page, plan[index]);
          if (index % 50 === 0 || index === plan.length) console.log(`${index}/${plan.length} ${row.id}`);
          return result;
        },
      });
      assertClean(commit);
      mkdirSync(path.dirname(reportPath), { recursive: true });
      writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
      const failures = report.results.filter(row => row.fatalFindings.length || row.evidenceGaps.length);
      console.log(`Wrote ${report.capturedCaseCount} cases to ${reportPath}. ${failures.length} cases with findings or gaps.`);
      for (const row of failures) {
        console.error(row.caseId, ...[...row.fatalFindings, ...row.evidenceGaps].map(issue => issue.code));
      }
      if (failures.length) process.exitCode = 1;
    } finally {
      await browser.close();
    }
  } finally {
    await server.close();
    rmSync(cacheDir, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});

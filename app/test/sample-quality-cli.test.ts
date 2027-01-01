import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

// Keep the fixture under the checkout for the CLI's Git subject check.
function filteredAudit(referenceGain: number | null) {
  fs.mkdirSync('test-results', { recursive: true });
  const root = fs.mkdtempSync(path.resolve('test-results/sample-filter-'));
  try {
    const sample = { file: 'note.mp3', note: 60, velocityMin: 51, velocityMax: 100 };
    for (const id of referenceGain === null ? ['selected'] : ['piano', 'selected']) {
      const directory = path.join(root, 'public/instruments', id);
      fs.mkdirSync(directory, { recursive: true });
      fs.copyFileSync('public/instruments/piano/C4-mf.mp3', path.join(directory, sample.file));
      fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({
        id, name: id, playableRange: { min: 56, max: 62 },
        gainDb: id === 'piano' ? referenceGain : 0,
        // This missing soft layer must not participate in a MIDI-90 reference.
        samples: id === 'piano'
          ? [{ ...sample, file: 'unused.mp3', velocityMin: 0, velocityMax: 50 }, sample]
          : [sample],
      }));
    }
    const result = spawnSync(process.execPath, [
      '--import', 'tsx', path.resolve('scripts/validate-sample-quality.ts'),
      '--instrument', 'selected', '--no-baseline', '--json', 'report.json', '--markdown', 'report.md',
    ], { cwd: root, encoding: 'utf8' });
    const output = path.join(root, 'report.json');
    expect(fs.existsSync(output), result.stderr).toBe(true);
    return { status: result.status, report: JSON.parse(fs.readFileSync(output, 'utf8')) };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

it('uses the piano loudness reference without adding it to a filtered report', () => {
  const { status, report } = filteredAudit(0);
  expect(status).toBe(0);
  expect(report.totals).toMatchObject({ instruments: 1, samples: 1, files: 1, errors: 0 });
  expect(report.samples).toMatchObject([{ instrumentId: 'selected' }]);
  expect(report.instruments).toMatchObject([{ id: 'selected', rangeOverextensions: 0, rangeOverextensionSemitones: 4 }]);
});

it('still fails if the reference differs in level or is absent', () => {
  const mismatch = filteredAudit(5);
  expect(mismatch.status).toBe(1);
  expect(mismatch.report.issues).toContainEqual(expect.objectContaining({
    code: 'TONAL_LOUDNESS_MISMATCH', instrumentId: 'selected', value: -5,
  }));
  const missing = filteredAudit(null);
  expect(missing.status).toBe(1);
  expect(missing.report.issues).toContainEqual(expect.objectContaining({ code: 'LOUDNESS_REFERENCE_MISSING' }));
});

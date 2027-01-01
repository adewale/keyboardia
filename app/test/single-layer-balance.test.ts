import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { beforeRootTrims } from '../scripts/expression-calibration';
import { adjacentNoteSteps } from '../scripts/render-dynamic-transition';
import { measureDynamicTransitions } from '../scripts/sample-dynamic-transition';
import { checkVelocityBankReport, compareVelocityBankReports } from '../scripts/velocity-bank';

it.each([['acoustic-guitar', 81], ['kalimba', 61]] as const)(
  '%s reduces an attack discontinuity without introducing a new full-note step', async (id, fromMidi) => {
    const directory = mkdtempSync(join(tmpdir(), 'single-layer-balance-'));
    try {
      cpSync(join('public/instruments', id), directory, { recursive: true });
      const path = join(directory, 'manifest.json');
      const { bank } = beforeRootTrims(id, readFileSync(path, 'utf8'));
      writeFileSync(path, JSON.stringify(bank));
      const original = await measureDynamicTransitions(id, 44100, directory);
      const delivered = await measureDynamicTransitions(id, 44100);
      checkVelocityBankReport(delivered);
      const comparison = compareVelocityBankReports(original, delivered);
      expect(comparison.attack.introduced).toEqual([]);
      expect(comparison.body.introduced).toEqual([]);
      const steps = (report: typeof original) => adjacentNoteSteps(report.rows)
        .filter(step => step.fromMidi === fromMidi).map(step => step.attackDb);
      expect(steps(original)).toHaveLength(2);
      expect(Math.min(...steps(original))).toBeGreaterThanOrEqual(3);
      expect(Math.max(...steps(delivered))).toBeLessThan(3);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 60_000,
);

import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { beforeRootTrims } from '../scripts/expression-calibration';
import { beforeGuitarDynamics } from '../scripts/guitar-dynamics';
import { adjacentNoteSteps } from '../scripts/render-dynamic-transition';
import { measureDynamicTransitions } from '../scripts/sample-dynamic-transition';
import { checkVelocityBankReport, compareVelocityBankReports } from '../scripts/velocity-bank';

it.each([['acoustic-guitar', 81], ['kalimba', 61]] as const)(
  '%s reduces an attack discontinuity without introducing a new full-note step', async (id, fromMidi) => {
    const directory = mkdtempSync(join(tmpdir(), 'single-layer-balance-'));
    try {
      cpSync(join('public/instruments', id), directory, { recursive: true });
      const path = join(directory, 'manifest.json');
      const text = readFileSync(path, 'utf8');
      const { bank } = beforeRootTrims(id, text);
      writeFileSync(path, JSON.stringify(bank));
      const original = await measureDynamicTransitions(id, 44100, directory);
      // The original single-take contract compares velocities 89 and 90.
      // Remove only the new quiet pair (entirely below 40) to request
      // the same two velocities at every key. Keep the delivered key trims.
      const current = JSON.parse(text);
      if (id === 'acoustic-guitar') {
        const { keyBalanceDb } = current;
        delete current.keyBalanceDb;
        beforeGuitarDynamics(current);
        current.keyBalanceDb = keyBalanceDb;
      }
      writeFileSync(path, JSON.stringify(current));
      const delivered = await measureDynamicTransitions(id, 44100, directory);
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

it('keeps the full guitar crossfade continuous through the former 50 to 51 key jump', async () => {
  const root = mkdtempSync(join(tmpdir(), 'guitar-crossfade-'));
  try {
    const id = 'acoustic-guitar';
    cpSync(join('public/instruments', id), root, { recursive: true });
    const path = join(root, 'manifest.json');
    const bank = JSON.parse(readFileSync(path, 'utf8'));
    bank.playableRange = { min: 50, max: 51 };
    writeFileSync(path, JSON.stringify(bank));
    const delivered = await measureDynamicTransitions(id, 44100, root, undefined, true);
    const steps = adjacentNoteSteps(delivered.rows);
    expect(steps).toHaveLength(127);
    expect(delivered.rows[0].fade).toMatchObject({ first: 7, last: 40 });
    expect(delivered.summary.minStereoStepDb).toBeGreaterThan(0);
    for (const step of steps) {
      expect(Math.max(step.attackDb, step.bodyDb!, step.stereoDb, step.monoDb)).toBeLessThan(3);
    }
    delete bank.keyBalanceDb;
    writeFileSync(path, JSON.stringify(bank));
    const control = await measureDynamicTransitions(id, 44100, root, undefined, true);
    expect(adjacentNoteSteps(control.rows).some(s => s.bodyDb! >= 3)).toBe(true);
    const damaged = structuredClone(delivered);
    damaged.rows[0].fade!.excessRadians = .1;
    expect(() => compareVelocityBankReports(delivered, damaged)).toThrow(/interrupted/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

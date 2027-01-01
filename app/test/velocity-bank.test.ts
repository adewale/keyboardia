import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { measureDynamicTransitions } from '../scripts/sample-dynamic-transition';
import { checkVelocityBankReport, compareVelocityBankReports, measureVelocityBank } from '../scripts/velocity-bank';

it('discovers local banks and writes both rates with the exact per-note measurements behind each summary', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'velocity-bank-'));
  try {
    const root = join(directory, 'instruments');
    const output = join(directory, 'reports');
    for (const id of ['808-hihat-closed', '808-clap']) {
      cpSync(join('public/instruments', id), join(root, id), { recursive: true });
      const path = join(root, id, 'manifest.json');
      const manifest = JSON.parse(readFileSync(path, 'utf8'));
      writeFileSync(path, JSON.stringify({ ...manifest, playableRange: { min: 73, max: 73 } }));
    }
    writeFileSync(join(root, 'LICENSE.md'), 'Not a bank');
    const result = await measureVelocityBank(['--bank-root', root, '--output', output]);
    expect(result.engine).toBe('node');
    expect(JSON.parse(readFileSync(join(output, 'summary.json'), 'utf8'))).toEqual(result);
    expect(readdirSync(output).sort()).toEqual([
      '808-clap-44100.json', '808-clap-48000.json', '808-hihat-closed-44100.json', '808-hihat-closed-48000.json', 'summary.json',
    ]);
    expect(result.reports).toHaveLength(4);
    for (const report of result.reports) {
      const { instrumentId, sampleRate, summary } = report;
      const detail = JSON.parse(readFileSync(join(output, instrumentId + '-' + sampleRate + '.json'), 'utf8'));
      expect(detail).toMatchObject({ instrumentId, sampleRate, summary });
      expect(summary).toMatchObject({ notes: 1, bypassSweeps: 1, renders: 2 });
      expect(detail.rows[0]).toMatchObject({ midi: 73, split: null, points: [{ velocity: 89 }, { velocity: 90 }] });
    }
    const subset = await measureVelocityBank(['--bank-root', root, '--compare', output, '808-hihat-closed']);
    expect(subset.reports).toHaveLength(2);
    for (const { summary, comparison } of subset.reports) {
      // The last closed hat ends before 125 ms. It is valid percussive PCM,
      // but cannot be counted as a measured sustained body.
      expect(summary).toMatchObject({ silentBodySteps: 1, minBodyStepDb: null });
      expect(comparison).toMatchObject({ peakHeadroomChangeDb: 0, mono: { previousMaxDb: null } });
    }
    await expect(measureVelocityBank(['--bank-root', root, '--compare', output, '--output', output]))
      .rejects.toThrow(/separate comparison/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('compares matched steps and headroom without trusting totals, ordinal take numbers or stale summaries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'velocity-compare-'));
  try {
    const id = 'kalimba';
    const directory = join(root, id);
    cpSync(join('public/instruments', id), directory, { recursive: true });
    const path = join(directory, 'manifest.json');
    const bank = JSON.parse(readFileSync(path, 'utf8'));
    bank.playableRange = { min: 59, max: 61 };
    writeFileSync(path, JSON.stringify(bank));
    const output = join(root, 'reports');
    await measureVelocityBank(['--bank-root', root, '--output', output, id]);
    const report: Parameters<typeof compareVelocityBankReports>[0] =
      JSON.parse(readFileSync(join(output, id + '-44100.json'), 'utf8'));
    for (const field of ['upperVariant', 'lowerVariant', 'root', 'midi'] as const) {
      const changed = structuredClone(report);
      changed.rows[0][field]++;
      expect(() => compareVelocityBankReports(changed, report)).toThrow(/take or velocity coverage/);
    }
    const lostStrike = structuredClone(report);
    lostStrike.rows[0].points.pop();
    expect(() => compareVelocityBankReports(lostStrike, report)).toThrow(/take or velocity coverage/);
    for (const change of [{ browser: 'webkit' }, { version: 'older' }, { sampleRate: 48000 }, { instrumentId: 'piano' }]) {
      expect(() => compareVelocityBankReports({ ...report, ...change }, report)).toThrow(/engine/);
    }
    const interrupted = structuredClone(report);
    interrupted.rows[0].angularExcessRadians = .05;
    expect(() => compareVelocityBankReports(interrupted, report)).toThrow(/interrupted velocity arc/);
    Reflect.deleteProperty(interrupted.rows[0], 'angularExcessRadians');
    expect(() => compareVelocityBankReports(interrupted, report)).toThrow(/Missing or interrupted/);
    for (const field of ['peakDbfs', 'unityPeakDbfs'] as const) {
      const louder = structuredClone(report);
      louder.rows[0].points[0][field] = 1 + Math.max(...report.rows.flatMap(r => r.points.map(p => p[field])));
      expect(() => compareVelocityBankReports(report, louder)).toThrow(/headroom/);
    }
    for (const [channel, field] of [['attack', 'attackDb'], ['body', 'bodyDb']] as const) {
      const left = structuredClone(report);
      const right = structuredClone(report);
      // One flag moves to a different key. Identical totals obscure the trade.
      for (const row of [...left.rows, ...right.rows]) row.points[0][field] = -20;
      left.rows[0].points[0][field] = -24;
      right.rows[2].points[0][field] = -24;
      const comparison = compareVelocityBankReports(left, right)[channel];
      expect(comparison.previousStepsAtLeast3Db).toEqual(comparison.currentStepsAtLeast3Db);
      expect(comparison.removedStepsAtLeast3Db).toBe(1);
      expect(comparison.introduced).toMatchObject([{ fromMidi: 60, toMidi: 61, previousDb: 0 }]);
    }
    const missingBody = structuredClone(report);
    missingBody.rows[0].points[0].bodyDb = null;
    expect(() => compareVelocityBankReports(report, missingBody)).toThrow(/body coverage/);
    for (const [channel, field] of [['mono', 'rmsDb'], ['stereo', 'stereoRmsDb']] as const) {
      const left = structuredClone(report);
      left.rows[0].points[0][field] += 8;
      const right = structuredClone(report);
      right.rows[2].points[0][field] += 6;
      expect(() => compareVelocityBankReports(left, right)).toThrow(/New .* step/);
      expect(compareVelocityBankReports(left, report)[channel].removedStepsAtLeast3Db).toBe(1);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('rejects invalid or duplicate selections before decoding any bank', async () => {
  await expect(measureVelocityBank(['--browser', 'none'])).rejects.toThrow(/browser/);
  await expect(measureVelocityBank(['../alto-sax'])).rejects.toThrow(/instrument IDs/);
  await expect(measureVelocityBank(['flute', 'flute'])).rejects.toThrow(/distinct/);
});

describe.each([['acoustic-snare', 38], ['clarinet', 77]] as const)('%s velocity gate', (id, midi) => {
  // Each case owns its files and performs exactly one dual-rate sweep.
  // An interrupted control must not corrupt the next case's fixture.
  async function check(mode: 'delivered' | 'overload' | 'uncompensated') {
    const root = mkdtempSync(join(tmpdir(), 'velocity-gate-'));
    try {
      const directory = join(root, id);
      cpSync(join('public/instruments', id), directory, { recursive: true });
      const path = join(directory, 'manifest.json');
      const bank = JSON.parse(readFileSync(path, 'utf8'));
      bank.playableRange = { min: midi, max: midi };
      bank.samples = bank.samples.filter((s: { note: number }) => s.note === midi);
      if (mode === 'overload') bank.gainDb = (bank.gainDb ?? 0) + 36;
      if (mode === 'uncompensated') {
        delete bank.velocityBlend;
        if (id === 'acoustic-snare') delete bank.velocityCrossfade;
      }
      writeFileSync(path, JSON.stringify(bank));
      return await measureVelocityBank(['--bank-root', root, '--check', id]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  it('passes both delivered rates', async () => {
    const result = await check('delivered');
    expect(result.reports.map(r => r.sampleRate)).toEqual([44100, 48000]);
  });
  it('rejects an overloaded peak', async () => {
    await expect(check('overload')).rejects.toThrow(/peak outside limits/);
  });
  it('rejects an abrupt switch or an uncompensated blend', async () => {
    await expect(check('uncompensated')).rejects.toThrow(/Velocity step/);
  });
});

it('keeps the kalimba filter bypass even between keys and detects the prior level jump', async () => {
  const root = mkdtempSync(join(tmpdir(), 'velocity-adjacent-'));
  try {
    const id = 'kalimba';
    const directory = join(root, id);
    cpSync(join('public/instruments', id), directory, { recursive: true });
    const path = join(directory, 'manifest.json');
    const bank = JSON.parse(readFileSync(path, 'utf8'));
    bank.playableRange = { min: 59, max: 64 };
    const check = () => {
      writeFileSync(path, JSON.stringify(bank));
      return measureVelocityBank(['--bank-root', root, '--check', id]);
    };
    const result = await check();
    for (const { summary } of result.reports) expect(summary.maxAdjacentNoteStepDb).toBeLessThan(3);
    delete bank.samples.find((s: { note: number }) => s.note === 63).gainDb;
    await expect(check()).rejects.toThrow(/Neighboring note step/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('rejects adjacent unison cancellation even when individual clarinet strikes get louder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'velocity-unison-'));
  try {
    const id = 'clarinet';
    const directory = join(root, id);
    const output = join(root, 'reports');
    cpSync(join('public/instruments', id), directory, { recursive: true });
    const path = join(directory, 'manifest.json');
    const bank = JSON.parse(readFileSync(path, 'utf8'));
    bank.playableRange = { min: 70, max: 70 };
    bank.samples = bank.samples.filter((s: { note: number }) => s.note === 70);
    const run = (...args: string[]) => {
      writeFileSync(path, JSON.stringify(bank));
      return measureVelocityBank(['--bank-root', root, id, ...args]);
    };

    // With the old mid-blend polarity switch the v94/95 correlation was
    // below -0.999 at both rates, despite every RMS step being positive.
    const paired = await run('--check');
    for (const { summary } of paired.reports) expect(summary.minAdjacentCorrelation).toBeGreaterThan(.9);

    // Isolate the two raw takes at the same boundary. Each is a valid
    // single strike, but their opposite phases make a poor unison.
    delete bank.velocityBlend;
    delete bank.velocityCrossfade;
    delete bank.velocityBalanceDb; // The negative control has no velocity fade to calibrate.
    bank.samples = bank.samples.filter((s: { velocityMax: number }) => s.velocityMax >= 94);
    bank.samples[0].velocityMin = 0;
    const control = await run('--output', output);
    for (const { sampleRate, summary } of control.reports) {
      expect(summary.minStepDb).toBeGreaterThan(0);
      expect(summary.maxStepDb).toBeLessThan(1);
      expect(summary.minAdjacentCorrelation).toBeLessThan(-.9);
      const { rows } = JSON.parse(readFileSync(join(output, id + '-' + sampleRate + '.json'), 'utf8'));
      expect(rows[0]).toMatchObject({ midi: 70, split: 94, minAdjacentCorrelationVelocity: 95 });
    }
    await expect(run('--check')).rejects.toThrow(/Adjacent velocity cancellation/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([44100, 48000])('keeps conflicting finger bass round-robin pairs aligned at %i Hz', async rate => {
  const root = mkdtempSync(join(tmpdir(), 'velocity-cycle-'));
  try {
    const id = 'finger-bass';
    const directory = join(root, id);
    cpSync(join('public/instruments', id), directory, { recursive: true });
    const path = join(directory, 'manifest.json');
    const bank = JSON.parse(readFileSync(path, 'utf8'));
    bank.playableRange = { min: 35, max: 37 };
    bank.samples = bank.samples.filter((s: { note: number }) => s.note === 36);
    writeFileSync(path, JSON.stringify(bank));
    // The cross-pair constraints form an inconsistent cycle. Resolving
    // them before the two paired variants caused a 0.54 dB reversal at 31.
    const report = await measureDynamicTransitions(id, rate, directory);
    checkVelocityBankReport(report);
    expect(report.sampleRate).toBe(rate);
    expect(report.summary.sweeps).toBe(18);
    expect(report.summary.minStepDb).toBeGreaterThan(0);
    expect(report.summary.minAdjacentCorrelation).toBeGreaterThan(.8);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it('isolates a transposed key with every layer pair at both rates and labels the limited coverage', async () => {
  const output = mkdtempSync(join(tmpdir(), 'velocity-key-'));
  try {
    const id = 'acoustic-snare';
    writeFileSync(join(output, 'summary.json'), 'original');
    const { reports } = await measureVelocityBank([id, '--midi', '29', '--check', '--output', output]);
    expect(readFileSync(join(output, 'summary.json'), 'utf8')).toBe('original');
    expect(JSON.parse(readFileSync(join(output, id + '-midi-29-summary.json'), 'utf8')).reports).toEqual(reports);
    expect(reports.map(r => r.sampleRate)).toEqual([44100, 48000]);
    for (const { sampleRate, summary } of reports) {
      expect(summary).toMatchObject({
        scope: 'key-only', midi: 29, notes: 1, sweeps: 12, maxAdjacentNoteStepDb: null,
      });
      const detail = JSON.parse(readFileSync(join(output, id + '-midi-29-' + sampleRate + '.json'), 'utf8'));
      expect(detail.summary).toEqual(summary);
      expect(detail.rows).toEqual([31, 63, 95].flatMap(split => [0, 1, 2, 3].map(variant =>
        expect.objectContaining({ midi: 29, root: 38, split, variant }))));
    }
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

it('requires a single explicit instrument and a playable integer MIDI key', async () => {
  await expect(measureVelocityBank(['--midi', '60'])).rejects.toThrow(/one instrument/);
  await expect(measureVelocityBank(['--midi', '60', 'flute', 'piano'])).rejects.toThrow(/one instrument/);
  await expect(measureVelocityBank(['--midi', '60.5', 'flute'])).rejects.toThrow(/--midi/);
  await expect(measureVelocityBank(['--midi', '22', 'acoustic-snare'])).rejects.toThrow(/outside playable range/);
});

it('renders every playable velocity for single-layer keys and keeps the normal bypass reports intact', async () => {
  const output = mkdtempSync(join(tmpdir(), 'velocity-dense-'));
  try {
    const args = ['--full-velocity', '--midi', '56', 'kalimba'];
    const results = await measureVelocityBank([...args, '--output', output]);
    expect(readdirSync(output).sort()).toEqual([
      'kalimba-full-velocity-midi-56-44100.json', 'kalimba-full-velocity-midi-56-48000.json',
      'kalimba-full-velocity-midi-56-summary.json',
    ]);
    for (const { sampleRate, summary } of results.reports) {
      expect(summary).toMatchObject({ fullVelocity: true, notes: 1, renders: 127 });
      expect(summary.minStepDb).toBeGreaterThan(0);
      const report: Parameters<typeof compareVelocityBankReports>[0] =
        JSON.parse(readFileSync(join(output, 'kalimba-full-velocity-midi-56-' + sampleRate + '.json'), 'utf8'));
      expect(report.rows[0].points.map(p => p.velocity)).toEqual(Array.from({ length: 127 }, (_, i) => i + 1));
      // The dry voice can exceed full scale before track and master gain.
      // Standalone checks must still expose this. A matched comparison
      // rejects any *new* crossing, even below the old worst peak.
      const overloaded = structuredClone(report);
      overloaded.rows[0].points[126].peakDbfs = 1;
      overloaded.summary.maxPeakDbfs = 1;
      expect(() => checkVelocityBankReport(overloaded)).toThrow(/peak outside limits/);
      expect(compareVelocityBankReports(report, report).peakHeadroomChangeDb).toEqual(0);
      const clipped = structuredClone(overloaded);
      clipped.rows[0].points[0].peakDbfs = .1;
      expect(() => compareVelocityBankReports(overloaded, clipped)).toThrow(/New full-scale/);
      const interrupted = structuredClone(report);
      interrupted.rows[0].minAdjacentCorrelation = .9;
      expect(() => compareVelocityBankReports(report, interrupted)).toThrow(/interrupted/);
      const missing = structuredClone(report);
      missing.rows[0].points.pop();
      expect(() => compareVelocityBankReports(missing, missing)).toThrow(/interrupted/);
    }
    const matched = await measureVelocityBank([...args, '--compare', output]);
    expect(matched.reports.map(r => r.comparison?.peakHeadroomChangeDb)).toEqual([0, 0]);
    await expect(measureVelocityBank(['--full-velocity'])).rejects.toThrow(/explicit/);
    await expect(measureVelocityBank(['--full-velocity', 'alto-sax'])).rejects.toThrow(/single layer/);
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}, 60_000);

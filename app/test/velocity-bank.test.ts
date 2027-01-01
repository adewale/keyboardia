import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { measureVelocityBank } from '../scripts/velocity-bank';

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
    const subset = await measureVelocityBank(['--bank-root', root, '808-hihat-closed']);
    expect(subset.reports).toHaveLength(2);
    for (const { summary } of subset.reports) {
      // The last closed hat ends before 125 ms. It is valid percussive PCM,
      // but cannot be counted as a measured sustained body.
      expect(summary).toMatchObject({ silentBodySteps: 1, minBodyStepDb: null });
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('rejects invalid or duplicate selections before decoding any bank', async () => {
  await expect(measureVelocityBank(['--browser', 'none'])).rejects.toThrow(/browser/);
  await expect(measureVelocityBank(['../alto-sax'])).rejects.toThrow(/instrument IDs/);
  await expect(measureVelocityBank(['flute', 'flute'])).rejects.toThrow(/distinct/);
});

it('checks delivered peaks and rejects both an abrupt drum switch and an uncompensated blend', async () => {
  const root = mkdtempSync(join(tmpdir(), 'velocity-gate-'));
  try {
    for (const [id, midi] of [['acoustic-snare', 38], ['clarinet', 77]] as const) {
      const directory = join(root, id);
      cpSync(join('public/instruments', id), directory, { recursive: true });
      const path = join(directory, 'manifest.json');
      const bank = JSON.parse(readFileSync(path, 'utf8'));
      bank.playableRange = { min: midi, max: midi };
      bank.samples = bank.samples.filter((s: { note: number }) => s.note === midi);
      const check = () => {
        writeFileSync(path, JSON.stringify(bank));
        return measureVelocityBank(['--bank-root', root, '--check', id]);
      };
      const result = await check();
      expect(result.reports.map(r => r.sampleRate)).toEqual([44100, 48000]);
      bank.gainDb = (bank.gainDb ?? 0) + 36;
      await expect(check()).rejects.toThrow(/peak outside limits/);
      bank.gainDb -= 36;
      delete bank.velocityBlend;
      if (id === 'acoustic-snare') delete bank.velocityCrossfade;
      await expect(check()).rejects.toThrow(/Velocity step/);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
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

it('keeps the finger bass round-robin pairs aligned when other pairings conflict at 48 kHz', async () => {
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
    const { reports } = await measureVelocityBank(['--bank-root', root, '--check', id]);
    expect(reports.map(r => r.sampleRate)).toEqual([44100, 48000]);
    for (const { summary } of reports) {
      expect(summary.sweeps).toBe(18);
      expect(summary.minStepDb).toBeGreaterThan(0);
      expect(summary.minAdjacentCorrelation).toBeGreaterThan(.8);
    }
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

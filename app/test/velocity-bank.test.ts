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

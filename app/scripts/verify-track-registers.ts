/**
 * Run with node --import tsx scripts/verify-track-registers.ts from app/.
 * Render one isolated, unpitched-by-the-user step through each bass engine.
 * Hold the gate for 600 ms to distinguish low fundamentals from transients.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { SCHEDULER_BASE_MIDI_NOTE } from '../src/audio/constants';
import { midiToFrequency } from '../src/audio/instrument-ranges';
import { DEFAULT_MIDI_VELOCITY } from '../src/shared/constants';
import { INSTRUMENT_GROUPS } from '../src/shared/instrument-catalog';
import { createDefaultTrack } from '../src/shared/state-mutations';
import { buildDryPcmMatrixPlan } from './instrument-quality-matrix';
import { matrixPitch } from './matrix-pitch-evidence';

// Growlybass is written an octave above its sounding pitch. Comparing raw
// cents catches octave mistakes that a pitch-class comparison would hide.
const soundingC2 = new Set([
  'sampled:slap-bass', 'subbass', 'synth:sub', 'advanced:sub-bass', 'tone:membrane-kick',
]);
const ids = [...INSTRUMENT_GROUPS.bass.instruments.map(voice => voice.id), 'tone:membrane-kick'];
const canonical = buildDryPcmMatrixPlan().filter(row => row.family === 'canonical');
const cacheDir = mkdtempSync(join(tmpdir(), 'keyboardia-registers-'));
const server = await createServer({
  configFile: false, appType: 'custom', logLevel: 'warn', cacheDir,
  server: { host: '127.0.0.1', port: 0, hmr: false },
  optimizeDeps: { include: ['tone'] },
});
try {
  server.middlewares.use((req, res, next) => {
    if (req.url !== '/') return next();
    res.setHeader('Content-Type', 'text/html');
    res.end('<!doctype html><title>Bass register check</title>');
  });
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') throw Error('Missing local audio server');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${address.port}/`);
    for (const id of ids) {
      const row = canonical.find(candidate => candidate.instrumentId === id);
      if (!row) throw Error('Missing matrix fixture for ' + id);
      const track = createDefaultTrack('probe', id, id, 0);
      const midi = SCHEDULER_BASE_MIDI_NOTE + track.transpose;
      const targetMidi = soundingC2.has(id) ? 36 : 48;
      const note = { midi, targetMidi, startSeconds: 0.1, gateSeconds: 0.6, velocity: DEFAULT_MIDI_VELOCITY };
      const pcm = await page.evaluate(async plan => {
        const adapter = '/e2e/dry-pcm-offline-adapter.ts';
        const { renderOffline }: typeof import('../e2e/dry-pcm-offline-adapter') = await import(adapter);
        return renderOffline(plan);
      }, { ...row, durationSeconds: 1.8, notes: [note] });
      const bytes = Buffer.from(pcm.data, 'base64');
      const channel = new Float32Array(bytes.buffer, bytes.byteOffset, pcm.frames);
      const pitch = matrixPitch(id, channel, pcm.sampleRate, targetMidi,
        Math.round(note.startSeconds * pcm.sampleRate), Math.round((note.startSeconds + note.gateSeconds) * pcm.sampleRate) - 1);
      if (!pitch || pitch.rawCents === null || !Number.isFinite(pitch.rawCents) ||
          !(pitch.confidence >= 0.8) || Math.abs(pitch.rawCents) > 25) {
        throw Error(`${id} expected MIDI ${targetMidi}, observed ${JSON.stringify(pitch)}`);
      }
      const hz = midiToFrequency(targetMidi) * 2 ** (pitch.rawCents / 1200);
      console.log(`${id} transpose ${track.transpose}, ${hz.toFixed(2)} Hz, confidence ${pitch.confidence.toFixed(2)}`);
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
  rmSync(cacheDir, { recursive: true, force: true });
}

/**
 * Optional end-to-end GM check using a local FluidSynth and SoundFont.
 * Each file has one isolated attack. The reference is a format-0 file
 * written by midi-file, independently of Keyboardia's format-1 encoder.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeMidi, type MidiEvent } from 'midi-file';
import { VALID_SAMPLE_IDS } from '../src/shared/instrument-catalog';
import { encodeMidi } from '../src/shared/midi-core';

const [soundfont, synth = 'fluidsynth'] = process.argv.slice(2);
if (!soundfont) throw new Error('Provide a local General MIDI SoundFont (.sf2) and optionally a FluidSynth path.');

// Check against the published instrument tables, independently of both
// the production map and the encoder's pitched/percussion classification.
const spec = readFileSync(new URL('../../docs/MIDI-MAPPINGS.md', import.meta.url), 'utf8');
const references = new Map<string, { program?: number; key: number }>();
let drums = false;
for (const line of spec.split('\n')) {
  if (line.startsWith('## ')) drums = line.startsWith('## Drums ');
  const row = line.match(/^\| (\d+) \| [^|]+ \| (.+) \|$/);
  if (!row) continue;
  const number = Number(row[1]);
  for (const [, id] of row[2].matchAll(/`([^`]+)`/g)) {
    if (!VALID_SAMPLE_IDS.has(id) || references.has(id)) throw new Error(`Unexpected mapping for ${id}.`);
    references.set(id, drums
      ? { key: number }
      : { program: number, key: id === 'sampled:slap-bass' ? 48 : 60 });
  }
}
for (const id of VALID_SAMPLE_IDS) {
  if (!references.has(id)) throw new Error(`Missing GM reference for ${id}.`);
}

const dir = mkdtempSync(join(tmpdir(), 'keyboardia-gm-'));
const midi = join(dir, 'note.mid');
const pcm = join(dir, 'render.raw');

function render(bytes: Uint8Array) {
  writeFileSync(midi, bytes);
  execFileSync(synth, [
    '-ni', '-R0', '-C0', '-r', '22050', '-T', 'raw', '-O', 's16', '-E', 'little',
    '-F', pcm, soundfont, midi,
  ], { timeout: 15000, stdio: 'pipe', env: { ...process.env, OMP_NUM_THREADS: '1' } });
  const audio = readFileSync(pcm);
  let peak = 0;
  for (let i = 0; i < audio.length; i += 2) peak = Math.max(peak, Math.abs(audio.readInt16LE(i)));
  if (peak < 32) throw new Error('No audible signal above the dither floor.');
  return audio;
}

function reference(program: number | undefined, noteNumber: number) {
  const channel = program === undefined ? 9 : 0;
  const events: MidiEvent[] = [];
  if (program !== undefined) {
    events.push({ type: 'programChange', channel, programNumber: program - 1, deltaTime: 0 });
  }
  events.push(
    { type: 'controller', controllerType: 7, value: 127, channel, deltaTime: 0 },
    { type: 'controller', controllerType: 10, value: 64, channel, deltaTime: 0 },
    { type: 'noteOn', noteNumber, velocity: 90, channel, deltaTime: 0 },
    { type: 'noteOff', noteNumber, velocity: 90, channel, deltaTime: 32 },
    { type: 'endOfTrack', deltaTime: 96 },
  );
  return Uint8Array.from(writeMidi({
    header: { format: 0, numTracks: 1, ticksPerBeat: 128 }, tracks: [events],
  }));
}

try {
  const failures: string[] = [];
  let checked = 0;
  for (const [sampleId, { program, key }] of references) {
    const track = {
      id: 'probe', name: 'Probe', sampleId, stepCount: 4, steps: [true, false, false, false],
      parameterLocks: [], volume: 1, muted: false, transpose: 0, gate: 100,
    };
    const { midiData } = encodeMidi({ tracks: [track], tempo: 120, swing: 0 });
    try {
      const expected = render(reference(program, key));
      if (!render(midiData).equals(expected)) throw new Error('PCM differs from GM reference');
      checked++;
    } catch (error) {
      failures.push(`${sampleId} — ${String(error)}`);
    }
  }
  console.log(`${checked}/${VALID_SAMPLE_IDS.size} GM renders matched the reference PCM.`);
  if (failures.length) throw new Error(failures.join('\n'));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

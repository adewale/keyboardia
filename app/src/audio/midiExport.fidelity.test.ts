/**
 * MIDI Export Fidelity Tests
 *
 * These tests parse the actual MIDI binary output to verify correctness.
 * Uses the midi-file package for binary parsing.
 *
 * @see /specs/MIDI-EXPORT.md for specification
 */

import { describe, it, expect } from 'vitest';
import { parseMidi } from 'midi-file';
import type { MidiData } from 'midi-file';
import {
  exportToMidi,
} from './midiExport';
import { calculateSwingDelay } from './timing-calculations';
import { seconds } from './audio-time';
import { STEP_COUNT_OPTIONS } from '../types';
import { INSTRUMENT_GROUPS, VALID_SAMPLE_IDS } from '../shared/instrument-catalog';
import {
  TICKS_PER_STEP,
  BASE_NOTE,
  DRUM_CHANNEL,
  DRUM_NOTE_MAP,
  SYNTH_PROGRAM_MAP,
} from '../shared/midi-core';
import type { Track } from '../types';
import type { ParameterLock } from '../shared/sync-types';

// ============================================================================
// Test Utilities
// ============================================================================

interface NoteEvent {
  note: number;
  velocity: number;
  channel: number;
  startTick: number;
  track: number;
}

interface ProgramChange {
  program: number;
  channel: number;
  track: number;
}

interface NoteSpan {
  note: number;
  startTick: number;
  durationTicks: number;
}

function createTrack(overrides: Partial<Track> = {}): Track {
  return {
    id: 'test-track',
    name: 'Test Track',
    sampleId: 'kick',
    steps: Array(128).fill(false),
    parameterLocks: Array(128).fill(null),
    volume: 1,
    pan: 0,
    muted: false,
    soloed: false,
    transpose: 0,
    stepCount: 16,
    ...overrides,
  };
}

function createState(overrides: Partial<{ tracks: Track[]; tempo: number; swing: number }> = {}) {
  return {
    tracks: [createTrack()],
    tempo: 120,
    swing: 0,
    ...overrides,
  };
}

function parseMidiData(midiData: Uint8Array): MidiData {
  return parseMidi(midiData);
}

function extractNoteEvents(midi: MidiData): NoteEvent[] {
  const notes: NoteEvent[] = [];

  midi.tracks.forEach((track, trackIndex) => {
    let absoluteTick = 0;

    for (const event of track) {
      absoluteTick += event.deltaTime;

      if (event.type === 'noteOn' && event.velocity > 0) {
        notes.push({
          note: event.noteNumber,
          velocity: event.velocity,
          channel: event.channel + 1, // Convert 0-indexed to 1-indexed
          startTick: absoluteTick,
          track: trackIndex,
        });
      }
    }
  });

  return notes;
}

function extractNoteSpans(midi: MidiData): NoteSpan[] {
  const spans: NoteSpan[] = [];
  for (const track of midi.tracks) {
    let absoluteTick = 0;
    const active = new Map<string, number>();
    for (const event of track) {
      absoluteTick += event.deltaTime;
      if (!('channel' in event) || !('noteNumber' in event)) continue;
      const key = `${event.channel}:${event.noteNumber}`;
      if (event.type === 'noteOn' && event.velocity > 0) {
        active.set(key, absoluteTick);
      } else if (event.type === 'noteOff' || (event.type === 'noteOn' && event.velocity === 0)) {
        const startTick = active.get(key);
        if (startTick !== undefined) {
          spans.push({ note: event.noteNumber, startTick, durationTicks: absoluteTick - startTick });
          active.delete(key);
        }
      }
    }
  }
  return spans;
}

function extractTempo(midi: MidiData): number | null {
  for (const track of midi.tracks) {
    for (const event of track) {
      if (event.type === 'setTempo') {
        // Convert microseconds per quarter to BPM
        return Math.round(60_000_000 / event.microsecondsPerBeat);
      }
    }
  }
  return null;
}

function extractProgramChanges(midi: MidiData): ProgramChange[] {
  const programs: ProgramChange[] = [];

  midi.tracks.forEach((track, trackIndex) => {
    for (const event of track) {
      if (event.type === 'programChange') {
        programs.push({
          program: event.programNumber,
          channel: event.channel + 1, // Convert 0-indexed to 1-indexed
          track: trackIndex,
        });
      }
    }
  });

  return programs;
}

function extractTrackNames(midi: MidiData): string[] {
  const names: string[] = [];

  for (const track of midi.tracks) {
    for (const event of track) {
      if (event.type === 'trackName') {
        names.push(event.text);
      }
    }
  }

  return names;
}

function extractChannels(midi: MidiData): Set<number> {
  const channels = new Set<number>();

  for (const track of midi.tracks) {
    for (const event of track) {
      if ('channel' in event && typeof event.channel === 'number') {
        channels.add(event.channel + 1); // 0-indexed to 1-indexed
      }
    }
  }

  return channels;
}

// ============================================================================
// File Structure Tests
// ============================================================================

describe('MIDI File Structure', () => {
  it('generates SMF Type 1 (multi-track) format', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;
    const track = createTrack({ steps });
    const state = createState({ tracks: [track] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);

    expect(midi.header.format).toBe(1);
  });

  it('uses 128 ticks per quarter note (PPQN)', () => {
    const state = createState({ tracks: [] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);

    expect(midi.header.ticksPerBeat).toBe(128);
  });

  it('has correct track count (tempo track + instrument tracks)', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;
    const tracks = [
      createTrack({ id: '1', sampleId: 'kick', steps }),
      createTrack({ id: '2', sampleId: 'snare', steps }),
    ];
    const state = createState({ tracks });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);

    // 1 tempo track + 2 instrument tracks
    expect(midi.tracks.length).toBe(3);
  });

  it('includes track name meta events', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;
    const track = createTrack({ name: 'My Kick', steps });
    const state = createState({ tracks: [track] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const names = extractTrackNames(midi);

    expect(names).toContain('Tempo');
    expect(names).toContain('My Kick');
  });

  it.each([[-1, 0], [0, 64], [1, 127]])('exports pan %i and volume on the note channel', (pan, expected) => {
    const tracks = ['kick', 'sampled:flute', 'sampled:harp']
      .map(sampleId => createTrack({ sampleId, steps: [true], pan, volume: 0.5 }));
    const midi = parseMidiData(exportToMidi(createState({ tracks }))._midiData);
    for (const events of midi.tracks.slice(1)) {
      const note = events.find(event => event.type === 'noteOn');
      expect(note?.velocity).toBe(90);
      expect(events.filter(event => event.type === 'controller')).toMatchObject([
        { channel: note?.channel, controllerType: 7, value: 64 },
        { channel: note?.channel, controllerType: 10, value: expected },
      ]);
    }
  });

  it('scales drum velocities when different levels share channel 10', () => {
    const tracks = [
      createTrack({ sampleId: 'kick', steps: [true], volume: 1 }),
      createTrack({ sampleId: 'snare', steps: [true], volume: 0.5, pan: 1 }),
    ];
    const midi = parseMidiData(exportToMidi(createState({ tracks }))._midiData);
    expect(extractNoteEvents(midi).map(n => n.velocity)).toEqual([90, 45]);
    const controls = midi.tracks.flat().filter(event => event.type === 'controller');
    expect(controls.filter(e => e.controllerType === 10).map(e => e.value)).toEqual([64]);
  });
});

// ============================================================================
// Tempo Tests
// ============================================================================

describe('MIDI Tempo', () => {
  it.each([
    [120, 500000], // 60,000,000 / 120 = 500,000
    [90, 666667],  // 60,000,000 / 90 ≈ 666,667
    [140, 428571], // 60,000,000 / 140 ≈ 428,571
  ])('encodes %i BPM as %i microseconds per quarter', (bpm, expectedMicroseconds) => {
    const state = createState({ tempo: bpm, tracks: [] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);

    // Find the tempo event
    let foundTempo = 0;
    for (const track of midi.tracks) {
      for (const event of track) {
        if (event.type === 'setTempo') {
          foundTempo = event.microsecondsPerBeat;
          break;
        }
      }
    }

    expect(foundTempo).toBe(expectedMicroseconds);
  });

  it('extracts correct BPM from encoded tempo', () => {
    const state = createState({ tempo: 120, tracks: [] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const tempo = extractTempo(midi);

    expect(tempo).toBe(120);
  });
});

// ============================================================================
// Note Timing Tests
// ============================================================================

describe('MIDI Note Timing', () => {
  it('places notes at correct tick positions (no swing)', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;  // tick 0
    steps[4] = true;  // tick 128 (4 * 32)
    steps[8] = true;  // tick 256 (8 * 32)

    const track = createTrack({ steps, stepCount: 16 });
    const state = createState({ tracks: [track], swing: 0 });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    expect(notes).toHaveLength(3);
    expect(notes[0].startTick).toBe(0);
    expect(notes[1].startTick).toBe(4 * TICKS_PER_STEP);
    expect(notes[2].startTick).toBe(8 * TICKS_PER_STEP);
  });

  it('applies swing offset to off-beat steps', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;  // on-beat, no swing
    steps[1] = true;  // off-beat, gets swing

    const track = createTrack({ steps, stepCount: 16 });
    const state = createState({ tracks: [track], swing: 50 });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    expect(notes).toHaveLength(2);
    expect(notes[0].startTick).toBe(0); // On-beat, no swing

    // Off-beat with 50% swing: 32 + (0.5 * 32 * 0.5) = 32 + 8 = 40
    expect(notes[1].startTick).toBe(TICKS_PER_STEP + 8);
  });

  it('does not apply swing to on-beat steps', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;  // on-beat
    steps[2] = true;  // on-beat
    steps[4] = true;  // on-beat

    const track = createTrack({ steps, stepCount: 16 });
    const state = createState({ tracks: [track], swing: 100 });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    expect(notes).toHaveLength(3);
    expect(notes[0].startTick).toBe(0);
    expect(notes[1].startTick).toBe(2 * TICKS_PER_STEP);
    expect(notes[2].startTick).toBe(4 * TICKS_PER_STEP);
  });

  it('swings an odd-length track by its own step position on every pass', () => {
    // Against a 2-step loop, a 5-step loop plays twice (LCM 10). Its second
    // pass starts at file step 5, which is the track's step 0: on the beat.
    const fiveSteps = Array(128).fill(false);
    fiveSteps[0] = true;
    fiveSteps[1] = true;
    const pulseSteps = Array(128).fill(false);
    pulseSteps[0] = true;
    const state = createState({
      tracks: [
        createTrack({ id: 'five', steps: fiveSteps, stepCount: 5 }),
        createTrack({ id: 'pulse', sampleId: 'snare', steps: pulseSteps, stepCount: 2 }),
      ],
      swing: 100,
    });
    const notes = extractNoteEvents(parseMidiData(exportToMidi(state)._midiData))
      .filter(note => note.note === DRUM_NOTE_MAP.kick);

    expect(notes.map(note => note.startTick)).toEqual([
      0,
      TICKS_PER_STEP + 16,
      5 * TICKS_PER_STEP,
      6 * TICKS_PER_STEP + 16,
    ]);
  });

  it.each(STEP_COUNT_OPTIONS)('matches playback swing on every pass of a %i-step track', stepCount => {
    // This pulse makes every odd-length track play at least two passes.
    const tracks = [
      createTrack({ steps: Array(stepCount).fill(true), stepCount, swing: 50 }),
      createTrack({ sampleId: 'snare', steps: [true], stepCount: 4 }),
    ];
    for (const swing of [0, 33, 50, 100]) {
      const ticks = extractNoteEvents(parseMidiData(exportToMidi(createState({ tracks, swing }))._midiData))
        .filter(note => note.note === 36)
        .map(note => note.startTick);
      const length = stepCount * (stepCount % 2 ? 4 : stepCount % 4 ? 2 : 1);
      const playbackTicks = Array.from({ length }, (_, fileStep) => Math.round(
        fileStep * TICKS_PER_STEP
          + calculateSwingDelay(fileStep % stepCount, swing / 100, 0.5, seconds(TICKS_PER_STEP)),
      ));
      expect(ticks).toEqual(playbackTicks);
    }
  });

  it('exports the inclusive loop once, preserving track phase, ties and trailing silence', () => {
    const tracks = [
      createTrack({ sampleId: 'lead', steps: [true, true, false, true, true], stepCount: 5,
        gate: 25, parameterLocks: [null, { tie: true }] }),
      createTrack({ steps: [true], stepCount: 16 }), // Outside the loop
    ];
    const state = { ...createState({ tracks, swing: 50 }), loopRegion: { start: 5, end: 7 } };
    const midi = parseMidiData(exportToMidi(state)._midiData);
    expect(midi.tracks).toHaveLength(2);
    expect(extractNoteSpans(midi)).toEqual([{ note: 60, startTick: 0, durationTicks: 40 }]);
    expect(midi.tracks[0].reduce((ticks, e) => ticks + e.deltaTime, 0)).toBe(96);
  });

  it('re-attacks an all-tied track once per cycle and gives a zero gate one tick', () => {
    const tracks = [
      createTrack({ sampleId: 'lead', steps: [true, true, true], stepCount: 3,
        gate: 0, parameterLocks: Array(3).fill({ tie: true }) }),
      createTrack({ steps: [true], stepCount: 6, gate: 0 }),
    ];
    const midi = parseMidiData(exportToMidi(createState({ tracks }))._midiData);
    expect(extractNoteSpans(midi)).toEqual([
      { note: 60, startTick: 0, durationTicks: 64 },
      { note: 60, startTick: 96, durationTicks: 64 },
      { note: 36, startTick: 0, durationTicks: 1 },
    ]);
  });

  it('ends each track exactly once and preserves overlap across different keys', () => {
    const track = createTrack({ steps: [false, true, true], sampleId: 'lead', gate: 100,
      parameterLocks: [null, null, { pitch: 2 }] });
    const midi = parseMidiData(exportToMidi(createState({ tracks: [track], swing: 100 }))._midiData);
    expect(extractNoteSpans(midi)).toEqual([
      { note: 60, startTick: 48, durationTicks: 32 },
      { note: 62, startTick: 64, durationTicks: 32 },
    ]);
    for (const events of midi.tracks) {
      expect(events.filter(e => e.type === 'endOfTrack')).toHaveLength(1);
      expect(events.at(-1)?.type).toBe('endOfTrack');
      expect(events.reduce((tick, e) => tick + e.deltaTime, 0)).toBe(16 * TICKS_PER_STEP);
    }
  });

  it('releases a swung note before re-attacking the same pitch', () => {
    const track = createTrack({ steps: [false, true, true], sampleId: 'lead', gate: 100 });
    const midi = parseMidiData(exportToMidi(createState({ tracks: [track], swing: 100 }))._midiData);
    expect(extractNoteSpans(midi)).toEqual([
      { note: 60, startTick: 48, durationTicks: 16 },
      { note: 60, startTick: 64, durationTicks: 32 },
    ]);
  });

  it('exports tied steps as one extended note rather than reattacks', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;
    steps[1] = true;
    const parameterLocks: (ParameterLock | null)[] = Array(128).fill(null);
    parameterLocks[1] = { tie: true };

    const { _midiData } = exportToMidi(createState({
      tracks: [createTrack({ sampleId: 'lead', steps, parameterLocks })],
    }));
    const spans = extractNoteSpans(parseMidiData(_midiData));

    expect(spans).toHaveLength(1);
    expect(spans[0]).toMatchObject({
      note: BASE_NOTE,
      startTick: 0,
      durationTicks: TICKS_PER_STEP + 29, // Last step held for the default 90% gate
    });
  });
});

// ============================================================================
// Note Pitch Tests
// ============================================================================

describe('MIDI Note Pitch', () => {
  describe('drum notes', () => {
    it.each(Object.entries(DRUM_NOTE_MAP))('maps %s to GM drum note %i', (sampleId, expectedNote) => {
      const steps = Array(128).fill(false);
      steps[0] = true;

      const track = createTrack({ sampleId, steps });
      const state = createState({ tracks: [track] });
      const { _midiData } = exportToMidi(state);
      const midi = parseMidiData(_midiData);
      const notes = extractNoteEvents(midi);

      expect(notes).toHaveLength(1);
      expect(notes[0].note).toBe(expectedNote);
    });
  });

  describe('synth notes', () => {
    it('uses BASE_NOTE (60) for synth with no transpose', () => {
      const steps = Array(128).fill(false);
      steps[0] = true;

      const track = createTrack({ sampleId: 'lead', steps, transpose: 0 });
      const state = createState({ tracks: [track] });
      const { _midiData } = exportToMidi(state);
      const midi = parseMidiData(_midiData);
      const notes = extractNoteEvents(midi);

      expect(notes).toHaveLength(1);
      expect(notes[0].note).toBe(BASE_NOTE);
    });

    it('applies positive transpose', () => {
      const steps = Array(128).fill(false);
      steps[0] = true;

      const track = createTrack({ sampleId: 'lead', steps, transpose: 7 });
      const state = createState({ tracks: [track] });
      const { _midiData } = exportToMidi(state);
      const midi = parseMidiData(_midiData);
      const notes = extractNoteEvents(midi);

      expect(notes[0].note).toBe(BASE_NOTE + 7);
    });

    it('applies negative transpose', () => {
      const steps = Array(128).fill(false);
      steps[0] = true;

      const track = createTrack({ sampleId: 'lead', steps, transpose: -12 });
      const state = createState({ tracks: [track] });
      const { _midiData } = exportToMidi(state);
      const midi = parseMidiData(_midiData);
      const notes = extractNoteEvents(midi);

      expect(notes[0].note).toBe(BASE_NOTE - 12);
    });

    it('applies pitch p-lock', () => {
      const steps = Array(128).fill(false);
      steps[0] = true;
      const parameterLocks: (ParameterLock | null)[] = Array(128).fill(null);
      parameterLocks[0] = { pitch: 5 };

      const track = createTrack({ sampleId: 'lead', steps, parameterLocks, transpose: 0 });
      const state = createState({ tracks: [track] });
      const { _midiData } = exportToMidi(state);
      const midi = parseMidiData(_midiData);
      const notes = extractNoteEvents(midi);

      expect(notes[0].note).toBe(BASE_NOTE + 5);
    });

    it('combines transpose and pitch p-lock', () => {
      const steps = Array(128).fill(false);
      steps[0] = true;
      const parameterLocks: (ParameterLock | null)[] = Array(128).fill(null);
      parameterLocks[0] = { pitch: 3 };

      const track = createTrack({ sampleId: 'lead', steps, parameterLocks, transpose: 5 });
      const state = createState({ tracks: [track] });
      const { _midiData } = exportToMidi(state);
      const midi = parseMidiData(_midiData);
      const notes = extractNoteEvents(midi);

      expect(notes[0].note).toBe(BASE_NOTE + 5 + 3);
    });

    it('clamps note to maximum 127', () => {
      const steps = Array(128).fill(false);
      steps[0] = true;
      const parameterLocks: (ParameterLock | null)[] = Array(128).fill(null);
      parameterLocks[0] = { pitch: 50 };

      const track = createTrack({ sampleId: 'lead', steps, parameterLocks, transpose: 50 });
      const state = createState({ tracks: [track] });
      const { _midiData } = exportToMidi(state);
      const midi = parseMidiData(_midiData);
      const notes = extractNoteEvents(midi);

      expect(notes[0].note).toBe(127);
    });

    it('clamps note to minimum 0', () => {
      const steps = Array(128).fill(false);
      steps[0] = true;
      const parameterLocks: (ParameterLock | null)[] = Array(128).fill(null);
      parameterLocks[0] = { pitch: -50 };

      const track = createTrack({ sampleId: 'lead', steps, parameterLocks, transpose: -50 });
      const state = createState({ tracks: [track] });
      const { _midiData } = exportToMidi(state);
      const midi = parseMidiData(_midiData);
      const notes = extractNoteEvents(midi);

      expect(notes[0].note).toBe(0);
    });
  });
});

// ============================================================================
// Velocity Tests
// ============================================================================

describe('MIDI Velocity', () => {
  it('uses calibrated default MIDI velocity 90 with no p-lock', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;

    const track = createTrack({ steps });
    const state = createState({ tracks: [track] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    expect(notes[0].velocity).toBe(90);
  });

  it('scales velocity based on volume p-lock', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;
    const parameterLocks: (ParameterLock | null)[] = Array(128).fill(null);
    parameterLocks[0] = { volume: 0.5 };

    const track = createTrack({ steps, parameterLocks });
    const state = createState({ tracks: [track] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    // 50% volume -> velocity ~64 (midi-writer-js scales 0-100 to 0-127)
    expect(notes[0].velocity).toBeGreaterThan(50);
    expect(notes[0].velocity).toBeLessThan(70);
  });

  it.each(['sampled:flute', 'kick'])('omits zero-volume attacks and their ties on %s', sampleId => {
    const track = createTrack({
      sampleId, stepCount: 4, gate: 100,
      steps: [true, true, true, true],
      parameterLocks: [{ volume: 0 }, { tie: true }, { volume: 0.001 }, { tie: true, volume: 0 }],
    });
    const midi = parseMidiData(exportToMidi(createState({ tracks: [track] }))._midiData);
    // Only the attack controls a tie chain. A quiet positive lock still sounds.
    expect(extractNoteEvents(midi)).toMatchObject([{ startTick: 2 * TICKS_PER_STEP, velocity: 1 }]);
    expect(extractNoteSpans(midi)).toMatchObject([{ durationTicks: 2 * TICKS_PER_STEP }]);
  });

  it('enforces minimum velocity', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;
    const parameterLocks: (ParameterLock | null)[] = Array(128).fill(null);
    parameterLocks[0] = { volume: 0.01 };

    const track = createTrack({ steps, parameterLocks });
    const state = createState({ tracks: [track] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    expect(notes[0].velocity).toBeGreaterThan(0);
  });
});

// ============================================================================
// Channel Assignment Tests
// ============================================================================

describe('MIDI Channel Assignment', () => {
  it('assigns drums to channel 10', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;

    const track = createTrack({ sampleId: 'kick', steps });
    const state = createState({ tracks: [track] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    expect(notes[0].channel).toBe(DRUM_CHANNEL);
  });

  it('assigns synths to channels 1-9, 11-16 (skipping 10)', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;

    const track = createTrack({ sampleId: 'lead', steps });
    const state = createState({ tracks: [track] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    expect(notes[0].channel).not.toBe(DRUM_CHANNEL);
    expect(notes[0].channel).toBeGreaterThanOrEqual(1);
    expect(notes[0].channel).toBeLessThanOrEqual(16);
  });

  it('handles mixed drums and synths correctly', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;

    const drumTrack = createTrack({ id: '1', sampleId: 'kick', steps });
    const synthTrack = createTrack({ id: '2', sampleId: 'lead', steps });
    const state = createState({ tracks: [drumTrack, synthTrack] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const channels = extractChannels(midi);

    expect(channels.has(DRUM_CHANNEL)).toBe(true); // Drum on channel 10
    expect(channels.has(1)).toBe(true); // Synth on channel 1
  });
});

// ============================================================================
// Program Change Tests
// ============================================================================

describe('MIDI Program Changes', () => {
  it('addresses all 15 pitched channels and leaves percussion on 10 in the same file', () => {
    // Independent, one-based General MIDI references. Check both message kinds
    // because a channel-16 overflow decodes as aftertouch on channel 1.
    const voices = [
      ['sampled:clean-guitar', 27], ['sampled:finger-bass', 33], ['sampled:hammond-organ', 17],
      ['sampled:alto-sax', 66], ['sampled:harp', 47], ['sampled:clarinet', 72],
      ['sampled:flute', 74], ['sampled:marimba', 13], ['sampled:french-horn', 61],
      ['sampled:steel-drums', 115], ['sampled:kalimba', 109], ['sampled:string-section', 49],
      ['tone:fm-epiano', 5], ['advanced:supersaw', 82], ['sampled:vibraphone', 12],
    ] as const;
    const tracks = voices.map(([sampleId]) => createTrack({ sampleId, steps: [true] }));
    tracks.splice(4, 0, createTrack({ sampleId: 'sampled:808-snare', steps: [true] }));
    const midi = parseMidiData(exportToMidi(createState({ tracks }))._midiData);
    expect(midi.tracks.flat().some(e => e.type === 'channelAftertouch')).toBe(false);
    const pitched = midi.tracks.slice(1);
    const [drum] = pitched.splice(4, 1);
    expect(drum.find(e => e.type === 'noteOn')).toMatchObject({ channel: 9, noteNumber: 38 });
    expect(drum.some(e => e.type === 'programChange')).toBe(false);
    expect(pitched).toHaveLength(15);
    pitched.forEach((events, i) => {
      const channel = i < 9 ? i : i + 1;
      expect(events.filter(e => 'channel' in e)).toMatchObject([
        { type: 'programChange', channel, programNumber: voices[i][1] - 1 },
        { type: 'controller', channel, controllerType: 7 },
        { type: 'controller', channel, controllerType: 10 },
        { type: 'noteOn', channel },
        { type: 'noteOff', channel },
      ]);
    });
  });

  it('assigns each drum family to its General MIDI key', () => {
    const families: [number, string[]][] = [
      [36, ['kick', 'sampled:808-kick', 'sampled:acoustic-kick', 'tone:membrane-kick']],
      [38, ['snare', 'sampled:808-snare', 'sampled:acoustic-snare']],
      [42, ['hihat', 'sampled:808-hihat-closed', 'sampled:acoustic-hihat-closed', 'tone:metal-hihat']],
      [46, ['openhat', 'sampled:808-hihat-open', 'sampled:acoustic-hihat-open']],
      [39, ['clap', 'sampled:808-clap']], [45, ['tom', 'tone:membrane-tom']],
      [49, ['sampled:acoustic-crash', 'tone:metal-cymbal']], [51, ['sampled:acoustic-ride']],
      [40, ['sampled:brushes-snare']], [37, ['rim']], [56, ['cowbell']], [70, ['shaker']],
      [63, ['conga']], [54, ['tambourine']], [75, ['clave']], [69, ['cabasa']], [76, ['woodblock']],
    ];
    expect(families.flatMap(([, ids]) => ids).sort()).toEqual(
      INSTRUMENT_GROUPS.drums.instruments.map(i => i.id).sort(),
    );
    for (const [key, ids] of families) {
      const tracks = ids.map(sampleId => createTrack({ sampleId, steps: [true] }));
      const notes = extractNoteEvents(parseMidiData(exportToMidi(createState({ tracks }))._midiData));
      expect(notes).toMatchObject(ids.map(() => ({ channel: 10, note: key })));
    }
  });

  it('covers the full catalogue without a silent piano fallback', () => {
    const drums = new Set<string>(INSTRUMENT_GROUPS.drums.instruments.map(i => i.id));
    for (const sampleId of VALID_SAMPLE_IDS) {
      const tracks = [createTrack({ sampleId, steps: [true] })];
      const events = parseMidiData(exportToMidi(createState({ tracks }))._midiData).tracks[1];
      const program = events.find(e => e.type === 'programChange');
      const note = events.find(e => e.type === 'noteOn');
      if (drums.has(sampleId)) {
        expect(program, sampleId).toBeUndefined();
        expect(note?.channel, sampleId).toBe(9);
        expect(note?.noteNumber, sampleId).toBeGreaterThanOrEqual(35);
        expect(note?.noteNumber, sampleId).toBeLessThanOrEqual(81);
      } else {
        expect(note?.channel, sampleId).toBe(0);
        expect(program?.channel, sampleId).toBe(0);
        expect(program?.programNumber, sampleId).toBeGreaterThanOrEqual(sampleId === 'sampled:piano' ? 0 : 1);
        expect(program?.programNumber, sampleId).toBeLessThan(128);
      }
    }
  });

  it('shares only a compatible channel for a sixteenth pitched track', () => {
    const tracks = Array.from({ length: 16 }, (_, i) =>
      createTrack({ sampleId: 'sampled:flute', steps: [true], transpose: i }));
    const midi = parseMidiData(exportToMidi(createState({ tracks }))._midiData);
    expect(extractNoteEvents(midi)).toHaveLength(16);
    expect(extractChannels(midi).size).toBe(15);
    for (const track of tracks) track.transpose = 0;
    expect(() => exportToMidi(createState({ tracks }))).toThrow(/15/);
  });

  it('exports the sounding bass register from the two different sample libraries', () => {
    const tracks = ['sampled:finger-bass', 'sampled:slap-bass'].map(sampleId =>
      createTrack({ sampleId, steps: [true], transpose: -12 }));
    const midi = parseMidiData(exportToMidi(createState({ tracks }))._midiData);
    expect(extractNoteEvents(midi).map(n => n.note)).toEqual([48, 36]);
  });

  it('exports the three bell voices as GM 15 Tubular Bells', () => {
    const tracks = ['synth:bell', 'tone:fm-bell', 'tone:am-bell'].map(sampleId =>
      createTrack({ sampleId, steps: [true] }));
    const midi = parseMidiData(exportToMidi(createState({ tracks }))._midiData);
    expect(extractProgramChanges(midi).map(p => p.program)).toEqual([14, 14, 14]);
  });

  it('includes program change for synth tracks', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;

    const track = createTrack({ sampleId: 'lead', steps });
    const state = createState({ tracks: [track] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const programs = extractProgramChanges(midi);

    expect(programs.length).toBeGreaterThan(0);
  });

  it('uses correct 0-indexed GM program number', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;

    // Procedural bass is a synthesized saw wave.
    const track = createTrack({ sampleId: 'bass', steps });
    const state = createState({ tracks: [track] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const programs = extractProgramChanges(midi);

    const bassProgram = programs.find(p => p.program === SYNTH_PROGRAM_MAP['bass'] - 1);
    expect(bassProgram).toBeDefined();
  });

  it('does not include program change for drum tracks', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;

    const track = createTrack({ sampleId: 'kick', steps });
    const state = createState({ tracks: [track] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const programs = extractProgramChanges(midi);

    // Filter to drum channel only
    const drumPrograms = programs.filter(p => p.channel === DRUM_CHANNEL);
    expect(drumPrograms.length).toBe(0);
  });
});

// ============================================================================
// Polyrhythm Tests
// ============================================================================

describe('MIDI Polyrhythm Expansion', () => {
  it('expands shorter tracks to match LCM length', () => {
    const steps16 = Array(128).fill(false);
    steps16[0] = true; // One note at start

    const steps32 = Array(128).fill(false);
    steps32[0] = true; // One note at start

    const track16 = createTrack({ id: '1', sampleId: 'kick', steps: steps16, stepCount: 16 });
    const track32 = createTrack({ id: '2', sampleId: 'snare', steps: steps32, stepCount: 32 });
    const state = createState({ tracks: [track16, track32] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    // Track with 16 steps should loop twice (LCM = 32)
    // So we should have 3 notes: 2 kicks + 1 snare
    const kickNotes = notes.filter(n => n.note === DRUM_NOTE_MAP['kick']);
    const snareNotes = notes.filter(n => n.note === DRUM_NOTE_MAP['snare']);

    expect(kickNotes.length).toBe(2); // Looped twice
    expect(snareNotes.length).toBe(1); // No loop
  });

  it('handles 3:4 polyrhythm (LCM = 12)', () => {
    // 12 steps = 3 beats, 16 steps = 4 beats
    // LCM(12, 16) = 48
    const steps12 = Array(128).fill(false);
    steps12[0] = true;

    const steps16 = Array(128).fill(false);
    steps16[0] = true;

    const track12 = createTrack({ id: '1', sampleId: 'kick', steps: steps12, stepCount: 12 });
    const track16 = createTrack({ id: '2', sampleId: 'snare', steps: steps16, stepCount: 16 });
    const state = createState({ tracks: [track12, track16] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    // LCM(12, 16) = 48
    // 48 / 12 = 4 loops for track 12
    // 48 / 16 = 3 loops for track 16
    const kickNotes = notes.filter(n => n.note === DRUM_NOTE_MAP['kick']);
    const snareNotes = notes.filter(n => n.note === DRUM_NOTE_MAP['snare']);

    expect(kickNotes.length).toBe(4);
    expect(snareNotes.length).toBe(3);
  });
});

// ============================================================================
// Track Selection Tests (Behavioral Parity)
// ============================================================================

describe('MIDI Track Selection (Behavioral Parity)', () => {
  it('BP-02: excludes muted tracks', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;

    const track1 = createTrack({ id: '1', sampleId: 'kick', steps, muted: false });
    const track2 = createTrack({ id: '2', sampleId: 'snare', steps, muted: true });
    const state = createState({ tracks: [track1, track2] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    // Only kick should be present
    expect(notes.length).toBe(1);
    expect(notes[0].note).toBe(DRUM_NOTE_MAP['kick']);
  });

  it('BP-03: exports only soloed track when one is soloed', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;

    const track1 = createTrack({ id: '1', sampleId: 'kick', steps, soloed: true });
    const track2 = createTrack({ id: '2', sampleId: 'snare', steps, soloed: false });
    const track3 = createTrack({ id: '3', sampleId: 'hihat', steps, soloed: false });
    const state = createState({ tracks: [track1, track2, track3] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    expect(notes.length).toBe(1);
    expect(notes[0].note).toBe(DRUM_NOTE_MAP['kick']);
  });

  it('BP-04: exports multiple soloed tracks', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;

    const track1 = createTrack({ id: '1', sampleId: 'kick', steps, soloed: true });
    const track2 = createTrack({ id: '2', sampleId: 'snare', steps, soloed: true });
    const track3 = createTrack({ id: '3', sampleId: 'hihat', steps, soloed: false });
    const state = createState({ tracks: [track1, track2, track3] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    expect(notes.length).toBe(2);
    const noteNumbers = notes.map(n => n.note).sort();
    expect(noteNumbers).toContain(DRUM_NOTE_MAP['kick']);
    expect(noteNumbers).toContain(DRUM_NOTE_MAP['snare']);
  });

  it('BP-05: solo wins over mute', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;

    const track1 = createTrack({ id: '1', sampleId: 'kick', steps, muted: true, soloed: true });
    const track2 = createTrack({ id: '2', sampleId: 'snare', steps, muted: false, soloed: false });
    const state = createState({ tracks: [track1, track2] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    // Kick should be exported despite being muted (solo wins)
    expect(notes.length).toBe(1);
    expect(notes[0].note).toBe(DRUM_NOTE_MAP['kick']);
  });

  it('BP-06: all muted exports only tempo track', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;

    const track1 = createTrack({ id: '1', sampleId: 'kick', steps, muted: true });
    const track2 = createTrack({ id: '2', sampleId: 'snare', steps, muted: true });
    const state = createState({ tracks: [track1, track2] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    expect(notes.length).toBe(0);
    expect(midi.tracks.length).toBe(1); // Only tempo track
  });
});

// ============================================================================
// Edge Cases
// ============================================================================

describe('MIDI Edge Cases', () => {
  it('handles empty session (tempo track only)', () => {
    const state = createState({ tracks: [] });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);

    expect(midi.tracks.length).toBe(1); // Just tempo track
    const tempo = extractTempo(midi);
    expect(tempo).toBe(120);
  });

  it('handles all 8 standard drum types', () => {
    const steps = Array(128).fill(false);
    steps[0] = true;

    const drumTypes = ['kick', 'snare', 'hihat', 'openhat', 'clap', 'tom', 'rim', 'cowbell'];
    const tracks = drumTypes.map((sampleId, i) =>
      createTrack({ id: String(i), sampleId, steps })
    );
    const state = createState({ tracks });
    const { _midiData } = exportToMidi(state);
    const midi = parseMidiData(_midiData);
    const notes = extractNoteEvents(midi);

    expect(notes.length).toBe(8);
    const noteNumbers = notes.map(n => n.note).sort((a, b) => a - b);
    const expectedNotes = drumTypes.map(d => DRUM_NOTE_MAP[d]).sort((a, b) => a - b);
    expect(noteNumbers).toEqual(expectedNotes);
  });

  it('handles maximum complexity (16 tracks, 64 steps each)', () => {
    const steps = Array(128).fill(false);
    for (let i = 0; i < 64; i += 4) {
      steps[i] = true; // 16 notes per track
    }

    const drumTypes = ['kick', 'snare', 'hihat', 'openhat', 'clap', 'tom', 'rim', 'cowbell'];
    const synthTypes = ['bass', 'lead', 'pad', 'pluck', 'chord', 'acid', 'rhodes', 'organ'];

    const tracks = [
      ...drumTypes.map((sampleId, i) =>
        createTrack({ id: `drum-${i}`, name: sampleId, sampleId, steps, stepCount: 64 })
      ),
      ...synthTypes.map((sampleId, i) =>
        createTrack({ id: `synth-${i}`, name: sampleId, sampleId, steps, stepCount: 64 })
      ),
    ];

    const state = createState({ tracks, tempo: 140, swing: 25 });
    const { _midiData, blob } = exportToMidi(state);
    const midi = parseMidiData(_midiData);

    // 1 tempo track + 16 instrument tracks
    expect(midi.tracks.length).toBe(17);

    // Each track has 16 notes
    const notes = extractNoteEvents(midi);
    expect(notes.length).toBe(16 * 16); // 256 notes total

    // File should be reasonably sized
    expect(blob.size).toBeLessThan(100000); // < 100KB
  });
});

// ============================================================================
// Golden File Test (Complex Session)
// ============================================================================

describe('MIDI Golden File Test', () => {
  it('exports complex multi-track session correctly', () => {
    // Create a realistic session
    const kickSteps = Array(128).fill(false);
    [0, 4, 8, 12].forEach(i => kickSteps[i] = true);

    const snareSteps = Array(128).fill(false);
    [4, 12].forEach(i => snareSteps[i] = true);

    const hihatSteps = Array(128).fill(false);
    [0, 2, 4, 6, 8, 10, 12, 14].forEach(i => hihatSteps[i] = true);

    const bassSteps = Array(128).fill(false);
    [0, 6, 8, 14].forEach(i => bassSteps[i] = true);
    const bassLocks: (ParameterLock | null)[] = Array(128).fill(null);
    bassLocks[0] = { pitch: -12 };
    bassLocks[8] = { pitch: -5 };

    const tracks = [
      createTrack({ id: '1', name: 'Kick', sampleId: 'kick', steps: kickSteps }),
      createTrack({ id: '2', name: 'Snare', sampleId: 'snare', steps: snareSteps }),
      createTrack({ id: '3', name: 'Hi-Hat', sampleId: 'hihat', steps: hihatSteps }),
      createTrack({
        id: '4',
        name: 'Bass',
        sampleId: 'bass',
        steps: bassSteps,
        parameterLocks: bassLocks,
        transpose: 5,
      }),
    ];

    const state = createState({ tracks, tempo: 115, swing: 30 });
    const { _midiData, blob, filename } = exportToMidi(state, { sessionName: 'Golden Test' });
    const midi = parseMidiData(_midiData);

    // Verify structure
    expect(midi.header.format).toBe(1);
    expect(midi.header.ticksPerBeat).toBe(128);
    expect(midi.tracks.length).toBe(5); // tempo + 4 instruments

    // Verify tempo
    expect(extractTempo(midi)).toBe(115);

    // Verify track names
    const names = extractTrackNames(midi);
    expect(names).toContain('Kick');
    expect(names).toContain('Snare');
    expect(names).toContain('Hi-Hat');
    expect(names).toContain('Bass');

    // Verify note count
    const notes = extractNoteEvents(midi);
    expect(notes.length).toBe(4 + 2 + 8 + 4); // 18 total notes

    // Verify bass uses synth channel (not 10)
    const bassNotes = notes.filter(n => n.channel !== DRUM_CHANNEL);
    expect(bassNotes.length).toBe(4);

    // Verify filename
    expect(filename).toBe('Golden-Test.mid');

    // Verify reasonable file size
    expect(blob.size).toBeLessThan(10000); // < 10KB for this small session
  });
});

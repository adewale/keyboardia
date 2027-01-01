/**
 * Runtime-neutral MIDI encoding for Keyboardia
 *
 * Exports sessions as Standard MIDI Files (SMF Type 1) for DAW integration.
 *
 * @see /specs/MIDI-EXPORT.md for full specification
 *
 * Key design decisions:
 * - Track selection MUST match scheduler.ts logic (solo wins over mute)
 * - Velocity is percentage (0-100) for midi-writer-js, not MIDI value (0-127)
 * - Program numbers are 0-indexed in MIDI, but spec uses 1-indexed GM numbers
 * - Note pitch clamped to 0-127 to prevent wrap-around
 * - Swing applies only to off-beat steps (1, 3, 5, 7...) of each track's own loop
 */

import MidiWriter from 'midi-writer-js';
import {
  DEFAULT_STEP_COUNT,
  DEFAULT_STEP_MIDI_VELOCITY,
  MIDI_VELOCITY_MAX,
  MAX_STEPS,
  clamp,
} from './constants';
import type { ParameterLock } from './sync-types';
import { isDrumInstrument } from './instrument-classification';
import type { CatalogInstrument, INSTRUMENT_GROUPS } from './instrument-catalog';
import { TRACK_GATE_PARAMETER_DESCRIPTOR_V2 } from './envelope-contract-v2';
import { planPatternExpansion } from './pattern-expansion';

// ============================================================================
// Constants
// ============================================================================

/** Ticks per quarter note (midi-writer-js default PPQN) */
export const TICKS_PER_QUARTER = 128;

/** Steps per beat (16th note resolution) */
export const STEPS_PER_BEAT = 4;

/** Ticks per step (128 / 4 = 32) */
export const TICKS_PER_STEP = TICKS_PER_QUARTER / STEPS_PER_BEAT;

/** Default writer percentage that encodes to canonical MIDI velocity 90. */
export const DEFAULT_VELOCITY = Math.round(
  DEFAULT_STEP_MIDI_VELOCITY * 100 / MIDI_VELOCITY_MAX,
);

/** Base MIDI note for synth tracks (Middle C / C4) */
export const BASE_NOTE = 60;

/** General MIDI drum channel */
export const DRUM_CHANNEL = 10;

// ============================================================================
// Mappings
// ============================================================================

type DrumId = typeof INSTRUMENT_GROUPS.drums.instruments[number]['id'];
type PitchedId = Exclude<CatalogInstrument['id'], DrumId>;

/**
 * Drum sample to GM drum note mapping.
 * Standard GM drum notes are in the 35-81 range.
 */
export const DRUM_NOTE_MAP: Record<string, number> = {
  kick: 36,      // C2 - Bass Drum 1
  snare: 38,     // D2 - Acoustic Snare
  hihat: 42,     // F#2 - Closed Hi-Hat
  openhat: 46,   // A#2 - Open Hi-Hat
  clap: 39,      // D#2 - Hand Clap
  tom: 45,       // A2 - Low Tom
  rim: 37,       // C#2 - Side Stick
  cowbell: 56,   // G#3 - Cowbell
  // Additional percussion
  shaker: 70,    // Maracas
  conga: 63,     // Open High Conga
  tambourine: 54, // Tambourine
  clave: 75,     // Claves
  cabasa: 69,    // Cabasa
  woodblock: 76, // Hi Wood Block
  'sampled:808-kick': 36,
  'sampled:808-snare': 38,
  'sampled:808-hihat-closed': 42,
  'sampled:808-hihat-open': 46,
  'sampled:808-clap': 39,
  'sampled:acoustic-kick': 36,
  'sampled:acoustic-snare': 38,
  'sampled:acoustic-hihat-closed': 42,
  'sampled:acoustic-hihat-open': 46,
  'sampled:acoustic-ride': 51,
  'sampled:acoustic-crash': 49,
  'sampled:brushes-snare': 40,
  'tone:membrane-kick': 36,
  'tone:membrane-tom': 45,
  'tone:metal-cymbal': 49,
  'tone:metal-hihat': 42,
} satisfies Record<DrumId, number>;

/**
 * One-based General MIDI programs, indexed by full catalogue ID. New voices
 * must choose a patch at compile time. GM has no dedicated equivalents for
 * layered synths, so match oscillator family or playing role. FX use the
 * closest noises (vinyl and noise → seashore, zap → sci-fi).
 */
export const SYNTH_PROGRAM_MAP: Record<string, number> = {
  // Bass
  'sampled:finger-bass': 33, // Meatbass upright, retained session ID
  'sampled:slap-bass': 37,
  bass: 39,
  subbass: 40,
  'synth:bass': 39,
  'synth:acid': 39,
  'synth:sub': 40,
  'synth:funkbass': 37,
  'synth:discobass': 38,
  'synth:reese': 40,
  'synth:hoover': 40,
  'tone:fm-bass': 40,
  'advanced:sub-bass': 40,
  'advanced:wobble-bass': 40,
  'advanced:acid-bass': 39,

  // Keys
  'sampled:piano': 1,
  'sampled:vibraphone': 12,
  'sampled:marimba': 13,
  'sampled:kalimba': 109,
  'sampled:harp': 47,
  'sampled:steel-drums': 115,
  'sampled:hammond-organ': 17,
  'synth:rhodes': 5,
  'synth:wurlitzer': 5,
  'synth:epiano': 6,
  'synth:vibes': 12,
  'tone:fm-epiano': 5,
  'synth:organ': 17,
  'synth:organphase': 18,
  'synth:clavinet': 8,

  // Leads
  'sampled:alto-sax': 66,
  'sampled:flute': 74,
  'sampled:clarinet': 72,
  'sampled:clean-guitar': 27,
  'sampled:acoustic-guitar': 26,
  lead: 81,
  pluck: 46,
  'synth:lead': 81,
  'synth:pluck': 46,
  'synth:supersaw': 82,
  'synth:hypersaw': 82,
  'tone:pluck-string': 25,
  'tone:duo-lead': 87,
  'advanced:supersaw': 82,
  'advanced:thick-lead': 82,
  'advanced:vibrato-lead': 81,

  // Pads
  'sampled:string-section': 49,
  'sampled:french-horn': 61,
  pad: 89,
  chord: 89,
  'synth:pad': 89,
  'synth:warmpad': 90,
  'synth:strings': 49,
  'synth:shimmer': 99,
  'synth:dreampop': 89,
  'synth:glass': 93,
  'synth:jangle': 26,
  'synth:evolving': 92,
  'synth:sweep': 96,
  'advanced:warm-pad': 90,
  'advanced:tremolo-strings': 45,

  // FX
  'sampled:vinyl-crackle': 123,
  zap: 104,
  noise: 123,
  'synth:bell': 15,
  'synth:stab': 56,
  'synth:brass': 62,
  'synth:wobble': 40,
  'synth:growl': 40,
  'tone:fm-bell': 15,
  'tone:am-bell': 15,
  'tone:am-tremolo': 45,
} satisfies Record<PitchedId, number>;

// Retired presets can still occur in older sessions.
const LEGACY_PROGRAMS: Record<string, number> = {
  'sampled:rhodes-ep': 5, 'synth:rhodes-ep': 5,
  'tone:am-synth': 81, 'tone:membrane': 48, 'tone:metal': 14, 'tone:pluck-synth': 46,
};

/** Default GM program when preset not found */
export const DEFAULT_PROGRAM = 1; // Acoustic Grand Piano

// ============================================================================
// Types
// ============================================================================

export interface MidiExportOptions {
  sessionName?: string | null;
}

/** Minimal structural contract accepted from both browser and Worker state. */
export interface MidiTrack {
  id: string;
  name: string;
  sampleId: string;
  steps: boolean[];
  parameterLocks: (ParameterLock | null)[];
  volume: number;
  pan?: number;
  swing?: number;
  gate?: number;
  muted: boolean;
  soloed?: boolean;
  transpose: number;
  stepCount?: number;
}

export interface MidiState {
  tracks: MidiTrack[];
  tempo: number;
  swing: number;
  loopRegion?: { start: number; end: number } | null;
}

export interface MidiEncodingResult {
  filename: string;
  midiData: Uint8Array<ArrayBuffer>;
}

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Determines if a track is a drum track based on its sampleId.
 *
 * Drum tracks:
 * - Standard drum samples (kick, snare, hihat, etc.)
 * - Custom mic recordings (mic:* prefix) - MIDI-specific handling
 *
 * The role comes from the instrument catalogue rather than its audio engine.
 * For example, sampled:808-kick and tone:membrane-kick are both drums.
 */
export function isDrumTrack(track: MidiTrack): boolean {
  return isDrumInstrument(track.sampleId);
}

/**
 * Gets the GM drum note for a drum track.
 * Returns 60 (Middle C) as fallback for unknown drums (e.g., mic recordings).
 */
export function getDrumNote(track: MidiTrack): number {
  const id = track.sampleId.trim().toLowerCase();
  return Object.hasOwn(DRUM_NOTE_MAP, id) ? DRUM_NOTE_MAP[id] : BASE_NOTE;
}

/** MCP checks the same lookup as the encoder to distinguish piano from fallback. */
export function mappedSynthProgram(track: MidiTrack): number | undefined {
  const id = track.sampleId.trim().toLowerCase();
  if (Object.hasOwn(SYNTH_PROGRAM_MAP, id)) return SYNTH_PROGRAM_MAP[id];
  if (Object.hasOwn(LEGACY_PROGRAMS, id)) return LEGACY_PROGRAMS[id];
}

export function getSynthProgram(track: MidiTrack): number {
  return mappedSynthProgram(track) ?? DEFAULT_PROGRAM;
}

/**
 * Calculates the final MIDI note for a synth track, including transpose and p-lock.
 * Result is clamped to 0-127 to prevent wrap-around.
 */
export function getSynthNotePitch(
  track: MidiTrack,
  pLock: ParameterLock | null
): number {
  const transpose = track.transpose ?? 0;
  const pitchOffset = pLock?.pitch ?? 0;
  // Growlybass samples sound an octave below their written notes.
  // See docs/SAMPLE-PITCH-AUDIT.md. GM Slap Bass uses concert pitch.
  const root = track.sampleId.trim().toLowerCase() === 'sampled:slap-bass' ? BASE_NOTE - 12 : BASE_NOTE;
  const rawPitch = root + transpose + pitchOffset;

  // Clamp to valid MIDI range (0-127)
  return Math.max(0, Math.min(127, rawPitch));
}

/**
 * Gets velocity as a percentage (0-100) for midi-writer-js.
 * Note: midi-writer-js internally scales percentage to MIDI velocity (0-127).
 */
export function getVelocity(pLock: ParameterLock | null): number {
  if (pLock?.volume !== undefined) {
    // Preserve the established explicit-lock mapping. Only the unlocked
    // default changed to MIDI 90; authored velocity lanes remain compatible.
    return Math.max(1, Math.round(pLock.volume * 100));
  }
  return DEFAULT_VELOCITY;
}

/**
 * Converts step index to MIDI ticks, applying swing to off-beat steps.
 *
 * Whether a step is swung depends on its position in its own track's loop,
 * as in playback (`calculateSwingDelay`). For an odd-length track the two
 * differ from the second pass on: a 5-step track's second pass starts at file
 * step 5, which is the track's step 0 and stays on the beat.
 *
 * @param step - Step index from the start of the file (0-based)
 * @param swing - Swing amount (0-100)
 * @param trackStep - The step's position in its track's loop; defaults to `step`
 */
export function stepToTicks(step: number, swing: number, trackStep = step): number {
  const baseTicks = step * TICKS_PER_STEP;

  // Apply swing only to the track's off-beat steps (1, 3, 5, 7...)
  if (trackStep % 2 === 1 && swing > 0) {
    // Swing offset: 0-50% of a step (0-16 ticks at 100% swing)
    const swingOffset = (swing / 100) * TICKS_PER_STEP * 0.5;
    return Math.round(baseTicks + swingOffset);
  }

  return baseTicks;
}

/** One selection rule for the encoder and MCP's omission report. */
export function midiOmission(
  track: MidiTrack,
  anySoloed: boolean,
  region?: MidiState['loopRegion'],
): 'not_soloed' | 'muted' | 'empty' | undefined {
  if (anySoloed ? !track.soloed : track.muted) return anySoloed ? 'not_soloed' : 'muted';
  if (region && (!Number.isInteger(region.start) || !Number.isInteger(region.end)
    || region.start < 0 || region.end >= MAX_STEPS || region.end < region.start)) {
    throw new RangeError('Invalid MIDI loop region.');
  }
  const length = region ? region.end - region.start + 1 : track.stepCount ?? DEFAULT_STEP_COUNT;
  return audibleAttacks(track, region, length).next().done ? 'empty' : undefined;
}

export function calculatePatternLength(tracks: MidiTrack[]): number {
  const anySoloed = tracks.some(t => t.soloed);
  return planPatternExpansion(tracks.filter(t => !midiOmission(t, anySoloed))).patternSteps;
}

/** Controllers are channel-wide. Only a common drum level and pan can be applied directly. */
export function drumMix(tracks: MidiTrack[]) {
  const drums = tracks.filter(isDrumTrack);
  const volume = drums[0]?.volume ?? 1;
  const pan = drums[0]?.pan ?? 0;
  return {
    volume: drums.every(t => t.volume === volume) ? volume : undefined,
    pan: drums.every(t => (t.pan ?? 0) === pan) ? pan : undefined,
  };
}

interface MidiNote {
  start: number;
  end: number;
  pitch: number;
  velocity: number;
}

// A volume-zero attack is silent in playback. Consume its entire tie chain
// before skipping it, or a continuation would become a fresh attack in MIDI.
function* audibleAttacks(track: MidiTrack, region: MidiState['loopRegion'], length: number) {
  const count = track.stepCount ?? DEFAULT_STEP_COUNT;
  const first = region?.start ?? 0;
  const cycle = region ? length : count;
  for (let position = 0; position < length;) {
    const step = (first + position) % count;
    if (!track.steps[step]) {
      position++;
      continue;
    }

    // Consume ties from this attack. As in playback, a cycle consisting
    // entirely of ties needs a fresh attack at the next cycle boundary.
    let span = 1;
    while (span < cycle && position + span < length) {
      const next = (step + span) % count;
      if (!track.steps[next] || !track.parameterLocks[next]?.tie) break;
      span++;
    }

    if (track.parameterLocks[step]?.volume !== 0) yield { position, step, span };
    position += span;
  }
}

function trackNotes(track: MidiTrack, state: MidiState, length: number): MidiNote[] {
  const gate = clamp(track.gate ?? TRACK_GATE_PARAMETER_DESCRIPTOR_V2.default, 0, 100);
  const trackSwing = (track.swing ?? 0) / 100;
  const swing = state.swing + (100 - state.swing) * trackSwing;
  const drum = isDrumTrack(track);
  const notes: MidiNote[] = [];

  for (const { position, step, span } of audibleAttacks(track, state.loopRegion, length)) {
    const lock = track.parameterLocks[step];
    const pitch = drum ? getDrumNote(track) : getSynthNotePitch(track, lock);
    const start = stepToTicks(position, swing, step);
    const duration = Math.max(1, Math.round((span - 1 + gate / 100) * TICKS_PER_STEP));
    const end = Math.min(start + duration, length * TICKS_PER_STEP);
    const previous = notes.at(-1);
    // MIDI note-off identifies a key, not a voice. A swung release must
    // never cut off a subsequent attack of the same key.
    if (previous?.pitch === pitch && previous.end > start) previous.end = start;
    notes.push({ pitch, start, end, velocity: getVelocity(lock) });
  }
  return notes;
}

export class MidiChannelError extends Error {
  constructor() {
    super('General MIDI has 15 pitched channels. Mute a pitched track or export in groups.');
  }
}

interface Part {
  track: MidiTrack;
  notes: MidiNote[];
  channel: number;
}

function assignChannels(parts: Part[]) {
  const pitched = parts.filter(p => !isDrumTrack(p.track));
  let shared: [Part, Part] | undefined;
  // Keyboardia allows 16 tracks. Preserve independent channels unless all
  // 16 are pitched. Only share when the patch, controls and key lifetimes agree.
  if (pitched.length === 16) {
    for (const [i, a] of pitched.entries()) {
      const b = pitched.slice(i + 1).find(b =>
        getSynthProgram(a.track) === getSynthProgram(b.track)
        && a.track.volume === b.track.volume
        && (a.track.pan ?? 0) === (b.track.pan ?? 0)
        && canShareChannel(a.notes, b.notes));
      if (b) {
        pitched.splice(pitched.indexOf(b), 1);
        shared = [a, b];
        break;
      }
    }
  }
  if (pitched.length > 15) throw new MidiChannelError();
  pitched.forEach((p, j) => { p.channel = j < DRUM_CHANNEL - 1 ? j + 1 : j + 2; });
  if (shared) shared[1].channel = shared[0].channel;
}

function canShareChannel(a: MidiNote[], b: MidiNote[]): boolean {
  let i = 0;
  for (const note of a) {
    while (i < b.length && b[i].end < note.start) i++;
    for (let j = i; j < b.length && b[j].start <= note.end; j++) {
      if (note.pitch === b[j].pitch) return false;
    }
  }
  return true;
}

/**
 * Sanitizes a filename for download.
 * Removes invalid characters and limits length.
 */
export function sanitizeFilename(name: string | null | undefined): string {
  if (!name || name.trim() === '') {
    return 'keyboardia';
  }

  return (
    name
      // Replace invalid filename characters with dash
      .replace(/[<>:"/\\|?*]/g, '-')
      // Replace spaces with dashes
      .replace(/\s+/g, '-')
      // Remove multiple consecutive dashes
      .replace(/-+/g, '-')
      // Remove leading/trailing dashes
      .replace(/^-+|-+$/g, '')
      // Limit length
      .slice(0, 100) || 'keyboardia'
  );
}

// ============================================================================
// Core Export Function
// ============================================================================

/**
 * Exports a Keyboardia session to MIDI format.
 *
 * @param state - Grid state containing tracks, tempo, and swing
 * @param options - Export options (session name for filename)
 * @returns Filename and raw MIDI data without browser-only APIs
 */
export function encodeMidi(
  state: MidiState,
  options: MidiExportOptions = {}
): MidiEncodingResult {
  const anySoloed = state.tracks.some(t => t.soloed);
  const active = state.tracks.filter(t => !midiOmission(t, anySoloed, state.loopRegion));
  const length = state.loopRegion
    ? state.loopRegion.end - state.loopRegion.start + 1
    : calculatePatternLength(active);
  const parts: Part[] = active.map(track => ({ track, notes: trackNotes(track, state, length), channel: DRUM_CHANNEL }));
  assignChannels(parts);
  const mix = drumMix(active);

  const tempo = new MidiWriter.Track();
  tempo.setTempo(state.tempo);
  tempo.setTimeSignature(4, 4, 24, 8);
  tempo.addTrackName('Tempo');
  // Retain trailing rests even when the last note ends well before the loop.
  tempo.addEvent(new MidiWriter.EndTrackEvent({ delta: length * TICKS_PER_STEP }));
  const tracks = [tempo];
  const initialized = new Set<number>();
  for (const { track, notes, channel } of parts) {
    const midiTrack = new MidiWriter.Track();
    midiTrack.addTrackName(track.name);
    const drum = channel === DRUM_CHANNEL;
    if (!initialized.has(channel)) {
      initialized.add(channel);
      if (!drum) {
        // Only ProgramChangeEvent expects a zero-based channel. Notes and
        // ControllerChangeEvent both subtract one inside midi-writer-js.
        midiTrack.addEvent(new MidiWriter.ProgramChangeEvent({
          instrument: getSynthProgram(track) - 1,
          channel: channel - 1,
        }));
      }
      const volume = drum ? mix.volume ?? 1 : track.volume;
      const pan = drum ? mix.pan ?? 0 : track.pan ?? 0;
      midiTrack.controllerChange(7, Math.round(clamp(volume, 0, 1) * 127), channel, 0);
      midiTrack.controllerChange(10, Math.round((clamp(pan, -1, 1) + 1) * 63.5), channel, 0);
    }

    // Absolute-start NoteEvent makes midi-writer-js merge the events twice
    // and emit duplicate end-of-track markers. Feed it ordered deltas instead.
    // Resolve simultaneous releases before attacks, keeping other keys held.
    const edges = notes.flatMap(note => [
      { tick: note.start, on: true, note },
      { tick: note.end, on: false, note },
    ]);
    edges.sort((a, b) => a.tick - b.tick || Number(a.on) - Number(b.on));
    const scale = drum && mix.volume === undefined ? track.volume : 1;
    let tick = 0;
    for (const edge of edges) {
      if (scale === 0) break;
      const delta = `T${edge.tick - tick}`;
      const pitch = edge.note.pitch;
      const velocity = Math.max(1, edge.note.velocity * scale);
      midiTrack.addEvent(edge.on
        ? new MidiWriter.NoteOnEvent({ channel, pitch, velocity, wait: delta })
        : new MidiWriter.NoteOffEvent({ channel, pitch, velocity, duration: delta }));
      tick = edge.tick;
    }
    midiTrack.addEvent(new MidiWriter.EndTrackEvent({ delta: length * TICKS_PER_STEP - tick }));
    tracks.push(midiTrack);
  }

  // Build MIDI file
  const writer = new MidiWriter.Writer(tracks);
  const midiData = writer.buildFile();

  // Convert to Uint8Array for TypeScript compatibility
  const uint8Array = new Uint8Array(midiData);

  // Generate filename
  const filename = `${sanitizeFilename(options.sessionName)}.mid`;

  return {
    filename,
    midiData: uint8Array,
  };
}

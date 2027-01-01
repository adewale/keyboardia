/**
 * Transport-neutral logic behind the MCP session-lifecycle and export tools.
 *
 * Nothing here talks to KV, a Durable Object, or the MCP SDK, so each rule can
 * be tested directly. The adapter in mcp.ts supplies the storage.
 */

import {
  DRUM_NOTE_MAP,
  MidiChannelError,
  drumMix,
  midiOmission,
  mappedSynthProgram,
  encodeMidi,
  isDrumTrack,
} from '../shared/midi-core';
import type { Session, SessionTrack } from '../shared/state';
import { McpSessionEditError } from './mcp-edits';

/**
 * How long a create key keeps resolving to the same session. An agent's retry
 * happens within seconds; a day is generous and bounds the stored keys.
 */
export const MCP_CREATE_IDEMPOTENCY_TTL_SECONDS = 24 * 60 * 60;

/**
 * The canonical URL an agent hands back to a person.
 *
 * Session UUIDs are the only access control Keyboardia has, so this is also why
 * `idempotency_key` is required to be a UUID rather than a caller-chosen label:
 * a memorable key like "house-beat" would let one agent's create silently
 * resolve to a different agent's session.
 */
export function sessionUrl(baseUrl: string, sessionId: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/s/${sessionId}`;
}

export interface McpSessionRef {
  session_id: string;
  url: string;
  immutable: boolean;
  name: string | null;
  remixed_from: string | null;
}

export function sessionRef(baseUrl: string, session: Session): McpSessionRef {
  return {
    session_id: session.id,
    url: sessionUrl(baseUrl, session.id),
    immutable: session.immutable,
    name: session.name,
    remixed_from: session.remixedFrom,
  };
}

// ============================================================================
// MIDI export
// ============================================================================

export type McpMidiOmissionReason = 'muted' | 'not_soloed' | 'empty';

export interface McpMidiOmittedTrack {
  track_id: string;
  name: string;
  reason: McpMidiOmissionReason;
}

export interface McpMidiUnsupportedFeature {
  feature: string;
  detail: string;
  track_ids?: string[];
}

export interface McpMidiExport {
  session_id: string;
  filename: string;
  mime_type: 'audio/midi';
  encoding: 'base64';
  data: string;
  byte_length: number;
  tempo: number;
  swing: number;
  exported_track_ids: string[];
  omitted_tracks: McpMidiOmittedTrack[];
  /**
   * Session state the Standard MIDI File cannot carry. Reported rather than
   * approximated silently, so an agent can tell someone what will not survive
   * the trip into their DAW.
   */
  unsupported: McpMidiUnsupportedFeature[];
}

function classifyTracks({ tracks, loopRegion }: Session['state']) {
  const anySoloed = tracks.some((track) => track.soloed);
  const exported: SessionTrack[] = [];
  const omitted: McpMidiOmittedTrack[] = [];
  for (const track of tracks) {
    const reason = midiOmission(track, anySoloed, loopRegion);
    if (reason) omitted.push({ track_id: track.id, name: track.name, reason });
    else exported.push(track);
  }

  return { exported, omitted };
}

/**
 * Everything the exporter drops or approximates, derived from the same session
 * the file was built from.
 */
export function describeUnsupportedMidiFeatures(
  session: Session,
  exportedTracks: SessionTrack[]
): McpMidiUnsupportedFeature[] {
  const unsupported: McpMidiUnsupportedFeature[] = [];

  const drums = exportedTracks.filter(isDrumTrack);
  const mix = drumMix(drums);
  if (mix.volume === undefined) {
    unsupported.push({
      feature: 'track_volume',
      detail: 'Drums share channel 10. Different drum levels scale note velocity, which may also affect timbre.',
      track_ids: drums.map(t => t.id),
    });
  }
  if (mix.pan === undefined) {
    unsupported.push({
      feature: 'track_pan',
      detail: 'Drums share channel 10. Conflicting pan positions are centered.',
      track_ids: drums.map(t => t.id),
    });
  }
  const recordings = drums.filter(t => !Object.hasOwn(DRUM_NOTE_MAP, t.sampleId.trim().toLowerCase()));
  if (recordings.length) {
    unsupported.push({
      feature: 'custom_recordings',
      detail: 'Recordings and slices use placeholder note 60 on the drum channel.',
      track_ids: recordings.map(t => t.id),
    });
  }

  const pitched = exportedTracks.filter(t => !isDrumTrack(t));
  const missing = pitched.filter(t => mappedSynthProgram(t) === undefined);
  if (missing.length) {
    unsupported.push({
      feature: 'instrument_program',
      detail: 'Unknown instruments fall back to Acoustic Grand Piano.',
      track_ids: missing.map(t => t.id),
    });
  }
  if (pitched.length) {
    unsupported.push({
      feature: 'instrument_timbre',
      detail: 'General MIDI patches approximate the instruments. Sample recordings, synth settings and articulation depend on the receiving device.',
      track_ids: pitched.map(t => t.id),
    });
  }
  if (pitched.length > 15) {
    unsupported.push({
      feature: 'shared_channel',
      detail: 'Two compatible pitched tracks share one channel. Editing its program, volume or pan affects both.',
    });
  }
  const envelopes = exportedTracks.filter(t => t.envelope || t.envelopeV2 || t.samplePlaybackMode
    || t.parameterLocks.some(lock => lock && Object.keys(lock).some(k => !['volume', 'pitch', 'tie'].includes(k))));
  if (envelopes.length) {
    unsupported.push({
      feature: 'envelope',
      detail: 'Gate and ties set note durations. Envelope stages and sample playback modes are not encoded.',
      track_ids: envelopes.map(t => t.id),
    });
  }

  if (session.state.effects) {
    unsupported.push({
      feature: 'effects',
      detail: 'Reverb, delay, and filter settings are audio processing with no Standard MIDI File representation.',
    });
  }

  if (session.state.loopRegion) {
    unsupported.push({
      feature: 'loop_repetition',
      detail: 'The selected loop is exported once. Enable repeat in the receiving application.',
    });
  }

  return unsupported;
}

/**
 * Workers have btoa but no Buffer. Chunked so a large file cannot blow the
 * argument limit on String.fromCharCode.
 */
export function toBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + CHUNK));
  }
  return btoa(binary);
}

/**
 * Runs Keyboardia's authoritative exporter over a session. The same
 * encodeMidi() the browser's Export MIDI button uses, so the bytes match for
 * identical state.
 */
export function exportSessionToMidi(session: Session): McpMidiExport {
  const { exported, omitted } = classifyTracks(session.state);

  if (exported.length === 0) {
    throw new McpSessionEditError(
      'This session has no audible notes to export.',
      'NOTHING_TO_EXPORT',
      409
    );
  }

  let result;
  try {
    result = encodeMidi(session.state, { sessionName: session.name });
  } catch (error) {
    if (error instanceof MidiChannelError) {
      throw new McpSessionEditError(error.message, 'MIDI_CHANNEL_LIMIT', 409);
    }
    throw error;
  }
  const { filename, midiData } = result;

  return {
    session_id: session.id,
    filename,
    mime_type: 'audio/midi',
    encoding: 'base64',
    data: toBase64(midiData),
    byte_length: midiData.byteLength,
    tempo: session.state.tempo,
    swing: session.state.swing,
    exported_track_ids: exported.map((track) => track.id),
    omitted_tracks: omitted,
    unsupported: describeUnsupportedMidiFeatures(session, exported),
  };
}

/**
 * Shared Message Type Definitions
 *
 * SINGLE SOURCE OF TRUTH for WebSocket message types.
 * Used by both frontend (sync/multiplayer.ts) and worker (worker/types.ts).
 *
 * IMPORTANT: Changes here affect both client and server. Run full test suite.
 *
 * Design decisions:
 * - Wire format uses SessionTrack (permissive, optional fields) not Track (strict)
 * - Client converts SessionTrack -> Track when receiving, applying defaults
 * - This allows backwards compatibility when adding new track fields
 */

import type {
  ParameterLock, EffectsState, FMParams, TrackEnvelope, EnvelopeTimeUnit, ScaleState,
  EnvelopeDuration, EnvelopeDurationUnit, EnvelopeStageName, SamplePlaybackMode, TrackEnvelopeV2,
} from './sync-types';
import type { SessionState, SessionTrack } from './state';
import type { PlayerInfo, CursorPosition } from './player';

/** Negotiated wire capability for the persisted ADSR/time-unit/gate slice. */
export const TRACK_ENVELOPE_CAPABILITY = 'track-envelope-v1';
export const TRACK_ENVELOPE_V2_CAPABILITY = 'track-envelope-v2';
export const TRACK_ENVELOPE_CAPABILITIES = [
  TRACK_ENVELOPE_V2_CAPABILITY,
] as const;

/** Negotiated hash shape that covers effects and the loop region. */
export const ORDERED_HASH_CAPABILITY = 'ordered-hash-v1';

// One ordered stream per editor and kind. A grid PUT cannot credit a title.
export function parseEditId(id: unknown): { stream: string; seq: number } | undefined {
  if (typeof id !== 'string' || id.length > 42) return;
  const parts = /^([GN][0-9a-f]{24})\.([1-9][0-9]*)$/.exec(id);
  if (!parts || !Number.isSafeInteger(Number(parts[2]))) return;
  return { stream: parts[1], seq: Number(parts[2]) };
}

export const STATE_HASH_V2_CAPABILITY = 'state-hash-v2';

/** Capabilities advertised by the current browser and Worker. */
export const SYNC_CAPABILITIES = [
  ...TRACK_ENVELOPE_CAPABILITIES,
  STATE_HASH_V2_CAPABILITY,
  ORDERED_HASH_CAPABILITY,
] as const;

// ============================================================================
// Sequence Number Support (Phase 13B)
// ============================================================================

/**
 * Client message sequence tracking.
 * - `seq`: Client-side incrementing counter per session
 * - `ack`: Last server seq acknowledged (for detecting missed messages)
 */
export interface MessageSequence {
  editId?: string;
  seq?: number;    // Message sequence number (client-incremented)
  ack?: number;    // Last acknowledged server sequence
}

/**
 * Server message sequence tracking.
 * - `seq`: Server-side incrementing counter (per session)
 * - `clientSeq`: Echo of client seq for request-response correlation
 */
export interface ServerMessageSequence {
  editId?: string;
  seq?: number;       // Server broadcast sequence number
  clientSeq?: number; // Client message seq being responded to (if applicable)
}

// ============================================================================
// Client -> Server Messages
// ============================================================================

/**
 * Base client message types (without sequence numbers).
 * Note: `add_track` uses SessionTrack for wire format compatibility.
 */
export type ClientMessageBase =
  | { type: 'toggle_step'; trackId: string; step: number }
  | { type: 'set_tempo'; tempo: number }
  | { type: 'set_swing'; swing: number }
  | { type: 'mute_track'; trackId: string; muted: boolean }
  | { type: 'solo_track'; trackId: string; soloed: boolean }
  | { type: 'set_parameter_lock'; trackId: string; step: number; lock: ParameterLock | null }
  | { type: 'add_track'; track: SessionTrack }
  | { type: 'delete_track'; trackId: string }
  | { type: 'clear_track'; trackId: string }
  // Change instrument (issue #63). Replaces only the sound source; renaming
  // stays set_track_name so it cannot erase a collaborator's custom label.
  | { type: 'set_track_instrument'; trackId: string; sampleId: string }
  // Legacy wire envelope retained during rolling deploys. New clients emit it
  // with the existing name so an older server preserves the label; a new
  // server ignores the caller-supplied name and runs the shared operation.
  | { type: 'set_track_sample'; trackId: string; sampleId: string; name: string }
  | { type: 'set_track_volume'; trackId: string; volume: number }
  | { type: 'set_track_pan'; trackId: string; pan: number }
  | { type: 'set_track_transpose'; trackId: string; transpose: number }
  | { type: 'set_track_step_count'; trackId: string; stepCount: number }
  | { type: 'set_track_swing'; trackId: string; swing: number }  // Phase 31D: Per-track swing
  | { type: 'set_track_name'; trackId: string; name: string }
  | { type: 'set_effects'; effects: EffectsState }
  | { type: 'set_scale'; scale: ScaleState }
  | { type: 'set_fm_params'; trackId: string; fmParams: FMParams }
  | { type: 'set_track_envelope'; trackId: string; envelope: TrackEnvelope | null }
  | { type: 'set_track_envelope_time_unit'; trackId: string; unit: EnvelopeTimeUnit }
  | { type: 'set_track_gate'; trackId: string; gate: number }
  | { type: 'set_track_envelope_v2'; trackId: string; envelope: TrackEnvelopeV2 | null; operationId: string }
  | { type: 'convert_track_envelope_units_v2'; trackId: string; targetUnit: EnvelopeDurationUnit; operationId: string }
  | { type: 'set_track_sample_playback_mode_v2'; trackId: string; mode: SamplePlaybackMode | null; operationId: string }
  | { type: 'set_track_gate_v2'; trackId: string; gate: number; operationId: string }
  | { type: 'set_envelope_lock_v2'; trackId: string; step: number; stage: EnvelopeStageName; duration: EnvelopeDuration | null; operationId: string }
  | { type: 'copy_sequence'; fromTrackId: string; toTrackId: string }
  | { type: 'move_sequence'; fromTrackId: string; toTrackId: string }
  | { type: 'set_session_name'; name: string }
  // Phase 31F: Batch operations for multi-select
  | { type: 'batch_clear_steps'; trackId: string; steps: number[] }
  | { type: 'batch_set_parameter_locks'; trackId: string; locks: { step: number; lock: ParameterLock }[] }
  // Phase 31G: Loop selection
  | { type: 'set_loop_region'; region: { start: number; end: number } | null }
  // Phase 31G: Track reorder (drag and drop) - uses trackId for commutativity
  | { type: 'reorder_tracks'; trackId: string; toIndex: number }
  // Phase 32: Pattern operations (sync fix)
  | { type: 'rotate_pattern'; trackId: string; direction: 'left' | 'right' }
  | { type: 'invert_pattern'; trackId: string }
  | { type: 'reverse_pattern'; trackId: string }
  | { type: 'mirror_pattern'; trackId: string; direction: 'left-to-right' | 'right-to-left' }
  | { type: 'euclidean_fill'; trackId: string; hits: number }
  | { type: 'play' }
  | { type: 'stop' }
  | { type: 'state_hash'; hash: string }
  | { type: 'request_snapshot' }
  | { type: 'clock_sync_request'; clientTime: number }
  | { type: 'cursor_move'; position: CursorPosition };

/** Client -> Server messages with sequence numbers */
export type ClientMessage = ClientMessageBase & MessageSequence;

// ============================================================================
// Server -> Client Messages
// ============================================================================

/**
 * Base server message types (without sequence numbers).
 * Note: `track_added` uses SessionTrack for wire format compatibility.
 */
export type ServerMessageBase =
  | { type: 'snapshot'; resolvedEditIds?: string[]; sessionName?: string | null; state: SessionState; players: PlayerInfo[]; playerId: string; capabilities?: string[]; immutable?: boolean; snapshotTimestamp?: number; serverSeq?: number; playingPlayerIds?: string[] }
  | { type: 'step_toggled'; trackId: string; step: number; value: boolean; playerId: string }
  | { type: 'tempo_changed'; tempo: number; playerId: string }
  | { type: 'swing_changed'; swing: number; playerId: string }
  | { type: 'track_muted'; trackId: string; muted: boolean; playerId: string }
  | { type: 'track_soloed'; trackId: string; soloed: boolean; playerId: string }
  | { type: 'parameter_lock_set'; trackId: string; step: number; lock: ParameterLock | null; playerId: string }
  | { type: 'track_added'; track: SessionTrack; playerId: string }
  | { type: 'track_deleted'; trackId: string; playerId: string }
  | { type: 'track_cleared'; trackId: string; playerId: string }
  // New-format response accepted for forward compatibility.
  | { type: 'track_instrument_set'; trackId: string; sampleId: string; playerId: string }
  // Rolling-deploy response envelope. New clients ignore `name` and run the
  // shared operation; older clients use it without crashing on an unknown type.
  | { type: 'track_sample_set'; trackId: string; sampleId: string; name: string; playerId: string }
  | { type: 'track_volume_set'; trackId: string; volume: number; playerId: string }
  | { type: 'track_pan_set'; trackId: string; pan: number; playerId: string }
  | { type: 'track_transpose_set'; trackId: string; transpose: number; playerId: string }
  | { type: 'track_step_count_set'; trackId: string; stepCount: number; playerId: string }
  | { type: 'track_swing_set'; trackId: string; swing: number; playerId: string }  // Phase 31D
  | { type: 'effects_changed'; effects: EffectsState; playerId: string }
  | { type: 'scale_changed'; scale: ScaleState; playerId: string }
  | { type: 'fm_params_changed'; trackId: string; fmParams: FMParams; playerId: string }
  | { type: 'track_envelope_set'; trackId: string; envelope: TrackEnvelope | null; playerId: string }
  | { type: 'track_envelope_time_unit_set'; trackId: string; unit: EnvelopeTimeUnit; playerId: string }
  | { type: 'track_gate_set'; trackId: string; gate: number; playerId: string }
  | { type: 'track_envelope_v2_set'; trackId: string; envelope: TrackEnvelopeV2 | null; operationId: string; playerId: string }
  | { type: 'track_envelope_units_v2_converted'; trackId: string; envelope: TrackEnvelopeV2; clampedStages?: EnvelopeStageName[]; operationId: string; playerId: string }
  | { type: 'track_sample_playback_mode_v2_set'; trackId: string; mode: SamplePlaybackMode | null; operationId: string; playerId: string }
  | { type: 'track_gate_v2_set'; trackId: string; gate: number; operationId: string; playerId: string }
  | { type: 'envelope_lock_v2_set'; trackId: string; step: number; stage: EnvelopeStageName; duration: EnvelopeDuration | null; operationId: string; playerId: string }
  | { type: 'mutation_rejected'; operationId: string; code: string; message: string; trackId?: string; authoritativeTrack?: SessionTrack }
  | { type: 'sequence_copied'; fromTrackId: string; toTrackId: string; steps: boolean[]; parameterLocks: (ParameterLock | null)[]; stepCount: number; playerId: string }
  | { type: 'sequence_moved'; fromTrackId: string; toTrackId: string; steps: boolean[]; parameterLocks: (ParameterLock | null)[]; stepCount: number; playerId: string }
  | { type: 'session_name_changed'; name: string; playerId: string }
  // Phase 31F: Batch operation broadcasts
  | { type: 'steps_cleared'; trackId: string; steps: number[]; playerId: string }
  | { type: 'parameter_locks_batch_set'; trackId: string; locks: { step: number; lock: ParameterLock }[]; playerId: string }
  // Phase 31G: Loop selection broadcast
  | { type: 'loop_region_changed'; region: { start: number; end: number } | null; playerId: string }
  // Phase 31G: Track reorder broadcast - uses trackId for commutativity
  | { type: 'tracks_reordered'; trackId: string; toIndex: number; playerId: string }
  // Phase 32: Pattern operation broadcasts (sync fix)
  | { type: 'pattern_rotated'; trackId: string; direction: 'left' | 'right'; steps: boolean[]; parameterLocks: (ParameterLock | null)[]; stepCount: number; playerId: string }
  | { type: 'pattern_inverted'; trackId: string; steps: boolean[]; parameterLocks: (ParameterLock | null)[]; stepCount: number; playerId: string }
  | { type: 'pattern_reversed'; trackId: string; steps: boolean[]; parameterLocks: (ParameterLock | null)[]; stepCount: number; playerId: string }
  | { type: 'pattern_mirrored'; trackId: string; direction: 'left-to-right' | 'right-to-left'; steps: boolean[]; parameterLocks: (ParameterLock | null)[]; stepCount: number; playerId: string }
  | { type: 'euclidean_filled'; trackId: string; hits: number; steps: boolean[]; parameterLocks: (ParameterLock | null)[]; stepCount: number; playerId: string }
  | { type: 'track_name_set'; trackId: string; name: string; playerId: string }
  | { type: 'playback_started'; playerId: string; startTime: number; tempo: number }
  | { type: 'playback_stopped'; playerId: string }
  | { type: 'player_joined'; player: PlayerInfo }
  | { type: 'player_left'; playerId: string }
  | { type: 'state_mismatch'; serverHash: string }
  | { type: 'state_hash_match' }
  | { type: 'clock_sync_response'; clientTime: number; serverTime: number }
  | { type: 'cursor_moved'; playerId: string; position: CursorPosition; color: string; name: string }
  | { type: 'error'; message: string; code?: string };

/** Server -> Client messages with sequence numbers */
export type ServerMessage = ServerMessageBase & ServerMessageSequence;

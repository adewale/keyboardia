/**
 * Shared Sync Types
 *
 * Canonical type definitions shared between frontend (types.ts) and
 * worker (worker/types.ts). This eliminates type duplication and ensures
 * parity across the serialization boundary.
 *
 * IMPORTANT: When modifying these types, both frontend and worker code
 * will be affected. Run full test suite after changes.
 */

/**
 * Parameter Lock - per-step parameter overrides (Elektron-style).
 * Each step can have different pitch, volume, etc.
 * Only non-undefined values override the track default.
 */
export interface ParameterLock {
  pitch?: number;  // Semitones offset from original (-24 to +24)
  volume?: number; // 0-1, multiplier on track volume
  tie?: boolean;   // Continue note from previous step (no new attack)
  attack?: number; // Per-note envelope attack override
  decay?: number;  // Per-note envelope decay override
  release?: number;// Per-note envelope release override
  /** Canonical v2 typed durations. Legacy numeric A/D/R remain readable during rolling deploys. */
  attackDuration?: import('./envelope-contract-v2').EnvelopeDuration;
  holdDuration?: import('./envelope-contract-v2').EnvelopeDuration;
  decayDuration?: import('./envelope-contract-v2').EnvelopeDuration;
  releaseDuration?: import('./envelope-contract-v2').EnvelopeDuration;
}

/**
 * FM synthesis parameters for tone:fm-* presets.
 * Allows per-track customization of FM synth sound.
 */
export interface FMParams {
  harmonicity: number;      // 0.5 to 10 - frequency ratio of modulator to carrier
  modulationIndex: number;  // 0 to 20 - intensity of frequency modulation
}

/**
 * Per-track amplitude-envelope override.
 *
 * The field is optional on a track: absence means "use the instrument preset".
 * Values on the wire are always normalized through shared/envelope.ts before
 * they enter session state.
 */
export interface TrackEnvelope {
  attack: number;   // Seconds, 0-4
  decay: number;    // Seconds, 0-4
  sustain: number;  // Linear level, 0-1
  release: number;  // Seconds, 0-8
}

export type EnvelopeTimeUnit = 'seconds' | 'steps';

export type {
  EnvelopeDuration,
  EnvelopeDurationUnit,
  EnvelopeModel,
  EnvelopeStageName,
  SamplePlaybackMode,
  TrackEnvelopeV2,
} from './envelope-contract-v2';

/**
 * Effects state for audio processing.
 * Synced across multiplayer clients for consistent sound.
 *
 * Note: bypass is synced (not local-only like mute/solo) because it affects
 * the artistic intent of the music. When effects are bypassed, everyone
 * should hear dry audio - this maintains "everyone hears the same music".
 */
export interface EffectsState {
  bypass?: boolean;  // true = effects disabled (dry signal only), default false
  reverb: {
    decay: number;  // 0.1 to 10 seconds
    wet: number;    // 0 to 1
  };
  delay: {
    time: string;      // Musical notation: "8n", "4n", "16n", etc.
    feedback: number;  // 0 to 0.95
    wet: number;       // 0 to 1
  };
  chorus: {
    frequency: number;  // 0.1 to 10 Hz
    depth: number;      // 0 to 1
    wet: number;        // 0 to 1
  };
  distortion: {
    amount: number;     // 0 to 1 (waveshaping intensity)
    wet: number;        // 0 to 1
  };
}

/**
 * Scale state for Key Assistant (Phase 29E).
 * Synced across multiplayer for harmonic coordination.
 *
 * When scale lock is enabled, all players' piano rolls are constrained
 * to the same scale, enabling harmonic safety across the ensemble.
 */
export interface ScaleState {
  root: string;       // Root note: 'C', 'C#', 'D', etc.
  scaleId: string;    // Scale identifier: 'minor-pentatonic', 'major', 'dorian', etc.
  locked: boolean;    // Whether scale lock is active (constrains the piano roll)
}

/**
 * Valid step count options (Phase 29F: Polyrhythm Support).
 * Canonical definition shared between frontend and worker for validation.
 *
 * Includes:
 * - Standard: 4, 8, 16, 32, 64, 128 (powers of 2)
 * - Groups of 3: 3, 6, 12, 24, 48, 96. A step is always a sixteenth, so
 *   these are 3-based lengths (12 steps is a bar of 3/4), not triplets.
 * - Odd lengths: 5, 7, 9, 10, 11, 13, 14, 15, 18, 20, 21, 27, 28, 36
 *
 * See specs/POLYRHYTHM-SUPPORT.md for full documentation.
 */
export const VALID_STEP_COUNTS = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 18, 20, 21, 24, 27, 28, 32, 36, 48, 64, 96, 128
] as const;
export type ValidStepCount = typeof VALID_STEP_COUNTS[number];

/** Set for O(1) validation lookups */
export const VALID_STEP_COUNTS_SET = new Set(VALID_STEP_COUNTS);

/**
 * Centralized Feature Flags Configuration
 *
 * Controls which features are enabled/disabled across the application.
 * Flags can be overridden via environment variables (VITE_FEATURE_*).
 *
 * Usage:
 *   import { features } from '../config/features';
 *   if (features.loopRuler) { ... }
 *
 * Environment variable override:
 *   VITE_FEATURE_LOOP_RULER=true  // Enable loop ruler
 *   VITE_FEATURE_LOOP_RULER=false // Disable loop ruler
 */

/**
 * Parse a boolean environment variable
 * Returns defaultValue if not set, true if 'true'/'1', false otherwise
 */
function parseEnvBool(envVar: string | undefined, defaultValue: boolean): boolean {
  if (envVar === undefined || envVar === '') {
    return defaultValue;
  }
  return envVar === 'true' || envVar === '1';
}

/**
 * Feature flags object - import this to check feature states
 */
export const features = {
  /**
   * Loop Ruler - UI for setting loop regions by dragging
   * Default: true (enabled — loop region state/scheduler integration is stable)
   */
  loopRuler: parseEnvBool(import.meta.env.VITE_FEATURE_LOOP_RULER, true),

  /**
   * Mixer Panel - Volume/pan controls for tracks
   * Default: true (stable feature)
   */
  mixerPanel: parseEnvBool(import.meta.env.VITE_FEATURE_MIXER_PANEL, true),

  /**
   * Pitch Overview - Visual display of track pitches
   * Default: true (stable feature)
   */
  pitchOverview: parseEnvBool(import.meta.env.VITE_FEATURE_PITCH_OVERVIEW, true),

  /**
   * Effects Panel - Reverb, delay, etc.
   * Default: true (stable feature)
   */
  effectsPanel: parseEnvBool(import.meta.env.VITE_FEATURE_EFFECTS_PANEL, true),

  /**
   * Velocity Lane - Per-step velocity editing
   * Default: true (stable feature)
   */
  velocityLane: parseEnvBool(import.meta.env.VITE_FEATURE_VELOCITY_LANE, true),

  /**
   * Multiplayer - Real-time collaboration via WebSocket
   * Default: true (stable feature)
   */
  multiplayer: parseEnvBool(import.meta.env.VITE_FEATURE_MULTIPLAYER, true),

  /**
   * Advanced Step Input - Multi-select and drag-to-paint
   * Default: true (stable feature)
   * When disabled, reverts to classic TR-808 style: click-to-toggle only
   * - Ctrl+Click: Does nothing (instead of toggle selection)
   * - Shift+Click: Always opens p-lock menu (instead of extend selection)
   * - Drag: Only toggles first step (instead of paint mode)
   */
  advancedStepInput: parseEnvBool(import.meta.env.VITE_FEATURE_ADVANCED_STEP_INPUT, true),

  /**
   * Worklet Scheduler - AudioWorklet-based scheduler for lower jitter
   * Falls back to the timer on unsupported browsers, load failure or processor errors.
   */
  workletScheduler: parseEnvBool(import.meta.env.VITE_FEATURE_WORKLET_SCHEDULER, true),

  /**
   * Editor exposure only. Runtime parsing, preservation, scheduling, audio
   * rendering, MCP, and notation must continue to honor authored v2 state when
   * this is false. Multiplayer editing additionally requires the worker's
   * `track-envelope-v2` capability.
   */
  envelopeV2: parseEnvBool(import.meta.env.VITE_FEATURE_ENVELOPE_V2, true),

  /** Asset experiments stay unavailable until their intake/listening packet is approved. */
  sampleReleaseTriggerExperiment: parseEnvBool(
    import.meta.env.VITE_FEATURE_SAMPLE_RELEASE_TRIGGER_EXPERIMENT,
    false,
  ),
  sampleLoopExperiment: parseEnvBool(
    import.meta.env.VITE_FEATURE_SAMPLE_LOOP_EXPERIMENT,
    false,
  ),
} as const;

/**
 * Type for feature flag keys
 */

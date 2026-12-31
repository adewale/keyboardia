/**
 * Tone.js Advanced Synths Integration
 *
 * This module provides Tone.js synthesizers for advanced sound design,
 * following the spec in specs/SYNTHESIS-ENGINE.md
 *
 * Synth Types:
 * - FMSynth: Frequency modulation (DX7-style electric piano, bells)
 * - AMSynth: Amplitude modulation (tremolo-rich sounds)
 * - MembraneSynth: Drum synthesis (kicks, toms)
 * - MetalSynth: Metallic percussion (hi-hats, cymbals)
 * - Plucked strings: tuned, damped pink-noise cycles
 * - DuoSynth: Two parallel synths (rich leads)
 */

import * as Tone from 'tone';
import { logger } from '../utils/logger';
import { parseInstrumentId } from './instrument-types';
import { NOTE_NAMES } from '../music/music-theory';
import { TONE_SOURCE_GAIN_DB, dbToGain } from './source-calibration';
import { absoluteToneStartTime } from './tone-schedule';
import type { TrackEnvelope } from '../shared/sync-types';
import { DEFAULT_TRACK_ENVELOPE } from '../shared/envelope';

/** Validate renderer-ready seconds without reapplying legacy authoring maxima. */
function rendererEnvelope(envelope: TrackEnvelope): TrackEnvelope {
  const finiteNonNegative = (value: number, fallback: number) =>
    Number.isFinite(value) ? Math.max(0, value) : fallback;
  return {
    attack: finiteNonNegative(envelope.attack, DEFAULT_TRACK_ENVELOPE.attack),
    decay: finiteNonNegative(envelope.decay, DEFAULT_TRACK_ENVELOPE.decay),
    sustain: Number.isFinite(envelope.sustain)
      ? Math.min(1, Math.max(0, envelope.sustain))
      : DEFAULT_TRACK_ENVELOPE.sustain,
    release: finiteNonNegative(envelope.release, DEFAULT_TRACK_ENVELOPE.release),
  };
}

/**
 * Synth type identifiers used in sample IDs
 * Format: "tone:{type}" e.g., "tone:fm-epiano"
 */
export type ToneSynthType =
  | 'fm-epiano'
  | 'fm-bass'
  | 'fm-bell'
  | 'am-bell'
  | 'am-tremolo'
  | 'membrane-kick'
  | 'membrane-tom'
  | 'metal-cymbal'
  | 'metal-hihat'
  | 'pluck-string'
  | 'duo-lead';

/**
 * Base synth types in Tone.js
 */
type BaseSynthType = 'fm' | 'am' | 'membrane' | 'metal' | 'pluck' | 'duo';

/**
 * Preset configuration for advanced synths
 */
export interface ToneSynthPreset {
  type: BaseSynthType;
  config: Record<string, unknown>;
}

const PLUCK_CONFIG = { dampening: 4000, resonance: 0.98 };

/**
 * Preset definitions for advanced synths
 * Based on classic synthesizer sounds (DX7, 808, etc.)
 */
export const TONE_SYNTH_PRESETS: Record<ToneSynthType, ToneSynthPreset> = {
  // FM Synths (DX7-style)
  'fm-epiano': {
    type: 'fm',
    config: {
      harmonicity: 3.01,
      modulationIndex: 14,
      envelope: {
        attack: 0.01,
        decay: 0.3,
        sustain: 0.2,
        release: 0.8,
      },
      modulation: {
        type: 'square',
      },
      modulationEnvelope: {
        attack: 0.01,
        decay: 0.4,
        sustain: 0.3,
        release: 0.8,
      },
    },
  },
  'fm-bass': {
    type: 'fm',
    config: {
      harmonicity: 2,
      modulationIndex: 8,
      envelope: {
        attack: 0.01,
        decay: 0.2,
        sustain: 0.4,
        release: 0.3,
      },
      modulation: {
        type: 'sine',
      },
    },
  },
  'fm-bell': {
    type: 'fm',
    config: {
      harmonicity: 5.01,
      modulationIndex: 20,
      envelope: {
        attack: 0.001,
        decay: 2,
        sustain: 0,
        release: 2,
      },
    },
  },

  // AM Synths
  'am-bell': {
    type: 'am',
    config: {
      harmonicity: 3.5,
      envelope: {
        attack: 0.001,
        decay: 1.5,
        sustain: 0,
        release: 1.5,
      },
    },
  },
  'am-tremolo': {
    type: 'am',
    config: {
      harmonicity: 1,
      envelope: {
        attack: 0.1,
        decay: 0.12,
        sustain: 0.8,
        release: 0.5,
      },
    },
  },

  // Membrane Synths (drum synthesis)
  'membrane-kick': {
    type: 'membrane',
    config: {
      pitchDecay: 0.05,
      octaves: 8,
      envelope: {
        attack: 0.001,
        decay: 0.4,
        sustain: 0.01,
        release: 1.4,
      },
    },
  },
  'membrane-tom': {
    type: 'membrane',
    config: {
      pitchDecay: 0.08,
      octaves: 4,
      envelope: {
        attack: 0.001,
        decay: 0.3,
        sustain: 0.02,
        release: 0.8,
      },
    },
  },

  // Metal Synths (cymbal synthesis)
  'metal-cymbal': {
    type: 'metal',
    config: {
      frequency: 200,
      harmonicity: 5.1,
      modulationIndex: 32,
      resonance: 4000,
      octaves: 1.5,
      envelope: {
        attack: 0.001,
        decay: 1.2,
        release: 0.8,
      },
    },
  },
  'metal-hihat': {
    type: 'metal',
    config: {
      frequency: 250,
      harmonicity: 5.1,
      modulationIndex: 40,
      resonance: 5000,
      octaves: 1,
      envelope: {
        attack: 0.001,
        decay: 0.1,
        release: 0.1,
      },
    },
  },

  // Plucked string
  'pluck-string': {
    type: 'pluck',
    config: PLUCK_CONFIG,
  },

  // Duo Synth (rich leads)
  'duo-lead': {
    type: 'duo',
    config: {
      harmonicity: 1.5,
      vibratoAmount: 0.5,
      vibratoRate: 5,
      voice0: {
        portamento: 0,
        oscillator: { type: 'sawtooth' },
        filterEnvelope: {
          attack: 0.01,
          decay: 0.2,
          sustain: 0.4,
          release: 0.5,
        },
        envelope: {
          attack: 0.01,
          decay: 0.2,
          sustain: 0.5,
          release: 0.5,
        },
      },
      voice1: {
        portamento: 0,
        oscillator: { type: 'square' },
        filterEnvelope: {
          attack: 0.01,
          decay: 0.2,
          sustain: 0.4,
          release: 0.5,
        },
        envelope: {
          attack: 0.01,
          decay: 0.2,
          sustain: 0.5,
          release: 0.5,
        },
      },
    },
  },
};

// NOTE_NAMES imported from ../music/music-theory (canonical source)

type SharedSynth = Tone.FMSynth | Tone.AMSynth | Tone.MembraneSynth | Tone.MetalSynth | Tone.DuoSynth;
type SharedType = Exclude<BaseSynthType, 'pluck'>;

/**
 * Tone's comb delay floors its length then reads one frame behind, making a
 * 21.07-frame C7 repeat every 22 frames. Its output is a repeating cycle of
 * filtered pink noise, scaled by resonance each pass. Describe that cycle
 * as harmonics so Web Audio can repeat it at the exact note frequency.
 */
function pluckWave(context: Tone.BaseContext, hz: number): PeriodicWave {
  const length = Math.ceil(context.sampleRate / (2 * hz));
  const real = new Float32Array(length);
  const imag = new Float32Array(length);
  for (let n = 1; n < length; n++) {
    // Pink power falls as 1/n. Retain the 4 kHz one-pole low-pass rolloff.
    const amplitude = 0.11 / Math.sqrt(n * (1 + (n * hz / PLUCK_CONFIG.dampening) ** 2));
    const phase = 2 * Math.PI * Math.random();
    real[n] = amplitude * Math.cos(phase);
    imag[n] = amplitude * Math.sin(phase);
  }
  return context.createPeriodicWave(real, imag, { disableNormalization: true });
}

/**
 * ToneSynthManager - Manages Tone.js synthesizers
 *
 * Features:
 * - Lazy initialization of synth instances
 * - Proper cleanup on disposal
 * - Semitone to frequency/note conversion
 */
export class ToneSynthManager {
  private synths: Map<SharedType, SharedSynth> = new Map();
  private output: Tone.Gain | null = null;
  private sourceGains: Map<BaseSynthType, Tone.Gain> = new Map();
  private plucks = new Set<() => void>();
  private activePresets: Map<BaseSynthType, ToneSynthType> = new Map();
  private fmOverride: { harmonicity: number; modulationIndex: number } | null = null;
  private envelopeOverride: TrackEnvelope | null = null;
  private appliedEnvelopeSignatures = new Map<BaseSynthType, string>();
  private ready = false;

  /**
   * Initialize the synth manager
   */
  async initialize(): Promise<void> {
    if (this.ready) return;

    logger.audio.log('Initializing ToneSynthManager...');

    // Create output gain node
    this.output = new Tone.Gain(1);

    this.ready = true;
    logger.audio.log('ToneSynthManager initialized');
  }

  /**
   * Get the output node for connecting to effects
   */
  getOutput(): Tone.Gain | null {
    return this.output;
  }

  /**
   * Check if manager is ready
   */
  isReady(): boolean {
    return this.ready;
  }

  /**
   * Get or create a synth instance for the given type
   */
  private getSynth(type: SharedType): SharedSynth {
    let synth = this.synths.get(type);

    if (!synth) {
      synth = this.createSynth(type);
      if (this.output) {
        const sourceGain = new Tone.Gain(1);
        synth.connect(sourceGain);
        this.sourceGains.set(type, sourceGain);
        sourceGain.connect(this.output);
      }
      this.synths.set(type, synth);
    }

    return synth;
  }

  /**
   * Create a new synth instance
   */
  private createSynth(type: SharedType): SharedSynth {
    switch (type) {
      case 'fm':
        return new Tone.FMSynth();
      case 'am':
        return new Tone.AMSynth();
      case 'membrane':
        return new Tone.MembraneSynth();
      case 'metal':
        return new Tone.MetalSynth();
      case 'duo':
        return new Tone.DuoSynth();
      default:
        throw new Error(`Unknown synth type: ${type}`);
    }
  }

  private configWithEnvelope(
    preset: ToneSynthPreset,
    noteEnvelope?: TrackEnvelope,
  ): Record<string, unknown> {
    const envelope = noteEnvelope ?? this.envelopeOverride;
    if (!envelope || preset.type === 'pluck') return preset.config;
    const value = rendererEnvelope(envelope);
    const canonical = {
      ...value,
      attackCurve: 'linear',
      decayCurve: 'linear',
      releaseCurve: 'exponential',
    };
    if (preset.type === 'duo') {
      const voice0 = (preset.config.voice0 ?? {}) as Record<string, unknown>;
      const voice1 = (preset.config.voice1 ?? {}) as Record<string, unknown>;
      return {
        ...preset.config,
        voice0: { ...voice0, envelope: canonical },
        voice1: { ...voice1, envelope: canonical },
      };
    }
    return { ...preset.config, envelope: canonical };
  }

  private applyPresetConfig(
    synth: SharedSynth,
    presetName: ToneSynthType,
    preset: ToneSynthPreset,
    noteEnvelope?: TrackEnvelope,
  ): void {
    const envelope = noteEnvelope ?? this.envelopeOverride;
    const signature = envelope ? JSON.stringify(rendererEnvelope(envelope)) : 'preset';
    if (this.activePresets.get(preset.type) === presetName
        && this.appliedEnvelopeSignatures.get(preset.type) === signature) return;

    synth.set(this.configWithEnvelope(preset, envelope ?? undefined));
    this.activePresets.set(preset.type, presetName);
    this.appliedEnvelopeSignatures.set(preset.type, signature);
    if (preset.type === 'fm' && this.fmOverride && synth instanceof Tone.FMSynth) {
      synth.harmonicity.value = this.fmOverride.harmonicity;
      synth.modulationIndex.value = this.fmOverride.modulationIndex;
    }
  }

  private playPluck(
    note: string, duration: string | number, time: number, volume: number, noteEnvelope?: TrackEnvelope,
  ): void {
    if (!this.output) return;
    const context = this.output.context;
    const hz = Tone.Frequency(note).toFrequency();
    if (!Number.isFinite(hz) || hz < 1 || hz >= context.sampleRate / 2) throw Error('Invalid pluck frequency');
    const gate = Tone.Time(duration).toSeconds();
    const settings = rendererEnvelope(noteEnvelope ?? this.envelopeOverride ?? DEFAULT_TRACK_ENVELOPE);
    const oscillator = context.createOscillator();
    oscillator.setPeriodicWave(pluckWave(context, hz));
    oscillator.frequency.value = hz;
    // A note owns its own decay and ADSR. A following attack must not retune
    // the ringing string or reopen its envelope.
    const decay = new Tone.Gain(1);
    const envelope = new Tone.AmplitudeEnvelope({
      ...settings, attackCurve: 'linear', decayCurve: 'linear', releaseCurve: 'exponential',
    });
    const dispose = () => {
      oscillator.onended = null;
      oscillator.stop();
      oscillator.disconnect();
      decay.dispose();
      envelope.dispose();
      this.plucks.delete(dispose);
    };
    oscillator.connect(decay.input);
    decay.connect(envelope);
    envelope.connect(this.output);
    const timeConstant = -1 / (hz * Math.log(PLUCK_CONFIG.resonance));
    decay.gain.setValueAtTime(dbToGain(TONE_SOURCE_GAIN_DB['pluck-string']), time);
    decay.gain.setTargetAtTime(0, time, timeConstant);
    envelope.triggerAttackRelease(duration, time, volume);
    oscillator.start(time);
    this.plucks.add(dispose);
    oscillator.onended = dispose;
    oscillator.stop(time + Math.min(gate + settings.release, 12 * timeConstant));
  }

  /**
   * Play a note with the specified preset
   * @param volume Volume multiplier from P-lock (0-1, default 1)
   */
  playNote(
    presetName: ToneSynthType,
    note: string | number,
    duration: string | number,
    time: number,
    volume: number = 1,
    noteEnvelope?: TrackEnvelope,
  ): void {
    if (!this.ready) {
      logger.audio.warn('ToneSynthManager not ready');
      return;
    }

    const preset = TONE_SYNTH_PRESETS[presetName];
    if (!preset) {
      throw new Error(`Unknown preset: ${presetName}`);
    }

    const noteValue = typeof note === 'number' ? this.semitoneToNoteName(note) : note;
    const startTime = absoluteToneStartTime(time, Tone.immediate());

    // A rejected attack must not silently move to a different timestamp.
    try {
      if (preset.type === 'pluck') {
        this.playPluck(noteValue, duration, startTime, volume, noteEnvelope);
      } else {
        const synth = this.getSynth(preset.type);
        // Reapplying the preset on every note would erase live FM controls.
        this.applyPresetConfig(synth, presetName, preset, noteEnvelope);
        this.sourceGains.get(preset.type)?.gain.setValueAtTime(dbToGain(TONE_SOURCE_GAIN_DB[presetName]), startTime);
        synth.triggerAttackRelease(noteValue, duration, startTime, volume);
      }
    } catch (error) {
      logger.audio.error(`Tone.js timing error at ${startTime.toFixed(3)} - note skipped:`, error);
    }
  }

  /**
   * Play a note using semitone offset from C4
   */
  playNoteSemitone(
    presetName: ToneSynthType,
    semitone: number,
    duration: string | number,
    time: number,
    volume: number = 1,
    noteEnvelope?: TrackEnvelope,
  ): void {
    const noteName = this.semitoneToNoteName(semitone);
    this.playNote(presetName, noteName, duration, time, volume, noteEnvelope);
  }

  /**
   * Set FM synthesis parameters for the FM synth
   * This affects all FM presets (fm-epiano, fm-bass, fm-bell) since they share the synth
   * @param harmonicity Frequency ratio between modulator and carrier (0.5-10)
   * @param modulationIndex Intensity of modulation (0-20)
   */
  setFMParams(harmonicity: number, modulationIndex: number): void {
    this.fmOverride = { harmonicity, modulationIndex };
    if (!this.ready) {
      logger.audio.warn('ToneSynthManager not ready for FM params');
      return;
    }

    const synth = this.synths.get('fm');
    if (synth && synth instanceof Tone.FMSynth) {
      synth.harmonicity.value = harmonicity;
      synth.modulationIndex.value = modulationIndex;
      logger.audio.log(`FM params set: harmonicity=${harmonicity}, modIndex=${modulationIndex}`);
    }
  }

  /** Apply or clear the authored per-track amplitude envelope. */
  setEnvelope(envelope: TrackEnvelope | null): void {
    this.envelopeOverride = envelope ? rendererEnvelope(envelope) : null;
    this.appliedEnvelopeSignatures.clear();
    for (const [type, synth] of this.synths) {
      const presetName = this.activePresets.get(type);
      if (presetName) this.applyPresetConfig(synth, presetName, TONE_SYNTH_PRESETS[presetName]);
    }
  }

  /**
   * Clear the persisted FM override without replacing the live synth.
   * The active preset values are restored synchronously so a state reset
   * during playback cannot drop the next scheduled note while rebuilding.
   */
  resetFMParams(): void {
    this.fmOverride = null;
    if (!this.ready) return;

    const synth = this.synths.get('fm');
    const presetName = this.activePresets.get('fm');
    if (!(synth instanceof Tone.FMSynth) || !presetName) return;

    const config = TONE_SYNTH_PRESETS[presetName].config;
    if (typeof config.harmonicity === 'number') {
      synth.harmonicity.value = config.harmonicity;
    }
    if (typeof config.modulationIndex === 'number') {
      synth.modulationIndex.value = config.modulationIndex;
    }
  }

  /**
   * Get current FM params from the active FM synth
   */
  getFMParams(): { harmonicity: number; modulationIndex: number } | null {
    if (this.fmOverride) return { ...this.fmOverride };
    const synth = this.synths.get('fm');
    if (synth && synth instanceof Tone.FMSynth) {
      return {
        harmonicity: synth.harmonicity.value,
        modulationIndex: synth.modulationIndex.value,
      };
    }
    return null;
  }

  /**
   * Convert semitone offset from C4 to note name
   * @param semitone Semitone offset (0 = C4, 12 = C5, -12 = C3)
   * @returns Note name like "C4", "F#5", etc.
   */
  semitoneToNoteName(semitone: number): string {
    // C4 is semitone 0
    const baseOctave = 4;
    const baseSemitone = 0; // C

    const absoluteSemitone = semitone + (baseOctave * 12) + baseSemitone;
    const octave = Math.floor(absoluteSemitone / 12);
    const noteIndex = ((absoluteSemitone % 12) + 12) % 12;

    return `${NOTE_NAMES[noteIndex]}${octave}`;
  }

  /**
   * Get available preset names
   */
  getPresetNames(): ToneSynthType[] {
    return Object.keys(TONE_SYNTH_PRESETS) as ToneSynthType[];
  }

  /**
   * Dispose all synth instances
   */
  dispose(): void {
    if (!this.ready) return;

    logger.audio.log('Disposing ToneSynthManager...');

    // Dispose all synth instances
    for (const synth of this.synths.values()) {
      synth.dispose();
    }
    this.synths.clear();
    this.activePresets.clear();
    this.appliedEnvelopeSignatures.clear();
    this.fmOverride = null;
    this.envelopeOverride = null;

    for (const gain of this.sourceGains.values()) {
      gain.dispose();
    }
    this.sourceGains.clear();
    for (const dispose of this.plucks) dispose();

    // Dispose output
    this.output?.dispose();
    this.output = null;

    this.ready = false;
    logger.audio.log('ToneSynthManager disposed');
  }
}

// NOTE: Singleton pattern removed in Phase 22.
// Singletons cache Tone.js nodes across HMR (Hot Module Reload), causing
// "cannot connect to an AudioNode belonging to a different audio context" errors.
// Always use `new ToneSynthManager()` to ensure nodes are in the current AudioContext.
// See audio-context-safety.test.ts for comprehensive documentation.

/**
 * Check if a sample ID is a Tone.js synth
 */
export function isToneSynth(sampleId: string): boolean {
  // Use centralized instrument-types.ts utility to avoid namespace inconsistency
  return parseInstrumentId(sampleId).type === 'tone';
}

/**
 * Extract the preset name from a Tone.js synth sample ID
 */
export function getToneSynthPreset(sampleId: string): ToneSynthType | null {
  if (!isToneSynth(sampleId)) return null;
  const preset = sampleId.replace('tone:', '') as ToneSynthType;
  return TONE_SYNTH_PRESETS[preset] ? preset : null;
}

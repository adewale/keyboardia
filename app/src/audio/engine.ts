import type { GridState, Sample, TrackEnvelope } from '../types';
import { createSynthesizedSamples, selectSampleBuffer, selectTonalOctave, tonalOctaveOffset } from './samples';
import {
  synthEngine,
  SYNTH_PRESETS,
  semitoneToFrequency,
  serializeSynthParams as encodeSynthParams,
  deserializeSynthParams as decodeSynthParams,
  normalizeSynthAttackSeconds,
  normalizeSynthReleaseSeconds,
  type SynthParams,
} from './synth';
import { logger } from '../utils/logger';
import { onStartFailure } from './playback-start';
import { ToneEffectsChain, type EffectsState, DEFAULT_EFFECTS_STATE } from './toneEffects';
import { ToneSynthManager, isToneSynth, getToneSynthPreset, type ToneSynthType } from './toneSynths';
import {
  AdvancedSynthEngine,
  isAdvancedSynth,
  getAdvancedSynthPresetId,
  ADVANCED_SYNTH_PRESETS,
  getUnifiedAdvancedSynthPreset,
} from './advancedSynth';
import {
  sampledInstrumentRegistry,
  SAMPLED_INSTRUMENTS,
  getSampledInstrumentQuarantine,
  isSampledInstrument,
} from './sampled-instrument';
import { instrumentPresetId } from '../shared/instrument-classification';
import { collectSampledInstruments } from './instrument-types';
import { DEFAULT_MIDI_VELOCITY } from './velocity';
import { TrackBusManager } from './track-bus-manager';
import { TrackSynthRegistry } from './track-synth-registry';
import { pitchSemitonesToWorkletRatio } from './pitch-shift-range';
import { computeEnvelopeStart } from './envelope-anchor';
import { registerHmrDispose } from '../utils/hmr';
import { supportsAudioWorklet, loadWorkletModule } from './worklet-support';
import pitchShiftWorkletUrl from './worklets/pitch-shift.worklet.ts?worker&url';
import { MeteringHost, meteringHost } from './metering-host';
import { prepareFirstStep } from './scheduler-first-step';
import { releaseWorkletScheduler, scheduler, upgradeToWorkletScheduler } from './scheduler';
import { audioMetrics, type AudioMetricsSnapshot } from './metrics/audio-metrics';
import * as Tone from 'tone';
import { clamp, DEFAULT_TEMPO, MIN_TEMPO, MAX_TEMPO } from '../shared/constants';
import {
  MASTER_COMPRESSOR_SETTINGS,
  MASTER_INPUT_TRIM,
  MASTER_MAKEUP_GAIN,
  MASTER_OUTPUT_TRIM,
  NOTE_FADE_SECONDS,
} from './constants';
import {
  AudioRuntimeReadiness,
  samePlaybackTracks,
  type PlaybackTrack,
  type AudioRuntimeState,
} from './audio-runtime-readiness';
import type { AudioTime } from './audio-time';
import type { TimestampedParameterUpdate } from './parameter-automation';
import { AudioGraphOwner } from './audio-graph-owner';
import { canResumeAudioContext, setAudioContextParked } from './audio-context-parking';

export type AutomatableSynthParameter =
  | 'filterFrequency'
  | 'filterResonance'
  | 'lfoRate'
  | 'oscMix';
import {
  effectiveAudioEnvelope,
  resolvedEnvelopeV2ToLegacy,
  resolvedEnvelopeV2ToToneSchedule,
  translateTrackEnvelope,
  type EnvelopeNoteLock,
  type EnvelopeTimeUnit,
} from './envelope-translate';
import { ENVELOPE_EPSILON } from './sample-voice';
import { getEffectiveTrackEnvelopeV2, getPresetTrackEnvelope } from '../shared/envelope';
import { RELEASE_TAIL_GUARD_SEC } from './note-schedule';
import { isSynthRendererApproved } from './synth-renderer-migration';
import { scheduleAudioClockCleanup } from './audio-clock-cleanup';
import {
  isTrackEnvelopeV2,
  resolveEnvelopeV2,
  type ResolvedEnvelopeV2,
  type SamplePlaybackMode,
  type TrackEnvelopeV2,
} from '../shared/envelope-contract-v2';

// iOS Safari uses webkitAudioContext
const AudioContextClass = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;

// Audio Engineering Constants
const FADE_TIME = NOTE_FADE_SECONDS;
const AUDIO_CLOCK_POLL_MS = 20;
const AUDIO_CLOCK_LIVENESS_TIMEOUT_MS = 160;

function isRecoverableContextState(state: string): boolean {
  return state === 'suspended' || state === 'interrupted';
}

/**
 * Resolve only when a context reported as running is actually advancing.
 * Safari can transiently report `running` after an interruption while leaving
 * currentTime parked, which otherwise looks ready but produces no sound.
 */
async function observeAudioClock(
  context: Pick<AudioContext, 'currentTime' | 'state'>,
  timeoutMs = AUDIO_CLOCK_LIVENESS_TIMEOUT_MS,
  pollMs = AUDIO_CLOCK_POLL_MS,
): Promise<'paused' | 'live' | 'stalled'> {
  if ((context.state as string) !== 'running') return 'paused';
  const initialTime = context.currentTime;
  const interval = Math.max(1, pollMs);
  const attempts = Math.max(1, Math.ceil(Math.max(0, timeoutMs) / interval));

  for (let attempt = 0; attempt < attempts; attempt++) {
    await new Promise<void>(resolve => setTimeout(resolve, interval));
    if ((context.state as string) !== 'running') return 'paused';
    if (context.currentTime > initialTime + 1e-6) return 'live';
  }

  return 'stalled';
}

export async function waitForLiveAudioClock(
  context: Pick<AudioContext, 'currentTime' | 'state'>,
  timeoutMs?: number,
  pollMs?: number,
): Promise<boolean> {
  return await observeAudioClock(context, timeoutMs, pollMs) === 'live';
}

// Grain size used by pitch-shift.worklet.ts. The worklet introduces one
// grain of latency before producing meaningful output, so the envelope
// ramp on its output must be delayed by grainSize / sampleRate seconds.
// KEEP IN SYNC with processorOptions.grainSize (default 1024).
const PITCH_SHIFT_GRAIN_SIZE = 1024;
export class AudioEngine {
  private readonly runtimeReadiness = new AudioRuntimeReadiness();
  private audioContext: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private makeupTrim: GainNode | null = null;
  private outputTrim: GainNode | null = null;
  private audioGraph: AudioGraphOwner | null = null;
  private samples: Map<string, Sample> = new Map();
  private trackBusManager: TrackBusManager | null = null; // Phase 25: Unified audio bus
  /** Base faders may arrive from session state before AudioContext/buses exist. */
  private pendingTrackVolumes = new Map<string, number>();
  /** Pan can arrive from a load or collaborator before AudioContext exists. */
  private pendingTrackPans = new Map<string, number>();
  /** IDs from the last grid snapshot, used to reclaim remotely removed tracks. */
  private syncedTrackIds = new Set<string>();
  private initialized = false;
  private initializationPromise: Promise<void> | null = null;
  private playbackPreparation: {
    snapshot: readonly PlaybackTrack[];
    request: Promise<boolean>;
  } | null = null;
  private unlockListenerAttached = false;
  private unlockHandler: (() => Promise<void>) | null = null; // Store reference for cleanup
  private visibilityHandler: (() => void) | null = null;
  private stateChangeHandler: (() => void) | null = null;
  private removeLifecycleListeners: (() => void) | null = null;
  private pageParked = false;
  private parkEpoch = 0;
  private parking: Promise<void> | null = null;

  // Promise lock prevents overlapping gesture/visibility/state recoveries.
  private resumePromise: Promise<boolean> | null = null;

  // Tone.js integration (Phase 22: Synthesis Engine)
  private toneEffects: ToneEffectsChain | null = null;
  private toneSynthRegistry: TrackSynthRegistry<ToneSynthManager>;
  private advancedSynthRegistry: TrackSynthRegistry<AdvancedSynthEngine>;
  // Shared, eagerly-created synth instances used for SamplePicker preview
  // and any other trackId-less play call. They connect directly to the
  // effects chain (no track bus, no metering slot). See merged_bug_002.
  private previewToneSynth: ToneSynthManager | null = null;
  private previewAdvancedSynth: AdvancedSynthEngine | null = null;
  private toneInitialized = false;
  private toneInitPromise: Promise<void> | null = null;
  private effectsChainConnected = false; // Track if masterGain was rerouted to effects
  private pitchShiftLoaded = false;
  private tempo = DEFAULT_TEMPO;

  // Shared-control overrides applied to every (current and future) advanced
  // synth instance. `undefined` means "leave the engine's default value alone".
  private advancedOverrides: {
    filterFrequency?: number;
    filterResonance?: number;
    lfoRate?: number;
    lfoAmount?: number;
    attack?: number;
    release?: number;
    oscMix?: number;
  } = {};
  // FM parameters are track state, not a global synth preference. Keeping the
  // pending override keyed by track also lets instrument replacement delete it
  // before a fresh preset instance is created.
  private trackFMOverrides = new Map<
    string,
    { harmonicity: number; modulationIndex: number }
  >();
  private trackEnvelopeOverrides = new Map<string, TrackEnvelope>();
  /** Active canonical v2 overrides retained for managed sample renderers. */
  private trackEnvelopeV2Overrides = new Map<string, TrackEnvelopeV2>();
  private trackEnvelopeTimeUnits = new Map<string, EnvelopeTimeUnit>();
  private trackGateOverrides = new Set<string>();

  private resolveNoteEnvelope(
    sampleId: string,
    trackId: string | undefined,
    noteLock?: EnvelopeNoteLock,
    resolvedEnvelope?: ResolvedEnvelopeV2,
  ): TrackEnvelope | undefined {
    if (resolvedEnvelope) return resolvedEnvelopeV2ToLegacy(resolvedEnvelope);
    if (!noteLock || !trackId) return undefined;
    const unit = this.trackEnvelopeTimeUnits.get(trackId) ?? 'seconds';
    const base = this.trackEnvelopeOverrides.get(trackId)
      ?? translateTrackEnvelope(
        getPresetTrackEnvelope(sampleId) ?? { attack: .003, decay: 0, sustain: 1, release: .1 },
        this.tempo,
        // Preset definitions are always authored in seconds. The selected
        // unit governs explicit track values and per-step locks only.
        'seconds',
      );
    return effectiveAudioEnvelope(base, this.tempo, unit, noteLock);
  }

  constructor() {
    this.toneSynthRegistry = new TrackSynthRegistry<ToneSynthManager>({
      factory: async (trackId) => this.createToneSynthForTrack(trackId),
      dispose: (synth) => synth.dispose(),
    });
    this.advancedSynthRegistry = new TrackSynthRegistry<AdvancedSynthEngine>({
      factory: async (trackId) => this.createAdvancedSynthForTrack(trackId),
      dispose: (synth) => synth.dispose(),
    });
  }

  private assertRuntimeGeneration(
    generation: number,
    graph: AudioGraphOwner | null = this.audioGraph,
  ): asserts graph is AudioGraphOwner {
    if (!this.runtimeReadiness.isCurrent(generation)) {
      throw new Error(`Stale audio runtime generation ${generation}`);
    }
    if (!graph || graph !== this.audioGraph) {
      throw new Error(`Audio graph was replaced for runtime generation ${generation}`);
    }
    graph.assertCurrent(generation);
  }

  private async createToneSynthForTrack(trackId: string): Promise<ToneSynthManager> {
    const generation = this.runtimeReadiness.getState().generation;
    const graph = this.audioGraph;
    const trackBusManager = this.trackBusManager;
    if (!this.audioContext || !trackBusManager) {
      throw new Error('Cannot create per-track tone synth: engine not initialized');
    }
    this.assertRuntimeGeneration(generation, graph);
    const manager = new ToneSynthManager();
    await manager.initialize();
    try {
      this.assertRuntimeGeneration(generation, graph);
      if (trackBusManager !== this.trackBusManager) {
        throw new Error(`Track bus graph was replaced for runtime generation ${generation}`);
      }
    } catch (error) {
      manager.dispose();
      throw error;
    }
    const output = manager.getOutput();
    const busInput = trackBusManager.getBusInput(trackId);
    if (output) {
      // Tone.Gain.connect accepts native AudioNodes via Tone's compat layer;
      // cast via the param type of connect() to satisfy the mixed-type API.
      output.connect(busInput as Parameters<typeof output.connect>[0]);
    }
    const fmOverride = this.trackFMOverrides.get(trackId);
    if (fmOverride) {
      manager.setFMParams(
        fmOverride.harmonicity,
        fmOverride.modulationIndex,
      );
    }
    manager.setEnvelope(this.trackEnvelopeOverrides.get(trackId) ?? null);
    logger.audio.log(`Created ToneSynthManager for track ${trackId}`);
    return manager;
  }

  private async createAdvancedSynthForTrack(trackId: string): Promise<AdvancedSynthEngine> {
    const generation = this.runtimeReadiness.getState().generation;
    const graph = this.audioGraph;
    const trackBusManager = this.trackBusManager;
    if (!this.audioContext || !trackBusManager) {
      throw new Error('Cannot create per-track advanced synth: engine not initialized');
    }
    this.assertRuntimeGeneration(generation, graph);
    const synth = new AdvancedSynthEngine();
    await synth.initialize();
    try {
      this.assertRuntimeGeneration(generation, graph);
      if (trackBusManager !== this.trackBusManager) {
        throw new Error(`Track bus graph was replaced for runtime generation ${generation}`);
      }
    } catch (error) {
      synth.dispose();
      throw error;
    }
    synth.setTempo(this.tempo);
    const output = synth.getOutput();
    const busInput = trackBusManager.getBusInput(trackId);
    if (output) {
      output.connect(busInput as Parameters<typeof output.connect>[0]);
    }
    const ov = this.advancedOverrides;
    if (ov.filterFrequency !== undefined) synth.setFilterFrequency(ov.filterFrequency);
    if (ov.filterResonance !== undefined) synth.setFilterResonance(ov.filterResonance);
    if (ov.lfoRate !== undefined) synth.setLfoRate(ov.lfoRate);
    if (ov.lfoAmount !== undefined) synth.setLfoAmount(ov.lfoAmount);
    if (ov.attack !== undefined) synth.setAttack(ov.attack);
    if (ov.release !== undefined) synth.setRelease(ov.release);
    if (ov.oscMix !== undefined) synth.setOscMix(ov.oscMix);
    synth.setEnvelope(this.trackEnvelopeOverrides.get(trackId) ?? null);
    logger.audio.log(`Created AdvancedSynthEngine for track ${trackId}`);
    return synth;
  }

  /** Eagerly create the tone synth for a track (avoids first-note latency). */
  async warmToneSynthForTrack(trackId: string): Promise<void> {
    if (!this.toneInitialized) return;
    await this.toneSynthRegistry.getOrCreate(trackId);
  }

  /** Eagerly create the advanced synth for a track (avoids first-note latency). */
  async warmAdvancedSynthForTrack(trackId: string, presetId?: string): Promise<void> {
    if (!this.toneInitialized) return;
    const synth = await this.advancedSynthRegistry.getOrCreate(trackId);
    if (presetId !== undefined) synth.setPreset(presetId);
  }

  /**
   * Ensure the shared preview synths exist. Used by trackId-less play
   * calls (e.g. SamplePicker hover). Connected directly to the effects
   * chain so they bypass the per-track bus and metering pipeline. See
   * merged_bug_002 — without this the first preview was silent and
   * leaked a phantom track bus + metering slot.
   */
  private async ensurePreviewSynths(generation: number): Promise<void> {
    const graph = this.audioGraph;
    this.assertRuntimeGeneration(generation, graph);
    const effectsInput = this.toneEffects?.getInput();
    if (this.previewToneSynth === null) {
      const m = new ToneSynthManager();
      await m.initialize();
      try {
        this.assertRuntimeGeneration(generation, graph);
      } catch (error) {
        m.dispose();
        throw error;
      }
      const out = m.getOutput();
      if (out && effectsInput) {
        out.connect(effectsInput as Parameters<typeof out.connect>[0]);
      }
      this.previewToneSynth = m;
    }
    if (this.previewAdvancedSynth === null) {
      const a = new AdvancedSynthEngine();
      await a.initialize();
      try {
        this.assertRuntimeGeneration(generation, graph);
      } catch (error) {
        a.dispose();
        throw error;
      }
      a.setTempo(this.tempo);
      const ov = this.advancedOverrides;
      if (ov.filterFrequency !== undefined) a.setFilterFrequency(ov.filterFrequency);
      if (ov.filterResonance !== undefined) a.setFilterResonance(ov.filterResonance);
      if (ov.lfoRate !== undefined) a.setLfoRate(ov.lfoRate);
      if (ov.lfoAmount !== undefined) a.setLfoAmount(ov.lfoAmount);
      if (ov.attack !== undefined) a.setAttack(ov.attack);
      if (ov.release !== undefined) a.setRelease(ov.release);
      if (ov.oscMix !== undefined) a.setOscMix(ov.oscMix);
      const out = a.getOutput();
      if (out && effectsInput) {
        out.connect(effectsInput as Parameters<typeof out.connect>[0]);
      }
      this.previewAdvancedSynth = a;
    }
  }

  /**
   * Get the AudioContext for creating worklet nodes.
   */
  getAudioContext(): AudioContext | null {
    return this.audioContext;
  }

  /** Synchronized master-bus tap points for the Phase 43 measurement rig. */
  getMasterCaptureTaps(): {
    preCompressor: AudioNode;
    postMakeup: AudioNode;
    userOutput: AudioNode;
  } | null {
    if (!this.audioGraph || !this.masterGain || !this.compressor) return null;
    // A recorder can arm on the native path while Tone is still starting.
    // Only the graph terminal stays connected across a successful handoff.
    const userOutput = this.audioGraph.getOutputInput(this.runtimeReadiness.getState().generation);
    const toneTaps = this.effectsChainConnected && this.toneEffects?.getCaptureTaps();
    if (toneTaps) return { ...toneTaps, userOutput };
    // The native fallback shares the calibrated post-compressor makeup trim;
    // without it Chromium's DynamicsCompressor adds about 1.86 dB at -20 dBFS.
    return {
      preCompressor: this.masterGain,
      postMakeup: this.makeupTrim ?? this.compressor,
      userOutput,
    };
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (this.initializationPromise) return this.initializationPromise;

    const generation = this.runtimeReadiness.beginStart();
    const request = this.initializeInternal(generation)
      .then(() => {
        this.runtimeReadiness.markBaseReady(generation);
      })
      .catch((error: unknown) => {
        this.runtimeReadiness.fail(generation, 'starting', error);
        throw error;
      })
      .finally(() => {
        if (this.initializationPromise === request) this.initializationPromise = null;
      });
    this.initializationPromise = request;
    return request;
  }

  private async initializeInternal(generation: number): Promise<void> {

    // Create AudioContext (must be triggered by user gesture)
    // Use webkitAudioContext for older iOS Safari
    this.audioContext = new AudioContextClass();
    this.audioGraph?.dispose();
    this.audioGraph = new AudioGraphOwner(this.audioContext, generation);
    this.attachLifecycleListeners();

    // Resume if suspended or interrupted (iOS-specific state)
    // iOS can put the context in 'interrupted' state
    if (!this.pageParked && isRecoverableContextState(this.audioContext.state)) {
      logger.audio.log('AudioContext state:', this.audioContext.state, '- attempting resume');
      await this.audioContext.resume();
      this.assertRuntimeGeneration(generation);
      logger.audio.log('AudioContext state after resume:', this.audioContext.state);
    }
    if (this.pageParked) this.parkAudioClock();

    // Create master gain
    this.masterGain = this.audioContext.createGain();
    this.masterGain.gain.value = MASTER_INPUT_TRIM;

    // Phase 25: Initialize track bus manager for unified audio routing
    this.trackBusManager = new TrackBusManager(this.audioContext, this.masterGain);
    for (const [trackId, volume] of this.pendingTrackVolumes) {
      this.trackBusManager.setTrackVolume(trackId, volume);
    }
    for (const [trackId, pan] of this.pendingTrackPans) {
      this.trackBusManager.setTrackPan(trackId, pan);
    }

    // Create compressor/limiter to prevent clipping when multiple sources play
    // This is essential - without it, 8 samples at 0.85 each could sum to 6.8 (clipping)
    this.compressor = this.audioContext.createDynamicsCompressor();
    this.compressor.threshold.value = MASTER_COMPRESSOR_SETTINGS.threshold;
    this.compressor.knee.value = MASTER_COMPRESSOR_SETTINGS.knee;
    this.compressor.ratio.value = MASTER_COMPRESSOR_SETTINGS.ratio;
    this.compressor.attack.value = MASTER_COMPRESSOR_SETTINGS.attack;
    this.compressor.release.value = MASTER_COMPRESSOR_SETTINGS.release;
    this.makeupTrim = this.audioContext.createGain();
    this.makeupTrim.gain.value = MASTER_MAKEUP_GAIN;
    this.outputTrim = this.audioContext.createGain();
    this.outputTrim.gain.value = MASTER_OUTPUT_TRIM;

    // Signal chain: tracks -> masterGain -> compressor -> makeup -> safety trim -> destination
    this.masterGain.connect(this.compressor);
    this.compressor.connect(this.makeupTrim);
    this.makeupTrim.connect(this.outputTrim);
    this.audioGraph.connect(this.outputTrim, generation);

    // Initialize synth engine
    synthEngine.initialize(this.audioContext, this.masterGain);

    // Initialize sampled instrument registry (Phase 22)
    // Phase 23: Lazy loading - instruments load on-demand, not at startup
    sampledInstrumentRegistry.initialize(this.audioContext, this.masterGain);
    for (const instrumentId of SAMPLED_INSTRUMENTS) {
      sampledInstrumentRegistry.register(instrumentId, '/instruments');
    }
    logger.audio.log('Registered sampled instruments (lazy loading enabled):', SAMPLED_INSTRUMENTS);

    // Select the scheduler before exposing playback readiness. Otherwise a
    // slow module load could swap out a running timer and stop the first loop.
    const [samples] = await Promise.all([
      createSynthesizedSamples(this.audioContext),
      this === audioEngine && upgradeToWorkletScheduler(this.audioContext),
    ]);
    this.assertRuntimeGeneration(generation);
    this.samples = samples;

    // Phase W: Initialize AudioWorklet modules (metering, etc.)
    // Non-blocking — worklets are optional enhancements
    this.initializeWorklets(generation).catch(err => {
      logger.audio.warn('AudioWorklet initialization failed (non-fatal):', err);
    });

    // Phase W: Wire up audio metrics providers
    audioMetrics.setContextInfoProvider(() => ({
      state: this.audioContext?.state ?? 'unknown',
      sampleRate: this.audioContext?.sampleRate ?? 0,
      baseLatency: (this.audioContext as AudioContext & { baseLatency?: number })?.baseLatency ?? 0,
    }));

    audioMetrics.setVoiceUtilizationProvider(() => {
      let advancedActive = 0;
      this.advancedSynthRegistry.forEach((synth) => {
        advancedActive += synth.getDiagnostics()?.activeVoices ?? 0;
      });
      return {
        synthEngine: { active: synthEngine.getVoiceCount(), max: 16 },
        advancedSynth: { active: advancedActive, max: 8 },
      };
    });

    this.initialized = true;

    // Note: Debug tools (initDebugTracer, initPlaybackDebug, initBugPatterns) are
    // initialized by debug-coordinator.ts on page load, not here.
    // This prevents double-initialization when AudioEngine initializes on first play.

    // Expose engine reference for debug tools
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (window as any).__audioEngine__ = this;

    // Run initial bug detection (logs warnings if patterns detected)
    if (typeof window !== 'undefined' && window.__DEBUG_TRACE__) {
      void Promise.all([
        import('../utils/bug-patterns'),
        import('../utils/debug-tracer'),
      ]).then(([{ runAllDetections }, { tracer }]) => {
        const detectionResults = runAllDetections();
        for (const [patternId, result] of detectionResults) {
          if (result.detected) {
            tracer.warning('bug-detection', `Pattern detected: ${patternId}`, result.message || 'Bug pattern detected', result.evidence);
          }
        }
      }).catch((error: unknown) => {
        logger.audio.warn('Initial bug detection failed (non-fatal):', error);
      });
    }

    logger.audio.log('AudioEngine initialized, state:', this.audioContext.state);
    logger.audio.log('Loaded samples:', Array.from(this.samples.keys()));

    // Mobile Chrome workaround: attach document-level listeners to unlock audio
    // This handles cases where the audio context gets re-suspended
    this.attachUnlockListeners();

    // Initialize Tone.js effects and synths (async, non-blocking)
    // This is done after basic initialization so audio can start playing
    // while effects are being set up
    this.initializeTone().catch(err => {
      logger.audio.error('Failed to initialize Tone.js:', err);
    });
  }

  /**
   * Initialize Tone.js effects and advanced synths
   * Called automatically after basic initialization
   * Uses promise locking to prevent concurrent initialization attempts
   * Public to allow external components to trigger Tone.js initialization on demand
   */
  async initializeTone(): Promise<void> {
    // Already initialized
    if (this.toneInitialized) return;

    // CRITICAL: Require AudioEngine to be initialized first
    // Without our own AudioContext, Tone.js would use its auto-created context,
    // causing a mismatch when we later create our AudioContext
    if (!this.audioContext) {
      throw new Error('Cannot initialize Tone.js: AudioEngine.audioContext is not set. Call initialize() first.');
    }

    // Initialization in progress - wait for existing promise
    if (this.toneInitPromise) {
      return this.toneInitPromise;
    }

    const generation = this.runtimeReadiness.getState().generation;
    const graph = this.audioGraph;
    this.assertRuntimeGeneration(generation, graph);

    // Create and store the initialization promise
    this.toneInitPromise = (async () => {
      let candidateEffects: ToneEffectsChain | null = null;
      try {
        // CRITICAL: Set Tone.js to use our existing AudioContext BEFORE starting
        // This ensures all Tone.js nodes are in the same context as our native nodes
        // (masterGain, compressor, etc.) so they can be connected together.
        //
        // Phase 29 fix: Tone.js auto-creates its own AudioContext when imported.
        // We need to switch to our context. IMPORTANT: Do NOT close the old context
        // as that corrupts Tone.js internal state. Just call setContext() and let
        // the old context be garbage collected.
        const existingToneContext = Tone.getContext();
        if (existingToneContext.rawContext !== this.audioContext) {
          logger.audio.log('Switching Tone.js to engine context (old context will be GC\'d)');
        }
        // Safe to use ! here because we checked this.audioContext exists above
        Tone.setContext(this.audioContext!);

        // Tone.start() resumes the shared native clock. The graph can be
        // prepared while parked, but only restoration may start it then.
        const startTone = () => canResumeAudioContext(this.audioContext!) ? Tone.start() : undefined;
        await startTone();
        this.assertRuntimeGeneration(generation, graph);
        logger.audio.log('Tone.js context state:', Tone.getContext().state);

        // SAFEGUARD: Verify Tone.js is using our AudioContext
        // This catches HMR issues where Tone.js might have a stale context
        const toneContext = Tone.getContext().rawContext;
        if (toneContext !== this.audioContext) {
          // Log detailed diagnostics but don't throw - try to proceed anyway
          logger.audio.error('AudioContext mismatch detected!', {
            toneContextState: toneContext.state,
            engineContextState: this.audioContext?.state,
            toneContextSampleRate: toneContext.sampleRate,
            engineContextSampleRate: this.audioContext?.sampleRate,
          });
          // Instead of throwing, try to force Tone.js to use our context
          logger.audio.log('Attempting to force Tone.js context switch...');
          Tone.setContext(this.audioContext!);
          await startTone();
          this.assertRuntimeGeneration(generation, graph);
          logger.audio.log('Tone.js context after force switch:', Tone.getContext().state);
          if (Tone.getContext().rawContext !== this.audioContext) {
            throw new Error(
              'Cannot initialize Tone.js: context switch failed; refusing to construct a disconnected Tone graph.',
            );
          }
        }

        // Initialize effects chain
        candidateEffects = new ToneEffectsChain();
        await candidateEffects.initialize(graph.getOutputInput(generation));
        this.assertRuntimeGeneration(generation, graph);
        candidateEffects.setTempo(this.tempo);
        this.toneEffects = candidateEffects;

        // Connect master gain to effects chain input
        // Signal flow: masterGain -> toneEffects -> destination
        // Note: We disconnect from compressor and route through effects instead
        // Only do this once - prevent errors on retry if first attempt partially succeeded
        if (this.masterGain && this.compressor && !this.effectsChainConnected) {
          const effectsInput = this.toneEffects.getInput();
          if (effectsInput) {
            // CRITICAL: Actually connect masterGain to effects chain!
            // This routes ALL audio (procedural samples, synth:* presets, piano)
            // through the effects before reaching destination.
            // Effects are dry by default (wet=0), users enable via FX panel.
            //
            // BUG FIX: Wrap in try-catch to handle partial connection failures
            try {
              // Disconnect masterGain from compressor (original: masterGain -> compressor -> destination)
              this.masterGain.disconnect(this.compressor);

              // Connect masterGain to effects input. Since we called Tone.setContext() above,
              // both our native nodes and Tone.js nodes are in the same AudioContext.
              // We use Tone.connect() which handles the native-to-Tone bridging.
              Tone.connect(this.masterGain, effectsInput);

              this.effectsChainConnected = true;
              logger.audio.log('Master gain connected to Tone.js effects chain');
            } catch (connectError) {
              // Reconnect to compressor as fallback to maintain audio path
              logger.audio.error('Failed to connect effects chain, falling back:', connectError);
              try {
                this.masterGain.connect(this.compressor);
              } catch {
                // Ignore - compressor may not be connected
              }
            }
          }
        }

        // Per-track synth instances are created lazily by the registries
        // and connected to that track's bus, not to a shared effects input.
        // The global Tone.js infrastructure (context, effects chain,
        // masterGain routing) is now fully prepared.

        this.toneInitialized = true;

        // Eagerly create the shared preview synths so SamplePicker hover
        // never gets a silent first note (merged_bug_002). Failures here
        // are non-fatal — preview just falls back to no-op.
        await this.ensurePreviewSynths(generation).catch((err) => {
          logger.audio.warn('Preview synth init failed (previews will be silent):', err);
        });

        logger.audio.log('Tone.js infrastructure ready (per-track synths created on demand)');
      } catch (err) {
        if (candidateEffects && candidateEffects !== this.toneEffects) {
          candidateEffects.dispose();
        }
        // An old graph can reject after a replacement has started.
        if (this.audioGraph === graph) this.toneInitPromise = null;
        logger.audio.error('Tone.js initialization error:', err);
        throw err;
      }
    })();

    return this.toneInitPromise;
  }

  /**
   * Initialize AudioWorklet modules (metering, etc.)
   * Non-blocking — worklets are optional enhancements that fall back gracefully.
   */
  private async initializeWorklets(generation: number): Promise<void> {
    if (!this.audioContext || !supportsAudioWorklet(this.audioContext)) {
      logger.audio.log('AudioWorklet not supported, skipping worklet initialization');
      return;
    }

    // Initialize metering worklet for per-track level analysis
    try {
      const loaded = await meteringHost.initialize(this.audioContext);
      if (!this.runtimeReadiness.isCurrent(generation)) return;
      if (loaded) {
        logger.audio.log('Metering worklet initialized');
        // Retroactively connect any track buses created before the worklet loaded
        this.connectExistingBusesToMetering();
      }
    } catch (err) {
      logger.audio.warn('Metering worklet failed to load:', err);
    }

    // Load pitch-shift worklet for high-quality pitch shifting
    try {
      this.pitchShiftLoaded = await loadWorkletModule(this.audioContext, pitchShiftWorkletUrl, 'pitch-shift-worklet');
      if (!this.runtimeReadiness.isCurrent(generation)) return;
    } catch (err) {
      logger.audio.warn('Pitch-shift worklet failed to load:', err);
    }
  }

  /**
   * Connect all existing track buses to the metering worklet.
   * Called after the worklet loads (which is async and may complete
   * after track buses have already been created).
   */
  private connectExistingBusesToMetering(): void {
    if (!this.trackBusManager || !meteringHost.isAvailable()) return;
    for (const trackId of this.trackBusManager.getActiveTrackIds()) {
      const bus = this.trackBusManager.getOrCreateBus(trackId);
      meteringHost.connectTrack(trackId, bus.getOutputNode());
    }
    logger.audio.log(`Connected ${this.trackBusManager.getBusCount()} existing buses to metering`);
  }

  /**
   * Get a snapshot of all audio performance metrics.
   * Used by the debug overlay and window.audioDebug.metrics().
   */
  getAudioMetrics(): AudioMetricsSnapshot {
    return audioMetrics.getSnapshot();
  }

  /**
   * Get the metering host for connecting track meters.
   */
  getMeteringHost(): MeteringHost {
    return meteringHost;
  }

  /**
   * Check if AudioWorklet is supported in the current context.
   */
  supportsWorklets(): boolean {
    return this.audioContext ? supportsAudioWorklet(this.audioContext) : false;
  }

  /**
   * Mobile Chrome workaround: attach document-level listeners to unlock audio.
   * Chrome on Android requires user gesture to start audio, and the context
   * can become suspended again after periods of inactivity.
   * @see https://developer.chrome.com/blog/autoplay
   *
   * Uses promise locking to prevent concurrent resume() calls when multiple
   * events fire (e.g., touchstart + touchend on single tap).
   */
  private attachUnlockListeners(): void {
    if (this.unlockListenerAttached) return;
    this.unlockListenerAttached = true;

    // Store handler reference for cleanup
    this.unlockHandler = async () => {
      // A gesture is also the only reliable opportunity to recover Safari's
      // rarer "running but parked" clock state, so verify liveness even when
      // the state string does not say suspended.
      await this.resumeAllAudioContexts('user-gesture');
    };

    // Listen for various user gestures that can unlock audio
    // touchstart is crucial for mobile Chrome
    const events = ['touchstart', 'touchend', 'click', 'keydown'];
    events.forEach(event => {
      document.addEventListener(event, this.unlockHandler!, { once: false, passive: true });
    });

    this.visibilityHandler = () => {
      if (document.visibilityState === 'visible') {
        void this.resumeAllAudioContexts('visibilitychange');
      }
    };
    document.addEventListener('visibilitychange', this.visibilityHandler);
    this.attachLifecycleListeners();

    this.stateChangeHandler = () => {
      const state = this.audioContext?.state as string | undefined;
      logger.audio.log('AudioContext statechange event, state:', state);
      // A resume already in flight when the page froze may finish late.
      if (state === 'running' && this.pageParked) this.parkAudioClock();
      if (
        state
        && isRecoverableContextState(state)
        && document.visibilityState !== 'hidden'
      ) {
        void this.resumeAllAudioContexts('statechange');
      }
    };
    this.audioContext?.addEventListener?.('statechange', this.stateChangeHandler);

    logger.audio.log('Audio unlock listeners attached');
  }

  // A hidden page can keep playing. A frozen or cached page cannot service
  // the renderer. Park the audio clock itself so queued voices, envelopes
  // and the next unsent step keep their relative positions across restoration.
  private attachLifecycleListeners(): void {
    if (this.removeLifecycleListeners) return;
    let cached = false;
    let frozen = false;
    const synchronize = (event: Event) => {
      if (event.type === 'pagehide' || event.type === 'pageshow') {
        if (!(event as PageTransitionEvent).persisted) return;
        cached = event.type === 'pagehide';
      } else {
        frozen = event.type === 'freeze';
      }
      if (this.pageParked === (cached || frozen)) return;
      this.pageParked = cached || frozen;
      if (!this.pageParked) {
        if (document.visibilityState === 'visible') void this.resumeAllAudioContexts(event.type);
        return;
      }
      // A pending Tone.start() may outlive this freeze. Restoration must
      // start its own recovery even if the old request never completes.
      this.parkEpoch++;
      this.resumePromise = null;
      this.parkAudioClock();
    };
    window.addEventListener('pagehide', synchronize);
    window.addEventListener('pageshow', synchronize);
    document.addEventListener('freeze', synchronize);
    document.addEventListener('resume', synchronize);
    this.removeLifecycleListeners = () => {
      window.removeEventListener('pagehide', synchronize);
      window.removeEventListener('pageshow', synchronize);
      document.removeEventListener('freeze', synchronize);
      document.removeEventListener('resume', synchronize);
    };
  }

  private parkAudioClock(): void {
    const context = this.audioContext;
    if (!context) return;
    setAudioContextParked(context, true);
    if (context.state !== 'running' || this.parking) return;
    // A freeze can overtake the WebKit clock reset. Share the pending
    // suspension, then let the latest lifecycle epoch own restoration.
    const clear = () => { if (this.parking === parking) this.parking = null; };
    const parking = context.suspend().then(clear, error => {
      clear();
      logger.audio.warn('Unable to park audio', error);
    });
    this.parking = parking;
  }

  /** Resume native and Tone contexts, then prove that the shared clock is live. */
  private async resumeAllAudioContexts(trigger: string): Promise<boolean> {
    const context = this.audioContext;
    const generation = this.runtimeReadiness.getState().generation;
    const epoch = this.parkEpoch;
    const current = () => !this.pageParked && epoch === this.parkEpoch
      && this.audioContext === context && this.runtimeReadiness.isCurrent(generation);
    if (!context || !current()) return false;
    if (this.parking) {
      const parking = this.parking;
      await parking;
      if (!current() || (this.parking && this.parking !== parking)) return false;
      this.parking = null;
    }
    setAudioContextParked(context, false);
    if (this.resumePromise) return this.resumePromise;

    if ((context.state as string) === 'closed') return false;

    const resumeAttempt = async (): Promise<boolean> => {
      // The media-element route can only begin inside a user gesture. Calling
      // this for every recovery is cheap and idempotent, and rejected attempts
      // remain retryable on the next gesture.
      this.audioGraph?.unlock();

      // Once Tone infrastructure exists, changing Tone's global context does
      // not migrate any effects or per-track nodes already constructed in the
      // old context. Fail closed instead of reporting native readiness while
      // those nodes remain permanently disconnected from the engine graph.
      if (this.toneInitialized && Tone.getContext().rawContext !== context) {
        logger.audio.error('Tone.js/native AudioContext mismatch during recovery; playback remains blocked');
        return false;
      }

      if (isRecoverableContextState(context.state as string)) {
        await context.resume();
      }

      if (!current()) return false;
      if (!this.toneInitialized) return true;

      await Tone.start();
      if (!current()) return false;

      // Tone.start() has historically missed WebKit's non-standard
      // "interrupted" state. Resume the underlying context as a fallback.
      const resumableRawContext = Tone.getContext().rawContext as BaseAudioContext & {
        resume?: () => Promise<void>;
      };
      if (
        isRecoverableContextState(resumableRawContext.state as string)
        && typeof resumableRawContext.resume === 'function'
      ) {
        await resumableRawContext.resume();
      }
      return true;
    };

    const recovery = (async (): Promise<boolean> => {
      try {
        logger.audio.log(`Resuming audio (trigger: ${trigger}), state:`, context.state);
        if (!await resumeAttempt()) return false;
        if ((context.state as string) !== 'running') return false;
        const before = context.currentTime;
        const clock = await observeAudioClock(context);
        if (clock === 'live') return current();
        if (!current() || (context.state as string) === 'closed') return false;

        // WebKit can resolve resume() with a stationary, 'running' clock.
        // Another resume() is a no-op in that state. Cycle the same graph
        // once, only after a full observation window with no progress.
        logger.audio.warn(`AudioContext clock remained parked after ${trigger}; retrying resume`);
        if (clock === 'stalled' && context.state === 'running' && typeof context.suspend === 'function') {
          if (context.currentTime > before) return true;
          this.parkAudioClock();
          await this.parking;
          if (!current() || (context.state as string) === 'closed') return false;
          setAudioContextParked(context, false);
        }
        await context.resume();
        if (!current()) return false;
        if (this.toneInitialized) {
          if (Tone.getContext().rawContext !== context) {
            logger.audio.error('Tone.js/native AudioContext mismatch during retry; playback remains blocked');
            return false;
          }
          await Tone.start();
        }
        const live = await waitForLiveAudioClock(context);
        if (!live) {
          logger.audio.error(`AudioContext clock did not recover after ${trigger}`);
        }
        return live && current();
      } catch (error) {
        logger.audio.error(`Failed to resume AudioContext (trigger: ${trigger}):`, error);
        return false;
      }
    })();

    this.resumePromise = recovery;
    try {
      return await recovery;
    } finally {
      if (this.resumePromise === recovery) this.resumePromise = null;
    }
  }

  /**
   * Ensure audio context is running (call before playback)
   * Returns true if audio is ready to play
   *
   * iOS Safari can put the context in 'interrupted' state which also needs resume()
   * @see https://developer.apple.com/forums/thread/23499
   *
   * Phase 29 fix: Also ensures Tone.js context is resumed when Web Audio context
   * was suspended. This fixes the "instruments worked then stopped" bug where
   * Tone.js synths (advanced:*, tone:*) stop producing sound after browser
   * suspends the AudioContext (e.g., tab goes to background).
   */
  async ensureAudioReady(): Promise<boolean> {
    if (!this.audioContext) {
      logger.audio.warn('AudioContext not created');
      return false;
    }
    return this.resumeAllAudioContexts('playback');
  }

  /**
   * Play a synthesizer note (real-time synthesis, not sample-based)
   * Phase 25: Added trackId for per-track audio routing via TrackBusManager
   * @param volume - Volume multiplier from P-lock (0-1, default 1)
   * @param trackId - Optional track ID for per-track audio routing
   */
  playSynthNote(
    noteId: string,
    presetName: string,
    semitone: number,
    time: number,
    duration?: number,
    volume: number = 1,
    trackId?: string,
    midiVelocity: number = DEFAULT_MIDI_VELOCITY,
    noteEnvelopeLock?: EnvelopeNoteLock,
    resolvedEnvelope?: ResolvedEnvelopeV2,
    authoredEnvelope: boolean = resolvedEnvelope !== undefined,
  ): void {
    const quarantine = getSampledInstrumentQuarantine(presetName);
    if (quarantine) {
      logger.audio.error(`[QUARANTINED] ${presetName}: ${quarantine.reason}. Choose ${quarantine.replacement} explicitly.`);
      return;
    }
    if (!SYNTH_PRESETS[presetName]) {
      logger.audio.warn(`playSynthNote: Unknown preset "${presetName}", falling back to "lead"`);
    }
    const actualPresetName = SYNTH_PRESETS[presetName] ? presetName : 'lead';

    logger.audio.log(`playSynthNote: noteId=${noteId}, preset=${actualPresetName}, time=${time.toFixed(3)}, vol=${volume}`);

    if (isSynthRendererApproved(actualPresetName)) {
      this.playAdvancedSynth(
        `native:${actualPresetName}`,
        semitone,
        time,
        duration ?? 0.3,
        volume,
        trackId,
        midiVelocity,
        noteEnvelopeLock,
        resolvedEnvelope,
      );
      return;
    }

    const preset = SYNTH_PRESETS[actualPresetName];
    const useAuthoredEnvelope = authoredEnvelope
      || noteEnvelopeLock !== undefined
      || (trackId !== undefined && this.trackEnvelopeV2Overrides.has(trackId));
    const envelope = this.resolveNoteEnvelope(
      `synth:${actualPresetName}`,
      trackId,
      noteEnvelopeLock,
      useAuthoredEnvelope ? resolvedEnvelope : undefined,
    ) ?? (trackId ? this.trackEnvelopeOverrides.get(trackId) : undefined);
    const params = envelope ? { ...preset, ...envelope } : preset;
    const destination = trackId
      ? this.trackBusManager?.getBusInput(trackId)
      : undefined;
    const canonicalEnvelope = resolvedEnvelope?.model === 'adsr'
      && useAuthoredEnvelope
      ? resolvedEnvelope
      : undefined;
    if (canonicalEnvelope) {
      synthEngine.playNote(
        noteId,
        semitoneToFrequency(semitone),
        params,
        time,
        duration,
        volume,
        destination,
        midiVelocity,
        canonicalEnvelope,
      );
    } else {
      synthEngine.playNote(
        noteId,
        semitoneToFrequency(semitone),
        params,
        time,
        duration,
        volume,
        destination,
        midiVelocity,
      );
    }
  }

  /**
   * Play a synth note with custom parameters
   */
  playSynthNoteWithParams(
    noteId: string,
    params: SynthParams,
    semitone: number,
    time: number,
    duration?: number
  ): void {
    const frequency = semitoneToFrequency(semitone);
    synthEngine.playNote(noteId, frequency, params, time, duration);
  }

  stopSynthNote(noteId: string): void {
    synthEngine.stopNote(noteId);
  }

  getSynthPresets(): string[] {
    return Object.keys(SYNTH_PRESETS);
  }

  /** Stable JSON boundary for authored synth definitions and future editors. */
  serializeSynthParams(params: SynthParams): string {
    return encodeSynthParams(params);
  }

  /** Validate and copy an authored synth definition before it reaches audio nodes. */
  deserializeSynthParams(serialized: string): SynthParams {
    return decodeSynthParams(serialized);
  }

  /** Observable readiness state for playback, diagnostics, and UI. */
  getRuntimeState(): AudioRuntimeState {
    return this.runtimeReadiness.getState();
  }

  onRuntimeStateChange(listener: (state: AudioRuntimeState) => void): () => void {
    return this.runtimeReadiness.subscribe(listener);
  }

  /**
   * Make every renderer needed by the supplied track snapshot ready before
   * scheduler start. Concurrent play actions share one preparation promise.
   */
  async prepareForPlayback(
    tracks: readonly PlaybackTrack[],
  ): Promise<boolean> {
    const snapshot = tracks.map(({ id, sampleId }) => ({ id, sampleId }));
    // Prewarm and Play may ask for different instruments. Share equivalent
    // work only, then check again after any earlier request settles.
    while (this.playbackPreparation) {
      const { snapshot: previous, request } = this.playbackPreparation;
      if (samePlaybackTracks(previous, snapshot)) return request;
      const generation = this.runtimeReadiness.getState().generation;
      await request;
      if (!this.runtimeReadiness.isCurrent(generation)) return false;
    }

    const request = (async () => {
      if (!this.initialized) {
        const starting = this.initialize();
        const owner = this.runtimeReadiness.getState().generation;
        await starting;
        if (!this.runtimeReadiness.isCurrent(owner)) return false;
      }

      let state = this.runtimeReadiness.getState();
      let generation = state.generation;
      if (state.status === 'locked' || state.status === 'disposed') {
        generation = this.runtimeReadiness.beginStart();
        if (!this.initialized) return false;
        this.runtimeReadiness.markBaseReady(generation);
        state = this.runtimeReadiness.getState();
      }
      if (state.status === 'starting') {
        await this.initializationPromise;
        if (!this.runtimeReadiness.isCurrent(generation)) return false;
      }

      this.runtimeReadiness.beginPreparing(
        generation,
        snapshot.map(track => track.sampleId),
      );

      const clockReady = await this.ensureAudioReady();
      if (!this.runtimeReadiness.isCurrent(generation)) return false;
      if (!clockReady) throw new Error('AudioContext clock did not become ready');

      const context = this.audioContext;
      const busesReadyAt = this.trackBusManager?.primeForPlayback(snapshot) ?? 0;
      const needsTone = snapshot.some(
        track => track.sampleId.startsWith('tone:') || track.sampleId.startsWith('advanced:'),
      );
      if (needsTone) await this.initializeTone();
      if (!this.runtimeReadiness.isCurrent(generation)) return false;

      // Start fetching before the synchronous downbeat work. The buses and
      // network keep advancing while the resolver runs for the first time.
      const loading = this.preloadInstrumentsForTracks(snapshot);
      try {
        // A transposed procedural note may need a whole octave rendered
        // before its first use. Populate the same per-buffer cache used by
        // playSample, only for notes in the opening chord.
        // Instrument edits also request preload during playback. Never
        // re-render a prospective downbeat on that live scheduling path.
        const opening = scheduler.isPlaying() ? [] : prepareFirstStep(tracks, this.tempo);
        for (const { event } of opening) {
          if (event.instrumentType !== 'sample') continue;
          const buffer = this.samples.get(event.sampleId)?.buffer;
          if (context && buffer) selectTonalOctave(context, buffer, event.pitchSemitones);
        }
      } finally {
        await loading;
      }
      if (!this.runtimeReadiness.isCurrent(generation)) return false;

      // Renderer loading usually covers the entire cold-bus interval. Bound
      // the remaining wait even if an interrupted browser parks its clock.
      if (context && busesReadyAt > 0) {
        for (let waited = 0; context.currentTime < busesReadyAt; waited += AUDIO_CLOCK_POLL_MS) {
          if (context.state !== 'running' || waited >= AUDIO_CLOCK_LIVENESS_TIMEOUT_MS) {
            throw new Error('AudioContext clock stalled while preparing track buses');
          }
          await new Promise<void>(resolve => setTimeout(resolve, AUDIO_CLOCK_POLL_MS));
          if (!this.runtimeReadiness.isCurrent(generation)) return false;
        }
      }

      const unavailable = this.unavailableInstruments(snapshot);
      if (unavailable.length > 0) {
        throw new Error(`Audio instruments not ready: ${unavailable.join(', ')}`);
      }

      return this.runtimeReadiness.markReady(generation);
    })().catch((error: unknown) => {
      if (this.playbackPreparation?.request !== request) return false;
      const state = this.runtimeReadiness.getState();
      if (state.status === 'preparing') this.runtimeReadiness.fail(state.generation, 'preparing', error);
      logger.audio.error('Audio runtime preparation failed:', error);
      return false;
    }).finally(() => {
      if (this.playbackPreparation?.request === request) this.playbackPreparation = null;
    });

    this.playbackPreparation = { snapshot, request };
    return request;
  }

  private unavailableInstruments(
    tracks: readonly { id?: string; sampleId: string }[],
  ): string[] {
    const unavailable = new Set<string>();
    const sampled = collectSampledInstruments([...tracks]);
    for (const instrumentId of sampled) {
      if (!this.isSampledInstrumentReady(instrumentId)) unavailable.add(`sampled:${instrumentId}`);
    }
    for (const track of tracks) {
      if (track.sampleId.startsWith('tone:')) {
        if (!this.toneInitialized || (track.id && !this.toneSynthRegistry.getIfReady(track.id))) {
          unavailable.add(track.sampleId);
        }
      } else if (track.sampleId.startsWith('advanced:')) {
        if (!this.toneInitialized || (track.id && !this.advancedSynthRegistry.getIfReady(track.id))) {
          unavailable.add(track.sampleId);
        }
      }
    }
    return [...unavailable].sort();
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  /** True while a user-gesture-triggered base initialization is in flight. */
  isInitializing(): boolean {
    return this.initializationPromise !== null;
  }

  /**
   * Check if Tone.js synths are initialized and ready.
   * Use this before playing tone:* or advanced:* presets.
   */
  isToneInitialized(): boolean {
    return this.toneInitialized;
  }

  /**
   * Check if Tone.js synths are ready for a specific preset type.
   */
  isToneSynthReady(presetType: 'tone' | 'advanced', trackId?: string): boolean {
    if (!this.toneInitialized) return false;
    // Callers without a track are diagnostics/previews and retain the global
    // readiness meaning. Scheduled events must prove their exact renderer was
    // prepared so a first note cannot disappear behind lazy construction.
    if (!trackId) return true;
    if (presetType === 'tone') {
      return this.toneSynthRegistry.getIfReady(trackId)?.isReady() ?? false;
    }
    return this.advancedSynthRegistry.getIfReady(trackId)?.isReady() ?? false;
  }

  setTrackVolume(trackId: string, volume: number, effectiveAt?: AudioTime): void {
    // Session/fader updates can precede AudioContext initialization and lazy
    // bus creation. Retain the value at both lifecycle boundaries.
    this.pendingTrackVolumes.set(trackId, volume);
    if (effectiveAt === undefined) this.trackBusManager?.setTrackVolume(trackId, volume);
    else this.trackBusManager?.setTrackVolume(trackId, volume, effectiveAt);
  }

  setTrackPan(trackId: string, pan: number, effectiveAt?: AudioTime): void {
    // Session/remote updates can precede both manager initialization and its
    // lazy TrackBus. Retain at both boundaries, matching authored faders.
    this.pendingTrackPans.set(trackId, pan);
    if (effectiveAt === undefined) this.trackBusManager?.setTrackPan(trackId, pan);
    else this.trackBusManager?.setTrackPan(trackId, pan, effectiveAt);
  }

  /** Read the reconciled pan even while the per-track bus is still lazy. */
  getTrackPan(trackId: string): number {
    return this.trackBusManager?.getTrackPan(trackId)
      ?? this.pendingTrackPans.get(trackId)
      ?? 0;
  }

  /**
   * Reconcile authored audio state from local or multiplayer grid snapshots.
   * This runs while stopped too, so previews and the first scheduled note use
   * the correct tempo, faders, and FM parameters even when AudioContext nodes
   * are still lazy.
   */
  syncGridAudioState(state: Pick<GridState, 'tempo' | 'tracks'>): void {
    this.setTempo(state.tempo);
    const currentIds = new Set<string>();
    for (const track of state.tracks) {
      currentIds.add(track.id);
      const volume = track.volume ?? 1;
      if (this.pendingTrackVolumes.get(track.id) !== volume) {
        this.setTrackVolume(track.id, volume);
      }
      const pan = track.pan ?? 0;
      if (this.pendingTrackPans.get(track.id) !== pan) {
        this.setTrackPan(track.id, pan);
      }
      const currentFM = this.trackFMOverrides.get(track.id);
      if (track.fmParams) {
        if (currentFM?.harmonicity !== track.fmParams.harmonicity
            || currentFM.modulationIndex !== track.fmParams.modulationIndex) {
          this.setFMParams(
            track.id,
            track.fmParams.harmonicity,
            track.fmParams.modulationIndex,
          );
        }
      } else if (this.trackFMOverrides.delete(track.id)) {
        // A restored snapshot can remove FM parameters without changing the
        // sample ID. Reset the ready synth in place so its preset defaults take
        // effect without dropping a note during asynchronous reconstruction.
        this.toneSynthRegistry.getIfReady(track.id)?.resetFMParams();
      }

      const envelopeV2Report = track.envelopeV2
        ? getEffectiveTrackEnvelopeV2(track)
        : null;
      const nextEnvelope = envelopeV2Report
        ? resolvedEnvelopeV2ToLegacy(resolveEnvelopeV2(envelopeV2Report.effective, state.tempo))
        : track.envelope
          ? translateTrackEnvelope(track.envelope, state.tempo, track.envelopeTimeUnit)
          : undefined;
      if (envelopeV2Report) {
        this.trackEnvelopeV2Overrides.set(track.id, envelopeV2Report.effective);
      } else {
        this.trackEnvelopeV2Overrides.delete(track.id);
      }
      const currentEnvelope = this.trackEnvelopeOverrides.get(track.id);
      this.trackEnvelopeTimeUnits.set(track.id, track.envelopeTimeUnit ?? 'seconds');
      if (track.gate === undefined) this.trackGateOverrides.delete(track.id);
      else this.trackGateOverrides.add(track.id);
      if (nextEnvelope) {
        const changed = !currentEnvelope
          || currentEnvelope.attack !== nextEnvelope.attack
          || currentEnvelope.decay !== nextEnvelope.decay
          || currentEnvelope.sustain !== nextEnvelope.sustain
          || currentEnvelope.release !== nextEnvelope.release;
        if (changed) {
          this.trackEnvelopeOverrides.set(track.id, nextEnvelope);
          this.toneSynthRegistry.getIfReady(track.id)?.setEnvelope(nextEnvelope);
          this.advancedSynthRegistry.getIfReady(track.id)?.setEnvelope(nextEnvelope);
        }
      } else if (this.trackEnvelopeOverrides.delete(track.id)) {
        this.toneSynthRegistry.getIfReady(track.id)?.setEnvelope(null);
        this.advancedSynthRegistry.getIfReady(track.id)?.setEnvelope(null);
      }
    }
    for (const trackId of this.syncedTrackIds) {
      if (!currentIds.has(trackId)) this.removeTrackGain(trackId);
    }
    this.syncedTrackIds = currentIds;
  }

  setTrackMuted(trackId: string, muted: boolean): void {
    // Phase 25: Use TrackBusManager for unified mute control
    if (this.trackBusManager) {
      this.trackBusManager.setTrackMuted(trackId, muted);
    }
  }

  /**
   * Play a sample at a specific time.
   *
   * @param sampleId - ID of the sample to play
   * @param trackId - ID of the track (for gain control)
   * @param time - AudioContext time to start playback
   * @param duration - Articulated note duration in seconds when envelope/gate state is authored
   * @param pitchSemitones - Pitch shift in semitones (0 = original, 12 = octave up)
   * @param volume - Volume multiplier (0-1)
   */
  playSample(
    sampleId: string,
    trackId: string,
    time: number,
    duration?: number,
    pitchSemitones: number = 0,
    volume: number = 1,
    midiVelocity: number = DEFAULT_MIDI_VELOCITY,
    variationKey?: string,
    noteEnvelopeLock?: EnvelopeNoteLock,
    resolvedEnvelope?: ResolvedEnvelopeV2,
    playbackMode: SamplePlaybackMode = 'gate',
  ): void {
    // Procedural/user samples currently have no velocity-to-timbre mapping.
    // Keep the explicit contract so one can be added without coupling gain.
    void midiVelocity;
    if (!this.audioContext || !this.masterGain) {
      logger.audio.warn('AudioContext not initialized');
      return;
    }

    // Resume audio context if suspended (required by browsers)
    // Note: We don't await here because playSample is sync and called from scheduler
    // The ensureAudioReady() call in handlePlayPause awaits resume before playback starts
    // Offline contexts must stay suspended while queuing notes for startRendering().
    if (this.audioContext.state === 'suspended' && canResumeAudioContext(this.audioContext)) {
      logger.audio.log('Resuming suspended AudioContext');
      this.audioContext.resume().catch(err => {
        logger.audio.error('Failed to resume AudioContext:', err);
      });
    }

    const sample = this.samples.get(sampleId);
    if (!sample?.buffer) {
      logger.audio.warn(`Sample not found: ${sampleId}`, 'Available:', Array.from(this.samples.keys()));
      return;
    }

    // Log buffer details at playback time
    if (sampleId.startsWith('recording')) {
      logger.audio.log(`PLAYBACK ${sampleId}: buffer.length=${sample.buffer.length}, buffer.duration=${sample.buffer.duration.toFixed(3)}s, buffer.numberOfChannels=${sample.buffer.numberOfChannels}`);
    }

    const source = this.audioContext.createBufferSource();
    const selected = selectSampleBuffer(sample, variationKey);
    if (!selected) return;
    const octave = selectTonalOctave(this.audioContext, selected, pitchSemitones);
    source.buffer = octave.buffer;
    pitchSemitones = octave.pitch;

    // Phase 25: Get track bus input for unified audio routing
    if (!this.trackBusManager) {
      logger.audio.warn('TrackBusManager not initialized, cannot play sample');
      return;
    }
    const trackInput = this.trackBusManager.getBusInput(trackId);

    // Create envelope gain for click prevention (micro-fades) and P-lock volume.
    // The gain ramp timing depends on whether the pitch-shift worklet is in
    // the chain — the worklet buffers one grain before producing output, so
    // the envelope must wait for that audio to arrive.
    const envGain = this.audioContext.createGain();
    // AudioParam defaults to unity. Make the pre-note state silent before an
    // attack is scheduled so a source and its zero-valued automation event on
    // the same render frame cannot leak one full-amplitude boundary sample.
    envGain.gain.value = 0;

    // Apply pitch shift: worklet for large shifts (>6 semitones), native
    // playbackRate otherwise. When we engage the worklet we must
    //   (a) declare stereo output so both channels make it through, and
    //   (b) delay the envelope ramp by one grain so the fade runs over
    //       actual audio, not silence.
    let pitchNode: AudioWorkletNode | null = null;
    let pitchLatencySec = 0;
    if (Math.abs(pitchSemitones) > 6 && this.pitchShiftLoaded && this.audioContext) {
      const srcChannels = source.buffer.numberOfChannels;
      pitchNode = new AudioWorkletNode(this.audioContext, 'pitch-shift-worklet', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [srcChannels],
        processorOptions: { grainSize: PITCH_SHIFT_GRAIN_SIZE },
      });
      // Clamp to the worklet's declared parameter range. Web Audio
      // silently clamps out-of-range values, which previously made
      // `|pitchSemitones| > 24` produce wrong pitch with no warning
      // (bug_003). pitchSemitones can reach ±48 (transpose ±24 +
      // p-lock ±24), so this clamp is reachable through normal UI.
      const { ratio: pitchRatio, clamped } = pitchSemitonesToWorkletRatio(pitchSemitones);
      if (clamped) {
        logger.audio.warn(`Pitch shift ${pitchSemitones}st exceeds worklet range, clamped to ±24`);
      }
      (pitchNode.parameters as Map<string, AudioParam>).get('pitchRatio')!.value = pitchRatio;
      source.connect(pitchNode);
      pitchNode.connect(envGain);
      pitchLatencySec = PITCH_SHIFT_GRAIN_SIZE / this.audioContext.sampleRate;
    } else {
      // Native playbackRate (good for ±6 semitones)
      if (pitchSemitones !== 0) {
        source.playbackRate.value = Math.pow(2, pitchSemitones / 12);
      }
      source.connect(envGain);
    }

    // bug_009: anchor the envelope to actualStartTime, not eventTime.
    // For late-arriving notes (currentTime > time) the source's start
    // gets clamped forward; the envelope must move with it or the ramp
    // resolves in the past and the click-prevention fade is bypassed.
    const currentTime = this.audioContext.currentTime;
    const actualStartTime = Math.max(time, currentTime);
    const envStart = computeEnvelopeStart({ eventTime: time, currentTime, pitchLatencySec });
    const calibratedVolume = volume * (sample.playbackGain ?? 1);
    const trackEnvelope = this.trackEnvelopeOverrides.get(trackId);
    const envelope = this.resolveNoteEnvelope(sampleId, trackId, noteEnvelopeLock, resolvedEnvelope)
      ?? trackEnvelope;
    const articulate = envelope !== undefined
      || noteEnvelopeLock !== undefined
      || this.trackGateOverrides.has(trackId);
    const attack = envelope?.attack ?? FADE_TIME;
    envGain.gain.setValueAtTime(ENVELOPE_EPSILON, envStart);
    const attackEnd = envStart + attack;
    const releaseStart = playbackMode !== 'trigger' && articulate && duration !== undefined
      ? envStart + Math.max(0, duration)
      : undefined;
    const releaseDuringAttack = releaseStart !== undefined && releaseStart < attackEnd;
    if (releaseDuringAttack && releaseStart !== undefined) {
      const progress = attack <= 0 ? 1 : (releaseStart - envStart) / attack;
      const boundedProgress = Math.min(1, Math.max(0, progress));
      envGain.gain.linearRampToValueAtTime(
        ENVELOPE_EPSILON + (calibratedVolume - ENVELOPE_EPSILON) * boundedProgress,
        releaseStart,
      );
    } else {
      envGain.gain.linearRampToValueAtTime(calibratedVolume, attackEnd);
    }
    envGain.connect(trackInput);

    // For recordings, try playing immediately to test
    if (sampleId.startsWith('recording')) {
      logger.audio.log(`Starting recording at ${actualStartTime.toFixed(3)}, current=${currentTime.toFixed(3)}, duration limit=${duration?.toFixed(3)}`);
    }

    source.start(actualStartTime);
    onStartFailure?.(() => {
      envGain.disconnect();
      source.stop();
    });

    if (playbackMode === 'trigger'
      && resolvedEnvelope
      && (resolvedEnvelope.model === 'ad' || resolvedEnvelope.model === 'ahd')
      && resolvedEnvelope.decaySeconds !== undefined) {
      const hold = resolvedEnvelope.model === 'ahd'
        ? Math.max(0, resolvedEnvelope.holdSeconds ?? 0)
        : 0;
      const decayStart = attackEnd + hold;
      if (hold > 0) envGain.gain.setValueAtTime(calibratedVolume, decayStart);
      const decayEnd = decayStart + Math.max(0, resolvedEnvelope.decaySeconds);
      envGain.gain.linearRampToValueAtTime(ENVELOPE_EPSILON, decayEnd);
      source.stop(decayEnd + RELEASE_TAIL_GUARD_SEC);
    }

    if (releaseStart !== undefined) {
      if (!releaseDuringAttack) envGain.gain.setValueAtTime(calibratedVolume, releaseStart);
      const release = envelope?.release ?? .1;
      if (release > 0) {
        envGain.gain.exponentialRampToValueAtTime(ENVELOPE_EPSILON, releaseStart + release);
      } else {
        envGain.gain.setValueAtTime(ENVELOPE_EPSILON, releaseStart);
      }
      source.stop(releaseStart + release + RELEASE_TAIL_GUARD_SEC);
    }

    // Offline contexts own their graph for a single render, including the
    // pitch shifter's tail. Retaining a source in an ended callback can
    // stall its read cursor in WebKit during that render.
    if ('startRendering' in this.audioContext) return;

    // Memory leak fix: disconnect nodes when playback ends. When the pitch
    // worklet is engaged, buffered grains keep emitting for one latency
    // window after the source ends, so defer the disconnect by that much
    // to avoid cutting off the tail.
    source.onended = () => {
      const cleanup = () => {
        source.disconnect();
        pitchNode?.disconnect();
        envGain.disconnect();
      };
      if (pitchLatencySec > 0) {
        scheduleAudioClockCleanup(
          this.audioContext!,
          this.audioContext!.currentTime + pitchLatencySec + RELEASE_TAIL_GUARD_SEC,
          cleanup,
        );
      } else cleanup();
    };
  }

  // Play immediately (for preview/testing)
  playNow(sampleId: string): void {
    if (!this.audioContext || !this.masterGain) return;

    const sample = this.samples.get(sampleId);
    if (!sample?.buffer) return;

    const source = this.audioContext.createBufferSource();
    source.buffer = sample.buffer;
    const sourceGain = this.audioContext.createGain();
    sourceGain.gain.value = sample.playbackGain ?? 1;
    source.connect(sourceGain);
    sourceGain.connect(this.masterGain);
    source.start();

    // Memory leak fix: disconnect when done
    source.onended = () => {
      source.disconnect();
      sourceGain.disconnect();
    };
  }

  /**
   * Remove a track's audio bus (call when track is deleted).
   * Also disposes any per-track tone/advanced synth instances to prevent
   * leaks when a track goes away.
   */
  removeTrackGain(trackId: string): void {
    this.pendingTrackVolumes.delete(trackId);
    this.pendingTrackPans.delete(trackId);
    this.syncedTrackIds.delete(trackId);
    this.trackFMOverrides.delete(trackId);
    this.trackEnvelopeOverrides.delete(trackId);
    this.trackEnvelopeV2Overrides.delete(trackId);
    this.trackEnvelopeTimeUnits.delete(trackId);
    this.trackGateOverrides.delete(trackId);
    this.toneSynthRegistry.remove(trackId);
    this.advancedSynthRegistry.remove(trackId);
    if (this.trackBusManager) {
      this.trackBusManager.removeBus(trackId);
      logger.audio.log(`Removed TrackBus for ${trackId}`);
    }
  }

  /**
   * Dispose any per-track tone/advanced synths for this track without
   * removing its audio bus. Call when a track changes its instrument
   * category (e.g. tone:* → sample:*, or advanced:supersaw →
   * tone:fm-bass) so the next note uses the right synth engine.
   */
  clearTrackSynths(trackId: string): void {
    this.trackFMOverrides.delete(trackId);
    this.toneSynthRegistry.remove(trackId);
    this.advancedSynthRegistry.remove(trackId);
  }

  /**
   * Get the compressor node (for monitoring/testing)
   */
  getCompressor(): DynamicsCompressorNode | null {
    return this.compressor;
  }

  getCurrentTime(): number {
    return this.audioContext?.currentTime ?? 0;
  }

  /** Intended audible delay for the only renderer path that buffers a grain. */
  getAudibleOutputLatencySeconds(sampleId: string, pitchSemitones: number): number {
    if (sampleId.includes(':')
      || Math.abs(pitchSemitones) <= 6
      || !this.pitchShiftLoaded
      || !this.audioContext) return 0;
    const offset = tonalOctaveOffset(this.samples.get(sampleId)?.buffer, pitchSemitones);
    if (Math.abs(pitchSemitones - offset) <= 6) return 0;
    return PITCH_SHIFT_GRAIN_SIZE / this.audioContext.sampleRate;
  }
  getSampleIds(): string[] {
    return Array.from(this.samples.keys());
  }

  getSample(id: string): Sample | undefined {
    return this.samples.get(id);
  }

  // Add a custom sample (for recordings)
  addSample(sample: Sample): void {
    this.samples.set(sample.id, sample);
    logger.audio.log(`Added sample: ${sample.id}, buffer duration: ${sample.buffer?.duration.toFixed(2)}s, channels: ${sample.buffer?.numberOfChannels}, sampleRate: ${sample.buffer?.sampleRate}, total samples: ${this.samples.size}`);
  }

  /**
   * Decode audio data into a buffer (converts to mono to match synthesized samples)
   * Phase 13B: Added proper error handling for decode failures
   */
  async decodeAudio(arrayBuffer: ArrayBuffer): Promise<AudioBuffer> {
    if (!this.audioContext) {
      throw new Error('AudioEngine not initialized');
    }

    // Phase 13B: Validate input
    if (!arrayBuffer || arrayBuffer.byteLength === 0) {
      throw new Error('Cannot decode empty audio data');
    }

    let decodedBuffer: AudioBuffer;
    try {
      decodedBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
    } catch (error) {
      // Phase 13B: Handle decode errors gracefully
      // Common causes: corrupted file, unsupported format, empty data
      const message = error instanceof Error ? error.message : 'Unknown error';
      logger.audio.error(`Failed to decode audio data: ${message}`);
      throw new Error(`Failed to decode audio: ${message}`);
    }

    // Validate decoded buffer
    if (!decodedBuffer || decodedBuffer.length === 0) {
      throw new Error('Decoded audio buffer is empty');
    }

    // Convert to mono to match synthesized samples format
    const channels = decodedBuffer.numberOfChannels;
    const sampleRate = decodedBuffer.sampleRate;
    const length = decodedBuffer.length;

    logger.audio.log(`Decoded audio: ${channels} channels, ${sampleRate}Hz, ${length} samples`);

    // Create mono buffer
    const monoBuffer = this.audioContext.createBuffer(1, length, sampleRate);
    const monoData = monoBuffer.getChannelData(0);

    if (channels === 1) {
      monoData.set(decodedBuffer.getChannelData(0));
    } else {
      // Mix stereo to mono
      const left = decodedBuffer.getChannelData(0);
      const right = decodedBuffer.getChannelData(1);
      for (let i = 0; i < length; i++) {
        monoData[i] = (left[i] + right[i]) / 2;
      }
    }

    logger.audio.log(`Converted to mono: ${monoBuffer.numberOfChannels} channel, ${monoBuffer.sampleRate}Hz`);
    return monoBuffer;
  }

  // ========================
  // Tone.js Integration API
  // ========================

  /**
   * Check if Tone.js is initialized
   */
  isToneReady(): boolean {
    return this.toneInitialized;
  }

  /** Keep delay and sync-enabled synthesis locked to the grid tempo. */
  setTempo(bpm: number): void {
    const nextTempo = clamp(bpm, MIN_TEMPO, MAX_TEMPO);
    if (nextTempo === this.tempo) return;
    this.tempo = nextTempo;
    this.toneEffects?.setTempo(this.tempo);
    this.previewAdvancedSynth?.setTempo(this.tempo);
    this.advancedSynthRegistry.forEach((synth) => synth.setTempo(this.tempo));
  }

  /**
   * Get current effects state for session persistence
   */
  getEffectsState(): EffectsState {
    return this.toneEffects?.getState() ?? { ...DEFAULT_EFFECTS_STATE };
  }

  /**
   * Apply effects state from session load or multiplayer sync
   */
  applyEffectsState(state: EffectsState, effectiveAt?: AudioTime): void {
    if (!this.toneEffects) {
      logger.audio.warn('Cannot apply effects state: Tone.js not initialized');
      return;
    }
    this.toneEffects.applyState(state, effectiveAt);
  }

  /**
   * Set reverb wet amount (0 = dry, 1 = fully wet)
   */
  setReverbWet(wet: number): void {
    this.toneEffects?.setReverbWet(wet);
  }

  /**
   * Set reverb decay time in seconds
   */
  setReverbDecay(decay: number): void {
    this.toneEffects?.setReverbDecay(decay);
  }

  /**
   * Set delay wet amount
   */
  setDelayWet(wet: number): void {
    this.toneEffects?.setDelayWet(wet);
  }

  /**
   * Set delay time (e.g., "8n", "4n", "16n")
   */
  setDelayTime(time: string): void {
    this.toneEffects?.setDelayTime(time);
  }

  /**
   * Set delay feedback (0 to 0.95)
   */
  setDelayFeedback(feedback: number): void {
    this.toneEffects?.setDelayFeedback(feedback);
  }

  /**
   * Set chorus wet amount
   */
  setChorusWet(wet: number): void {
    this.toneEffects?.setChorusWet(wet);
  }

  /**
   * Set chorus frequency
   */
  setChorusFrequency(frequency: number): void {
    this.toneEffects?.setChorusFrequency(frequency);
  }

  /**
   * Set chorus depth
   */
  setChorusDepth(depth: number): void {
    this.toneEffects?.setChorusDepth(depth);
  }

  /**
   * Set distortion wet amount (0 = dry, 1 = fully wet)
   */
  setDistortionWet(wet: number): void {
    this.toneEffects?.setDistortionWet(wet);
  }

  /**
   * Set distortion amount (0 = clean, 1 = heavy distortion)
   */
  setDistortionAmount(amount: number): void {
    this.toneEffects?.setDistortionAmount(amount);
  }

  /**
   * Enable or disable all effects (bypass mode)
   */
  setEffectsEnabled(enabled: boolean): void {
    this.toneEffects?.setEnabled(enabled);
  }

  /**
   * Check if effects are enabled
   */
  areEffectsEnabled(): boolean {
    return this.toneEffects?.isEnabled() ?? false;
  }

  /**
   * Set FM synthesis parameters for one FM synth track.
   * @param trackId Track whose FM state changed
   * @param harmonicity Frequency ratio between modulator and carrier (0.5-10)
   * @param modulationIndex Intensity of modulation (0-20)
   */
  setFMParams(trackId: string, harmonicity: number, modulationIndex: number): void {
    this.trackFMOverrides.set(trackId, { harmonicity, modulationIndex });
    this.toneSynthRegistry.getIfReady(trackId)?.setFMParams(harmonicity, modulationIndex);
  }

  /**
   * Get current FM synthesis parameters for a track. With no track ID, returns
   * the first active track's value for legacy diagnostics.
   */
  getFMParams(trackId?: string): { harmonicity: number; modulationIndex: number } | null {
    if (trackId) {
      return this.trackFMOverrides.get(trackId)
        ?? this.toneSynthRegistry.getIfReady(trackId)?.getFMParams()
        ?? null;
    }
    const firstOverride = this.trackFMOverrides.values().next().value;
    if (firstOverride) return firstOverride;
    const ids = this.toneSynthRegistry.activeTrackIds();
    if (ids.length === 0) return null;
    const first = this.toneSynthRegistry.getIfReady(ids[0]);
    return first?.getFMParams() ?? null;
  }

  /**
   * Play a Tone.js synth note
   * Used for advanced synth types (FM, AM, Membrane, Metal, etc.)
   *
   * The scheduler's absolute Web Audio timestamp is passed through unchanged.
   * Tone.js shares the same raw AudioContext clock; converting this to a
   * relative delay would apply Tone's lookahead a second time.
   *
   * @param presetName Tone.js synth preset (e.g., "fm-epiano", "membrane-kick")
   * @param semitone Semitone offset from C4 (0 = C4, 12 = C5, -12 = C3)
   * @param time Absolute Web Audio context time to start playback
   * @param duration Note duration (e.g., "8n", "4n", or seconds)
   * @param volume Volume multiplier from P-lock (0-1, default 1)
   * @param trackId Optional track ID for per-track audio routing via TrackBusManager
   */
  playToneSynth(
    presetName: ToneSynthType,
    semitone: number,
    time: number,
    duration: string | number = '8n',
    volume: number = 1,
    trackId?: string,
    midiVelocity: number = DEFAULT_MIDI_VELOCITY,
    noteEnvelopeLock?: EnvelopeNoteLock,
    resolvedEnvelope?: ResolvedEnvelopeV2,
    authoredEnvelope: boolean = resolvedEnvelope !== undefined,
  ): void {
    // Tone presets currently use the canonical note gain only.
    void midiVelocity;
    if (!this.toneInitialized) {
      logger.audio.warn('Cannot play Tone.js synth: not initialized');
      return;
    }

    // No trackId → SamplePicker preview path (or test). Use the shared
    // pre-created preview synth so the first note isn't dropped and no
    // phantom track bus/metering slot is allocated. See merged_bug_002.
    let synth: ToneSynthManager | null;
    if (!trackId) {
      synth = this.previewToneSynth;
      if (!synth) {
        // initializeTone() should have populated this; if it didn't, the
        // preview infrastructure failed and we can't recover here.
        logger.audio.warn('Preview tone synth not ready — skipping note');
        return;
      }
    } else {
      synth = this.toneSynthRegistry.getIfReady(trackId);
      if (!synth) {
        // Not pre-warmed. Kick off async creation for next time and skip
        // this note — the scheduler's first dispatch after adding a track
        // falls into this branch if preloadInstrumentsForTracks didn't run.
        this.toneSynthRegistry.getOrCreate(trackId).catch((err) => {
          logger.audio.error('Deferred tone synth creation failed:', err);
        });
        logger.audio.warn(`Tone synth for track ${trackId} not ready — skipping note`);
        return;
      }
    }

    // These synths queue notes per track without individual cancellation.
    if (trackId) onStartFailure?.(() => this.toneSynthRegistry.remove(trackId));
    const noteName = synth.semitoneToNoteName(semitone);
    const useAuthoredEnvelope = authoredEnvelope
      || noteEnvelopeLock !== undefined
      || (trackId !== undefined && this.trackEnvelopeV2Overrides.has(trackId));
    const toneSchedule = useAuthoredEnvelope && resolvedEnvelope
      ? resolvedEnvelopeV2ToToneSchedule(resolvedEnvelope, duration)
      : null;
    synth.playNote(
      presetName,
      noteName,
      toneSchedule?.duration ?? duration,
      time,
      volume,
      toneSchedule?.envelope
        ?? this.resolveNoteEnvelope(`tone:${presetName}`, trackId, noteEnvelopeLock),
    );
  }

  /**
   * Get available Tone.js synth presets. Uses the first created track's
   * list; falls back to the canonical set when no tracks yet exist.
   */
  getToneSynthPresets(): ToneSynthType[] {
    const ids = this.toneSynthRegistry.activeTrackIds();
    if (ids.length === 0) return [];
    return this.toneSynthRegistry.getIfReady(ids[0])?.getPresetNames() ?? [];
  }

  /**
   * Check if a sample ID is a Tone.js synth
   */
  isToneSynthSample(sampleId: string): boolean {
    return isToneSynth(sampleId);
  }

  /**
   * Get Tone.js preset from sample ID
   */
  getToneSynthFromSampleId(sampleId: string): ToneSynthType | null {
    return getToneSynthPreset(sampleId);
  }

  // ========================
  // Advanced Synth API
  // ========================

  /**
   * Play an advanced synth note (dual oscillator, filter envelope, LFO)
   *
   * The scheduler's absolute Web Audio timestamp is passed through unchanged.
   * Tone.js shares the same raw AudioContext clock; converting this to a
   * relative delay would apply Tone's lookahead a second time.
   *
   * @param presetName Advanced synth preset (e.g., "supersaw", "wobble-bass")
   * @param semitone Semitone offset from C4 (0 = C4, 12 = C5, -12 = C3)
   * @param time Absolute Web Audio context time to start playback
   * @param duration Note duration in seconds
   * @param volume Volume multiplier from P-lock (0-1, default 1)
   * @param trackId Optional track ID for per-track audio routing via TrackBusManager
   */
  playAdvancedSynth(
    presetName: string,
    semitone: number,
    time: number,
    duration: number = 0.3,
    volume: number = 1,
    trackId?: string,
    midiVelocity: number = DEFAULT_MIDI_VELOCITY,
    noteEnvelopeLock?: EnvelopeNoteLock,
    resolvedEnvelope?: ResolvedEnvelopeV2,
    authoredEnvelope: boolean = resolvedEnvelope !== undefined,
  ): void {
    if (!this.toneInitialized) {
      logger.audio.error('playAdvancedSynth BLOCKED: Tone.js not initialized', {
        audioContextState: this.audioContext?.state,
        preset: presetName,
      });
      return;
    }

    let synth: AdvancedSynthEngine | null;
    if (!trackId) {
      synth = this.previewAdvancedSynth;
      if (!synth) {
        logger.audio.warn('Preview advanced synth not ready — skipping note');
        return;
      }
    } else {
      synth = this.advancedSynthRegistry.getIfReady(trackId);
      if (!synth) {
        this.advancedSynthRegistry.getOrCreate(trackId)
          .then((created) => created.setPreset(presetName))
          .catch((err) => {
            logger.audio.error('Deferred advanced synth creation failed:', err);
          });
        logger.audio.warn(`Advanced synth for track ${trackId} not ready — skipping note`);
        return;
      }
    }

    if (!synth.isReady()) {
      logger.audio.error('playAdvancedSynth BLOCKED: advanced synth instance not ready', {
        diagnostics: synth.getDiagnostics(),
        preset: presetName,
      });
      return;
    }

    const preset = getUnifiedAdvancedSynthPreset(presetName);
    if (!preset) {
      logger.audio.warn(`Unknown advanced synth preset: ${presetName}`);
      return;
    }

    if (trackId) onStartFailure?.(() => this.advancedSynthRegistry.remove(trackId));
    synth.setPreset(presetName);
    const sampleId = presetName.startsWith('native:')
      ? `synth:${instrumentPresetId(presetName)}`
      : `advanced:${presetName}`;
    const useAuthoredEnvelope = authoredEnvelope
      || noteEnvelopeLock !== undefined
      || (trackId !== undefined && this.trackEnvelopeV2Overrides.has(trackId));
    synth.playNoteSemitone(
      semitone,
      duration,
      time,
      volume,
      midiVelocity,
      this.resolveNoteEnvelope(
        sampleId,
        trackId,
        noteEnvelopeLock,
        useAuthoredEnvelope ? resolvedEnvelope : undefined,
      ),
    );
  }

  /**
   * Advanced-synth diagnostics across every active track instance.
   * activeVoices is summed; other fields come from the first instance.
   */
  getAdvancedSynthDiagnostics(): import('./advancedSynth').AdvancedSynthDiagnostics | null {
    const ids = this.advancedSynthRegistry.activeTrackIds();
    if (ids.length === 0) return null;
    const first = this.advancedSynthRegistry.getIfReady(ids[0]);
    const baseline = first?.getDiagnostics();
    if (!baseline) return null;
    let totalActive = 0;
    this.advancedSynthRegistry.forEach((synth) => {
      totalActive += synth.getDiagnostics()?.activeVoices ?? 0;
    });
    return { ...baseline, activeVoices: totalActive };
  }

  // ─── Advanced Synth Parameter Setters (for XY Pad) ──────────────────
  // Fan out to every registered track instance AND store as an override so
  // tracks created later inherit the current shared-control state.

  applySynthParameterUpdate(
    update: TimestampedParameterUpdate<AutomatableSynthParameter>,
  ): void {
    switch (update.parameter) {
      case 'filterFrequency':
        this.setFilterFrequency(update.value, update.effectiveAt);
        break;
      case 'filterResonance':
        this.setFilterResonance(update.value, update.effectiveAt);
        break;
      case 'lfoRate':
        this.setLfoRate(update.value, update.effectiveAt);
        break;
      case 'oscMix':
        this.setOscMix(update.value, update.effectiveAt);
        break;
    }
  }

  setFilterFrequency(hz: number, effectiveAt?: AudioTime): void {
    this.advancedOverrides.filterFrequency = hz;
    this.advancedSynthRegistry.forEach((s) => {
      if (effectiveAt === undefined) s.setFilterFrequency(hz);
      else s.setFilterFrequency(hz, effectiveAt);
    });
  }
  setFilterResonance(q: number, effectiveAt?: AudioTime): void {
    this.advancedOverrides.filterResonance = q;
    this.advancedSynthRegistry.forEach((s) => {
      if (effectiveAt === undefined) s.setFilterResonance(q);
      else s.setFilterResonance(q, effectiveAt);
    });
  }
  setLfoRate(hz: number, effectiveAt?: AudioTime): void {
    this.advancedOverrides.lfoRate = hz;
    this.advancedSynthRegistry.forEach((s) => {
      if (effectiveAt === undefined) s.setLfoRate(hz);
      else s.setLfoRate(hz, effectiveAt);
    });
  }
  setLfoAmount(amount: number): void {
    this.advancedOverrides.lfoAmount = amount;
    this.advancedSynthRegistry.forEach((s) => s.setLfoAmount(amount));
  }
  setAttack(seconds: number): void {
    const attack = normalizeSynthAttackSeconds(seconds);
    this.advancedOverrides.attack = attack;
    this.advancedSynthRegistry.forEach((s) => s.setAttack(attack));
  }
  setRelease(seconds: number): void {
    const release = normalizeSynthReleaseSeconds(seconds);
    this.advancedOverrides.release = release;
    this.advancedSynthRegistry.forEach((s) => s.setRelease(release));
  }
  setOscMix(mix: number, effectiveAt?: AudioTime): void {
    this.advancedOverrides.oscMix = mix;
    this.advancedSynthRegistry.forEach((s) => {
      if (effectiveAt === undefined) s.setOscMix(mix);
      else s.setOscMix(mix, effectiveAt);
    });
  }

  /**
   * Get available advanced synth presets
   */
  getAdvancedSynthPresets(): string[] {
    return Object.keys(ADVANCED_SYNTH_PRESETS);
  }

  /**
   * Check if a sample ID is an advanced synth
   */
  isAdvancedSynthSample(sampleId: string): boolean {
    return isAdvancedSynth(sampleId);
  }

  /**
   * Get advanced synth preset from sample ID
   */
  getAdvancedSynthFromSampleId(sampleId: string): string | null {
    return getAdvancedSynthPresetId(sampleId);
  }

  // ============================================================
  // Sampled Instruments (Phase 22)
  // ============================================================

  /**
   * Check if a preset name is a sampled instrument (e.g., 'piano')
   */
  isSampledInstrument(presetName: string): boolean {
    return isSampledInstrument(presetName);
  }

  /**
   * Check if a sampled instrument is ready for playback
   */
  isSampledInstrumentReady(instrumentId: string): boolean {
    // Let normal scheduler flow reach playSampledInstrument(), which surfaces
    // the explicit quarantine/replacement instead of silently dropping notes.
    if (getSampledInstrumentQuarantine(instrumentId)) return true;
    const instrument = sampledInstrumentRegistry.get(instrumentId);
    return instrument?.isReady() ?? false;
  }

  /**
   * Load a sampled instrument (lazy loading)
   * Returns true if loaded successfully
   */
  async loadSampledInstrument(instrumentId: string): Promise<boolean> {
    const quarantine = getSampledInstrumentQuarantine(instrumentId);
    if (quarantine) {
      logger.audio.error(`[QUARANTINED] ${instrumentId}: ${quarantine.reason}. Choose ${quarantine.replacement} explicitly.`);
      return false;
    }
    return sampledInstrumentRegistry.load(instrumentId);
  }

  /**
   * Preload sampled instruments that are used by tracks
   * Call this when loading a session to ensure instruments are ready before playback
   *
   * Phase 23: Uses centralized collectSampledInstruments utility
   */
  async preloadInstrumentsForTracks(tracks: { id?: string; sampleId: string }[]): Promise<void> {
    // Use centralized utility for consistent handling of synth: and sampled: prefixes
    const instrumentsToLoad = collectSampledInstruments(tracks);

    // Pre-warm per-track tone/advanced synth instances so the first note
    // doesn't pay initialisation latency. Tracks without an `id` are
    // preview-style calls (e.g. SamplePicker) and get no per-track synth.
    const toneWarms: Promise<void>[] = [];
    const advancedWarms: Promise<void>[] = [];
    for (const t of tracks) {
      if (!t.id) continue;
      if (t.sampleId.startsWith('tone:')) {
        toneWarms.push(this.warmToneSynthForTrack(t.id));
      } else if (t.sampleId.startsWith('advanced:')) {
        advancedWarms.push(this.warmAdvancedSynthForTrack(
          t.id,
          instrumentPresetId(t.sampleId),
        ));
      }
    }

    if (instrumentsToLoad.size === 0 && toneWarms.length === 0 && advancedWarms.length === 0) {
      logger.audio.log('No instruments to preload');
      return;
    }

    // Run all three preloads in parallel.
    const [sampledResults] = await Promise.all([
      Promise.all(
        Array.from(instrumentsToLoad).map(async id => {
          const success = await this.loadSampledInstrument(id);
          return { id, success };
        })
      ),
      Promise.all(toneWarms),
      Promise.all(advancedWarms),
    ]);

    const successful = sampledResults.filter(r => r.success).map(r => r.id);
    const failed = sampledResults.filter(r => !r.success).map(r => r.id);

    if (successful.length > 0) {
      logger.audio.log(`Preloaded sampled instruments: ${successful.join(', ')}`);
    }
    if (failed.length > 0) {
      logger.audio.warn(`Failed to preload sampled instruments: ${failed.join(', ')}`);
    }
    if (toneWarms.length > 0 || advancedWarms.length > 0) {
      logger.audio.log(`Pre-warmed ${toneWarms.length} tone + ${advancedWarms.length} advanced synth instance(s)`);
    }
  }

  /**
   * Play a sampled instrument note
   *
   * @param instrumentId The instrument to play (e.g., 'piano')
   * @param noteId Unique ID for this note instance
   * @param midiNote MIDI note number (60 = C4)
   * @param time Absolute Web Audio time to start (late notes clamp to now)
   * @param duration Note duration in seconds
   * @param volume Note volume (0-1)
   * @param trackId Optional track ID for per-track bus routing
   * @param velocity MIDI velocity (0-127) for velocity-layer selection
   */
  playSampledInstrument(
    instrumentId: string,
    noteId: string,
    midiNote: number,
    time: number,
    duration: number = 0.3,
    volume: number = 1,
    trackId?: string,
    velocity: number = DEFAULT_MIDI_VELOCITY,
    noteEnvelopeLock?: EnvelopeNoteLock,
    playbackMode: SamplePlaybackMode = 'gate',
    resolvedEnvelope?: ResolvedEnvelopeV2,
    selectionKey?: string,
  ): void {
    const quarantine = getSampledInstrumentQuarantine(instrumentId);
    if (quarantine) {
      logger.audio.error(`[QUARANTINED] ${instrumentId}: ${quarantine.reason}. Choose ${quarantine.replacement} explicitly.`);
      return;
    }
    const instrument = sampledInstrumentRegistry.get(instrumentId);
    if (!instrument) {
      logger.audio.warn(`Cannot play sampled instrument: ${instrumentId} not registered`);
      return;
    }

    if (!instrument.isReady()) {
      logger.audio.warn(`Cannot play sampled instrument: ${instrumentId} not loaded`);
      return;
    }

    // Route through TrackBusManager if trackId provided (enables metering & per-track volume)
    const destination = trackId && this.trackBusManager
      ? this.trackBusManager.getBusInput(trackId)
      : undefined;

    const envelope = resolvedEnvelope
      ?? (trackId ? this.trackEnvelopeV2Overrides.get(trackId) : undefined)
      ?? this.resolveNoteEnvelope(`sampled:${instrumentId}`, trackId, noteEnvelopeLock)
      ?? (trackId ? this.trackEnvelopeOverrides.get(trackId) : undefined);
    // Preserve test/third-party legacy adapters while production instruments
    // consume the explicit managed-voice contract.
    if (typeof instrument.playVoice === 'function') {
      instrument.playVoice({
        id: noteId,
        selectionKey,
        midiNote,
        time,
        duration,
        volume,
        velocity,
        destination,
        articulation: 'default',
        envelope,
        mode: playbackMode,
        tempoBpm: this.tempo,
      });
    } else {
      const legacyEnvelope = isTrackEnvelopeV2(envelope)
        ? resolvedEnvelopeV2ToLegacy(resolveEnvelopeV2(envelope, this.tempo))
        : envelope && 'attackSeconds' in envelope
          ? resolvedEnvelopeV2ToLegacy(envelope)
          : envelope;
      instrument.playNote(
        noteId,
        midiNote,
        time,
        duration,
        volume,
        velocity,
        destination,
        'default',
        legacyEnvelope,
      );
    }
  }

  /**
   * Get the loading state of a sampled instrument (for UI)
   * Phase 23: Exposes loading state for UI components
   */
  getSampledInstrumentState(instrumentId: string): 'idle' | 'loading' | 'ready' | 'error' {
    return sampledInstrumentRegistry.getState(instrumentId);
  }

  /**
   * Subscribe to sampled instrument state changes (for UI updates)
   * Phase 23: Returns unsubscribe function
   */
  onSampledInstrumentStateChange(
    callback: (instrumentId: string, state: 'idle' | 'loading' | 'ready' | 'error', error?: Error) => void
  ): () => void {
    return sampledInstrumentRegistry.onStateChange(callback);
  }

  /**
   * Acquire cache references for a sampled instrument
   * Phase 23: Call when a track starts using this instrument
   */
  acquireInstrumentSamples(instrumentId: string): void {
    sampledInstrumentRegistry.acquireInstrumentSamples(instrumentId);
  }

  /**
   * Release cache references for a sampled instrument
   * Phase 23: Call when a track stops using this instrument
   */
  releaseInstrumentSamples(instrumentId: string): void {
    sampledInstrumentRegistry.releaseInstrumentSamples(instrumentId);
  }

  /**
   * Dispose all audio resources to prevent memory leaks
   * Called during HMR or explicit cleanup
   */
  dispose(): void {
    logger.audio.log('Disposing AudioEngine...');
    // Invalidate every in-flight async completion before releasing nodes.
    this.runtimeReadiness.dispose();
    if (this === audioEngine) releaseWorkletScheduler();

    // Stop the basic synth engine and retire its active voice registry.
    synthEngine.stopAll();

    // BUG FIX: Stop and clear Tone.js Transport to prevent stale scheduled events
    // During HMR, the Transport can retain scheduled callbacks from old context
    // that cause "AudioContext mismatch" errors when they try to fire
    try {
      Tone.getTransport().stop();
      Tone.getTransport().cancel(); // Clear all scheduled events
      logger.audio.log('Tone.js Transport stopped and cleared');
    } catch (e) {
      logger.audio.warn('Failed to stop Tone.js Transport:', e);
    }

    // Dispose Tone.js component managers
    this.toneEffects?.dispose();
    // Registries dispose each per-track synth instance via the factory's
    // dispose callback.
    this.toneSynthRegistry.clear();
    this.advancedSynthRegistry.clear();
    // Shared preview synths created at initializeTone — see merged_bug_002.
    this.previewToneSynth?.dispose();
    this.previewAdvancedSynth?.dispose();
    this.previewToneSynth = null;
    this.previewAdvancedSynth = null;

    // Clear track buses
    this.trackBusManager?.dispose();

    // Dispose worklet hosts
    meteringHost.dispose();
    audioMetrics.dispose();

    // Clear sampled instruments
    sampledInstrumentRegistry.dispose();

    // Remove unlock event listeners to prevent stale handlers
    if (this.unlockHandler) {
      const unlockEvents = ['touchstart', 'touchend', 'click', 'keydown'];
      for (const event of unlockEvents) {
        document.removeEventListener(event, this.unlockHandler);
      }
      this.unlockHandler = null;
    }

    if (this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
    this.removeLifecycleListeners?.();
    this.removeLifecycleListeners = null;
    if (this.audioContext) setAudioContextParked(this.audioContext, false);
    this.pageParked = false;
    this.parking = null;

    if (this.stateChangeHandler) {
      this.audioContext?.removeEventListener?.('statechange', this.stateChangeHandler);
      this.stateChangeHandler = null;
    }

    // Disconnect native audio nodes
    this.masterGain?.disconnect();
    this.compressor?.disconnect();
    this.makeupTrim?.disconnect();
    this.outputTrim?.disconnect();
    this.audioGraph?.dispose();

    // Clear sample buffers
    this.samples.clear();

    // Reset all state
    this.toneEffects = null;
    this.advancedOverrides = {};
    this.trackFMOverrides.clear();
    this.trackEnvelopeOverrides.clear();
    this.trackEnvelopeV2Overrides.clear();
    this.trackEnvelopeTimeUnits.clear();
    this.trackGateOverrides.clear();
    this.pendingTrackVolumes.clear();
    this.pendingTrackPans.clear();
    this.syncedTrackIds.clear();
    this.trackBusManager = null;
    this.masterGain = null;
    this.compressor = null;
    this.makeupTrim = null;
    this.outputTrim = null;
    this.audioGraph = null;
    this.toneInitialized = false;
    this.toneInitPromise = null;
    this.initializationPromise = null;
    this.playbackPreparation = null;
    this.resumePromise = null;
    this.effectsChainConnected = false;
    this.tempo = DEFAULT_TEMPO;
    this.initialized = false;
    this.unlockListenerAttached = false;

    // Note: Not closing AudioContext - it may be reused if re-initialized
    // Closing would require user gesture to create a new one

    logger.audio.log('AudioEngine disposed');
  }

  /**
   * Permanently release this page's audio resources.
   *
   * `dispose()` deliberately keeps the AudioContext reusable for HMR. Page
   * teardown is different: retaining a live context after its document is gone
   * leaks a scarce browser resource and can prevent a later document from
   * creating or driving audio, most visibly in WebKit.
   */
  async shutdown(): Promise<void> {
    const context = this.audioContext;
    this.dispose();
    this.audioContext = null;

    if (context && context.state !== 'closed') {
      try {
        await context.close();
      } catch (error) {
        logger.audio.warn('Failed to close AudioContext during shutdown:', error);
      }
    }
  }
}

// Singleton instance
export const audioEngine = new AudioEngine();

const handlePageHide = (event: PageTransitionEvent): void => {
  // A persisted page may be restored from the back-forward cache and must keep
  // its context. A terminal navigation owns no future reuse, so close it.
  if (!event.persisted) void audioEngine.shutdown();
};
window.addEventListener('pagehide', handlePageHide);

// HMR cleanup - prevents event listener leaks during development
registerHmrDispose('AudioEngine', () => {
  window.removeEventListener('pagehide', handlePageHide);
  audioEngine.dispose();
});

// Re-export types for convenience
export type { EffectsState, ToneSynthType };

import { getInstrumentRange } from '../src/audio/instrument-ranges';
import { SCHEDULER_BASE_MIDI_NOTE } from '../src/audio/constants';
import { SCHEDULE_AHEAD_SEC } from '../src/audio/scheduler-types';
import { MAX_STEPS, MIDI_VELOCITY_MAX } from '../src/shared/constants';
import { INSTRUMENT_GROUPS } from '../src/shared/instrument-catalog';
import { getEnvelopeCapability } from '../src/shared/envelope-capabilities';
import { MAX_TRACKS } from '../src/types';
import type { BrowserIdentity } from './instrument-quality-matrix';

export const LIVE_RECEIPT_SCHEMA_VERSION = 12;
export const LIVE_RECEIPT_CLAIM = 'live-post-track-signal-evidence';
export const LIVE_SILENCE_PEAK_THRESHOLD = 1e-4;
export const LIVE_SILENCE_RMS_THRESHOLD = 1e-5;
export const LIVE_TEMPO = 120;
export const LIVE_STEP_COUNT = 32;
export const LIVE_PATTERN_STORAGE_STEP_COUNT = MAX_STEPS;
// Step zero is scheduled at AudioContext.currentTime and reaches production
// renderers through the scheduler worklet's MessagePort too late to preserve
// its transient. Step four is 500 ms after transport start at the pinned tempo,
// comfortably beyond the 150 ms lookahead boundary while remaining below the
// the strict scheduled-event-to-output-onset ceiling.
export const LIVE_ACTIVE_STEP = 4;
export const LIVE_ACTIVE_STEP_OFFSET_SECONDS = 0.5;
// The production scheduler gates an untied 16th note to 90% of its step.
// Keep this explicit in the receipt so an unrelated note duration cannot earn
// credit merely because it produced non-silent output.
export const LIVE_NOTE_DURATION_SECONDS = 0.1125;
export const LIVE_STEP_DURATION_SECONDS = 60 / LIVE_TEMPO / 4;
// The fixture's explicit full-volume lock resolves to the top MIDI layer.
export const LIVE_MIDI_VELOCITY = MIDI_VELOCITY_MAX;
export const LIVE_NOTE_GAIN = 1;
export const LIVE_SCHEDULER_LOOKAHEAD_SECONDS = SCHEDULE_AHEAD_SEC;
export const LIVE_SCHEDULED_ACTIVE_STEPS_PER_TRACK = 1;
export const LIVE_PATTERN_PERIOD_SECONDS = 4;
export const LIVE_PREPARATION_METHOD =
  'muted-production-play-stop-then-ui-mute-plus-track-bus-gated-isolated-trials';
export const LIVE_UNMUTE_SETTLE_SECONDS = 0.25;
export const LIVE_TRIAL_MODE = 'single-unmuted-track-plus-master-per-capture';
export const LIVE_MAX_CONCURRENT_AUDIBLE_TRACKS = 1;
export const LIVE_ISOLATION_SCOPE = 'audible-routing-only-muted-release-tails-may-remain-allocated';
export const LIVE_CAPTURE_METHOD = 'onset-aligned-audio-worklet-accumulator-v5';
export const LIVE_CAPTURE_ALIGNMENT =
  'first-isolated-track-or-master-output-frame-above-pinned-threshold';
export const LIVE_CAPTURE_TIMING_ORIGIN =
  'absolute-audio-worklet-output-onset-frame-minus-later-of-scheduled-event-and-audio-param-marked-production-dispatch-frame';
// Each track instantiates a complete voice graph even when its bus is muted.
// Cap real-time load per context independently of the editor's track limit.
export const LIVE_BATCH_SIZE = Math.min(6, MAX_TRACKS);
export const LIVE_CAPTURE_DURATION_SECONDS = 2.5;
export const LIVE_CAPTURE_CHANNEL_COUNT = 2;
export const LIVE_ONSET_THRESHOLD = 1e-7;
// A stale release tail precedes its trial's scheduled event. Allow only a small
// render-quantum/rounding tolerance before the later of the scheduled event
// and actual renderer dispatch, not an earlier audible event.
export const LIVE_MIN_RENDER_REFERENCE_TO_ONSET_SECONDS = -0.01;
// Allow 80 ms for renderer-added source onset and graph latency, but not Tone's
// historical extra 100 ms lookahead. Scheduler lateness remains visible in the
// separate signed schedule-to-dispatch and raw schedule-to-onset diagnostics.
export const LIVE_MAX_RENDER_REFERENCE_TO_ONSET_SECONDS = 0.08;
export const LIVE_PEAK_METRIC = 'maximum-absolute-sample-over-all-captured-channel-samples';
export const LIVE_RMS_METRIC = 'root-mean-square-over-all-captured-channel-samples';
export const LIVE_RANDOM_SEED = 0x4b455942;
export const LIVE_RANDOM_ALGORITHM = 'mulberry32';
export const LIVE_SESSION_LIFECYCLE =
  'fresh-browser-context-and-page-per-session-with-awaited-audio-engine-shutdown';
export const LIVE_GENERATED_FROM =
  'Chromium single-routed-track calibration trials for every INSTRUMENT_CATEGORIES entry; a one-active-step fixture is played through the production sequencer and onset-aligned output is captured concurrently at that post-track bus and pre-processing masterGain';

export type LiveInstrumentType = 'sample' | 'sampled' | 'synth' | 'tone' | 'advanced';
export type LiveDispatchMethod =
  | 'playSample'
  | 'playSampledInstrument'
  | 'playSynthNote'
  | 'playToneSynth'
  | 'playAdvancedSynth';
export type LiveDispatchPitchUnit = 'semitones-from-c4' | 'midi-note';

export const LIVE_DISPATCH_METHOD_BY_INSTRUMENT_TYPE = Object.freeze({
  sample: 'playSample',
  sampled: 'playSampledInstrument',
  synth: 'playSynthNote',
  tone: 'playToneSynth',
  advanced: 'playAdvancedSynth',
} satisfies Record<LiveInstrumentType, LiveDispatchMethod>);

export interface LiveEngineDispatchLayout {
  trackIdSlot: number;
  instrumentOrPresetIdSlot: number;
  pitchSlot: number;
  pitchUnit: LiveDispatchPitchUnit;
  eventTimeSlot: number;
  durationSlot: number;
  midiVelocitySlot: number;
  noteGainSlot: number;
  variationKeySlot: number | null;
  argumentCount: number;
}

/** Zero-based argument slots for the five production AudioEngine methods. */
export const LIVE_ENGINE_DISPATCH_LAYOUT_BY_METHOD = Object.freeze({
  playSample: {
    trackIdSlot: 1,
    instrumentOrPresetIdSlot: 0,
    pitchSlot: 4,
    pitchUnit: 'semitones-from-c4',
    eventTimeSlot: 2,
    durationSlot: 3,
    midiVelocitySlot: 6,
    noteGainSlot: 5,
    variationKeySlot: 7,
    argumentCount: 11,
  },
  playSynthNote: {
    trackIdSlot: 6,
    instrumentOrPresetIdSlot: 1,
    pitchSlot: 2,
    pitchUnit: 'semitones-from-c4',
    eventTimeSlot: 3,
    durationSlot: 4,
    midiVelocitySlot: 7,
    noteGainSlot: 5,
    variationKeySlot: null,
    argumentCount: 11,
  },
  playSampledInstrument: {
    trackIdSlot: 6,
    instrumentOrPresetIdSlot: 0,
    pitchSlot: 2,
    pitchUnit: 'midi-note',
    eventTimeSlot: 3,
    durationSlot: 4,
    midiVelocitySlot: 7,
    noteGainSlot: 5,
    variationKeySlot: 11,
    argumentCount: 12,
  },
  playToneSynth: {
    trackIdSlot: 5,
    instrumentOrPresetIdSlot: 0,
    pitchSlot: 1,
    pitchUnit: 'semitones-from-c4',
    eventTimeSlot: 2,
    durationSlot: 3,
    midiVelocitySlot: 6,
    noteGainSlot: 4,
    variationKeySlot: null,
    argumentCount: 10,
  },
  playAdvancedSynth: {
    trackIdSlot: 5,
    instrumentOrPresetIdSlot: 0,
    pitchSlot: 1,
    pitchUnit: 'semitones-from-c4',
    eventTimeSlot: 2,
    durationSlot: 3,
    midiVelocitySlot: 6,
    noteGainSlot: 4,
    variationKeySlot: null,
    argumentCount: 10,
  },
} as const satisfies Record<LiveDispatchMethod, LiveEngineDispatchLayout>);

export interface LiveEngineDispatchIdentity {
  method: LiveDispatchMethod;
  trackId: string;
  instrumentOrPresetId: string;
  pitchUnit: LiveDispatchPitchUnit;
  musicalPitch: number;
  midiVelocity: number;
  noteGain: number;
  durationSeconds: number;
  argumentCount: number;
  /** Procedural buffer selector or sampled round-robin key, null when absent. */
  variationKey: string | null;
}

export interface LiveEngineDispatch extends LiveEngineDispatchIdentity {
  /** Absolute AudioContext time passed to the production renderer. */
  eventTimeSeconds: number;
  /** Main-thread AudioContext frame snapshotted immediately before renderer dispatch. */
  controlDispatchAudioFrame: number;
  /** Render-thread frame where the pre-renderer AudioParam marker became observable. */
  dispatchAudioFrame: number;
}

export interface LiveInstrumentSpec {
  sampleId: string;
  name: string;
  type: LiveInstrumentType;
  presetId: string;
  pitch: number;
}

export function expectedLiveNoteDurationSeconds(
  spec: Pick<LiveInstrumentSpec, 'sampleId'>,
): number {
  const capability = getEnvelopeCapability(spec.sampleId);
  const ignoresNoteOff = capability.defaultPlaybackMode === 'trigger'
    || capability.defaultModel === 'ad'
    || capability.defaultModel === 'ahd';
  return ignoresNoteOff ? LIVE_STEP_DURATION_SECONDS : LIVE_NOTE_DURATION_SECONDS;
}

export function expectedLiveEngineDispatchIdentity(
  spec: LiveInstrumentSpec,
  trackId: string,
): LiveEngineDispatchIdentity {
  const sampled = spec.type === 'sampled';
  const method = LIVE_DISPATCH_METHOD_BY_INSTRUMENT_TYPE[spec.type];
  return {
    method,
    trackId,
    instrumentOrPresetId: spec.presetId,
    pitchUnit: sampled ? 'midi-note' : 'semitones-from-c4',
    musicalPitch: sampled ? SCHEDULER_BASE_MIDI_NOTE + spec.pitch : spec.pitch,
    midiVelocity: LIVE_MIDI_VELOCITY,
    noteGain: LIVE_NOTE_GAIN,
    durationSeconds: expectedLiveNoteDurationSeconds(spec),
    argumentCount: LIVE_ENGINE_DISPATCH_LAYOUT_BY_METHOD[method].argumentCount,
    // This trial plays once at step four. The explicit lock disables procedural
    // variation, but sampled attacks still select takes by shared room position.
    variationKey: sampled ? `${trackId}:step:${LIVE_ACTIVE_STEP}-loop-0` : null,
  };
}

export interface LiveInstrumentResult extends LiveInstrumentSpec {
  trackId: string;
  sessionId: string;
  peak: number;
  rms: number;
  masterPeak: number;
  masterRms: number;
  capturedFrames: number;
  channelSampleCount: number;
  outputOnsetFrame: number;
  /** Raw main-thread sequencer diagnostic; signed because lookahead dispatches are early. */
  scheduledEventToControlDispatchFrames: number;
  /** Raw render-thread marker diagnostic; signed because lookahead dispatches are early. */
  scheduledEventToDispatchFrames: number;
  /** Raw end-to-end diagnostic from the scheduled target to output onset. */
  scheduledEventToOnsetFrames: number;
  /** Renderer-added onset interval from max(scheduled event, actual dispatch). */
  renderReferenceToOnsetFrames: number;
  randomCalls: number;
  preArmUiUnmutedTrackIds: string[];
  preArmCommandedTrackBusOpenIds: string[];
  observedEngineDispatches: LiveEngineDispatch[];
}

export interface LiveSessionResult {
  sessionId: string;
  instruments: string[];
  sampleRate: number;
  execution: {
    lifecycle: typeof LIVE_SESSION_LIFECYCLE;
    browser: BrowserIdentity & { userAgent: string };
    randomReset: {
      seed: typeof LIVE_RANDOM_SEED;
      algorithm: typeof LIVE_RANDOM_ALGORITHM;
      calls: 0;
    };
  };
}

export interface LiveQualityReport {
  schemaVersion: typeof LIVE_RECEIPT_SCHEMA_VERSION;
  claim: typeof LIVE_RECEIPT_CLAIM;
  generatedAt: string;
  subjectCommit: string;
  browser: BrowserIdentity & { userAgent: string };
  audioSampleRates: number[];
  generatedFrom: typeof LIVE_GENERATED_FROM;
  capture: {
    method: typeof LIVE_CAPTURE_METHOD;
    alignment: typeof LIVE_CAPTURE_ALIGNMENT;
    timingOrigin: typeof LIVE_CAPTURE_TIMING_ORIGIN;
    durationSeconds: typeof LIVE_CAPTURE_DURATION_SECONDS;
    channelCount: typeof LIVE_CAPTURE_CHANNEL_COUNT;
    onsetThreshold: typeof LIVE_ONSET_THRESHOLD;
    minRenderReferenceToOnsetSeconds: typeof LIVE_MIN_RENDER_REFERENCE_TO_ONSET_SECONDS;
    maxRenderReferenceToOnsetSeconds: typeof LIVE_MAX_RENDER_REFERENCE_TO_ONSET_SECONDS;
    trialMode: typeof LIVE_TRIAL_MODE;
    maxConcurrentAudibleTracks: typeof LIVE_MAX_CONCURRENT_AUDIBLE_TRACKS;
    isolationScope: typeof LIVE_ISOLATION_SCOPE;
    peakMetric: typeof LIVE_PEAK_METRIC;
    rmsMetric: typeof LIVE_RMS_METRIC;
  };
  schedule: {
    preparation: typeof LIVE_PREPARATION_METHOD;
    activeStep: typeof LIVE_ACTIVE_STEP;
    activeStepOffsetSeconds: typeof LIVE_ACTIVE_STEP_OFFSET_SECONDS;
    schedulerLookaheadSeconds: typeof LIVE_SCHEDULER_LOOKAHEAD_SECONDS;
    scheduledActiveStepsPerTrack: typeof LIVE_SCHEDULED_ACTIVE_STEPS_PER_TRACK;
    patternPeriodSeconds: typeof LIVE_PATTERN_PERIOD_SECONDS;
    patternStorageStepCount: typeof LIVE_PATTERN_STORAGE_STEP_COUNT;
    unmuteSettleSeconds: typeof LIVE_UNMUTE_SETTLE_SECONDS;
  };
  random: {
    locked: true;
    seed: typeof LIVE_RANDOM_SEED;
    algorithm: typeof LIVE_RANDOM_ALGORITHM;
  };
  silencePeakThreshold: typeof LIVE_SILENCE_PEAK_THRESHOLD;
  silenceRmsThreshold: typeof LIVE_SILENCE_RMS_THRESHOLD;
  tempo: typeof LIVE_TEMPO;
  stepCount: typeof LIVE_STEP_COUNT;
  sessions: LiveSessionResult[];
  instruments: LiveInstrumentResult[];
  diagnostics: { pageErrors: string[]; consoleErrors: string[] };
}

/**
 * A live calibration result is routing-silent when either the selected track
 * tap or its simultaneous isolated master tap lacks measurable output. Keeping
 * this separate from structural receipt validation lets a genuine routing
 * defect remain valid evidence while ensuring the ranking scores it fail-closed.
 */
export function isLiveRoutingSilent(
  result: Pick<LiveInstrumentResult, 'peak' | 'rms' | 'masterPeak' | 'masterRms'>,
  peakThreshold: number = LIVE_SILENCE_PEAK_THRESHOLD,
  rmsThreshold: number = LIVE_SILENCE_RMS_THRESHOLD,
): boolean {
  const trackSilent = result.peak <= peakThreshold && result.rms <= rmsThreshold;
  const masterSilent = result.masterPeak <= peakThreshold && result.masterRms <= rmsThreshold;
  return trackSilent || masterSilent;
}

const FULL_COMMIT_ID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const VALID_SAMPLE_RATES = new Set([44_100, 48_000]);

function presetIdFor(sampleId: string, type: LiveInstrumentType): string {
  switch (type) {
    case 'sampled': return sampleId.slice('sampled:'.length);
    case 'synth': return sampleId.slice('synth:'.length);
    case 'tone': return sampleId.slice('tone:'.length);
    case 'advanced': return sampleId.slice('advanced:'.length);
    case 'sample': return sampleId;
  }
}

// The sorted catalog groups CPU-heavy advanced synths together. Deal one
// entry to each session in turn to spread their eight-voice engines across
// contexts. The validator independently reconstructs membership by catalog.
export function liveBatchOrder<T extends { sampleId: string }>(items: T[]): T[] {
  const ordered = [...items].sort((a, b) => a.sampleId.localeCompare(b.sampleId));
  const count = Math.ceil(items.length / LIVE_BATCH_SIZE);
  const batches = Array.from({ length: count }, (): T[] => []);
  ordered.forEach((item, i) => batches[i % count].push(item));
  return batches.flat();
}

export function expectedLiveInstrumentSpecs(): LiveInstrumentSpec[] {
  const groups = Object.values(INSTRUMENT_GROUPS) as ReadonlyArray<{
    instruments: ReadonlyArray<{ id: string; name: string; type: string }>;
  }>;
  return liveBatchOrder(groups
    .flatMap(group => group.instruments)
    .map(instrument => {
      const type = instrument.type as LiveInstrumentType;
      const range = getInstrumentRange(instrument.id);
      const midi = Math.min(range.maxMidi, Math.max(range.minMidi, SCHEDULER_BASE_MIDI_NOTE));
      return {
        sampleId: instrument.id,
        name: instrument.name,
        type,
        presetId: presetIdFor(instrument.id, type),
        pitch: midi - SCHEDULER_BASE_MIDI_NOTE,
      };
    }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNonnegative(value: unknown, label: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`Live receipt ${label} must be a finite nonnegative number`);
  }
}

function exactIso(value: unknown): value is string {
  return typeof value === 'string'
    && Number.isFinite(Date.parse(value))
    && new Date(value).toISOString() === value;
}

function validateEnergy(peak: unknown, rms: unknown, label: string): void {
  finiteNonnegative(peak, `${label}.peak`);
  finiteNonnegative(rms, `${label}.rms`);
  if (rms > peak + 1e-9) throw new Error(`Live receipt ${label} RMS exceeds peak`);
}

function positiveInteger(value: unknown, label: string): asserts value is number {
  if (!Number.isInteger(value) || (value as number) <= 0) {
    throw new Error(`Live receipt ${label} must be a positive integer`);
  }
}

function nonnegativeInteger(value: unknown, label: string): asserts value is number {
  if (!Number.isInteger(value) || (value as number) < 0) {
    throw new Error(`Live receipt ${label} must be a nonnegative integer`);
  }
}

function validateCaptureGeometry(
  value: Record<string, unknown>,
  label: string,
  expectedFrames: number,
): void {
  positiveInteger(value.capturedFrames, `${label}.capturedFrames`);
  positiveInteger(value.channelSampleCount, `${label}.channelSampleCount`);
  if (value.capturedFrames !== expectedFrames) {
    throw new Error(
      `Live receipt ${label} captured ${value.capturedFrames} frames, expected ${expectedFrames}`,
    );
  }
  if (value.channelSampleCount !== expectedFrames * LIVE_CAPTURE_CHANNEL_COUNT) {
    throw new Error(`Live receipt ${label} does not cover every channel sample`);
  }
}

export function validateLiveQualityReport(
  value: unknown,
  expectedSubjectCommit: string,
): LiveQualityReport {
  if (!isRecord(value)) throw new Error('Live receipt is not an object');
  if (value.schemaVersion !== LIVE_RECEIPT_SCHEMA_VERSION || value.claim !== LIVE_RECEIPT_CLAIM) {
    throw new Error('Live receipt schema/claim is unsupported');
  }
  if (!exactIso(value.generatedAt)) throw new Error('Live receipt generatedAt is not canonical ISO-8601');
  if (!FULL_COMMIT_ID.test(expectedSubjectCommit) || value.subjectCommit !== expectedSubjectCommit) {
    throw new Error('Live receipt subject commit does not match the selected full commit');
  }
  if (!isRecord(value.browser)
    || value.browser.name !== 'chromium'
    || typeof value.browser.version !== 'string'
    || value.browser.version.trim().length === 0
    || value.browser.version === 'unknown'
    || typeof value.browser.userAgent !== 'string'
    || value.browser.userAgent.trim().length === 0) {
    throw new Error('Live receipt requires complete Chromium browser identity');
  }
  if (!Array.isArray(value.audioSampleRates)
    || value.audioSampleRates.length === 0
    || value.audioSampleRates.some(rate => !Number.isInteger(rate) || !VALID_SAMPLE_RATES.has(rate as number))
    || new Set(value.audioSampleRates).size !== value.audioSampleRates.length
    || JSON.stringify(value.audioSampleRates) !== JSON.stringify([...value.audioSampleRates].sort((a, b) => (a as number) - (b as number)))) {
    throw new Error('Live receipt audioSampleRates must be unique, sorted, and supported');
  }
  if (value.generatedFrom !== LIVE_GENERATED_FROM
    || !isRecord(value.capture)
    || value.capture.method !== LIVE_CAPTURE_METHOD
    || value.capture.alignment !== LIVE_CAPTURE_ALIGNMENT
    || value.capture.timingOrigin !== LIVE_CAPTURE_TIMING_ORIGIN
    || value.capture.durationSeconds !== LIVE_CAPTURE_DURATION_SECONDS
    || value.capture.channelCount !== LIVE_CAPTURE_CHANNEL_COUNT
    || value.capture.onsetThreshold !== LIVE_ONSET_THRESHOLD
    || value.capture.minRenderReferenceToOnsetSeconds
      !== LIVE_MIN_RENDER_REFERENCE_TO_ONSET_SECONDS
    || value.capture.maxRenderReferenceToOnsetSeconds
      !== LIVE_MAX_RENDER_REFERENCE_TO_ONSET_SECONDS
    || value.capture.trialMode !== LIVE_TRIAL_MODE
    || value.capture.maxConcurrentAudibleTracks !== LIVE_MAX_CONCURRENT_AUDIBLE_TRACKS
    || value.capture.isolationScope !== LIVE_ISOLATION_SCOPE
    || value.capture.peakMetric !== LIVE_PEAK_METRIC
    || value.capture.rmsMetric !== LIVE_RMS_METRIC
    || !isRecord(value.schedule)
    || value.schedule.preparation !== LIVE_PREPARATION_METHOD
    || value.schedule.activeStep !== LIVE_ACTIVE_STEP
    || value.schedule.activeStepOffsetSeconds !== LIVE_ACTIVE_STEP_OFFSET_SECONDS
    || value.schedule.schedulerLookaheadSeconds !== LIVE_SCHEDULER_LOOKAHEAD_SECONDS
    || value.schedule.scheduledActiveStepsPerTrack !== LIVE_SCHEDULED_ACTIVE_STEPS_PER_TRACK
    || value.schedule.patternPeriodSeconds !== LIVE_PATTERN_PERIOD_SECONDS
    || value.schedule.patternStorageStepCount !== LIVE_PATTERN_STORAGE_STEP_COUNT
    || value.schedule.unmuteSettleSeconds !== LIVE_UNMUTE_SETTLE_SECONDS
    || !isRecord(value.random)
    || value.random.locked !== true
    || value.random.seed !== LIVE_RANDOM_SEED
    || value.random.algorithm !== LIVE_RANDOM_ALGORITHM
    || value.silencePeakThreshold !== LIVE_SILENCE_PEAK_THRESHOLD
    || value.silenceRmsThreshold !== LIVE_SILENCE_RMS_THRESHOLD
    || value.tempo !== LIVE_TEMPO
    || value.stepCount !== LIVE_STEP_COUNT) {
    throw new Error('Live receipt capture settings or thresholds differ from the pinned evaluator');
  }
  if (!isRecord(value.diagnostics)
    || !Array.isArray(value.diagnostics.pageErrors)
    || !Array.isArray(value.diagnostics.consoleErrors)
    || !value.diagnostics.pageErrors.every(error => typeof error === 'string')
    || !value.diagnostics.consoleErrors.every(error => typeof error === 'string')) {
    throw new Error('Live receipt diagnostics are malformed');
  }
  if (value.diagnostics.pageErrors.length > 0 || value.diagnostics.consoleErrors.length > 0) {
    throw new Error('Live receipt contains browser/runtime diagnostics and cannot earn evidence credit');
  }

  const expected = expectedLiveInstrumentSpecs();
  if (expected.length !== 102) throw new Error(`Pinned live evaluator expected 102 catalogue instruments, found ${expected.length}`);
  if (!Array.isArray(value.instruments) || value.instruments.length !== expected.length) {
    throw new Error(`Live receipt must contain exactly ${expected.length} instrument results`);
  }
  const expectedById = new Map(expected.map(spec => [spec.sampleId, spec]));
  const seenIds = new Set<string>();
  const trackIds = new Set<string>();
  const instruments = value.instruments as unknown[];
  for (const item of instruments) {
    if (!isRecord(item) || typeof item.sampleId !== 'string') throw new Error('Live receipt instrument is malformed');
    if (seenIds.has(item.sampleId)) throw new Error(`Live receipt duplicates instrument ${item.sampleId}`);
    seenIds.add(item.sampleId);
    const spec = expectedById.get(item.sampleId);
    if (!spec) throw new Error(`Live receipt contains unexpected instrument ${item.sampleId}`);
    for (const key of ['name', 'type', 'presetId', 'pitch'] as const) {
      if (item[key] !== spec[key]) throw new Error(`Live receipt ${item.sampleId} has mismatched ${key}`);
    }
    if (typeof item.trackId !== 'string' || item.trackId.trim().length === 0 || trackIds.has(item.trackId)) {
      throw new Error(`Live receipt ${item.sampleId} has invalid or duplicate trackId`);
    }
    trackIds.add(item.trackId);
    if (typeof item.sessionId !== 'string' || item.sessionId.trim().length === 0) {
      throw new Error(`Live receipt ${item.sampleId} has invalid sessionId`);
    }
    validateEnergy(item.peak, item.rms, `instrument ${item.sampleId}`);
    validateEnergy(item.masterPeak, item.masterRms, `instrument ${item.sampleId} master`);
    positiveInteger(item.capturedFrames, `instrument ${item.sampleId}.capturedFrames`);
    positiveInteger(item.channelSampleCount, `instrument ${item.sampleId}.channelSampleCount`);
    positiveInteger(item.outputOnsetFrame, `instrument ${item.sampleId}.outputOnsetFrame`);
    for (const key of [
      'scheduledEventToControlDispatchFrames',
      'scheduledEventToDispatchFrames',
      'scheduledEventToOnsetFrames',
      'renderReferenceToOnsetFrames',
    ] as const) {
      if (!Number.isInteger(item[key])) {
        throw new Error(`instrument ${item.sampleId}.${key} must be an integer`);
      }
    }
    positiveInteger(item.randomCalls, `instrument ${item.sampleId}.randomCalls`);
    const expectedIsolationIds = JSON.stringify([item.trackId]);
    if (!Array.isArray(item.preArmUiUnmutedTrackIds)
      || !item.preArmUiUnmutedTrackIds.every(id => typeof id === 'string')
      || JSON.stringify(item.preArmUiUnmutedTrackIds) !== expectedIsolationIds) {
      throw new Error(`Live receipt instrument ${item.sampleId} UI-unmuted snapshot is not isolated`);
    }
    if (!Array.isArray(item.preArmCommandedTrackBusOpenIds)
      || !item.preArmCommandedTrackBusOpenIds.every(id => typeof id === 'string')
      || JSON.stringify(item.preArmCommandedTrackBusOpenIds) !== expectedIsolationIds) {
      throw new Error(`Live receipt instrument ${item.sampleId} commanded TrackBus snapshot is not isolated`);
    }
    if (!Array.isArray(item.observedEngineDispatches)
      || item.observedEngineDispatches.length !== 1
      || !isRecord(item.observedEngineDispatches[0])) {
      throw new Error(`Live receipt instrument ${item.sampleId} did not observe exactly one expected engine dispatch`);
    }
    const dispatch = item.observedEngineDispatches[0];
    const expectedDispatch = expectedLiveEngineDispatchIdentity(spec, item.trackId);
    for (const [key, expectedValue] of Object.entries(expectedDispatch)) {
      if (dispatch[key] !== expectedValue) {
        throw new Error(
          `Live receipt instrument ${item.sampleId} dispatch has mismatched ${key}`,
        );
      }
    }
    finiteNonnegative(
      dispatch.eventTimeSeconds,
      `instrument ${item.sampleId}.dispatch.eventTimeSeconds`,
    );
    nonnegativeInteger(
      dispatch.controlDispatchAudioFrame,
      `instrument ${item.sampleId}.dispatch.controlDispatchAudioFrame`,
    );
    nonnegativeInteger(
      dispatch.dispatchAudioFrame,
      `instrument ${item.sampleId}.dispatch.dispatchAudioFrame`,
    );
  }
  const missing = expected.filter(spec => !seenIds.has(spec.sampleId));
  if (missing.length > 0) throw new Error(`Live receipt is missing ${missing.map(spec => spec.sampleId).join(', ')}`);

  const expectedSessionCount = Math.ceil(expected.length / LIVE_BATCH_SIZE);
  if (!Array.isArray(value.sessions) || value.sessions.length !== expectedSessionCount) {
    throw new Error(`Live receipt must contain exactly ${expectedSessionCount} sessions`);
  }
  const sessionIds = new Set<string>();
  const sessionInstrumentIds = new Set<string>();
  for (const [index, session] of (value.sessions as unknown[]).entries()) {
    if (!isRecord(session)
      || typeof session.sessionId !== 'string'
      || session.sessionId.trim().length === 0
      || sessionIds.has(session.sessionId)
      || !Array.isArray(session.instruments)
      || !session.instruments.every(id => typeof id === 'string')) {
      throw new Error(`Live receipt session ${index} is malformed or duplicated`);
    }
    sessionIds.add(session.sessionId);
    if (!Number.isInteger(session.sampleRate) || !VALID_SAMPLE_RATES.has(session.sampleRate as number)) {
      throw new Error(`Live receipt session ${session.sessionId} has an unsupported sample rate`);
    }
    if (!isRecord(session.execution)
      || session.execution.lifecycle !== LIVE_SESSION_LIFECYCLE
      || !isRecord(session.execution.browser)
      || session.execution.browser.name !== value.browser.name
      || session.execution.browser.version !== value.browser.version
      || session.execution.browser.userAgent !== value.browser.userAgent
      || !isRecord(session.execution.randomReset)
      || session.execution.randomReset.seed !== LIVE_RANDOM_SEED
      || session.execution.randomReset.algorithm !== LIVE_RANDOM_ALGORITHM
      || session.execution.randomReset.calls !== 0) {
      throw new Error(
        `Live receipt session ${session.sessionId} execution identity or RNG reset is unbound`,
      );
    }
    const expectedFrames = Math.round(
      LIVE_CAPTURE_DURATION_SECONDS * (session.sampleRate as number),
    );
    const expectedIds = expected.slice(index * LIVE_BATCH_SIZE, (index + 1) * LIVE_BATCH_SIZE).map(spec => spec.sampleId);
    if (JSON.stringify(session.instruments) !== JSON.stringify(expectedIds)) {
      throw new Error(`Live receipt session ${session.sessionId} membership differs from the pinned batch`);
    }
    let previousRandomCalls = -1;
    let previousDispatchTime = -1;
    for (const id of session.instruments as string[]) {
      if (sessionInstrumentIds.has(id)) throw new Error(`Live receipt session membership duplicates ${id}`);
      sessionInstrumentIds.add(id);
      const result = instruments.find(candidate => isRecord(candidate) && candidate.sampleId === id) as Record<string, unknown>;
      if (result.sessionId !== session.sessionId) {
        throw new Error(`Live receipt ${id} disagrees with its declared session`);
      }
      validateCaptureGeometry(result, `instrument ${id}`, expectedFrames);
      if ((result.randomCalls as number) < previousRandomCalls) {
        throw new Error(`Live receipt session ${session.sessionId} random call counts are not nondecreasing`);
      }
      previousRandomCalls = result.randomCalls as number;
      const dispatch = (result.observedEngineDispatches as LiveEngineDispatch[])[0];
      const scheduledEventFrame = Math.round(
        dispatch.eventTimeSeconds * (session.sampleRate as number),
      );
      const controlDispatchAudioFrame = dispatch.controlDispatchAudioFrame;
      const dispatchAudioFrame = dispatch.dispatchAudioFrame;
      const scheduledEventToControlDispatchFrames =
        result.scheduledEventToControlDispatchFrames as number;
      const scheduledEventToDispatchFrames = result.scheduledEventToDispatchFrames as number;
      const scheduledEventToOnsetFrames = result.scheduledEventToOnsetFrames as number;
      const renderReferenceToOnsetFrames = result.renderReferenceToOnsetFrames as number;
      const derivedScheduledEventToControlDispatchFrames =
        controlDispatchAudioFrame - scheduledEventFrame;
      const derivedScheduledEventToDispatchFrames = dispatchAudioFrame - scheduledEventFrame;
      const derivedScheduledEventToOnsetFrames = (result.outputOnsetFrame as number)
        - scheduledEventFrame;
      const renderReferenceFrame = Math.max(scheduledEventFrame, dispatchAudioFrame);
      const derivedRenderReferenceToOnsetFrames = (result.outputOnsetFrame as number)
        - renderReferenceFrame;
      if (scheduledEventToControlDispatchFrames !== derivedScheduledEventToControlDispatchFrames) {
        throw new Error(
          `Live receipt instrument ${id} control-dispatch delta is not bound to its absolute frames: `
          + `${scheduledEventToControlDispatchFrames} reported != `
          + `${derivedScheduledEventToControlDispatchFrames} derived`,
        );
      }
      if (scheduledEventToDispatchFrames !== derivedScheduledEventToDispatchFrames) {
        throw new Error(
          `Live receipt instrument ${id} dispatch delta is not bound to its absolute frames: `
          + `${scheduledEventToDispatchFrames} reported != `
          + `${derivedScheduledEventToDispatchFrames} derived`,
        );
      }
      if (scheduledEventToOnsetFrames !== derivedScheduledEventToOnsetFrames) {
        throw new Error(
          `Live receipt instrument ${id} onset delta is not bound to its absolute frames: `
          + `${scheduledEventToOnsetFrames} reported != ${derivedScheduledEventToOnsetFrames} derived`,
        );
      }
      if (renderReferenceToOnsetFrames !== derivedRenderReferenceToOnsetFrames) {
        throw new Error(
          `Live receipt instrument ${id} renderer onset delta is not bound to its absolute frames: `
          + `${renderReferenceToOnsetFrames} reported != `
          + `${derivedRenderReferenceToOnsetFrames} derived`,
        );
      }
      const minimumRenderReferenceToOnsetFrames = Math.floor(
        LIVE_MIN_RENDER_REFERENCE_TO_ONSET_SECONDS * (session.sampleRate as number),
      );
      const maximumRenderReferenceToOnsetFrames = Math.ceil(
        LIVE_MAX_RENDER_REFERENCE_TO_ONSET_SECONDS * (session.sampleRate as number),
      );
      if (renderReferenceToOnsetFrames < minimumRenderReferenceToOnsetFrames) {
        throw new Error(
          `Live receipt instrument ${id} preceded the minimum renderer-reference-to-onset interval: `
          + `${renderReferenceToOnsetFrames} frames < ${minimumRenderReferenceToOnsetFrames}`,
        );
      }
      if (renderReferenceToOnsetFrames > maximumRenderReferenceToOnsetFrames) {
        throw new Error(
          `Live receipt instrument ${id} exceeded the maximum renderer-reference-to-onset interval: `
          + `${renderReferenceToOnsetFrames} frames > ${maximumRenderReferenceToOnsetFrames}`,
        );
      }
      if (dispatch.eventTimeSeconds <= previousDispatchTime) {
        throw new Error(
          `Live receipt session ${session.sessionId} dispatch times are not strictly increasing`,
        );
      }
      previousDispatchTime = dispatch.eventTimeSeconds;
    }
  }
  if (sessionInstrumentIds.size !== expected.length) throw new Error('Live receipt session union is incomplete');
  const sessionSampleRates = [...new Set(
    (value.sessions as Array<Record<string, unknown>>).map(session => session.sampleRate as number),
  )].sort((left, right) => left - right);
  if (JSON.stringify(value.audioSampleRates) !== JSON.stringify(sessionSampleRates)) {
    throw new Error('Live receipt audioSampleRates do not match session capture rates');
  }
  return value as unknown as LiveQualityReport;
}

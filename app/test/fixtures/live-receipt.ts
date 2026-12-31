// Synthetic live data for validator tests only. Never publish it as browser evidence.
import {
  LIVE_ACTIVE_STEP,
  LIVE_BATCH_SIZE,
  LIVE_ACTIVE_STEP_OFFSET_SECONDS,
  LIVE_CAPTURE_ALIGNMENT,
  LIVE_CAPTURE_CHANNEL_COUNT,
  LIVE_CAPTURE_DURATION_SECONDS,
  LIVE_CAPTURE_METHOD,
  LIVE_CAPTURE_TIMING_ORIGIN,
  LIVE_SCHEDULED_ACTIVE_STEPS_PER_TRACK,
  LIVE_GENERATED_FROM,
  LIVE_ISOLATION_SCOPE,
  LIVE_MAX_RENDER_REFERENCE_TO_ONSET_SECONDS,
  LIVE_MAX_CONCURRENT_AUDIBLE_TRACKS,
  LIVE_MIN_RENDER_REFERENCE_TO_ONSET_SECONDS,
  LIVE_ONSET_THRESHOLD,
  LIVE_PATTERN_PERIOD_SECONDS,
  LIVE_PATTERN_STORAGE_STEP_COUNT,
  LIVE_PEAK_METRIC,
  LIVE_PREPARATION_METHOD,
  LIVE_RANDOM_ALGORITHM,
  LIVE_RANDOM_SEED,
  LIVE_RECEIPT_CLAIM,
  LIVE_RECEIPT_SCHEMA_VERSION,
  LIVE_RMS_METRIC,
  LIVE_SCHEDULER_LOOKAHEAD_SECONDS,
  LIVE_SESSION_LIFECYCLE,
  LIVE_SILENCE_PEAK_THRESHOLD,
  LIVE_SILENCE_RMS_THRESHOLD,
  LIVE_STEP_COUNT,
  LIVE_TEMPO,
  LIVE_TRIAL_MODE,
  LIVE_UNMUTE_SETTLE_SECONDS,
  expectedLiveEngineDispatchIdentity,
  expectedLiveInstrumentSpecs,
  type LiveQualityReport,
} from '../../scripts/instrument-quality-live-receipt';

export function liveReceiptFixture(subjectCommit: string): LiveQualityReport {
  const specs = expectedLiveInstrumentSpecs();
  const capturedFrames = LIVE_CAPTURE_DURATION_SECONDS * 48_000;
  const channelSampleCount = capturedFrames * LIVE_CAPTURE_CHANNEL_COUNT;
  const sessions = Array.from({ length: Math.ceil(specs.length / LIVE_BATCH_SIZE) }, (_, index) => ({
    sessionId: `session-${index}`,
    instruments: specs.slice(index * LIVE_BATCH_SIZE, (index + 1) * LIVE_BATCH_SIZE).map(spec => spec.sampleId),
    sampleRate: 48_000,
    execution: {
      lifecycle: LIVE_SESSION_LIFECYCLE,
      browser: { name: 'chromium', version: '140.0.0', userAgent: 'fixture chromium' },
      randomReset: { seed: LIVE_RANDOM_SEED, algorithm: LIVE_RANDOM_ALGORITHM, calls: 0 as const },
    },
  }));
  return {
    schemaVersion: LIVE_RECEIPT_SCHEMA_VERSION,
    claim: LIVE_RECEIPT_CLAIM,
    generatedAt: '2026-08-22T00:00:00.000Z',
    subjectCommit,
    browser: { name: 'chromium', version: '140.0.0', userAgent: 'fixture chromium' },
    audioSampleRates: [48_000],
    generatedFrom: LIVE_GENERATED_FROM,
    capture: {
      method: LIVE_CAPTURE_METHOD,
      alignment: LIVE_CAPTURE_ALIGNMENT,
      timingOrigin: LIVE_CAPTURE_TIMING_ORIGIN,
      durationSeconds: LIVE_CAPTURE_DURATION_SECONDS,
      channelCount: LIVE_CAPTURE_CHANNEL_COUNT,
      onsetThreshold: LIVE_ONSET_THRESHOLD,
      minRenderReferenceToOnsetSeconds: LIVE_MIN_RENDER_REFERENCE_TO_ONSET_SECONDS,
      maxRenderReferenceToOnsetSeconds: LIVE_MAX_RENDER_REFERENCE_TO_ONSET_SECONDS,
      trialMode: LIVE_TRIAL_MODE,
      maxConcurrentAudibleTracks: LIVE_MAX_CONCURRENT_AUDIBLE_TRACKS,
      isolationScope: LIVE_ISOLATION_SCOPE,
      peakMetric: LIVE_PEAK_METRIC,
      rmsMetric: LIVE_RMS_METRIC,
    },
    schedule: {
      preparation: LIVE_PREPARATION_METHOD,
      activeStep: LIVE_ACTIVE_STEP,
      activeStepOffsetSeconds: LIVE_ACTIVE_STEP_OFFSET_SECONDS,
      schedulerLookaheadSeconds: LIVE_SCHEDULER_LOOKAHEAD_SECONDS,
      scheduledActiveStepsPerTrack: LIVE_SCHEDULED_ACTIVE_STEPS_PER_TRACK,
      patternPeriodSeconds: LIVE_PATTERN_PERIOD_SECONDS,
      patternStorageStepCount: LIVE_PATTERN_STORAGE_STEP_COUNT,
      unmuteSettleSeconds: LIVE_UNMUTE_SETTLE_SECONDS,
    },
    random: {
      locked: true,
      seed: LIVE_RANDOM_SEED,
      algorithm: LIVE_RANDOM_ALGORITHM,
    },
    silencePeakThreshold: LIVE_SILENCE_PEAK_THRESHOLD,
    silenceRmsThreshold: LIVE_SILENCE_RMS_THRESHOLD,
    tempo: LIVE_TEMPO,
    stepCount: LIVE_STEP_COUNT,
    sessions,
    instruments: specs.map((spec, index) => {
      const trackId = `track-${index}`;
      const eventTimeSeconds = 1 + index * 4;
      const scheduledEventFrame = Math.round(eventTimeSeconds * 48_000);
      const dispatchAudioFrame = scheduledEventFrame - 7_200;
      const controlDispatchAudioFrame = dispatchAudioFrame;
      const scheduledEventToControlDispatchFrames =
        controlDispatchAudioFrame - scheduledEventFrame;
      const scheduledEventToDispatchFrames = dispatchAudioFrame - scheduledEventFrame;
      const scheduledEventToOnsetFrames = 240;
      const outputOnsetFrame = scheduledEventFrame + scheduledEventToOnsetFrames;
      const renderReferenceToOnsetFrames = outputOnsetFrame
        - Math.max(scheduledEventFrame, dispatchAudioFrame);
      return {
        ...spec,
        trackId,
        sessionId: sessions[Math.floor(index / LIVE_BATCH_SIZE)].sessionId,
        peak: 0.1,
        rms: 0.02,
        masterPeak: 0.08,
        masterRms: 0.016,
        capturedFrames,
        channelSampleCount,
        outputOnsetFrame,
        scheduledEventToControlDispatchFrames,
        scheduledEventToDispatchFrames,
        scheduledEventToOnsetFrames,
        renderReferenceToOnsetFrames,
        randomCalls: 10_000,
        preArmUiUnmutedTrackIds: [trackId],
        preArmCommandedTrackBusOpenIds: [trackId],
        observedEngineDispatches: [{
          ...expectedLiveEngineDispatchIdentity(spec, trackId),
          eventTimeSeconds,
          controlDispatchAudioFrame,
          dispatchAudioFrame,
        }],
      };
    }),
    diagnostics: { pageErrors: [], consoleErrors: [] },
  };
}

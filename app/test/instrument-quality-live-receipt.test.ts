import { describe, expect, it, vi } from 'vitest';

import {
  LIVE_ACTIVE_STEP,
  LIVE_ACTIVE_STEP_OFFSET_SECONDS,
  LIVE_CAPTURE_DURATION_SECONDS,
  LIVE_ENGINE_DISPATCH_LAYOUT_BY_METHOD,
  LIVE_MIDI_VELOCITY,
  LIVE_NOTE_GAIN,
  LIVE_NOTE_DURATION_SECONDS,
  LIVE_SCHEDULED_ACTIVE_STEPS_PER_TRACK,
  LIVE_MAX_RENDER_REFERENCE_TO_ONSET_SECONDS,
  LIVE_MAX_CONCURRENT_AUDIBLE_TRACKS,
  LIVE_MIN_RENDER_REFERENCE_TO_ONSET_SECONDS,
  LIVE_ONSET_THRESHOLD,
  LIVE_PATTERN_PERIOD_SECONDS,
  LIVE_PATTERN_STORAGE_STEP_COUNT,
  LIVE_RECEIPT_SCHEMA_VERSION,
  LIVE_RMS_METRIC,
  LIVE_SCHEDULER_LOOKAHEAD_SECONDS,
  LIVE_SESSION_LIFECYCLE,
  LIVE_SILENCE_PEAK_THRESHOLD,
  LIVE_SILENCE_RMS_THRESHOLD,
  LIVE_STEP_COUNT,
  LIVE_STEP_DURATION_SECONDS,
  LIVE_TEMPO,
  LIVE_TRIAL_MODE,
  expectedLiveInstrumentSpecs,
  expectedLiveNoteDurationSeconds,
  isLiveRoutingSilent,
  validateLiveQualityReport,
  type LiveQualityReport,
} from '../scripts/instrument-quality-live-receipt';
import { audioTime, seconds } from '../src/audio/audio-time';
import { createInstrumentRendererRegistry, type AudioEngineRendererPort } from '../src/audio/instrument-renderer';
import { getEnvelopeCapability } from '../src/shared/envelope-capabilities';
import { liveReceiptFixture } from './fixtures/live-receipt';

const SUBJECT = 'a'.repeat(40);

function validReceipt(): LiveQualityReport {
  return liveReceiptFixture(SUBJECT);
}

function bindTiming(
  result: LiveQualityReport['instruments'][number],
  sampleRate: number,
  dispatchAudioFrame: number,
  outputOnsetFrame: number,
): void {
  const dispatch = result.observedEngineDispatches[0];
  const scheduledEventFrame = Math.round(dispatch.eventTimeSeconds * sampleRate);
  dispatch.controlDispatchAudioFrame = dispatchAudioFrame;
  dispatch.dispatchAudioFrame = dispatchAudioFrame;
  result.outputOnsetFrame = outputOnsetFrame;
  result.scheduledEventToControlDispatchFrames = dispatchAudioFrame - scheduledEventFrame;
  result.scheduledEventToDispatchFrames = dispatchAudioFrame - scheduledEventFrame;
  result.scheduledEventToOnsetFrames = outputOnsetFrame - scheduledEventFrame;
  result.renderReferenceToOnsetFrames = outputOnsetFrame
    - Math.max(scheduledEventFrame, dispatchAudioFrame);
}

describe('live instrument-quality receipt', () => {
  it('scores either a silent track tap or a silent isolated master tap as routing silence', () => {
    const audible = validReceipt().instruments[0];
    expect(isLiveRoutingSilent(audible)).toBe(false);

    expect(isLiveRoutingSilent({
      ...audible,
      peak: LIVE_SILENCE_PEAK_THRESHOLD,
      rms: LIVE_SILENCE_RMS_THRESHOLD,
    })).toBe(true);

    expect(isLiveRoutingSilent({
      ...audible,
      masterPeak: LIVE_SILENCE_PEAK_THRESHOLD,
      masterRms: LIVE_SILENCE_RMS_THRESHOLD,
    })).toBe(true);
  });

  it('pins one lookahead-safe event outside the 2.5-second capture cycle', () => {
    expect(LIVE_RECEIPT_SCHEMA_VERSION).toBe(12);
    const stepDuration = 60 / LIVE_TEMPO / 4;
    expect(LIVE_ACTIVE_STEP * stepDuration).toBe(LIVE_ACTIVE_STEP_OFFSET_SECONDS);
    expect(LIVE_NOTE_DURATION_SECONDS).toBe(stepDuration * 0.9);
    expect(LIVE_MIDI_VELOCITY).toBe(127);
    expect(LIVE_NOTE_GAIN).toBe(1);
    expect(LIVE_ACTIVE_STEP_OFFSET_SECONDS).toBeGreaterThan(LIVE_SCHEDULER_LOOKAHEAD_SECONDS);
    expect(LIVE_MIN_RENDER_REFERENCE_TO_ONSET_SECONDS).toBe(-0.01);
    expect(LIVE_MAX_RENDER_REFERENCE_TO_ONSET_SECONDS).toBe(0.08);
    expect(LIVE_MAX_RENDER_REFERENCE_TO_ONSET_SECONDS).toBeLessThan(0.1);
    expect(LIVE_STEP_COUNT * stepDuration).toBe(LIVE_PATTERN_PERIOD_SECONDS);
    expect(LIVE_PATTERN_PERIOD_SECONDS).toBeGreaterThan(LIVE_CAPTURE_DURATION_SECONDS);
    expect(LIVE_PATTERN_STORAGE_STEP_COUNT).toBe(128);
    expect(LIVE_PATTERN_STORAGE_STEP_COUNT).toBeGreaterThan(LIVE_STEP_COUNT);
    expect(LIVE_SCHEDULED_ACTIVE_STEPS_PER_TRACK).toBe(1);
  });

  it('keeps advanced synth voice pools in distinct live sessions', () => {
    const receipt = validReceipt();
    for (const session of receipt.sessions) {
      expect(session.instruments.filter(id => id.startsWith('advanced:')).length).toBeLessThanOrEqual(1);
    }
  });

  it('validates exact 102-instrument coverage and permits measured silence as a quality result', () => {
    const receipt = validReceipt();
    receipt.instruments[0].peak = 0;
    receipt.instruments[0].rms = 0;
    expect(expectedLiveInstrumentSpecs()).toHaveLength(102);
    expect(validateLiveQualityReport(receipt, SUBJECT)).toBe(receipt);
  });

  it('rejects missing, duplicate, unexpected, or session-mismatched catalogue coverage', () => {
    const missing = validReceipt();
    missing.instruments.pop();
    expect(() => validateLiveQualityReport(missing, SUBJECT)).toThrow(/exactly 102/);

    const duplicate = validReceipt();
    duplicate.instruments[1].sampleId = duplicate.instruments[0].sampleId;
    expect(() => validateLiveQualityReport(duplicate, SUBJECT)).toThrow(/duplicates instrument/);

    const sessionMismatch = validReceipt();
    sessionMismatch.instruments[0].sessionId = 'not-the-session';
    expect(() => validateLiveQualityReport(sessionMismatch, SUBJECT)).toThrow(/disagrees with its declared session/);
  });

  it('rejects forged thresholds, malformed metrics, sample rates, browser, diagnostics, and provenance', () => {
    const forgedThreshold = validReceipt();
    forgedThreshold.silencePeakThreshold = 1 as typeof LIVE_SILENCE_PEAK_THRESHOLD;
    expect(() => validateLiveQualityReport(forgedThreshold, SUBJECT)).toThrow(/settings or thresholds/);

    const nonfinite = validReceipt();
    nonfinite.instruments[0].peak = Number.NaN;
    expect(() => validateLiveQualityReport(nonfinite, SUBJECT)).toThrow(/finite nonnegative/);

    const impossibleRms = validReceipt();
    impossibleRms.instruments[0].rms = 0.2;
    expect(() => validateLiveQualityReport(impossibleRms, SUBJECT)).toThrow(/RMS exceeds peak/);

    const rates = validReceipt();
    rates.audioSampleRates = [48_000, 44_100];
    expect(() => validateLiveQualityReport(rates, SUBJECT)).toThrow(/unique, sorted, and supported/);

    const incompleteCapture = validReceipt();
    incompleteCapture.instruments[0].channelSampleCount -= 1;
    expect(() => validateLiveQualityReport(incompleteCapture, SUBJECT)).toThrow(/every channel sample/);

    const maxBlockRms = validReceipt();
    maxBlockRms.capture.rmsMetric = 'maximum-block-rms' as typeof LIVE_RMS_METRIC;
    expect(() => validateLiveQualityReport(maxBlockRms, SUBJECT)).toThrow(/capture settings/);

    const forgedTrialMode = validReceipt();
    forgedTrialMode.capture.trialMode = 'polyphonic' as typeof LIVE_TRIAL_MODE;
    expect(() => validateLiveQualityReport(forgedTrialMode, SUBJECT)).toThrow(/capture settings/);

    const forgedConcurrency = validReceipt();
    forgedConcurrency.capture.maxConcurrentAudibleTracks = 2 as typeof LIVE_MAX_CONCURRENT_AUDIBLE_TRACKS;
    expect(() => validateLiveQualityReport(forgedConcurrency, SUBJECT)).toThrow(/capture settings/);

    const impossibleMasterRms = validReceipt();
    impossibleMasterRms.instruments[0].masterRms = 0.2;
    expect(() => validateLiveQualityReport(impossibleMasterRms, SUBJECT)).toThrow(/RMS exceeds peak/);

    const forgedActiveStepCount = validReceipt();
    forgedActiveStepCount.schedule.scheduledActiveStepsPerTrack =
      5 as typeof LIVE_SCHEDULED_ACTIVE_STEPS_PER_TRACK;
    expect(() => validateLiveQualityReport(forgedActiveStepCount, SUBJECT)).toThrow(/capture settings/);

    const lateScheduledStep = validReceipt();
    lateScheduledStep.schedule.activeStepOffsetSeconds = 0 as typeof LIVE_ACTIVE_STEP_OFFSET_SECONDS;
    expect(() => validateLiveQualityReport(lateScheduledStep, SUBJECT)).toThrow(/capture settings/);

    const unseeded = validReceipt();
    unseeded.random.locked = false as true;
    expect(() => validateLiveQualityReport(unseeded, SUBJECT)).toThrow(/capture settings/);

    const forgedOnset = validReceipt();
    forgedOnset.capture.onsetThreshold = 0 as typeof LIVE_ONSET_THRESHOLD;
    expect(() => validateLiveQualityReport(forgedOnset, SUBJECT)).toThrow(/capture settings/);

    const forgedRendererBound = validReceipt();
    forgedRendererBound.capture.maxRenderReferenceToOnsetSeconds =
      0.1 as typeof LIVE_MAX_RENDER_REFERENCE_TO_ONSET_SECONDS;
    expect(() => validateLiveQualityReport(forgedRendererBound, SUBJECT))
      .toThrow(/capture settings/);

    const lateOnset = validReceipt();
    bindTiming(lateOnset.instruments[0], 48_000, 48_000 - 7_200, 48_000 + 4_801);
    expect(() => validateLiveQualityReport(lateOnset, SUBJECT)).toThrow(
      /maximum renderer-reference-to-onset/,
    );

    const earlyOnset = validReceipt();
    // Each probe includes masterGain, so a release tail leaking from a prior
    // trial would cross the onset threshold before the scheduled step-four
    // event and must make the receipt unverifiable.
    bindTiming(earlyOnset.instruments[0], 48_000, 48_000 - 7_200, 48_000 - 481);
    expect(() => validateLiveQualityReport(earlyOnset, SUBJECT)).toThrow(
      /minimum renderer-reference-to-onset/,
    );

    const onTimeDispatch = validReceipt();
    bindTiming(onTimeDispatch.instruments[0], 48_000, 48_000, 48_240);
    expect(validateLiveQualityReport(onTimeDispatch, SUBJECT)).toBe(onTimeDispatch);

    const onTimeDispatchWithToneLookahead = validReceipt();
    bindTiming(onTimeDispatchWithToneLookahead.instruments[0], 48_000, 48_000, 52_801);
    expect(() => validateLiveQualityReport(onTimeDispatchWithToneLookahead, SUBJECT)).toThrow(
      /maximum renderer-reference-to-onset/,
    );

    const lateCommonDispatch = validReceipt();
    bindTiming(lateCommonDispatch.instruments[0], 48_000, 48_000 + 4_800, 48_000 + 5_040);
    expect(lateCommonDispatch.instruments[0]).toMatchObject({
      scheduledEventToDispatchFrames: 4_800,
      scheduledEventToOnsetFrames: 5_040,
      renderReferenceToOnsetFrames: 240,
    });
    expect(validateLiveQualityReport(lateCommonDispatch, SUBJECT)).toBe(lateCommonDispatch);

    const lateDispatchWithToneLookahead = validReceipt();
    bindTiming(
      lateDispatchWithToneLookahead.instruments[0],
      48_000,
      48_000 + 4_800,
      48_000 + 4_800 + 4_801,
    );
    expect(() => validateLiveQualityReport(lateDispatchWithToneLookahead, SUBJECT)).toThrow(
      /maximum renderer-reference-to-onset/,
    );

    const unboundOnset = validReceipt();
    unboundOnset.instruments[0].outputOnsetFrame += 2_400;
    expect(() => validateLiveQualityReport(unboundOnset, SUBJECT)).toThrow(
      /onset delta is not bound to its absolute frames/,
    );

    const unboundDispatch = validReceipt();
    unboundDispatch.instruments[0].scheduledEventToDispatchFrames += 1;
    expect(() => validateLiveQualityReport(unboundDispatch, SUBJECT)).toThrow(
      /dispatch delta is not bound to its absolute frames/,
    );

    const unboundControlDispatch = validReceipt();
    unboundControlDispatch.instruments[0].scheduledEventToControlDispatchFrames += 1;
    expect(() => validateLiveQualityReport(unboundControlDispatch, SUBJECT)).toThrow(
      /control-dispatch delta is not bound to its absolute frames/,
    );

    const unboundRendererOnset = validReceipt();
    unboundRendererOnset.instruments[0].renderReferenceToOnsetFrames += 1;
    expect(() => validateLiveQualityReport(unboundRendererOnset, SUBJECT)).toThrow(
      /renderer onset delta is not bound to its absolute frames/,
    );

    const malformedRandomCalls = validReceipt();
    malformedRandomCalls.instruments[0].randomCalls = -1;
    expect(() => validateLiveQualityReport(malformedRandomCalls, SUBJECT)).toThrow(/positive integer/);

    const reversedRandomCalls = validReceipt();
    reversedRandomCalls.instruments[1].randomCalls = 9_999;
    expect(() => validateLiveQualityReport(reversedRandomCalls, SUBJECT)).toThrow(/not nondecreasing/);

    const browser = validReceipt();
    browser.browser.name = 'webkit';
    expect(() => validateLiveQualityReport(browser, SUBJECT)).toThrow(/Chromium browser identity/);

    const reusedSessionPage = validReceipt();
    reusedSessionPage.sessions[0].execution.lifecycle =
      'reused-page' as typeof LIVE_SESSION_LIFECYCLE;
    expect(() => validateLiveQualityReport(reusedSessionPage, SUBJECT))
      .toThrow(/execution identity or RNG reset/);

    const mismatchedSessionBrowser = validReceipt();
    mismatchedSessionBrowser.sessions[0].execution.browser.userAgent = 'different browser context';
    expect(() => validateLiveQualityReport(mismatchedSessionBrowser, SUBJECT))
      .toThrow(/execution identity or RNG reset/);

    const unprovenRandomReset = validReceipt();
    unprovenRandomReset.sessions[0].execution.randomReset.calls = 1 as 0;
    expect(() => validateLiveQualityReport(unprovenRandomReset, SUBJECT))
      .toThrow(/execution identity or RNG reset/);

    const diagnostics = validReceipt();
    diagnostics.diagnostics.consoleErrors.push('sample skipped');
    expect(() => validateLiveQualityReport(diagnostics, SUBJECT)).toThrow(/cannot earn evidence credit/);

    expect(() => validateLiveQualityReport(validReceipt(), 'b'.repeat(40))).toThrow(/subject commit/);
  });

  it('rejects forged isolation snapshots and engine dispatch observations', () => {
    const extraUiTrack = validReceipt();
    extraUiTrack.instruments[0].preArmUiUnmutedTrackIds.push('track-1');
    expect(() => validateLiveQualityReport(extraUiTrack, SUBJECT)).toThrow(/UI-unmuted snapshot/);

    const wrongOpenBus = validReceipt();
    wrongOpenBus.instruments[0].preArmCommandedTrackBusOpenIds = ['track-1'];
    expect(() => validateLiveQualityReport(wrongOpenBus, SUBJECT)).toThrow(/commanded TrackBus snapshot/);

    const duplicateDispatch = validReceipt();
    duplicateDispatch.instruments[0].observedEngineDispatches.push({
      ...duplicateDispatch.instruments[0].observedEngineDispatches[0],
    });
    expect(() => validateLiveQualityReport(duplicateDispatch, SUBJECT)).toThrow(/exactly one expected engine dispatch/);

    const wrongDispatchTrack = validReceipt();
    wrongDispatchTrack.instruments[0].observedEngineDispatches[0].trackId = 'track-1';
    expect(() => validateLiveQualityReport(wrongDispatchTrack, SUBJECT)).toThrow(/mismatched trackId/);

    const wrongDispatchMethod = validReceipt();
    wrongDispatchMethod.instruments[0].observedEngineDispatches[0].method = 'playToneSynth';
    expect(() => validateLiveQualityReport(wrongDispatchMethod, SUBJECT)).toThrow(/mismatched method/);
  });

  it('binds preset, pitch semantics, velocity, and duration for all five dispatch methods', () => {
    expect(LIVE_ENGINE_DISPATCH_LAYOUT_BY_METHOD).toEqual({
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
    });
    const receipt = validReceipt();
    const expectedByType = {
      sample: { method: 'playSample', pitchUnit: 'semitones-from-c4' },
      sampled: { method: 'playSampledInstrument', pitchUnit: 'midi-note' },
      synth: { method: 'playSynthNote', pitchUnit: 'semitones-from-c4' },
      tone: { method: 'playToneSynth', pitchUnit: 'semitones-from-c4' },
      advanced: { method: 'playAdvancedSynth', pitchUnit: 'semitones-from-c4' },
    } as const;

    for (const [type, expected] of Object.entries(expectedByType)) {
      const result = receipt.instruments.find(candidate => candidate.type === type);
      expect(result, `missing ${type} fixture`).toBeDefined();
      const dispatch = result!.observedEngineDispatches[0];
      expect(dispatch).toMatchObject({
        ...expected,
        instrumentOrPresetId: result!.presetId,
        musicalPitch: type === 'sampled'
          ? 60 + result!.pitch
          : result!.pitch,
        midiVelocity: 127,
        noteGain: 1,
        durationSeconds: expectedLiveNoteDurationSeconds(result!),
        argumentCount: LIVE_ENGINE_DISPATCH_LAYOUT_BY_METHOD[expected.method].argumentCount,
        variationKey: type === 'sampled' ? `${result!.trackId}:step:4-loop-0` : null,
      });
    }

    const finiteSample = receipt.instruments.find(candidate => candidate.sampleId === 'bass');
    const hammond = receipt.instruments.find(candidate => candidate.sampleId === 'sampled:hammond-organ');
    const transientTone = receipt.instruments.find(candidate => candidate.sampleId === 'tone:membrane-kick');
    expect(expectedLiveNoteDurationSeconds(finiteSample!)).toBe(LIVE_STEP_DURATION_SECONDS);
    expect(expectedLiveNoteDurationSeconds(hammond!)).toBe(LIVE_NOTE_DURATION_SECONDS);
    expect(expectedLiveNoteDurationSeconds(transientTone!)).toBe(LIVE_STEP_DURATION_SECONDS);

    expect(validateLiveQualityReport(receipt, SUBJECT)).toBe(receipt);
  });

  it('observes the live argument slots on the production renderer with a locked first-pass step', () => {
    const engine = {
      playSample: vi.fn(),
      playSampledInstrument: vi.fn(),
      playSynthNote: vi.fn(),
      playToneSynth: vi.fn(),
      playAdvancedSynth: vi.fn(),
      isSampledInstrumentReady: () => true,
      isToneSynthReady: () => true,
    } satisfies AudioEngineRendererPort;
    const registry = createInstrumentRendererRegistry(engine);
    for (const trial of validReceipt().instruments) {
      const expected = trial.observedEngineDispatches[0];
      const layout = LIVE_ENGINE_DISPATCH_LAYOUT_BY_METHOD[expected.method];
      const method = engine[expected.method];
      method.mockClear();
      registry.schedule({
        type: 'note', instrumentType: trial.type, sampleId: trial.sampleId, presetId: trial.presetId,
        trackId: trial.trackId, noteId: 'local-voice', pitchSemitones: trial.pitch,
        when: audioTime(expected.eventTimeSeconds), duration: seconds(expected.durationSeconds),
        midiVelocity: LIVE_MIDI_VELOCITY, noteGain: LIVE_NOTE_GAIN,
        playbackMode: getEnvelopeCapability(trial.sampleId).defaultPlaybackMode ?? 'gate',
        hasExplicitLock: true, globalStep: LIVE_ACTIVE_STEP, loopIteration: 0,
      });
      expect(method, trial.sampleId).toHaveBeenCalledOnce();
      const args = method.mock.calls[0];
      expect(args, trial.sampleId).toHaveLength(expected.argumentCount);
      expect(args[layout.trackIdSlot]).toBe(trial.trackId);
      expect(args[layout.instrumentOrPresetIdSlot]).toBe(trial.presetId);
      expect(args[layout.pitchSlot]).toBe(expected.musicalPitch);
      expect(args[layout.eventTimeSlot]).toBe(expected.eventTimeSeconds);
      expect(args[layout.durationSlot]).toBe(expected.durationSeconds);
      expect(args[layout.noteGainSlot]).toBe(expected.noteGain);
      expect(args[layout.midiVelocitySlot]).toBe(expected.midiVelocity);
      if (layout.variationKeySlot !== null) {
        expect(args[layout.variationKeySlot]).toBe(expected.variationKey ?? undefined);
      }
    }
  });

  it.each([
    ['old argument count', { argumentCount: 11 }, /mismatched argumentCount/],
    ['missing key', { variationKey: null }, /mismatched variationKey/],
    ['local voice ID', { variationKey: 'local-voice-loop-0' }, /mismatched variationKey/],
    ['wrong track', { variationKey: 'another-track:step:4-loop-0' }, /mismatched variationKey/],
  ] as const)('rejects a sampled dispatch with %s', (_, edits, error) => {
    const receipt = validReceipt();
    const snare = receipt.instruments.find(item => item.sampleId === 'sampled:acoustic-snare')!;
    Object.assign(snare.observedEngineDispatches[0], edits);
    expect(() => validateLiveQualityReport(receipt, SUBJECT)).toThrow(error);
  });

  it.each(['step:5-loop-0', 'step:4-loop-1'])('rejects a sampled selector from %s', position => {
    const receipt = validReceipt();
    const snare = receipt.instruments.find(item => item.sampleId === 'sampled:acoustic-snare')!;
    snare.observedEngineDispatches[0].variationKey = `${snare.trackId}:${position}`;
    expect(() => validateLiveQualityReport(receipt, SUBJECT)).toThrow(/mismatched variationKey/);
  });

  it.each([
    ['instrument or preset', (receipt: LiveQualityReport) => {
      receipt.instruments[0].observedEngineDispatches[0].instrumentOrPresetId = 'wrong-preset';
    }, /mismatched instrumentOrPresetId/],
    ['pitch unit', (receipt: LiveQualityReport) => {
      receipt.instruments[0].observedEngineDispatches[0].pitchUnit = 'midi-note';
    }, /mismatched pitchUnit/],
    ['musical pitch', (receipt: LiveQualityReport) => {
      receipt.instruments[0].observedEngineDispatches[0].musicalPitch += 1;
    }, /mismatched musicalPitch/],
    ['MIDI velocity', (receipt: LiveQualityReport) => {
      receipt.instruments[0].observedEngineDispatches[0].midiVelocity = 90;
    }, /mismatched midiVelocity/],
    ['note gain', (receipt: LiveQualityReport) => {
      receipt.instruments[0].observedEngineDispatches[0].noteGain = 0.5;
    }, /mismatched noteGain/],
    ['duration', (receipt: LiveQualityReport) => {
      receipt.instruments[0].observedEngineDispatches[0].durationSeconds = 0.3;
    }, /mismatched durationSeconds/],
    ['argument count', (receipt: LiveQualityReport) => {
      receipt.instruments[0].observedEngineDispatches[0].argumentCount += 1;
    }, /mismatched argumentCount/],
    ['sample variation key', (receipt: LiveQualityReport) => {
      receipt.instruments[0].observedEngineDispatches[0].variationKey = 'other-buffer';
    }, /mismatched variationKey/],
  ] as const)('rejects a dispatch with the wrong %s', (_label, mutate, message) => {
    const receipt = validReceipt();
    mutate(receipt);
    expect(() => validateLiveQualityReport(receipt, SUBJECT)).toThrow(message);
  });

  it('requires finite, session-ordered AudioContext event times', () => {
    const nonfinite = validReceipt();
    nonfinite.instruments[0].observedEngineDispatches[0].eventTimeSeconds = Number.NaN;
    expect(() => validateLiveQualityReport(nonfinite, SUBJECT)).toThrow(/finite nonnegative/);

    const reversed = validReceipt();
    reversed.instruments[1].observedEngineDispatches[0].eventTimeSeconds =
      reversed.instruments[0].observedEngineDispatches[0].eventTimeSeconds;
    bindTiming(reversed.instruments[1], 48_000, 48_000 - 7_200, 48_000 + 240);
    expect(() => validateLiveQualityReport(reversed, SUBJECT)).toThrow(/not strictly increasing/);

    const negativeDispatchFrame = validReceipt();
    negativeDispatchFrame.instruments[0].observedEngineDispatches[0].dispatchAudioFrame = -1;
    expect(() => validateLiveQualityReport(negativeDispatchFrame, SUBJECT))
      .toThrow(/dispatchAudioFrame must be a nonnegative integer/);

    const fractionalDispatchFrame = validReceipt();
    fractionalDispatchFrame.instruments[0].observedEngineDispatches[0].dispatchAudioFrame += 0.5;
    expect(() => validateLiveQualityReport(fractionalDispatchFrame, SUBJECT))
      .toThrow(/dispatchAudioFrame must be a nonnegative integer/);

    const negativeControlDispatchFrame = validReceipt();
    negativeControlDispatchFrame.instruments[0]
      .observedEngineDispatches[0].controlDispatchAudioFrame = -1;
    expect(() => validateLiveQualityReport(negativeControlDispatchFrame, SUBJECT))
      .toThrow(/controlDispatchAudioFrame must be a nonnegative integer/);

    const fractionalControlDispatchFrame = validReceipt();
    fractionalControlDispatchFrame.instruments[0]
      .observedEngineDispatches[0].controlDispatchAudioFrame += 0.5;
    expect(() => validateLiveQualityReport(fractionalControlDispatchFrame, SUBJECT))
      .toThrow(/controlDispatchAudioFrame must be a nonnegative integer/);
  });
});

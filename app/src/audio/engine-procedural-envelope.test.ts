// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';
import { startScheduling } from './playback-start';

import type { Sample } from '../types';
import { AudioEngine } from './engine';
import { FakeAudioContext } from './__fakes__/FakeWebAudio';
import { createSynthesizedSamples, selectTonalOctave } from './samples';
import { aTrackWithSteps } from './__fixtures__/builders';

describe('procedural sample envelope', () => {
  function fixture(playbackGain: number, state = 'running', offline = false) {
    const automationOrder: string[] = [];
    let intrinsicValue = 1;
    const gainParam = {
      get value() { return intrinsicValue; },
      set value(value: number) {
        intrinsicValue = value;
        automationOrder.push(`value:${value}`);
      },
      setValueAtTime: vi.fn((value: number) => automationOrder.push(`set:${value}`)),
      linearRampToValueAtTime: vi.fn((value: number) => automationOrder.push(`ramp:${value}`)),
      exponentialRampToValueAtTime: vi.fn(),
    };
    const envelopeGain = {
      gain: gainParam,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const source = {
      buffer: null as AudioBuffer | null,
      playbackRate: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      onended: null as (() => void) | null,
    };
    const context = {
      currentTime: 1,
      state,
      resume: vi.fn().mockResolvedValue(undefined),
      ...(offline ? { startRendering: vi.fn() } : {}),
      sampleRate: 44_100,
      createBufferSource: vi.fn(() => source),
      createGain: vi.fn(() => envelopeGain),
    };
    const trackInput = {} as GainNode;
    const engine = new AudioEngine();
    (engine as unknown as { audioContext: AudioContext }).audioContext = context as unknown as AudioContext;
    (engine as unknown as { masterGain: GainNode }).masterGain = {} as GainNode;
    (engine as unknown as { samples: Map<string, Sample> }).samples = new Map([
      ['snare', {
        id: 'snare',
        name: 'Snare',
        url: '',
        buffer: {} as AudioBuffer,
        playbackGain,
      }],
    ]);
    (engine as unknown as { trackBusManager: { getBusInput: () => GainNode } }).trackBusManager = {
      getBusInput: () => trackInput,
    };

    return { engine, context, automationOrder, source, gainParam, envelopeGain };
  }

  it('silences an already scheduled source when the next renderer fails', () => {
    const { engine, source, envelopeGain } = fixture(1);
    expect(() => startScheduling({ stop: vi.fn() }, () => {
      engine.playSample('snare', 'track-1', 2, 0.12);
      throw new Error('renderer failed');
    })).toThrow('renderer failed');
    expect(source.start).toHaveBeenCalledWith(2);
    expect(envelopeGain.disconnect).toHaveBeenCalledOnce();
    expect(source.stop).toHaveBeenCalledWith();
  });

  it.each([
    { state: 'running', offline: false, resumes: 0 },
    { state: 'suspended', offline: false, resumes: 1 },
    { state: 'suspended', offline: true, resumes: 0 },
  ])('schedules the muted ramp with state=$state offline=$offline', ({ state, offline, resumes }) => {
    const { engine, context, automationOrder, source } = fixture(1, state, offline);
    engine.playSample('snare', 'track-1', 2, 0.12);

    expect(context.resume).toHaveBeenCalledTimes(resumes);
    expect(automationOrder).toEqual(['value:0', 'set:0.0001', 'ramp:1']);
    expect(source.start).toHaveBeenCalledWith(2);
  });

  it('preserves pitch and gate automation without retaining an offline source for cleanup', () => {
    const { engine, source, gainParam } = fixture(1, 'suspended', true);
    engine.playSample('snare', 'track-1', 2, 0.25, -5, 1, 90, undefined, undefined, {
      model: 'ar', attackSeconds: .0625, releaseSeconds: .125,
    }, 'gate');
    expect(source.start).toHaveBeenCalledWith(2);
    expect(source.playbackRate.value).toBeCloseTo(2 ** (-5 / 12), 10);
    expect(gainParam.exponentialRampToValueAtTime).toHaveBeenCalledWith(.0001, 2.375);
    expect(source.stop).toHaveBeenCalledOnce();
    expect(source.onended).toBeNull();
    expect(source.disconnect).not.toHaveBeenCalled();
  });

  it('retains cleanup of live sources and envelopes after playback ends', () => {
    const { engine, source, envelopeGain } = fixture(1);
    engine.playSample('snare', 'track-1', 2, 0.25, -5);
    expect(source.disconnect).not.toHaveBeenCalled();
    expect(envelopeGain.disconnect).not.toHaveBeenCalled();
    expect(source.onended).toBeTypeOf('function');
    source.onended!();
    expect(source.disconnect).toHaveBeenCalledOnce();
    expect(envelopeGain.disconnect).toHaveBeenCalledOnce();
  });

  it.each([0.5, 1.25])('retains source gain %f at the end of a trigger hold', playbackGain => {
    const { engine, gainParam } = fixture(playbackGain);
    const noteGain = 0.4;
    engine.playSample('snare', 'track-1', 2, .25, 0, noteGain, 90, undefined, undefined, {
      model: 'ahd', attackSeconds: .0625, holdSeconds: .125, decaySeconds: .25,
    }, 'trigger');

    expect(gainParam.linearRampToValueAtTime).toHaveBeenCalledWith(noteGain * playbackGain, 2.0625);
    expect(gainParam.setValueAtTime).toHaveBeenLastCalledWith(noteGain * playbackGain, 2.1875);
    expect(gainParam.linearRampToValueAtTime).toHaveBeenLastCalledWith(.0001, 2.4375);
  });

  it.each([0.5, 1.25])('retains source gain %f when a gate releases', playbackGain => {
    const { engine, gainParam } = fixture(playbackGain);
    const noteGain = 0.4;
    engine.playSample('snare', 'track-1', 2, .25, 0, noteGain, 90, undefined, undefined, {
      model: 'ar', attackSeconds: .0625, releaseSeconds: .125,
    }, 'gate');

    expect(gainParam.linearRampToValueAtTime).toHaveBeenCalledWith(noteGain * playbackGain, 2.0625);
    expect(gainParam.setValueAtTime).toHaveBeenLastCalledWith(noteGain * playbackGain, 2.25);
    expect(gainParam.exponentialRampToValueAtTime).toHaveBeenCalledWith(.0001, 2.375);
  });

  it('generates just the requested tonal octave during preload and reuses it at playback', async () => {
    const audio = new FakeAudioContext(48_000);
    const context = audio.asAudioContext();
    const samples = await createSynthesizedSamples(context);
    const engine = new AudioEngine();
    Object.assign(engine, { initialized: true, audioContext: context, samples, masterGain: context.createGain() });
    vi.spyOn(engine, 'ensureAudioReady').mockResolvedValue(true);
    vi.spyOn(engine, 'preloadInstrumentsForTracks').mockResolvedValue(undefined);
    const chord = aTrackWithSteps({ sampleId: 'chord', activeSteps: [0], transpose: 7 });
    chord.parameterLocks[0] = { pitch: 5 };
    const inputs = [
      chord,
      aTrackWithSteps({ sampleId: 'chord', activeSteps: [0], transpose: 12 }),
      aTrackWithSteps({ sampleId: 'lead', activeSteps: [1], transpose: -12 }),
      aTrackWithSteps({ sampleId: 'pad', activeSteps: [0], transpose: -12, muted: true }),
      aTrackWithSteps({ sampleId: 'bass', activeSteps: [0], transpose: 0 }),
      aTrackWithSteps({ sampleId: 'kick', activeSteps: [0], transpose: 12 }),
    ];
    const allocate = vi.spyOn(context, 'createBuffer');
    expect(await engine.prepareForPlayback(inputs)).toBe(true);
    expect(allocate).toHaveBeenCalledOnce();
    expect(audio.createdSources).toHaveLength(0);
    const selected = selectTonalOctave(context, samples.get('chord')!.buffer!, 12);
    expect(selected.pitch).toBe(0);
    expect(selected.buffer).toBe(allocate.mock.results[0].value);
    Object.assign(engine, { trackBusManager: { getBusInput: () => context.createGain() } });
    engine.playSample('chord', chord.id, 1, .25, 12);
    expect(allocate).toHaveBeenCalledOnce();
    expect(audio.lastSource.buffer).toBe(selected.buffer);
  });

  it.each([44_100, 48_000])('reports grain latency only when the renderer uses the worklet at %i Hz', async rate => {
    const audioContext = new FakeAudioContext(rate).asAudioContext();
    const samples = await createSynthesizedSamples(audioContext);
    const engine = new AudioEngine();
    Object.assign(engine, { audioContext, samples, pitchShiftLoaded: true });

    for (const id of ['bass', 'subbass', 'lead', 'pluck', 'chord', 'pad']) {
      for (const shift of [-48, -7, 7, 48]) {
        expect(engine.getAudibleOutputLatencySeconds(id, shift), id).toBe(0);
      }
    }
    // A user recording can replace an analytic source under the same ID.
    engine.addSample({ ...samples.get('lead')!, buffer: audioContext.createBuffer(1, 128, rate) });
    for (const id of ['lead', 'kick']) {
      expect(engine.getAudibleOutputLatencySeconds(id, 6)).toBe(0);
      expect(engine.getAudibleOutputLatencySeconds(id, 7)).toBeCloseTo(1024 / rate, 10);
    }
  });
});

// @vitest-environment jsdom
/**
 * Characterization tests for engine.ts's legacy play methods.
 *
 * These methods (`playSynthNote`, `playSampledInstrument`) predate the
 * audio-engine-review branch and have inline business logic without
 * focused tests. The skill recommends writing characterization tests
 * BEFORE refactoring legacy code so future refactors have a safety net.
 *
 * What's recorded here is the OBSERVABLE BEHAVIOUR of the current
 * implementation, not what it ideally should do. If a refactor changes
 * any of these recorded outcomes, this test breaks and tells you
 * exactly what changed.
 *
 * The methods route through delegate objects (synthEngine,
 * sampledInstrumentRegistry, trackBusManager) which are mocked here
 * with a recorder that captures the exact argument tuples each method
 * sees. The assertions document:
 *   - Argument forwarding shape and order
 *   - Track-bus routing decision (with trackId vs without)
 *   - Error-path behaviour (unknown preset, missing instrument)
 *
 * See `docs/LESSONS-LEARNED.md` lesson 33 — these are not meant to
 * verify correctness; they are meant to detect change.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { startScheduling } from './playback-start';

const synthPlayNote = vi.fn<(...args: unknown[]) => void>();
const sampledRegistryGet = vi.fn<(id: string) => unknown>();

vi.mock('./synth', async () => {
  const actual = await vi.importActual<typeof import('./synth')>('./synth');
  return {
    ...actual,
    synthEngine: {
      playNote: (...args: unknown[]) => synthPlayNote(...args),
      stopNote: vi.fn(),
      stopAll: vi.fn(),
      getVoiceCount: () => 0,
      initialize: vi.fn(),
    },
  };
});

vi.mock('./sampled-instrument', async () => {
  const actual = await vi.importActual<typeof import('./sampled-instrument')>('./sampled-instrument');
  return {
    ...actual,
    sampledInstrumentRegistry: {
      get: (id: string) => sampledRegistryGet(id),
      isReady: () => true,
      onStateChange: () => () => {},
      acquireInstrumentSamples: vi.fn(),
      releaseInstrumentSamples: vi.fn(),
      load: vi.fn(async () => true),
      initialize: vi.fn(),
      dispose: vi.fn(),
    },
  };
});

import { AudioEngine } from './engine';
import { SYNTH_PRESETS, synthEngine } from './synth';

interface FakeBusInput { connect: ReturnType<typeof vi.fn<(...a: unknown[]) => void>>; }

function setupEngine(): { engine: AudioEngine; busInputs: Map<string, FakeBusInput>; getBusInput: ReturnType<typeof vi.fn<(id: string) => FakeBusInput>> } {
  const engine = new AudioEngine();
  (engine as unknown as { initialized: boolean }).initialized = true;
  const busInputs = new Map<string, FakeBusInput>();
  const getBusInput = vi.fn<(id: string) => FakeBusInput>((id: string) => {
    let input = busInputs.get(id);
    if (!input) {
      input = { connect: vi.fn<(...a: unknown[]) => void>() };
      busInputs.set(id, input);
    }
    return input;
  });
  (engine as unknown as { trackBusManager: unknown }).trackBusManager = { getBusInput };
  return { engine, busInputs, getBusInput };
}

describe('characterization: playSynthNote', () => {
  beforeEach(() => {
    synthPlayNote.mockClear();
  });

  it('cancels just the failed start’s native synth and sample voices', () => {
    const { engine } = setupEngine();
    const stopVoice = vi.fn();
    sampledRegistryGet.mockReturnValueOnce({ isReady: () => true, playVoice: vi.fn(), stopVoice });
    startScheduling({ stop: vi.fn() }, () => engine.playSynthNote('previous', 'lead', 0, 1));
    expect(() => startScheduling({ stop: vi.fn() }, () => {
      engine.playSynthNote('native', 'lead', 0, 2);
      engine.playSampledInstrument('piano', 'sample', 60, 2);
      throw new Error('renderer failed');
    })).toThrow('renderer failed');
    expect(synthEngine.stopNote).toHaveBeenCalledExactlyOnceWith('native');
    expect(stopVoice).toHaveBeenCalledExactlyOnceWith('sample', 2);
  });

  it('keeps published presets on the native renderer until the PCM gate passes', () => {
    const { engine } = setupEngine();
    const playAdvanced = vi.spyOn(engine, 'playAdvancedSynth').mockImplementation(() => undefined);
    engine.playSynthNote('note-1', 'lead', 12, 5.0, 0.25, 0.7, 'trackA');
    expect(playAdvanced).not.toHaveBeenCalled();
    expect(synthPlayNote).toHaveBeenCalledWith(
      'note-1', expect.any(Number), expect.objectContaining({ waveform: SYNTH_PRESETS.lead.waveform }),
      5, .25, .7, expect.objectContaining({ connect: expect.any(Function) }), 127,
    );
  });

  it('uses the canonical gain scheduler for an authored native-synth envelope', () => {
    const { engine } = setupEngine();
    const envelope = {
      model: 'adsr' as const,
      attackSeconds: 0,
      decaySeconds: 0.2,
      sustain: 0.5,
      releaseSeconds: 0,
    };
    engine.playSynthNote('authored', 'lead', 0, 1, 0.1, 1, 'trackA', undefined, undefined, envelope, true);
    expect(synthPlayNote).toHaveBeenLastCalledWith(
      'authored',
      expect.any(Number),
      expect.objectContaining({ attack: 0, decay: 0.2, sustain: 0.5, release: 0 }),
      1,
      0.1,
      1,
      expect.objectContaining({ connect: expect.any(Function) }),
      127,
      envelope,
    );
  });

  it('uses the native preview path when no trackId is given', () => {
    const { engine } = setupEngine();
    engine.playSynthNote('note-x', 'lead', 0, 0, undefined, 1);
    expect(synthPlayNote).toHaveBeenCalledWith(
      'note-x', expect.any(Number), expect.objectContaining({ waveform: SYNTH_PRESETS.lead.waveform }),
      0, undefined, 1, undefined, 127,
    );
  });

  it('falls back to the lead preset when an unknown name is passed (recorded behaviour, not validation)', () => {
    const { engine } = setupEngine();
    engine.playSynthNote('note-1', 'definitely-not-a-preset', 0, 0);
    expect(synthPlayNote.mock.calls[0]?.[2]).toMatchObject(SYNTH_PRESETS.lead);
  });

  it('forwards semitone pitch to the unified engine', () => {
    const { engine } = setupEngine();
    engine.playSynthNote('a', 'lead', 12, 0);
    expect(synthPlayNote.mock.calls[0]?.[1]).toBeCloseTo(523.25, 1);
  });
});

describe('characterization: playSampledInstrument', () => {
  beforeEach(() => {
    sampledRegistryGet.mockReset();
  });

  function makeFakeInstrument() {
    return {
      isReady: () => true,
      playNote: vi.fn<(...a: unknown[]) => void>(),
    };
  }

  it('forwards (noteId, midiNote, time, duration, volume, velocity, destination) to instrument.playNote', () => {
    const { engine } = setupEngine();
    const inst = makeFakeInstrument();
    sampledRegistryGet.mockReturnValue(inst);

    engine.playSampledInstrument('piano', 'note-1', 60, 2.5, 0.5, 0.8, 'trackA', 90);

    expect(inst.playNote).toHaveBeenCalledTimes(1);
    const args = inst.playNote.mock.calls[0];
    expect(args[0]).toBe('note-1');
    expect(args[1]).toBe(60);                                            // midiNote
    expect(args[2]).toBe(2.5);                                           // scheduled time (P1 fix: was hardcoded 0)
    expect(args[3]).toBe(0.5);                                           // duration
    expect(args[4]).toBe(0.8);                                           // volume
    expect(args[5]).toBe(90);                                            // velocity (P2 fix: was hardcoded 100)
    expect(args[6]).toMatchObject({ connect: expect.any(Function) });    // destination = bus input
  });

  it('retains the full-velocity fallback when the caller omits it', () => {
    const { engine } = setupEngine();
    const inst = makeFakeInstrument();
    sampledRegistryGet.mockReturnValue(inst);

    engine.playSampledInstrument('piano', 'note-1', 60, 0, 0.5, 0.8, 'trackA');

    expect(inst.playNote.mock.calls[0][5]).toBe(127);
  });

  it('passes destination=undefined when no trackId is given', () => {
    const { engine } = setupEngine();
    const inst = makeFakeInstrument();
    sampledRegistryGet.mockReturnValue(inst);

    engine.playSampledInstrument('piano', 'n', 60, 0);

    const args = inst.playNote.mock.calls[0];
    expect(args[6]).toBeUndefined();
  });

  it('skips silently (no playNote, no throw) when the instrument is not registered', () => {
    const { engine } = setupEngine();
    sampledRegistryGet.mockReturnValue(undefined);

    expect(() => engine.playSampledInstrument('unregistered', 'n', 60, 0)).not.toThrow();
    // playNote is on the result of registry.get; a missing entry means it's
    // never called. Recording: error path is silent, not thrown.
  });

  it('skips silently when the instrument exists but is not ready', () => {
    const { engine } = setupEngine();
    const inst = { isReady: () => false, playNote: vi.fn<(...a: unknown[]) => void>() };
    sampledRegistryGet.mockReturnValue(inst);

    engine.playSampledInstrument('piano', 'n', 60, 0);
    expect(inst.playNote).not.toHaveBeenCalled();
  });
});

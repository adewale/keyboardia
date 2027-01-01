// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from 'vitest';

const toneHarness = vi.hoisted(() => ({
  rawContext: null as BaseAudioContext | null,
  acceptSetContext: true,
}));

vi.mock('tone', async (importOriginal) => {
  const actual = await importOriginal<typeof import('tone')>();
  return {
    ...actual,
    connect: vi.fn(),
    start: vi.fn().mockResolvedValue(undefined),
    setContext: vi.fn((context: AudioContext) => {
      if (toneHarness.acceptSetContext) toneHarness.rawContext = context;
    }),
    getContext: vi.fn(() => ({
      state: toneHarness.rawContext?.state ?? 'suspended',
      rawContext: toneHarness.rawContext,
    })),
    getTransport: vi.fn(() => ({
      stop: vi.fn(),
      cancel: vi.fn(),
    })),
  };
});

import * as Tone from 'tone';
import { AudioEngine, waitForLiveAudioClock } from './engine';
import { AudioGraphOwner } from './audio-graph-owner';
import { ToneEffectsChain } from './toneEffects';
import { FakeAudioContext, makeSampleFetchStub } from './__fakes__/FakeWebAudio';
import { SampledInstrument } from './sampled-instrument';

type RecoveryEngine = {
  audioContext: AudioContext | null;
  audioGraph: {
    assertCurrent(generation: number): void;
    getOutputInput(generation: number): AudioNode;
    unlock(): void;
    dispose(): void;
  } | null;
  toneInitialized: boolean;
  initializeTone(): Promise<void>;
  resumeAllAudioContexts(trigger: string): Promise<boolean>;
  attachUnlockListeners(): void;
  dispose(): void;
};

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  toneHarness.rawContext = null;
  toneHarness.acceptSetContext = true;
});

describe('audio-context recovery', () => {
  it.each([true, false])('keeps a capture armed on the output terminal across the asynchronous Tone handoff (connected %s)', async connected => {
    const engine = new AudioEngine();
    const context = new FakeAudioContext().asAudioContext();
    const generation = engine.getRuntimeState().generation;
    const graph = new AudioGraphOwner(context, generation, { shouldUseMediaElement: () => false });
    const terminal = graph.getOutputInput(generation);
    const masterGain = context.createGain();
    const compressor = context.createGain();
    const outputTrim = context.createGain();
    masterGain.connect(compressor);
    compressor.connect(outputTrim);
    graph.connect(outputTrim, generation);
    Object.assign(engine, {
      audioContext: context, audioGraph: graph, masterGain, compressor, outputTrim,
      ensurePreviewSynths: vi.fn().mockResolvedValue(undefined),
    });
    const toneInput = context.createGain();
    const toneOutput = context.createGain();
    if (!connected) vi.mocked(Tone.connect).mockImplementationOnce(() => { throw Error('Route unavailable'); });
    let finish!: () => void;
    vi.mocked(Tone.start).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const initialize = vi.spyOn(ToneEffectsChain.prototype, 'initialize').mockImplementation(async destination => {
      toneOutput.connect(destination);
    });
    vi.spyOn(ToneEffectsChain.prototype, 'getInput').mockReturnValue(toneInput as unknown as Tone.Gain);
    vi.spyOn(ToneEffectsChain.prototype, 'getCaptureTaps').mockReturnValue({
      preCompressor: toneInput, postMakeup: context.createGain(),
    });
    try {
      const armed = engine.getMasterCaptureTaps()?.userOutput;
      const starting = engine.initializeTone();
      const startingTap = engine.getMasterCaptureTaps()?.userOutput;
      finish();
      await starting;
      expect(initialize).toHaveBeenCalledWith(terminal);
      expect(Tone.connect).toHaveBeenCalledWith(masterGain, toneInput);
      expect(armed).toBe(terminal);
      expect(startingTap).toBe(armed);
      expect(engine.getMasterCaptureTaps()?.userOutput).toBe(armed);
      expect(engine.getMasterCaptureTaps()?.preCompressor).toBe(connected ? toneInput : masterGain);
    } finally {
      vi.restoreAllMocks();
      engine.dispose();
    }
  });

  it('distinguishes a live audio clock from a parked running context', async () => {
    let currentTime = 2;
    const liveContext = {
      state: 'running',
      get currentTime() {
        currentTime += 0.01;
        return currentTime;
      },
    } as Pick<AudioContext, 'currentTime' | 'state'>;

    expect(await waitForLiveAudioClock(liveContext, 2, 1)).toBe(true);
    expect(await waitForLiveAudioClock({ state: 'running', currentTime: 2 }, 2, 1)).toBe(false);
  });

  it('fails closed instead of rebinding after initialized Tone nodes have a stale context', async () => {
    let state = 'interrupted';
    const context = {
      get state() { return state; },
      currentTime: 0,
      resume: vi.fn(async () => { state = 'running'; }),
    } as unknown as AudioContext;
    const staleToneContext = { state: 'suspended' } as BaseAudioContext;
    toneHarness.rawContext = staleToneContext;

    const engine = new AudioEngine() as unknown as RecoveryEngine;
    engine.audioContext = context;
    engine.toneInitialized = true;

    await expect(engine.resumeAllAudioContexts('test-mismatch')).resolves.toBe(false);
    expect(context.resume).not.toHaveBeenCalled();
    expect(Tone.setContext).not.toHaveBeenCalled();
    expect(Tone.start).not.toHaveBeenCalled();
    expect(toneHarness.rawContext).toBe(staleToneContext);
  });

  it('fails initial Tone setup when the context switch retry is refused', async () => {
    const context = {
      state: 'running',
      currentTime: 0,
      sampleRate: 44_100,
    } as unknown as AudioContext;
    const staleToneContext = {
      state: 'running',
      sampleRate: 48_000,
    } as BaseAudioContext;
    toneHarness.rawContext = staleToneContext;
    toneHarness.acceptSetContext = false;

    const engine = new AudioEngine() as unknown as RecoveryEngine;
    engine.audioContext = context;
    engine.audioGraph = {
      assertCurrent: vi.fn(),
      getOutputInput: vi.fn(() => ({} as AudioNode)),
      unlock: vi.fn(),
      dispose: vi.fn(),
    };

    await expect(engine.initializeTone()).rejects.toThrow(/context switch failed/);
    expect(Tone.setContext).toHaveBeenCalledTimes(2);
    expect(Tone.start).toHaveBeenCalledTimes(2);
    expect(engine.toneInitialized).toBe(false);
    expect(toneHarness.rawContext).toBe(staleToneContext);
  });

  it('recovers interrupted native and Tone audio when they share one context', async () => {
    let state = 'interrupted';
    let currentTime = 0;
    const context = {
      get state() { return state; },
      get currentTime() {
        if (state === 'running') currentTime += 0.01;
        return currentTime;
      },
      resume: vi.fn(async () => { state = 'running'; }),
    } as unknown as AudioContext;
    toneHarness.rawContext = context;

    const engine = new AudioEngine() as unknown as RecoveryEngine;
    engine.audioContext = context;
    engine.toneInitialized = true;

    await expect(engine.resumeAllAudioContexts('test-interruption')).resolves.toBe(true);
    expect(context.resume).toHaveBeenCalledTimes(1);
    expect(Tone.setContext).not.toHaveBeenCalled();
    expect(Tone.start).toHaveBeenCalledTimes(1);
  });

  it('retries a context that reports running while currentTime is parked', async () => {
    vi.useFakeTimers();
    let live = false;
    let currentTime = 4;
    const context = {
      state: 'running',
      get currentTime() {
        if (live) currentTime += 0.01;
        return currentTime;
      },
      resume: vi.fn(async () => { live = true; }),
    } as unknown as AudioContext;

    const engine = new AudioEngine() as unknown as RecoveryEngine;
    engine.audioContext = context;

    const recovery = engine.resumeAllAudioContexts('test-parked-clock');
    await vi.runAllTimersAsync();

    await expect(recovery).resolves.toBe(true);
    expect(context.resume).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])('cycles a stalled running WebKit clock once (recovers %s)', async recovers => {
    vi.useFakeTimers();
    let state = 'suspended';
    let live = false;
    let time = 4;
    const context = {
      get state() { return state; },
      get currentTime() { return live ? time += .01 : time; },
      suspend: vi.fn(async () => { state = 'suspended'; }),
      resume: vi.fn(async () => {
        // A second resume on a running context cannot restart its clock.
        if (state === 'running') return;
        state = 'running';
        live = recovers && context.suspend.mock.calls.length > 0;
      }),
    };
    const engine = new AudioEngine() as unknown as RecoveryEngine;
    engine.audioContext = context as unknown as AudioContext;
    toneHarness.rawContext = engine.audioContext;
    engine.toneInitialized = true;
    const restoring = engine.resumeAllAudioContexts('pageshow');
    const concurrent = engine.resumeAllAudioContexts('statechange');
    await vi.runAllTimersAsync();
    await expect(restoring).resolves.toBe(recovers);
    await expect(concurrent).resolves.toBe(recovers);
    expect(context.suspend).toHaveBeenCalledOnce();
    expect(context.resume).toHaveBeenCalledTimes(2);
    expect(Tone.start).toHaveBeenCalledTimes(2);
  });

  it('does not interrupt a slow but advancing clock', async () => {
    vi.useFakeTimers();
    const context = { state: 'running', currentTime: 5, suspend: vi.fn(), resume: vi.fn() };
    const engine = new AudioEngine() as unknown as RecoveryEngine;
    engine.audioContext = context as unknown as AudioContext;
    const recovering = engine.resumeAllAudioContexts('pageshow');
    await vi.advanceTimersByTimeAsync(140);
    context.currentTime += .001;
    await vi.runAllTimersAsync();
    await expect(recovering).resolves.toBe(true);
    expect(context.suspend).not.toHaveBeenCalled();
    expect(context.resume).not.toHaveBeenCalled();
  });

  it.each(['freeze', 'dispose', 'closed'])('does not resume after %s during a stalled-clock reset', async action => {
    vi.useFakeTimers();
    let finish!: () => void;
    const context = {
      state: 'running', currentTime: 2,
      suspend: vi.fn(() => new Promise<void>(resolve => { finish = resolve; })),
      resume: vi.fn(),
    };
    const engine = new AudioEngine() as unknown as RecoveryEngine;
    engine.audioContext = context as unknown as AudioContext;
    engine.attachUnlockListeners();
    try {
      const recovering = engine.resumeAllAudioContexts('pageshow');
      await vi.runAllTimersAsync();
      expect(context.suspend).toHaveBeenCalledOnce();
      if (action === 'freeze') document.dispatchEvent(new Event('freeze'));
      if (action === 'dispose') engine.dispose();
      context.state = action === 'closed' ? 'closed' : 'suspended';
      finish();
      await expect(recovering).resolves.toBe(false);
      expect(context.suspend).toHaveBeenCalledOnce();
      expect(context.resume).not.toHaveBeenCalled();
    } finally {
      if (action !== 'dispose') engine.dispose();
    }
  });

  it('lets a newer page restoration own a pending stalled-clock suspension', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const context = {
      state: 'running', currentTime: 5,
      suspend: vi.fn(() => new Promise<void>(resolve => { finish = resolve; })),
      resume: vi.fn(async () => { context.state = 'running'; }),
    };
    const engine = new AudioEngine() as unknown as RecoveryEngine;
    engine.audioContext = context as unknown as AudioContext;
    engine.attachUnlockListeners();
    try {
      const stale = engine.resumeAllAudioContexts('pageshow');
      await vi.advanceTimersByTimeAsync(160);
      document.dispatchEvent(new Event('freeze'));
      document.dispatchEvent(new Event('resume'));
      expect(context.suspend).toHaveBeenCalledOnce();
      expect(context.resume).not.toHaveBeenCalled();
      context.state = 'suspended';
      finish();
      await expect(stale).resolves.toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      context.currentTime += .01;
      await vi.runAllTimersAsync();
      expect(context.resume).toHaveBeenCalledOnce();
      expect(context.suspend).toHaveBeenCalledOnce();
    } finally {
      engine.dispose();
    }
  });

  it.each(['freeze', 'pagehide'])('parks the native timeline on %s until the matching restoration', async event => {
    let state = 'running';
    let time = 4;
    const context = {
      get state() { return state; },
      get currentTime() { return state === 'running' ? time += .01 : time; },
      suspend: vi.fn(async () => { state = 'suspended'; }),
      resume: vi.fn(async () => { state = 'running'; }),
    } as unknown as AudioContext;
    const engine = new AudioEngine() as unknown as RecoveryEngine;
    engine.audioContext = context;
    const freeze = () => event === 'freeze'
      ? document.dispatchEvent(new Event('freeze'))
      : window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    const restore = () => event === 'freeze'
      ? document.dispatchEvent(new Event('resume'))
      : window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    engine.attachUnlockListeners();
    try {
      freeze();
      freeze();
      expect(context.suspend).toHaveBeenCalledOnce();
      await expect(engine.resumeAllAudioContexts('statechange')).resolves.toBe(false);
      expect(context.resume).not.toHaveBeenCalled();
      restore();
      await Promise.resolve();
      await Promise.resolve();
      expect(context.resume).toHaveBeenCalledOnce();
      expect(context.state).toBe('running');
    } finally {
      engine.dispose();
    }
    freeze();
    expect(context.suspend).toHaveBeenCalledOnce();
  });

  it('keeps queued notes on the parked clock through overlapping freezes and a pending suspension', async () => {
    let finish!: () => void;
    const context = Object.assign(new FakeAudioContext(), {
      suspend: () => new Promise<void>(resolve => { finish = resolve; }),
    });
    const instrument = new SampledInstrument('frozen', '/instruments');
    vi.stubGlobal('fetch', makeSampleFetchStub({
      id: 'frozen', name: 'Fixture', type: 'sampled', releaseTime: .1,
      samples: [{ note: 60, file: 'fixture.mp3' }],
    }));
    const engine = new AudioEngine();
    const gain = context.createGain();
    Object.assign(engine, {
      audioContext: context,
      masterGain: gain,
      samples: new Map([['kick', { buffer: context.createBuffer(1, 44100, 44100) }]]),
      trackBusManager: { getBusInput: () => gain, dispose: vi.fn() },
    });
    instrument.initialize(context.asAudioContext(), gain as unknown as AudioNode);
    try {
      expect(await instrument.ensureLoaded()).toBe(true);
      (engine as unknown as RecoveryEngine).attachUnlockListeners();
      document.dispatchEvent(new Event('freeze'));
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      context.state = 'suspended';
      document.dispatchEvent(new Event('resume'));
      engine.playSample('kick', 'track', 1);
      expect(context.lastSource.startCalls[0].when).toBe(1);
      expect(context.resumeCalls).toBe(0);
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      instrument.playVoice({ id: 'queued', midiNote: 60, mode: 'trigger', time: 2 });
      expect(context.lastSource.startCalls[0].when).toBe(2);
      expect(context.resumeCalls).toBe(0);
      finish();
      await Promise.resolve();
      await Promise.resolve();
      expect(context.resumeCalls).toBe(1);
    } finally {
      instrument.dispose();
      engine.dispose();
      vi.unstubAllGlobals();
    }
  });

  it('defers Tone startup when a page freezes before a context switch retry', async () => {
    const context = new FakeAudioContext();
    const engine = new AudioEngine() as unknown as RecoveryEngine;
    engine.audioContext = context.asAudioContext();
    engine.audioGraph = {
      assertCurrent: vi.fn(), getOutputInput: vi.fn(), unlock: vi.fn(), dispose: vi.fn(),
    };
    toneHarness.rawContext = { state: 'running' } as BaseAudioContext;
    toneHarness.acceptSetContext = false;
    engine.attachUnlockListeners();
    try {
      const starting = engine.initializeTone();
      context.state = 'suspended';
      document.dispatchEvent(new Event('freeze'));
      await expect(starting).rejects.toThrow(/context switch failed/);
      expect(Tone.start).toHaveBeenCalledOnce();
      await expect(engine.initializeTone()).rejects.toThrow(/context switch failed/);
      expect(Tone.start).toHaveBeenCalledOnce();
    } finally {
      engine.dispose();
    }
  });

  it('restores the clock even if a pre-freeze Tone recovery has not returned', async () => {
    let finish!: () => void;
    const context = new FakeAudioContext();
    const engine = new AudioEngine() as unknown as RecoveryEngine;
    engine.audioContext = context.asAudioContext();
    engine.audioContext.suspend = async () => { context.state = 'suspended'; };
    toneHarness.rawContext = engine.audioContext;
    engine.toneInitialized = true;
    vi.mocked(Tone.start).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    engine.attachUnlockListeners();
    try {
      const stale = engine.resumeAllAudioContexts('before-freeze');
      document.dispatchEvent(new Event('freeze'));
      document.dispatchEvent(new Event('resume'));
      await Promise.resolve();
      await Promise.resolve();
      expect(context.resumeCalls).toBe(1);
      finish();
      await expect(stale).resolves.toBe(false);
    } finally {
      engine.dispose();
    }
  });

  it('ignores an outstanding page restoration after disposal, even when the context is reused', async () => {
    let finish!: () => void;
    const context = {
      state: 'running',
      suspend: () => new Promise<void>(resolve => { finish = resolve; }),
      resume: vi.fn(),
    };
    const engine = new AudioEngine() as unknown as RecoveryEngine;
    engine.audioContext = context as unknown as AudioContext;
    engine.attachUnlockListeners();
    document.dispatchEvent(new Event('freeze'));
    window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
    document.dispatchEvent(new Event('resume'));
    await expect(engine.resumeAllAudioContexts('statechange')).resolves.toBe(false);
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    engine.dispose();
    context.state = 'suspended';
    finish();
    await Promise.resolve();
    await Promise.resolve();
    expect(context.resume).not.toHaveBeenCalled();
  });

  it('attempts recovery when an interrupted visible page changes state', async () => {
    const stateListeners: Array<() => void> = [];
    const context = {
      state: 'interrupted',
      addEventListener: vi.fn((event: string, listener: () => void) => {
        if (event === 'statechange') stateListeners.push(listener);
      }),
      removeEventListener: vi.fn(),
    } as unknown as AudioContext;
    const engine = new AudioEngine() as unknown as RecoveryEngine;
    engine.audioContext = context;
    const recover = vi.spyOn(engine, 'resumeAllAudioContexts').mockResolvedValue(true);
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });

    engine.attachUnlockListeners();
    expect(stateListeners).toHaveLength(1);
    stateListeners[0]();
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();

    expect(recover).toHaveBeenCalledWith('statechange');
    expect(recover).toHaveBeenCalledWith('visibilitychange');
    engine.dispose();
    expect(context.removeEventListener).toHaveBeenCalledWith('statechange', expect.any(Function));
  });
});

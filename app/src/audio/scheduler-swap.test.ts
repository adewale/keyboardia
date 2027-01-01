// @vitest-environment jsdom
/**
 * Regression test for bug_005: live scheduler swap drops registered
 * callbacks (notably the metronome's onBeat).
 *
 * `upgradeToWorkletScheduler` reassigns the exported `scheduler`
 * binding. ES module live bindings keep `scheduler.method(...)` calls
 * pointing at the new instance — but callbacks already registered on
 * the OLD instance via `setOnBeat` / `setOnStepChange` are not
 * automatically migrated. With `setOnBeat` registered once in a
 * `useEffect([beatPulseDuration])`, the metronome silently dies when
 * the worklet flag flips.
 *
 * Fix: the upgrade function captures the old scheduler's callbacks
 * and re-applies them on the new one.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock audio engine + worklet support so upgradeToWorkletScheduler can
// actually run in jsdom.
let now = 0;
vi.mock('./engine', () => ({
  audioEngine: {
    isInitialized: () => true,
    getCurrentTime: () => now,
    getAudioContext: vi.fn(),
  },
}));

vi.mock('./worklet-support', async () => ({
  supportsAudioWorklet: () => true,
  loadWorkletModule: vi.fn(async () => true),
}));

vi.mock('../config/features', () => ({
  features: { workletScheduler: true },
}));

import { Scheduler, scheduler as exportedScheduler, releaseWorkletScheduler, upgradeToWorkletScheduler } from './scheduler';
import { audioEngine } from './engine';
import { loadWorkletModule } from './worklet-support';
import { audioMetrics } from './metrics/audio-metrics';
import type { GridState } from '../types';
import type { IScheduler } from './scheduler-types';

describe('Scheduler swap callback handoff (bug_005)', () => {
  afterEach(() => {
    releaseWorkletScheduler();
    vi.unstubAllGlobals();
  });

  it('Scheduler exposes registered onBeat / onStepChange via getters', () => {
    const s = new Scheduler();
    const onBeat = vi.fn<(b: number) => void>();
    const onStep = vi.fn<(s: number) => void>();
    s.setOnBeat(onBeat);
    s.setOnStepChange(onStep);

    const sAny = s as unknown as { getOnBeat?: () => unknown; getOnStepChange?: () => unknown };
    expect(sAny.getOnBeat?.()).toBe(onBeat);
    expect(sAny.getOnStepChange?.()).toBe(onStep);
  });

  it('upgradeToWorkletScheduler re-registers the old scheduler\'s callbacks on the new instance', async () => {
    // Prepare: register callbacks on the current main-thread scheduler.
    const onBeat = vi.fn<(b: number) => void>();
    const onStep = vi.fn<(s: number) => void>();
    exportedScheduler.setOnBeat(onBeat);
    exportedScheduler.setOnStepChange(onStep);

    // jsdom has no AudioWorkletNode — stub it just for this test so the
    // SchedulerWorkletHost.initialize() path can run.
    class StubAudioWorkletNode {
      port = { close: vi.fn(), onmessage: null as ((e: MessageEvent) => void) | null, postMessage: vi.fn() };
      connect = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('AudioWorkletNode', StubAudioWorkletNode);

    const fakeCtx = {
      audioWorklet: { addModule: vi.fn(async () => {}) },
      currentTime: 0,
      state: 'running',
      sampleRate: 48000,
      destination: { connect: vi.fn() },
    } as unknown as AudioContext;

    const ok = await upgradeToWorkletScheduler(fakeCtx);
    expect(ok).toBe(true);

    // Re-import to get the new live binding value.
    const { scheduler: postSwapScheduler } = await import('./scheduler');
    const newAny = postSwapScheduler as unknown as IScheduler & {
      getOnBeat?: () => unknown;
      getOnStepChange?: () => unknown;
    };
    expect(newAny.getOnBeat?.()).toBe(onBeat);
    expect(newAny.getOnStepChange?.()).toBe(onStep);
  });
});
describe('Worklet lifecycle', () => {
  const ctx = () => ({
    state: 'running', currentTime: 0, sampleRate: 44100, destination: {},
  } as unknown as AudioContext);
  class Node {
    port = { onmessage: null, postMessage: vi.fn(), close: vi.fn() };
    connect = vi.fn();
    disconnect = vi.fn();
    onprocessorerror: (() => void) | null = null;
    constructor() { nodes.push(this); }
  }
  const nodes: Node[] = [];
  const grid = () => ({ tempo: 120, swing: 0, tracks: [], loopRegion: null }) as unknown as GridState;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('AudioWorkletNode', Node);
    nodes.length = 0;
    now = 0;
  });
  afterEach(() => {
    if (exportedScheduler.isPlaying()) exportedScheduler.stop();
    releaseWorkletScheduler();
    exportedScheduler.setMultiplayerMode(false);
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('shares concurrent loads and preserves callbacks and the room clock', async () => {
    const c = ctx();
    exportedScheduler.setMultiplayerMode(true, () => 1250);
    const beat = vi.fn();
    exportedScheduler.setOnBeat(beat);
    const loads = [upgradeToWorkletScheduler(c), upgradeToWorkletScheduler(c)];
    expect(await Promise.all(loads)).toEqual([true,true]);
    expect(await upgradeToWorkletScheduler(c)).toBe(true);
    expect(nodes).toHaveLength(1);
    exportedScheduler.start(grid, 1000);
    expect(nodes[0].port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'start', multiplayer: true, initialStep: 2,
    }));
    exportedScheduler.stop();
    releaseWorkletScheduler();
    expect(nodes[0].disconnect).toHaveBeenCalledOnce();
    expect(nodes[0].port.onmessage).toBeNull();
    expect(exportedScheduler).toBeInstanceOf(Scheduler);
    expect(exportedScheduler.getOnBeat()).toBe(beat);
    expect(exportedScheduler.getMultiplayerMode().getServerTime?.()).toBe(1250);
    expect(audioMetrics.getSnapshot().implementation).toBe('main-thread');
  });

  it('does not stop an already running timer on a late upgrade', async () => {
    exportedScheduler.start(grid);
    const running = exportedScheduler;
    expect(await upgradeToWorkletScheduler(ctx())).toBe(false);
    expect(exportedScheduler).toBe(running);
    expect(running.isPlaying()).toBe(true);
  });

  it.each([0, 1000])('abandons an upgrade that lost its context after %i ms', async elapsed => {
    let confirm!: () => void;
    let finish!: (loaded: boolean) => void;
    const entered = new Promise<void>(r => { confirm = r; });
    vi.mocked(loadWorkletModule).mockImplementationOnce(() => new Promise<boolean>(r => {
      finish = r;
      confirm();
    }));
    const stale = upgradeToWorkletScheduler(ctx());
    await entered;
    await vi.advanceTimersByTimeAsync(elapsed);
    releaseWorkletScheduler();
    const replacement = ctx();
    expect(await upgradeToWorkletScheduler(replacement)).toBe(true);
    const active = exportedScheduler;
    finish(true);
    expect(await stale).toBe(false);
    // After the deadline the caller is already done. Flush the independent
    // initialize() completion and its cleanup before inspecting either node.
    await vi.advanceTimersByTimeAsync(0);
    expect(exportedScheduler).toBe(active);
    expect(nodes[1].disconnect).toHaveBeenCalledOnce();
    expect(nodes[0].disconnect).not.toHaveBeenCalled();
  });

  it('accepts a late module before Play without making the first caller wait longer', async () => {
    const context = ctx();
    let started!: () => void;
    const loading = new Promise<void>(resolve => { started = resolve; });
    let finish!: (ok: boolean) => void;
    vi.mocked(loadWorkletModule).mockImplementationOnce(() => new Promise<boolean>(resolve => {
      finish = resolve;
      started();
    }));
    const result = vi.fn();
    void upgradeToWorkletScheduler(context).then(result);
    await loading;
    await vi.advanceTimersByTimeAsync(1000);
    expect(result).toHaveBeenCalledWith(false);
    expect(exportedScheduler).toBeInstanceOf(Scheduler);
    const beat = vi.fn();
    exportedScheduler.setOnBeat(beat);
    exportedScheduler.setMultiplayerMode(true, () => 1250);
    finish(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(audioMetrics.getSnapshot().implementation).toBe('worklet');
    expect(await upgradeToWorkletScheduler(context)).toBe(true);
    expect(exportedScheduler.getOnBeat()).toBe(beat);
    exportedScheduler.start(grid, 1000);
    expect(nodes).toHaveLength(1);
    expect(nodes[0].port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'start', multiplayer: true, initialStep: 2,
    }));
    expect(result).toHaveBeenCalledTimes(1);
  });

  it('bounds a stalled module load and disposes a late candidate during playback', async () => {
    let started!: () => void;
    const loading = new Promise<void>(resolve => { started = resolve; });
    let finish!: (ok: boolean) => void;
    vi.mocked(loadWorkletModule).mockImplementationOnce(() => new Promise<boolean>(resolve => {
      finish = resolve;
      started();
    }));
    const result = vi.fn();
    void upgradeToWorkletScheduler(ctx()).then(result);
    await loading;
    await vi.advanceTimersByTimeAsync(1000);
    expect(result).toHaveBeenCalledWith(false);
    exportedScheduler.start(grid);
    finish(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(nodes[0].disconnect).toHaveBeenCalledOnce();
    expect(exportedScheduler).toBeInstanceOf(Scheduler);
    expect(exportedScheduler.isPlaying()).toBe(true);
  });

  it('does not release the audio session during a processor handoff', async () => {
    const changes: string[] = [];
    let type = 'auto';
    const audioSession = {
      get type() { return type; },
      set type(value: string) { type = value; changes.push(type); },
    };
    vi.stubGlobal('navigator', { audioSession });
    expect(await upgradeToWorkletScheduler(ctx())).toBe(true);
    exportedScheduler.start(grid);
    nodes[0].onprocessorerror!();
    expect(changes).toEqual(['playback']);
    exportedScheduler.stop();
    expect(changes).toEqual(['playback', 'auto']);
  });

  it('keeps queued playhead updates and emits each metronome beat once across failure', async () => {
    const context = { ...ctx(), get currentTime() { return now; } } as AudioContext;
    const step = vi.fn();
    const beat = vi.fn();
    exportedScheduler.setOnStepChange(step);
    exportedScheduler.setOnBeat(beat);
    expect(await upgradeToWorkletScheduler(context)).toBe(true);
    exportedScheduler.start(grid);
    now = .05;
    vi.advanceTimersByTime(50);
    expect(step.mock.calls).toEqual([[0]]);
    nodes[0].onprocessorerror!();
    for (const at of [.125, .25, .375, .5]) {
      now = at;
      vi.advanceTimersByTime(50);
    }
    expect(step.mock.calls).toEqual([[0], [1], [2], [3], [4]]);
    expect(beat.mock.calls).toEqual([[0], [1]]);
  });

  it('replaces the hidden wakeup on visibility changes and rejects completions after stop or restart', () => {
    const wakes: { onended: (() => void) | null; disconnect: ReturnType<typeof vi.fn> }[] = [];
    const context = {
      ...ctx(),
      createConstantSource: () => {
        const node = {
          onended: null, offset: { value: 1 }, connect: vi.fn(),
          start: vi.fn(), stop: vi.fn(), disconnect: vi.fn(),
        };
        wakes.push(node);
        return node;
      },
    } as unknown as AudioContext;
    vi.mocked(audioEngine.getAudioContext).mockReturnValue(context);
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    const change = (value: DocumentVisibilityState) => {
      visibility.mockReturnValue(value);
      document.dispatchEvent(new Event('visibilitychange'));
    };
    try {
      change('visible');
      exportedScheduler.start(grid);
      expect(wakes).toHaveLength(0);
      change('hidden');
      expect(wakes).toHaveLength(1);
      const first = wakes[0].onended!;
      now = .05;
      first();
      expect(wakes).toHaveLength(2);
      const second = wakes[1].onended!;
      change('visible');
      expect(wakes[1].disconnect).toHaveBeenCalledOnce();
      second();
      expect(wakes).toHaveLength(2);
      change('hidden');
      const third = wakes[2].onended!;
      exportedScheduler.stop();
      expect(wakes[2].onended).toBeNull();
      expect(wakes[2].disconnect).toHaveBeenCalledOnce();
      exportedScheduler.start(grid);
      third();
      expect(wakes).toHaveLength(4);
      exportedScheduler.stop();
      change('hidden');
      expect(wakes).toHaveLength(4);
    } finally {
      visibility.mockRestore();
      vi.mocked(audioEngine.getAudioContext).mockReset();
    }
  });

  it('keeps scheduling if a hidden browser refuses the audio wakeup', () => {
    const createConstantSource = vi.fn(() => { throw new Error('Unavailable'); });
    const context = { ...ctx(), createConstantSource } as unknown as AudioContext;
    vi.mocked(audioEngine.getAudioContext).mockReturnValue(context);
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    try {
      exportedScheduler.start(grid);
      expect(createConstantSource).toHaveBeenCalledOnce();
      now = .05;
      vi.advanceTimersByTime(25);
      expect(createConstantSource).toHaveBeenCalledTimes(2);
    } finally {
      exportedScheduler.stop();
      visibility.mockRestore();
      vi.mocked(audioEngine.getAudioContext).mockReset();
    }
  });

  it('keeps the timer usable when a browser rejects the worklet', async () => {
    vi.mocked(loadWorkletModule).mockResolvedValueOnce(false);
    expect(await upgradeToWorkletScheduler(ctx())).toBe(false);
    expect(exportedScheduler).toBeInstanceOf(Scheduler);
    exportedScheduler.start(grid);
    expect(exportedScheduler.isPlaying()).toBe(true);
  });

  it('resumes the timer on processor failure and ignores a stale failure after replacement', async () => {
    expect(await upgradeToWorkletScheduler(ctx())).toBe(true);
    exportedScheduler.start(grid);
    const fail = nodes[0].onprocessorerror;
    expect(fail).toBeTypeOf('function');
    fail!();
    expect(exportedScheduler).toBeInstanceOf(Scheduler);
    expect(exportedScheduler.isPlaying()).toBe(true);
    expect(exportedScheduler.getCurrentStep()).toBe(2);
    exportedScheduler.stop();
    expect(await upgradeToWorkletScheduler(ctx())).toBe(true);
    const replacement = exportedScheduler;
    fail!();
    expect(exportedScheduler).toBe(replacement);
    expect(nodes[1].disconnect).not.toHaveBeenCalled();
  });
});

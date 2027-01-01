// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioEngine } from './engine';
import { scheduler } from './scheduler';
import { aTrackWithSteps } from './__fixtures__/builders';
import * as resolver from './resolved-note-event-v2';

function baseReadyEngine(): AudioEngine {
  const engine = new AudioEngine();
  (engine as unknown as { initialized: boolean }).initialized = true;
  vi.spyOn(engine, 'ensureAudioReady').mockResolvedValue(true);
  vi.spyOn(engine, 'preloadInstrumentsForTracks').mockResolvedValue(undefined);
  return engine;
}

describe('AudioEngine.prepareForPlayback', () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => { vi.useRealTimers(); });

  it('overlaps bus warmup with preload and waits only for the unrendered portion', async () => {
    vi.useFakeTimers();
    const engine = baseReadyEngine();
    const audioContext = { state: 'running', currentTime: 4 };
    const primeForPlayback = vi.fn(() => 4.06);
    Object.assign(engine, { audioContext, trackBusManager: { primeForPlayback } });
    const tracks = [{ id: 'hat', sampleId: 'hihat' }];
    const first = engine.prepareForPlayback(tracks);
    await vi.advanceTimersByTimeAsync(20);
    expect(primeForPlayback).toHaveBeenCalledExactlyOnceWith(tracks);
    expect(primeForPlayback).toHaveBeenCalledBefore(vi.mocked(engine.preloadInstrumentsForTracks));
    expect(engine.getRuntimeState().status).toBe('preparing');
    audioContext.currentTime = 4.07;
    await vi.advanceTimersByTimeAsync(20);
    await expect(first).resolves.toBe(true);

    // Replaying needs no additional timer, even with the clock now stationary.
    await expect(engine.prepareForPlayback(tracks)).resolves.toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('resolves the active downbeat during preload without starting a voice', async () => {
    const engine = baseReadyEngine();
    const onset = vi.spyOn(resolver, 'resolveNoteEventV2');
    const play = vi.spyOn(engine, 'playSample');
    let release!: () => void;
    vi.mocked(engine.preloadInstrumentsForTracks).mockImplementationOnce(
      () => new Promise(resolve => { release = resolve; }),
    );
    const opening = aTrackWithSteps({ sampleId: 'kick', activeSteps: [0] });
    const ready = engine.prepareForPlayback([opening]);
    await Promise.resolve();
    expect(onset).toHaveBeenCalledWith(expect.objectContaining({ track: opening, globalStep: 0 }));
    expect(engine.preloadInstrumentsForTracks).toHaveBeenCalledBefore(onset);
    expect(engine.getRuntimeState().status).toBe('preparing');
    release();
    await expect(ready).resolves.toBe(true);
    expect(play).not.toHaveBeenCalled();
  });

  it('does not calculate another downbeat while preloading an edit during playback', async () => {
    const engine = baseReadyEngine();
    vi.spyOn(scheduler, 'isPlaying').mockReturnValue(true);
    const onset = vi.spyOn(resolver, 'resolveNoteEventV2');
    const track = aTrackWithSteps({ sampleId: 'chord', activeSteps: [0], transpose: 12 });
    expect(await engine.prepareForPlayback([track])).toBe(true);
    expect(engine.preloadInstrumentsForTracks).toHaveBeenCalledOnce();
    expect(onset).not.toHaveBeenCalled();
  });

  it.each(['running', 'suspended'])('fails closed when warmup stalls on a %s clock', async state => {
    vi.useFakeTimers();
    const engine = baseReadyEngine();
    Object.assign(engine, {
      audioContext: { state, currentTime: 1 },
      trackBusManager: { primeForPlayback: () => 1.06 },
    });
    const result = engine.prepareForPlayback([{ id: 'hat', sampleId: 'hihat' }]);
    await vi.advanceTimersByTimeAsync(200);
    await expect(result).resolves.toBe(false);
    expect(engine.getRuntimeState()).toMatchObject({ status: 'failed', stage: 'preparing' });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('publishes ready only after the complete track snapshot is prepared', async () => {
    const engine = baseReadyEngine();

    await expect(engine.prepareForPlayback([{ id: 'kick', sampleId: 'kick' }])).resolves.toBe(true);
    expect(engine.getRuntimeState()).toEqual({
      status: 'ready',
      generation: 1,
      instruments: ['kick'],
    });
  });

  it('publishes failed rather than allowing playback when the clock is not live', async () => {
    const engine = baseReadyEngine();
    vi.mocked(engine.ensureAudioReady).mockResolvedValue(false);

    await expect(engine.prepareForPlayback([])).resolves.toBe(false);
    expect(engine.getRuntimeState()).toMatchObject({
      status: 'failed',
      generation: 1,
      stage: 'preparing',
      message: expect.stringMatching(/clock did not become ready/i),
    });
  });

  it('deduplicates concurrent preparation work', async () => {
    const engine = baseReadyEngine();
    let release!: (ready: boolean) => void;
    vi.mocked(engine.ensureAudioReady).mockImplementationOnce(
      () => new Promise<boolean>(resolve => { release = resolve; }),
    );

    const first = engine.prepareForPlayback([]);
    const second = engine.prepareForPlayback([]);
    release(true);

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(engine.ensureAudioReady).toHaveBeenCalledOnce();
  });
});

describe('audio preparation ownership', () => {
  it('prepares each distinct renderer set that arrives during prewarm', async () => {
    const engine = baseReadyEngine();
    let wake!: (value: boolean) => void;
    vi.mocked(engine.ensureAudioReady).mockImplementationOnce(() => new Promise(resolve => { wake = resolve; }));
    const first = engine.prepareForPlayback([{ id: 'a', sampleId: 'kick' }]);
    const second = engine.prepareForPlayback([{ id: 'a', sampleId: 'snare' }]);
    const third = engine.prepareForPlayback([{ id: 'b', sampleId: 'snare' }]);
    wake(true);
    await expect(Promise.all([first, second, third])).resolves.toEqual([true, true, true]);
    expect(vi.mocked(engine.preloadInstrumentsForTracks).mock.calls.map(([tracks]) => tracks)).toEqual([
      [{ id: 'a', sampleId: 'kick' }], [{ id: 'a', sampleId: 'snare' }], [{ id: 'b', sampleId: 'snare' }],
    ]);
  });

  it('keeps the same graph generation when retrying a temporary preparation failure', async () => {
    const engine = baseReadyEngine();
    vi.mocked(engine.ensureAudioReady).mockResolvedValueOnce(false);
    expect(await engine.prepareForPlayback([])).toBe(false);
    const graphGeneration = engine.getRuntimeState().generation;
    expect(await engine.prepareForPlayback([])).toBe(true);
    expect(engine.getRuntimeState()).toMatchObject({ status: 'ready', generation: graphGeneration });
  });

  it.each(['resolve', 'reject'])('does not let stale %s damage a replacement start', async outcome => {
    const engine = baseReadyEngine();
    let finish!: () => void;
    let ready!: () => void;
    vi.mocked(engine.ensureAudioReady)
      .mockImplementationOnce(() => new Promise((resolve, reject) => {
        finish = () => outcome === 'resolve' ? resolve(true) : reject(new Error('retired'));
      }))
      .mockImplementationOnce(() => new Promise(resolve => { ready = () => resolve(true); }));
    const old = engine.prepareForPlayback([]);
    engine.dispose();
    (engine as unknown as { initialized: boolean }).initialized = true;
    const replacement = engine.prepareForPlayback([]);
    finish();
    await expect(old).resolves.toBe(false);
    expect(engine.getRuntimeState().status).toBe('preparing');
    const concurrent = engine.prepareForPlayback([]);
    ready();
    await expect(Promise.all([replacement, concurrent])).resolves.toEqual([true, true]);
    expect(engine.ensureAudioReady).toHaveBeenCalledTimes(2);
  });
});

// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AudioEngine } from './engine';

function baseReadyEngine(): AudioEngine {
  const engine = new AudioEngine();
  (engine as unknown as { initialized: boolean }).initialized = true;
  vi.spyOn(engine, 'ensureAudioReady').mockResolvedValue(true);
  vi.spyOn(engine, 'preloadInstrumentsForTracks').mockResolvedValue(undefined);
  return engine;
}

describe('AudioEngine.prepareForPlayback', () => {
  beforeEach(() => vi.restoreAllMocks());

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

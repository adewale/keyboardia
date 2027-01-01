// @vitest-environment jsdom
/**
 * Run both actual schedulers through the actual dispatcher. Only the Web Audio
 * transport and the receiving instrument are replaced. Keeping the two port
 * directions separate lets a real worklet message outlive a stop/start pair.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SchedulerWorkletHost } from './scheduler-worklet-host';
import { Scheduler } from './scheduler';
import { resetSchedulerTracking } from './playback-state-debug';
import { aState, aTrackWithSteps } from './__fixtures__/builders';
import { VALID_SAMPLE_IDS } from '../components/sample-constants';
import type { GridState } from '../types';

const clock = { currentTime: 0 };
const dispatch = vi.fn<(...args: unknown[]) => void>();
const synth = vi.fn<(...args: unknown[]) => void>();

vi.mock('./engine', () => ({
  audioEngine: {
    isInitialized: () => true,
    getCurrentTime: () => clock.currentTime,
    isToneSynthReady: () => true,
    isSampledInstrumentReady: () => true,
    playSynthNote: (...args: unknown[]) => { dispatch('synth', ...args); synth(...args); },
    playSample: (...args: unknown[]) => dispatch('sample', ...args),
    playSampledInstrument: (...args: unknown[]) => dispatch('sampled', ...args),
    playToneSynth: (...args: unknown[]) => dispatch('tone', ...args),
    playAdvancedSynth: (...args: unknown[]) => dispatch('advanced', ...args),
  },
}));
vi.mock('./worklet-support', () => ({ loadWorkletModule: async () => true }));

const queue: unknown[] = [];
class PortProcessor {
  port = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    postMessage: (data: unknown) => { queue.push(structuredClone(data)); },
  };
}
type Processor = PortProcessor & { process(): boolean };
let ProcessorClass: new () => Processor;
let processor: Processor;


class NodeHarness {
  static current: NodeHarness;
  port = {
    onmessage: null as ((event: MessageEvent) => void) | null,
    postMessage: (data: unknown) => processor.port.onmessage?.(new MessageEvent('message', { data: structuredClone(data) })),
    close: vi.fn(),
  };
  connect = vi.fn();
  disconnect = vi.fn();
  onprocessorerror: (() => void) | null = null;
  constructor() {
    processor = new ProcessorClass();
    NodeHarness.current = this;
  }
}
function drainMessages() {
  for (const data of queue.splice(0)) NodeHarness.current.port.onmessage?.(new MessageEvent('message', { data }));
}

beforeAll(async () => {
  vi.stubGlobal('AudioWorkletProcessor', PortProcessor);
  vi.stubGlobal('AudioWorkletNode', NodeHarness);
  vi.stubGlobal('registerProcessor', (_id: string, p: new () => Processor) => { ProcessorClass = p; });
  await import('./worklets/scheduler.worklet');
});
afterAll(() => { vi.unstubAllGlobals(); });
beforeEach(() => {
  vi.useFakeTimers();
  clock.currentTime = 0;
  vi.stubGlobal('currentTime', clock.currentTime);
  queue.length = 0;
  synth.mockClear();
  dispatch.mockClear();
  resetSchedulerTracking();
});
afterEach(() => { vi.useRealTimers(); });

function grid(...activeSteps: number[]) {
  return aState({ tracks: [aTrackWithSteps({ id: 'lead', sampleId: 'synth:lead', activeSteps })] });
}

describe.each(['timer', 'worklet'] as const)('%s transport', mode => {
  let scheduler: Scheduler | SchedulerWorkletHost;
  let state: GridState;

  beforeEach(async () => {
    scheduler = mode === 'timer' ? new Scheduler() : new SchedulerWorkletHost();
    if (scheduler instanceof SchedulerWorkletHost) {
      expect(await scheduler.initialize(clock as AudioContext)).toBe(true);
    }
  });
  afterEach(() => scheduler.stop());

  function tick(at: number) {
    const deltaMs = Math.round((at - clock.currentTime) * 1000);
    clock.currentTime = at;
    if (mode === 'worklet') {
      vi.stubGlobal('currentTime', at);
      processor.process();
      drainMessages();
    }
    vi.advanceTimersByTime(deltaMs);
  }
  function start(serverStart?: number) {
    scheduler.start(() => state, serverStart);
    tick(0);
  }
  const times = () => synth.mock.calls.map(args => args[3]);

  it('keeps a mid-step join offset for the next three onsets', () => {
    state = grid(1, 2, 3);
    scheduler.setMultiplayerMode(true, () => 1075);
    start(1000);
    for (const t of [.05, .1, .15, .2, .25]) tick(t);
    expect(times()).toEqual([.05, .175, .3]);
  });

  it('joins at server epoch zero and wraps within a nonzero inclusive loop', () => {
    state = { ...grid(8, 10), loopRegion: { start: 8, end: 10 } };
    scheduler.setMultiplayerMode(true, () => 575); // step 4 + 75 ms. Next is step 10.
    start(0);
    tick(.05);
    expect(times()).toEqual([.05, .175]);
  });

  it('preserves the queued step boundary on a tempo edit', () => {
    state = grid(0, 1, 2, 3);
    start();
    state = { ...state, tempo: 60 };
    scheduler.updateState(state);
    for (const t of [.025, .1, .15, .25, .35, .4]) tick(t);
    expect(times()).toEqual([.04, .125, .25, .5]);
  });

  it('moves the next unscheduled step inside an edited loop, preserving a tie across its wrap', () => {
    state = grid(8, 9);
    start();
    state = { ...state, loopRegion: { start: 8, end: 9 } };
    state.tracks[0].parameterLocks[8] = { tie: true };
    scheduler.updateState(state);
    for (const t of [.05, .1, .15, .2, .25, .3, .35, .4, .45, .5]) tick(t);
    // A tie without a predecessor still starts. Step 9 then owns the wrapped step 8.
    expect(times()).toEqual([.25, .375, .625]);
  });

  it('preserves the complete legacy envelope when serializing live edits', () => {
    state = grid(2);
    start();
    state = { ...state, tracks: [{ ...state.tracks[0], envelope: { attack: .4, decay: .2, sustain: .6, release: .8 } }] };
    scheduler.updateState(state);
    tick(.125);
    expect(synth).toHaveBeenCalledOnce();
    expect(synth.mock.calls[0][9]).toMatchObject({ attackSeconds: .4, decaySeconds: .2, releaseSeconds: .8 });
    expect(synth.mock.calls[0][10]).toBe(true);
  });
});

describe('worklet message lifetime', () => {
  let host: SchedulerWorkletHost;
  const onError = vi.fn();

  beforeEach(async () => {
    host = new SchedulerWorkletHost();
    onError.mockClear();
    expect(await host.initialize(clock as AudioContext, onError)).toBe(true);
  });
  afterEach(() => host.dispose());

  it.each([null, { pitch: 5 }, { pitch: 5, volume: .73 }])(
    'matches every instrument’s timer dispatch including dynamics and playback mode for lock %j',
    lock => {
      const tracks = [...VALID_SAMPLE_IDS].map(sampleId => {
        const track = aTrackWithSteps({ id: sampleId, sampleId, activeSteps: [0, 2] });
        track.parameterLocks[0] = track.parameterLocks[2] = lock;
        return track;
      });
      const state = aState({ tracks });
      const timer = new Scheduler();
      timer.start(() => state);
      clock.currentTime = .125;
      vi.advanceTimersByTime(125);
      timer.stop();
      clock.currentTime = 0;
      const expected = dispatch.mock.calls.slice();
      expect(expected).toHaveLength(2 * tracks.length);
      dispatch.mockClear();
      host.start(() => state);
      clock.currentTime = .125;
      vi.stubGlobal('currentTime', .125);
      processor.process();
      drainMessages();
      expect(dispatch.mock.calls).toHaveLength(2 * tracks.length);
      for (const [index, { sampleId }] of [...tracks, ...tracks].entries()) {
        expect(dispatch.mock.calls[index], sampleId).toEqual(expected[index]);
      }
    },
  );

  it('queues the first window before a cold processor can miss the first note', () => {
    host.start(() => grid(0, 1, 2));
    expect(synth.mock.calls.map(args => args[3])).toEqual([.04, .125]);
    clock.currentTime = .16;
    vi.stubGlobal('currentTime', clock.currentTime);
    processor.process();
    drainMessages();
    expect(synth.mock.calls.map(args => args[3])).toEqual([.04, .125, .25]);
  });

  it('discards stale notes and presentation messages after a fast restart', () => {
    const step = vi.fn();
    const beat = vi.fn();
    host.setOnStepChange(step);
    host.setOnBeat(beat);
    host.start(() => grid(4));
    vi.stubGlobal('currentTime', .4);
    processor.process();
    expect(queue).toContainEqual(expect.objectContaining({
      type: 'step',
      step: 4,
      notes: [expect.objectContaining({ type: 'note', trackId: 'lead' })],
    }));
    host.stop();
    vi.stubGlobal('currentTime', 0);
    host.start(() => ({ ...grid(8), loopRegion: { start: 8, end: 11 } }));
    drainMessages();
    vi.advanceTimersByTime(32);
    expect(synth).toHaveBeenCalledOnce();
    expect(step.mock.calls).toEqual([[8]]);
    expect(beat.mock.calls).toEqual([[2]]);
    processor.process();
    drainMessages();
    vi.advanceTimersByTime(32);
    expect(synth).toHaveBeenCalledOnce();
    expect(step).toHaveBeenCalledWith(8);
    expect(beat).toHaveBeenCalledWith(2);
  });

  it('retains the first unsent step including tie ownership for a timer handoff', () => {
    const state = grid(0, 1, 2);
    state.tracks[0].parameterLocks[1] = { tie: true };
    state.tracks[0].parameterLocks[2] = { tie: true };
    const read = () => state;
    host.start(read);
    expect(host.getPlaybackState()).toMatchObject({ currentStep: 2, totalStepsScheduled: 2, playbackEpoch: 1 });
    processor.process();
    drainMessages();
    const checkpoint = host.getPlaybackState();
    expect(checkpoint).toMatchObject({
      currentStep: 2, totalStepsScheduled: 2, nextStepTime: .25, playbackEpoch: 1, getState: read,
    });
    expect(checkpoint?.activeNotes.get('lead')).toMatchObject({ scheduleOrdinal: 1, continuationsRemaining: 1 });
    vi.stubGlobal('currentTime', .15);
    processor.process();
    drainMessages();
    expect(synth).toHaveBeenCalledOnce();
    expect(host.getPlaybackState()?.currentStep).toBe(3);
    host.stop();
    expect(host.getPlaybackState()).toBeNull();
  });

  it('advances the checkpoint on every trip around a one-step loop', () => {
    host.start(() => ({ ...grid(8), loopRegion: { start: 8, end: 8 } }));
    vi.stubGlobal('currentTime', .3);
    processor.process();
    drainMessages();
    expect(host.getPlaybackState()).toMatchObject({
      currentStep: 8, nextStepTime: .5, totalStepsScheduled: 4, loopIteration: 4,
    });
  });

  it('disconnects a failed processor and releases its port on disposal', () => {
    host.start(() => grid(0));
    NodeHarness.current.onprocessorerror?.();
    expect(onError).toHaveBeenCalledOnce();
    host.dispose();
    expect(NodeHarness.current.onprocessorerror).toBeNull();
    expect(NodeHarness.current.port.onmessage).toBeNull();
    expect(NodeHarness.current.port.close).toHaveBeenCalledOnce();
    expect(NodeHarness.current.disconnect).toHaveBeenCalledOnce();
    expect(processor.process()).toBe(false);
  });
});

/**
 * Regression test for #1: SchedulerWorkletHost fired onStepChange and
 * onBeat the moment a worklet message arrived, but the worklet posts
 * messages up to 150 ms ahead of audio time. The playhead and
 * metronome pulse advanced too early.
 *
 * Fix: derive presentation from AudioContext position on animation frames.
 * This keeps wall-clock timers out of the transport correctness path.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./engine', () => ({
  audioEngine: { isInitialized: () => true },
}));

import { SchedulerWorkletHost } from './scheduler-worklet-host';
import { audioContextClock, type AudioClock } from './audio-time';

interface MockNode {
  port: { onmessage: ((e: MessageEvent) => void) | null; postMessage: ReturnType<typeof vi.fn<(...a: unknown[]) => void>> };
  disconnect(): void;
  connect(): void;
}

function setupHost(): { host: SchedulerWorkletHost; mockCtx: { currentTime: number } } {
  const host = new SchedulerWorkletHost();
  const mockCtx = { currentTime: 10.0 };
  const mockNode: MockNode = {
    port: { onmessage: null, postMessage: vi.fn<(...a: unknown[]) => void>() },
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  (host as unknown as { node: unknown }).node = mockNode;
  (host as unknown as { audioContext: unknown }).audioContext = mockCtx;
  (host as unknown as { audioClock: AudioClock }).audioClock = audioContextClock(mockCtx);
  (host as unknown as { isRunning: boolean }).isRunning = true;
  return { host, mockCtx };
}

function dispatch(host: SchedulerWorkletHost, event: unknown): void {
  (host as unknown as { handleEvent: (e: unknown) => void }).handleEvent(event);
}

describe('Worklet host UI-callback timing (#1)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does NOT fire onStepChange immediately when event.time is in the future', () => {
    const { host, mockCtx } = setupHost();
    const onStep = vi.fn<(s: number) => void>();
    host.setOnStepChange(onStep);
    mockCtx.currentTime = 10.0;

    // Worklet sends a step event for 150ms ahead of now.
    dispatch(host, { playbackEpoch: 0, type: 'step', step: 3, time: 10.150 });

    // It MUST NOT have been called yet (was the bug).
    expect(onStep).not.toHaveBeenCalled();

    vi.advanceTimersByTime(149);
    expect(onStep).not.toHaveBeenCalled();
    mockCtx.currentTime = 10.150;
    vi.advanceTimersByTime(16);
    expect(onStep).toHaveBeenCalledTimes(1);
    expect(onStep).toHaveBeenCalledWith(3);
  });

  it('does NOT fire onBeat immediately when event.time is in the future', () => {
    const { host, mockCtx } = setupHost();
    const onBeat = vi.fn<(b: number) => void>();
    host.setOnBeat(onBeat);
    mockCtx.currentTime = 10.0;

    dispatch(host, { playbackEpoch: 0, type: 'beat', beat: 1, time: 10.075 });
    expect(onBeat).not.toHaveBeenCalled();

    mockCtx.currentTime = 10.075;
    vi.advanceTimersByTime(16);
    expect(onBeat).toHaveBeenCalledWith(1);
  });

  it('fires synchronously when event.time has already passed (defensive)', () => {
    const { host, mockCtx } = setupHost();
    const onStep = vi.fn<(s: number) => void>();
    host.setOnStepChange(onStep);
    mockCtx.currentTime = 10.0;

    dispatch(host, { playbackEpoch: 0, type: 'step', step: 4, time: 9.95 }); // already late
    vi.advanceTimersByTime(16);
    expect(onStep).toHaveBeenCalledWith(4);
  });

  it('stop() cancels pending UI callback timers', () => {
    const { host, mockCtx } = setupHost();
    const onStep = vi.fn<(s: number) => void>();
    const onBeat = vi.fn<(b: number) => void>();
    host.setOnStepChange(onStep);
    host.setOnBeat(onBeat);
    mockCtx.currentTime = 10.0;

    dispatch(host, { playbackEpoch: 0, type: 'step', step: 5, time: 10.100 });
    dispatch(host, { playbackEpoch: 0, type: 'beat', beat: 2, time: 10.100 });

    host.stop();
    vi.advanceTimersByTime(500);

    expect(onStep).not.toHaveBeenCalled();
    expect(onBeat).not.toHaveBeenCalled();
  });
});

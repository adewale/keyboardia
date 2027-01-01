// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Track } from '../types';
import { audioEngine } from '../audio/engine';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import traces from '../../../specs/formal/app-traces.json';
const mocks = vi.hoisted(() => ({
  sessionId: null as string | null,
  start: vi.fn(),
  stop: vi.fn(),
  updateState: vi.fn(),
  setOnStepChange: vi.fn(),
  setOnBeat: vi.fn(),
  preload: vi.fn<() => Promise<void>>(),
  dispatch: vi.fn(),
  row: vi.fn<(props: {
    onToggleStep: (step: number) => void;
    onSetParameterLock: (step: number, lock: null) => void;
  }) => null>(() => null),
  requireAudioEngine: vi.fn(),
  ensureAudioReady: vi.fn(),
  isToneInitialized: vi.fn(),
  initializeTone: vi.fn(),
  prepareForPlayback: vi.fn(),
  mediaCleanup: vi.fn(),
  mediaHandlers: null as null | { play: () => void; pause: () => void },
  state: {
    tracks: [] as Track[], tempo: 120, swing: 0,
    effects: {
      bypass: false,
      reverb: { decay: 2, wet: 0 },
      delay: { time: '8n', feedback: 0.3, wet: 0 },
      chorus: { frequency: 1.5, depth: 0.5, wet: 0 },
      distortion: { amount: 0.4, wet: 0 },
    },
    scale: { root: 'C', scaleId: 'minor-pentatonic', locked: false },
    isPlaying: false, currentStep: -1,
  },
}));
const { start, stop, setOnStepChange, preload, dispatch } = mocks;

vi.mock('../state/grid', () => ({
  useGrid: () => ({
    state: mocks.state,
    dispatch: mocks.dispatch,
  }),
}));
vi.mock('../context/MultiplayerContext', () => ({
  useMultiplayerContext: () => mocks.sessionId === null ? null : {
    sessionId: mocks.sessionId, dispatch: mocks.dispatch,
  },
}));
vi.mock('../hooks/useDisplayMode', () => ({ useOrientationMode: () => 'desktop' }));
vi.mock('../hooks/useKeyboard', () => ({ useKeyboard: () => undefined }));
vi.mock('../audio/useTrackPrewarm', () => ({ useTrackPrewarm: () => undefined }));
vi.mock('../audio/scheduler', () => ({ scheduler: {
  start: mocks.start,
  stop: mocks.stop,
  updateState: mocks.updateState,
  setOnStepChange: mocks.setOnStepChange,
  setOnBeat: mocks.setOnBeat,
} }));
vi.mock('../audio/audioTriggers', () => ({
  signalMusicIntent: vi.fn(),
  requireAudioEngine: mocks.requireAudioEngine,
}));
vi.mock('../audio/media-session', () => ({
  installMediaSessionActionHandlers: vi.fn((handlers: { play: () => void; pause: () => void }) => {
    mocks.mediaHandlers = handlers;
    return mocks.mediaCleanup;
  }),
}));
vi.mock('./Transport', () => ({ Transport: ({ onPlayPause }: { onPlayPause: () => void }) => <button onClick={onPlayPause}>Start test playback</button> }));
vi.mock('./TransportBar', () => ({ TransportBar: () => null }));
vi.mock('./MixerPanel', () => ({ MixerPanel: () => null }));
vi.mock('./PitchOverview', () => ({ PitchOverview: () => null }));
vi.mock('./LoopRuler', () => ({ LoopRuler: () => null }));
vi.mock('./KeyboardShortcutsPanel/KeyboardShortcutsPanel', () => ({ KeyboardShortcutsPanel: () => null }));
vi.mock('./CursorOverlay', () => ({ CursorOverlay: () => null }));
vi.mock('./TrackRow', () => ({ TrackRow: mocks.row }));
vi.mock('./TrackSkeleton', () => ({ TrackSkeleton: () => null }));

import { StepSequencer } from './StepSequencer';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.sessionId = null;
  mocks.state.tracks = [];
  mocks.state.isPlaying = false;
  mocks.state.currentStep = -1;
  mocks.mediaHandlers = null;
  mocks.ensureAudioReady.mockResolvedValue(true);
  mocks.isToneInitialized.mockReturnValue(true);
  mocks.initializeTone.mockResolvedValue(undefined);
  preload.mockResolvedValue(undefined);
  mocks.prepareForPlayback.mockImplementation(async (tracks: Track[]) => {
    if (!await mocks.ensureAudioReady()) return false;
    if (
      tracks.some(track => track.sampleId.startsWith('tone:') || track.sampleId.startsWith('advanced:'))
      && !mocks.isToneInitialized()
    ) {
      await mocks.initializeTone();
    }
    await preload();
    return true;
  });
  mocks.requireAudioEngine.mockResolvedValue({
    prepareForPlayback: mocks.prepareForPlayback,
    getRuntimeState: () => ({ status: 'ready', generation: 1 }),
    ensureAudioReady: mocks.ensureAudioReady,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('StepSequencer playback lifecycle', () => {
  it('keeps the timer, mixer and worklet in sync when a snapshot replaces one instrument and adds another', async () => {
    const track: Track = {
      id: 'lead', name: 'Lead', sampleId: 'tone:fm-bass',
      steps: Array(128).fill(false), parameterLocks: Array(128).fill(null),
      volume: 1, muted: false, soloed: false, transpose: 0, stepCount: 16,
    };
    mocks.state = { ...mocks.state, tracks: [track] };
    const view = render(<StepSequencer />);
    mocks.mediaHandlers!.play();
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    const [readTimerState] = start.mock.lastCall!;
    mocks.state = { ...mocks.state, isPlaying: true };
    view.rerender(<StepSequencer />);

    const volume = vi.spyOn(audioEngine, 'setTrackVolume');
    const fmParams = { harmonicity: 5, modulationIndex: 10 };
    mocks.state = { ...mocks.state, tracks: [
      { ...track, sampleId: 'tone:fm-bell', fmParams },
      { ...track, id: 'added', sampleId: 'snare', volume: 0.42, pan: 0.3 },
    ] };
    mocks.updateState.mockImplementationOnce(snapshot => {
      expect(readTimerState()).toBe(snapshot);
      expect(volume).toHaveBeenCalledWith('added', 0.42);
      expect(audioEngine.getTrackPan('added')).toBe(0.3);
    });
    view.rerender(<StepSequencer />);
    expect(mocks.updateState).toHaveBeenCalledExactlyOnceWith(mocks.state);
    // Disposing the old synth must not wipe the replacement's FM settings.
    expect(audioEngine.getFMParams('lead')).toEqual(fmParams);
  });

  it('keeps grid handlers stable across ticks and redirects them after replacing the track', () => {
    const track: Track = {
      id: 'first', name: 'Lead', sampleId: 'synth:lead',
      steps: Array(128).fill(false), parameterLocks: Array(128).fill(null),
      volume: 1, muted: false, soloed: false, transpose: 0, stepCount: 16,
    };
    mocks.state.tracks = [track];
    mocks.state.isPlaying = true;
    mocks.state.currentStep = 0;
    const view = render(<StepSequencer />);
    const before = mocks.row.mock.lastCall![0];
    mocks.state.currentStep = 1;
    view.rerender(<StepSequencer />);
    const after = mocks.row.mock.lastCall![0];
    expect(after.onToggleStep).toBe(before.onToggleStep);
    expect(after.onSetParameterLock).toBe(before.onSetParameterLock);
    mocks.state.tracks = [{ ...track, id: 'second' }];
    view.rerender(<StepSequencer />);
    const replacement = mocks.row.mock.lastCall![0];
    replacement.onToggleStep(7);
    replacement.onSetParameterLock(7, null);
    expect(dispatch).toHaveBeenCalledWith({ type: 'TOGGLE_STEP', trackId: 'second', step: 7 });
    expect(dispatch).toHaveBeenCalledWith({ type: 'SET_PARAMETER_LOCK', trackId: 'second', step: 7, lock: null });
  });

  it('stops the sequencer and invalidates the old playhead when New resets the grid', async () => {
    mocks.sessionId = 'previous';
    const view = render(<StepSequencer />);
    mocks.mediaHandlers!.play();
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    const [onStep] = setOnStepChange.mock.lastCall!;
    mocks.state.isPlaying = true;
    view.rerender(<StepSequencer />);
    onStep(4);
    expect(dispatch).toHaveBeenCalledWith({ type: 'SET_CURRENT_STEP', step: 4 });

    mocks.sessionId = 'next';
    mocks.state.isPlaying = false;
    view.rerender(<StepSequencer />);
    expect(stop).toHaveBeenCalledOnce();
    dispatch.mockClear();
    onStep(5);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('does not transfer a pending Play to a newly created session', async () => {
    let release!: () => void;
    preload.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    mocks.sessionId = 'previous';
    const view = render(<StepSequencer />);
    mocks.mediaHandlers!.play();
    await waitFor(() => expect(preload).toHaveBeenCalledOnce());
    mocks.sessionId = 'next';
    view.rerender(<StepSequencer />);
    await act(async () => { release(); });
    expect(start).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith({ type: 'SET_PLAYING', isPlaying: true });
    mocks.mediaHandlers!.play();
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
  });

  it('does not start playback when preload resolves after unmount', async () => {
    let release!: () => void;
    preload.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const view = render(<StepSequencer />);

    fireEvent.click(screen.getByRole('button', { name: 'Start test playback' }));
    await waitFor(() => expect(preload).toHaveBeenCalledOnce());
    view.unmount();
    release();
    await Promise.resolve();
    await Promise.resolve();

    expect(stop).toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(setOnStepChange).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith({ type: 'SET_PLAYING', isPlaying: true });
  });

  it('does not start when renderer preparation resolves after unmount', async () => {
    let release!: () => void;
    mocks.state.tracks = [{
      id: 'tone-track', name: 'Tone Bass', sampleId: 'tone:fm-bass',
      steps: Array(128).fill(false), parameterLocks: Array(128).fill(null),
      volume: 1, muted: false, soloed: false, transpose: 0, stepCount: 16,
    }];
    mocks.isToneInitialized.mockReturnValue(false);
    mocks.initializeTone.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const view = render(<StepSequencer />);

    fireEvent.click(screen.getByRole('button', { name: 'Start test playback' }));
    await waitFor(() => expect(mocks.initializeTone).toHaveBeenCalledOnce());
    view.unmount();
    release();
    await Promise.resolve();
    await Promise.resolve();

    expect(start).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith({ type: 'SET_PLAYING', isPlaying: true });
  });

  it('starts only the live StrictMode remount when an obsolete startup resolves later', async () => {
    let releaseObsolete!: (engine: unknown) => void;
    mocks.requireAudioEngine.mockImplementationOnce(() => new Promise(resolve => { releaseObsolete = resolve; }));
    const first = render(<StrictMode><StepSequencer /></StrictMode>);
    fireEvent.click(screen.getByRole('button', { name: 'Start test playback' }));
    await waitFor(() => expect(mocks.requireAudioEngine).toHaveBeenCalledOnce());
    first.unmount();

    const liveEngine = {
      prepareForPlayback: mocks.prepareForPlayback,
      getRuntimeState: () => ({ status: 'ready', generation: 1 }),
      ensureAudioReady: mocks.ensureAudioReady,
    };
    mocks.requireAudioEngine.mockResolvedValueOnce(liveEngine);
    render(<StrictMode><StepSequencer /></StrictMode>);
    fireEvent.click(screen.getByRole('button', { name: 'Start test playback' }));
    await waitFor(() => expect(start).toHaveBeenCalledOnce());

    releaseObsolete(liveEngine);
    await Promise.resolve();
    await Promise.resolve();

    expect(start).toHaveBeenCalledOnce();
    expect(dispatch.mock.calls.filter(([action]) => action.type === 'SET_PLAYING' && action.isPlaying)).toHaveLength(1);
  });

  it('maps Media Session play and pause onto the readiness-gated transport', async () => {
    render(<StepSequencer />);
    expect(mocks.mediaHandlers).not.toBeNull();

    mocks.mediaHandlers!.play();
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    expect(mocks.prepareForPlayback).toHaveBeenCalledOnce();

    mocks.mediaHandlers!.pause();
    expect(stop).toHaveBeenCalledOnce();
    expect(dispatch).toHaveBeenCalledWith({ type: 'SET_PLAYING', isPlaying: false });
    expect(dispatch).toHaveBeenCalledWith({ type: 'SET_CURRENT_STEP', step: -1 });
  });

  it('treats repeated Media Session play as idempotent during startup', async () => {
    let release!: () => void;
    preload.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    render(<StepSequencer />);

    mocks.mediaHandlers!.play();
    await waitFor(() => expect(preload).toHaveBeenCalledOnce());
    mocks.mediaHandlers!.play();
    expect(mocks.requireAudioEngine).toHaveBeenCalledOnce();

    release();
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
  });

  it('converges on the latest Media Session intent across play-pause-play startup', async () => {
    let release!: () => void;
    const waitForPreload = () => new Promise<void>(resolve => { release = resolve; });
    preload.mockImplementationOnce(waitForPreload).mockImplementationOnce(waitForPreload);
    render(<StepSequencer />);

    // Project the last actual scheduler command, including which readiness
    // generation had settled by the time start was called.
    const running = () => {
      const lastStart = start.mock.invocationCallOrder.at(-1) ?? 0;
      const lastStop = stop.mock.invocationCallOrder.at(-1) ?? 0;
      return lastStart > lastStop ? preload.mock.invocationCallOrder.filter(order => order < lastStart).length : 0;
    };
    const trace: unknown[] = [{ state: { running: running() } }];
    mocks.mediaHandlers!.play();
    await waitFor(() => expect(preload).toHaveBeenCalledOnce());
    trace.push({ action: 'Play', state: { running: running() } });
    mocks.mediaHandlers!.pause();
    trace.push({ action: 'Stop', state: { running: running() } });
    mocks.mediaHandlers!.play();
    trace.push({ action: 'Play', state: { running: running() } });
    release();

    await waitFor(() => expect(preload).toHaveBeenCalledTimes(2));
    trace.push({ action: 'Ready', params: [1], state: { running: running() } });
    release();
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    trace.push({ action: 'Ready', params: [2], state: { running: running() } });
    expect(mocks.prepareForPlayback).toHaveBeenCalledTimes(2);
    expect(dispatch.mock.calls.filter(([action]) => action.type === 'SET_PLAYING' && action.isPlaying)).toHaveLength(1);
    mocks.mediaHandlers!.pause();
    trace.push({ action: 'Stop', state: { running: running() } });
    expect(trace).toEqual(traces.Playback);
  });

  it('refreshes readiness without toggling an already active Media Session transport', async () => {
    render(<StepSequencer />);
    mocks.mediaHandlers!.play();
    await waitFor(() => expect(start).toHaveBeenCalledOnce());
    vi.clearAllMocks();

    mocks.mediaHandlers!.play();
    await waitFor(() => expect(mocks.ensureAudioReady).toHaveBeenCalledOnce());
    expect(start).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
  });

  it('unregisters Media Session actions and cannot restart after unmount', async () => {
    let release!: () => void;
    preload.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    const view = render(<StepSequencer />);
    const handlers = mocks.mediaHandlers!;

    handlers.play();
    await waitFor(() => expect(preload).toHaveBeenCalledOnce());
    handlers.pause();
    handlers.play();
    view.unmount();
    release();
    await Promise.resolve();
    await Promise.resolve();

    expect(mocks.mediaCleanup).toHaveBeenCalledOnce();
    expect(start).not.toHaveBeenCalled();
  });
});

it('prepares the replacement renderer if an instrument changes during startup', async () => {
  let release!: () => void;
  const waitForPreload = () => new Promise<void>(resolve => { release = resolve; });
  preload.mockImplementationOnce(waitForPreload).mockImplementationOnce(waitForPreload);
  const renderer = (tracks: Track[]) => tracks.some(track => track.id === 'added') ? 2 : 1;
  const joined = () => renderer(mocks.prepareForPlayback.mock.lastCall![0]);
  const started = () => start.mock.calls.length ? joined() : 0;
  const trace: unknown[] = [{ state: { track: renderer(mocks.state.tracks), started: started() } }];
  const view = render(<StepSequencer />);
  mocks.mediaHandlers!.play();
  trace.push({ action: 'Play', state: { started: started() } });
  await waitFor(() => expect(preload).toHaveBeenCalledOnce());
  trace.push({ action: 'Prepare', state: { joined: joined() } });
  mocks.state.tracks = [{
    id: 'added', name: 'Kick', sampleId: 'kick',
    steps: Array(128).fill(false), parameterLocks: Array(128).fill(null),
    volume: 1, muted: false, soloed: false, transpose: 0, stepCount: 16,
  }];
  view.rerender(<StepSequencer />);
  trace.push({ action: 'Swap', state: { track: renderer(mocks.state.tracks) } });
  release();
  await waitFor(() => expect(preload).toHaveBeenCalledTimes(2));
  trace.push({ action: 'Finish', params: [true], state: { started: started() } });
  trace.push({ action: 'Prepare', state: { joined: joined() } });
  release();
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  expect(mocks.prepareForPlayback).toHaveBeenLastCalledWith(mocks.state.tracks);
  expect(mocks.prepareForPlayback).toHaveBeenCalledTimes(2);
  trace.push({ action: 'Finish', params: [true], state: { started: started() } });
  expect(trace).toEqual(traces.Preparation);
});

it('ignores a retained Media Session play callback after cleanup', () => {
  const view = render(<StepSequencer />);
  const retained = mocks.mediaHandlers!;
  view.unmount();
  retained.play();
  expect(mocks.requireAudioEngine).not.toHaveBeenCalled();
});

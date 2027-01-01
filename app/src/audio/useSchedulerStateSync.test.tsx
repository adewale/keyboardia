// @vitest-environment jsdom
/**
 * Tests for useSchedulerStateSync — the hook that forwards grid-state
 * mutations to the scheduler while playback is running.
 *
 * The worklet scheduler holds a serialized copy of the grid state and
 * cannot call back into the main thread on every tick the way the
 * main-thread scheduler does. Without an explicit push, live edits
 * (track toggles, tempo, swing, loopRegion) never reach the worklet
 * and playback continues against stale state.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { gridReducer } from '../state/grid';
import type { GridState } from '../types';

const syncGridAudioState = vi.hoisted(() => vi.fn<(state: GridState) => void>());
vi.mock('./engine', () => ({ audioEngine: { syncGridAudioState } }));

import { useSchedulerStateSync } from './useSchedulerStateSync';

function makeState(overrides: Partial<GridState> = {}): GridState {
  const base = {
    tempo: 120,
    swing: 0,
    tracks: [],
    loopRegion: null,
    isPlaying: false,
    currentStep: -1,
  };
  return { ...base, ...overrides };
}

describe('useSchedulerStateSync', () => {
  let scheduler: { updateState: ReturnType<typeof vi.fn<(state: GridState) => void>> };

  beforeEach(() => {
    scheduler = { updateState: vi.fn<(state: GridState) => void>() };
    syncGridAudioState.mockClear();
  });

  it('always reconciles tempo and base faders, including while paused', () => {
    const state = makeState({ tempo: 96 });
    renderHook(() => useSchedulerStateSync(scheduler, state, false));
    expect(syncGridAudioState).toHaveBeenCalledOnce();
    expect(syncGridAudioState).toHaveBeenCalledWith(state);
  });

  it('does not call updateState when paused', () => {
    const state = makeState();
    renderHook(() => useSchedulerStateSync(scheduler, state, false));
    expect(scheduler.updateState).not.toHaveBeenCalled();
  });

  it('does not call updateState on the initial playing render (start() already sent the state)', () => {
    // When isPlaying flips from false → true, scheduler.start() has already
    // serialized the current state. Firing updateState right away would just
    // be a redundant re-post.
    const state = makeState();
    renderHook(
      ({ s, playing }) => useSchedulerStateSync(scheduler, s, playing),
      { initialProps: { s: state, playing: true } }
    );
    expect(scheduler.updateState).not.toHaveBeenCalled();
  });

  it('calls updateState whenever state changes while playing', () => {
    const s1 = makeState({ tempo: 120 });
    const s2 = makeState({ tempo: 140 });

    const { rerender } = renderHook(
      ({ s, playing }: { s: GridState; playing: boolean }) =>
        useSchedulerStateSync(scheduler, s, playing),
      { initialProps: { s: s1, playing: true } }
    );

    expect(scheduler.updateState).not.toHaveBeenCalled();

    rerender({ s: s2, playing: true });
    expect(scheduler.updateState).toHaveBeenCalledTimes(1);
    expect(scheduler.updateState).toHaveBeenLastCalledWith(s2);
  });

  it('does not call updateState after playback stops', () => {
    const s1 = makeState({ tempo: 120 });
    const s2 = makeState({ tempo: 140 });

    const { rerender } = renderHook(
      ({ s, playing }: { s: GridState; playing: boolean }) =>
        useSchedulerStateSync(scheduler, s, playing),
      { initialProps: { s: s1, playing: true } }
    );

    rerender({ s: s1, playing: false });
    scheduler.updateState.mockClear();

    rerender({ s: s2, playing: false });
    expect(scheduler.updateState).not.toHaveBeenCalled();
  });

  it('publishes a peer edit batched with Play before the next layout observer', () => {
    const stopped = gridReducer(makeState(), { type: 'ADD_TRACK', name: 'Kick', sampleId: 'kick' });
    const playing = gridReducer(stopped, { type: 'SET_PLAYING', isPlaying: true });
    const edited = gridReducer(playing, {
      type: 'REMOTE_STEP_SET', trackId: stopped.tracks[0].id, step: 2, value: true,
    });
    const seen: GridState[] = [];
    const { rerender } = renderHook((state: GridState) => {
      useSchedulerStateSync(scheduler, state, state.isPlaying);
      useLayoutEffect(() => {
        const snapshot = scheduler.updateState.mock.lastCall?.[0];
        if (snapshot) seen.push(snapshot);
      }, [state]);
    }, { initialProps: stopped });
    rerender(edited);
    expect(seen).toEqual([edited]);
    expect(seen[0].tracks[0].steps[2]).toBe(true);
    expect(syncGridAudioState).toHaveBeenLastCalledWith(edited);
  });

  it('skips playhead and selection commits, then forwards each musical edit and a reconnect snapshot', () => {
    let state = gridReducer(makeState(), { type: 'ADD_TRACK', name: 'Kick', sampleId: 'kick' });
    const { rerender } = renderHook((s: GridState) => useSchedulerStateSync(scheduler, s, s.isPlaying), {
      initialProps: state,
    });
    const trackId = state.tracks[0].id;
    function commit(action: Parameters<typeof gridReducer>[1]) {
      state = gridReducer(state, action);
      rerender(state);
    }
    commit({ type: 'SET_PLAYING', isPlaying: true });
    for (let step = 0; step < 16; step++) commit({ type: 'SET_CURRENT_STEP', step });
    commit({ type: 'FOCUS_TRACK', trackId });
    commit({ type: 'SELECT_STEP', trackId, step: 2, mode: 'toggle' });
    expect(scheduler.updateState).not.toHaveBeenCalled();
    expect(syncGridAudioState).toHaveBeenCalledOnce();

    commit({ type: 'TOGGLE_MUTE', trackId });
    commit({ type: 'REMOTE_STEP_SET', trackId, step: 2, value: true });
    commit({ type: 'REMOTE_BATCH_LOCKS', trackId, locks: [{ step: 2, lock: { pitch: 4 } }] });
    commit({ type: 'SET_TEMPO', tempo: 103 });
    commit({ type: 'SET_SWING', swing: 15 });
    commit({ type: 'SET_LOOP_REGION', region: { start: 2, end: 9 } });
    commit({ type: 'LOAD_STATE', tracks: [{ ...state.tracks[0], muted: false }], tempo: 118, swing: 10 });
    const snapshots = scheduler.updateState.mock.calls.map(([s]) => s);
    expect(snapshots).toHaveLength(7);
    expect(snapshots[0].tracks[0].muted).toBe(true);
    expect(snapshots[1].tracks[0].steps[2]).toBe(true);
    expect(snapshots[2].tracks[0].parameterLocks[2]?.pitch).toBe(4);
    expect(snapshots[3].tempo).toBe(103);
    expect(snapshots[4].swing).toBe(15);
    expect(snapshots[5].loopRegion).toEqual({ start: 2, end: 9 });
    expect(snapshots[6]).toMatchObject({
      tracks: [{ muted: true }], tempo: 118, swing: 10, loopRegion: null, isPlaying: true,
    });
  });

  it('delivers the current snapshot to a replacement target during playback', () => {
    const state = makeState({ isPlaying: true });
    const { rerender } = renderHook((target: typeof scheduler) => useSchedulerStateSync(target, state, true), {
      initialProps: scheduler,
    });
    const next = { updateState: vi.fn<(s: GridState) => void>() };
    rerender(next);
    expect(next.updateState).toHaveBeenCalledWith(state);
    expect(scheduler.updateState).not.toHaveBeenCalled();
  });

  it('tolerates a scheduler that does not implement updateState', () => {
    const bareScheduler = {} as { updateState?: (s: GridState) => void };
    const { rerender } = renderHook(
      ({ s, playing }: { s: GridState; playing: boolean }) =>
        useSchedulerStateSync(bareScheduler, s, playing),
      { initialProps: { s: makeState({ tempo: 120 }), playing: true } }
    );
    // No throw on rerender with a different state:
    expect(() => rerender({ s: makeState({ tempo: 140 }), playing: true })).not.toThrow();
  });
});
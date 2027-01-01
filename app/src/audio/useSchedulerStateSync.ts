/**
 * useSchedulerStateSync — push live grid-state changes into the scheduler.
 *
 * The main-thread scheduler reads grid state via a closure on every tick,
 * so edits are picked up implicitly. The AudioWorklet host, however, owns
 * a serialized snapshot that only refreshes when explicitly told to.
 * This hook keeps both implementations in sync with the latest state
 * during playback.
 */

import { useLayoutEffect, useRef } from 'react';
import type { GridState } from '../types';
import { audioEngine } from './engine';

export interface StateSyncTarget {
  updateState?: (state: GridState) => void;
}

export function useSchedulerStateSync(
  scheduler: StateSyncTarget,
  state: GridState,
  isPlaying: boolean,
): void {
  const previous = useRef<{ scheduler: StateSyncTarget; state: GridState } | null>(null);

  // Publish the same committed snapshot as the timer's useStableGetter. In
  // particular, a peer edit can be batched with SET_PLAYING after start()
  // serialized the previous commit. Never skip that update just because
  // playback has only just started.
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = { scheduler, state };

    // Grid edits replace the tracks array. Playhead ticks, focus and
    // selection keep it, so they need neither a mixer pass nor a worklet copy.
    const mixChanged = !last || last.state.tracks !== state.tracks || last.state.tempo !== state.tempo;
    if (mixChanged) audioEngine.syncGridAudioState(state);

    if (!isPlaying || !last) return;
    if (mixChanged || last.scheduler !== scheduler
        || last.state.swing !== state.swing || last.state.loopRegion !== state.loopRegion) {
      scheduler.updateState?.(state);
    }
  }, [scheduler, state, isPlaying]);
}

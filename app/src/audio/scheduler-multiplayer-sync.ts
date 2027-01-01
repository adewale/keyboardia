/**
 * Multiplayer join-in-progress math.
 *
 * When a client starts playback after a remote peer has already started,
 * it must align to the shared clock. Given the server-side start timestamp
 * and the current server time, compute the step at which this client
 * should pick up and the next step's time in local audioContext time.
 *
 * Extracted so both the main-thread scheduler and the AudioWorklet host
 * can use identical semantics.
 */

import {
  addAudioTime,
  differenceInMilliseconds,
  milliseconds,
  millisecondsToSeconds,
  type AudioTime,
  type ServerTimeMs,
} from './audio-time';
import { STEPS_PER_BEAT } from './timing-calculations';
import { MAX_STEPS } from '../shared/constants';

export interface JoinOffsetInput {
  /** audioContext.currentTime when start was called locally. */
  audioStartTime: AudioTime;
  /** Server wall-clock (ms) when playback first started across the room. */
  serverStartTime: ServerTimeMs;
  /** Server wall-clock (ms) right now. */
  currentServerTime: ServerTimeMs;
  tempo: number;
  /** Only an explicitly selected region repeats. Bounds are inclusive. */
  loopRegion?: { start: number; end: number } | null;
}

export interface JoinOffsetResult {
  currentStep: number;
  nextStepTime: AudioTime;
  loopIteration: number;
}

export function computeJoinOffset(input: JoinOffsetInput): JoinOffsetResult {
  const elapsedMs = Math.max(0, differenceInMilliseconds(input.currentServerTime, input.serverStartTime));

  // Divide last so exact boundaries stay exact even when the number of
  // milliseconds per step is fractional (e.g. 90 BPM after 15 seconds).
  const stepsPerMinute = input.tempo * STEPS_PER_BEAT;
  const ordinal = Math.ceil(elapsedMs * stepsPerMinute / 60_000);
  const delay = milliseconds(Math.max(0, ordinal * 60_000 / stepsPerMinute - elapsedMs));
  const nextStepTime = addAudioTime(input.audioStartTime, millisecondsToSeconds(delay));
  if (!input.loopRegion) return { currentStep: ordinal, nextStepTime, loopIteration: 0 };

  const first = Math.max(0, Math.min(input.loopRegion.start, MAX_STEPS - 1));
  const last = Math.max(first, Math.min(input.loopRegion.end, MAX_STEPS - 1));
  const length = last - first + 1;
  return {
    currentStep: first + ordinal % length,
    nextStepTime,
    loopIteration: Math.floor(ordinal / length),
  };
}

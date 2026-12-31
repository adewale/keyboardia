// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest';

import type { Sample } from '../types';
import { AudioEngine } from './engine';

describe('procedural sample envelope', () => {
  it.each([
    { state: 'running', offline: false, resumes: 0 },
    { state: 'suspended', offline: false, resumes: 1 },
    { state: 'suspended', offline: true, resumes: 0 },
  ])('schedules the muted ramp with state=$state offline=$offline', ({ state, offline, resumes }) => {
    const automationOrder: string[] = [];
    let intrinsicValue = 1;
    const gainParam = {
      get value() { return intrinsicValue; },
      set value(value: number) {
        intrinsicValue = value;
        automationOrder.push(`value:${value}`);
      },
      setValueAtTime: vi.fn((value: number) => automationOrder.push(`set:${value}`)),
      linearRampToValueAtTime: vi.fn((value: number) => automationOrder.push(`ramp:${value}`)),
    };
    const envelopeGain = {
      gain: gainParam,
      connect: vi.fn(),
      disconnect: vi.fn(),
    };
    const source = {
      buffer: null as AudioBuffer | null,
      playbackRate: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      onended: null as (() => void) | null,
    };
    const context = {
      currentTime: 1,
      state,
      resume: vi.fn().mockResolvedValue(undefined),
      ...(offline ? { startRendering: vi.fn() } : {}),
      sampleRate: 44_100,
      createBufferSource: vi.fn(() => source),
      createGain: vi.fn(() => envelopeGain),
    };
    const trackInput = {} as GainNode;
    const engine = new AudioEngine();
    (engine as unknown as { audioContext: AudioContext }).audioContext = context as unknown as AudioContext;
    (engine as unknown as { masterGain: GainNode }).masterGain = {} as GainNode;
    (engine as unknown as { samples: Map<string, Sample> }).samples = new Map([
      ['snare', {
        id: 'snare',
        name: 'Snare',
        url: '',
        buffer: {} as AudioBuffer,
        playbackGain: 1,
      }],
    ]);
    (engine as unknown as { trackBusManager: { getBusInput: () => GainNode } }).trackBusManager = {
      getBusInput: () => trackInput,
    };

    engine.playSample('snare', 'track-1', 2, 0.12);

    expect(context.resume).toHaveBeenCalledTimes(resumes);
    expect(automationOrder).toEqual(['value:0', 'set:0.0001', 'ramp:1']);
    expect(source.start).toHaveBeenCalledWith(2);
  });
});

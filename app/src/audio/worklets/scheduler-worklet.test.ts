import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkletEvent, WorkletNoteEvent, WorkletSchedulerState, WorkletTrack } from '../scheduler-types';

interface PortHarness {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage: ReturnType<typeof vi.fn>;
}

interface ProcessorHarness {
  port: PortHarness;
  process(): boolean;
}

type ProcessorConstructor = new () => ProcessorHarness;

let Processor: ProcessorConstructor;

class FakeAudioWorkletProcessor {
  readonly port: PortHarness = {
    onmessage: null,
    postMessage: vi.fn(),
  };
}

function state(overrides: Partial<WorkletSchedulerState> = {}): WorkletSchedulerState {
  return {
    tempo: 120,
    swing: 0,
    tracks: [],
    loopRegion: null,
    maxSteps: 128,
    defaultStepCount: 16,
    ...overrides,
  };
}

function stepNotes(processor: ProcessorHarness): WorkletNoteEvent[] {
  return processor.port.postMessage.mock.calls.flatMap(([data]) => {
    const event = data as WorkletEvent;
    return event.type === 'step' ? event.notes ?? [] : [];
  });
}

function startingTrack(id: string): WorkletTrack {
  return {
    id,
    sampleId: 'synth:lead',
    steps: [true, false],
    parameterLocks: [null, null],
    muted: false,
    soloed: false,
    transpose: 0,
    swing: 0,
    stepCount: 2,
  };
}

function start(
  processor: ProcessorHarness,
  schedulerState: WorkletSchedulerState,
  initialStep?: number,
): void {
  processor.port.onmessage?.({
    data: {
      type: 'start',
      state: schedulerState,
      startTime: 0,
      initialStep,
    },
  } as MessageEvent);
}

beforeAll(async () => {
  vi.stubGlobal('AudioWorkletProcessor', FakeAudioWorkletProcessor);
  vi.stubGlobal('currentTime', 0);
  vi.stubGlobal('registerProcessor', (name: string, constructor: ProcessorConstructor) => {
    expect(name).toBe('scheduler-worklet');
    Processor = constructor;
  });

  await import('./scheduler.worklet');
});

afterAll(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  vi.stubGlobal('currentTime', 0);
});

describe('production scheduler worklet', () => {
  it('publishes all voices with their checkpoint and never posts a bare note', () => {
    const processor = new Processor();
    start(processor, state({ tracks: [startingTrack('a'), startingTrack('b')] }));
    processor.process();

    const events = processor.port.postMessage.mock.calls.map(([event]) => event as WorkletEvent);
    expect(events.some(event => event.type === 'note')).toBe(false);
    expect(events.filter(event => event.type === 'step')).toMatchObject([
      { step: 0, totalStepsScheduled: 1, notes: [{ trackId: 'a' }, { trackId: 'b' }] },
      { step: 1, totalStepsScheduled: 2 },
    ]);
  });

  it('leaves a failing step wholly owned by the recovering timer', () => {
    const processor = new Processor();
    const failing = startingTrack('b');
    // Throw while resolving the second voice, after the first has resolved.
    Object.defineProperty(failing, 'steps', { get() { throw new Error('second voice'); } });
    start(processor, state({ tracks: [startingTrack('a'), failing] }));
    expect(() => processor.process()).toThrow('second voice');
    expect(processor.port.postMessage).not.toHaveBeenCalled();
  });

  it('runs the inclusive loop region used by GridState', () => {
    const processor = new Processor();
    start(processor, state({ loopRegion: { start: 4, end: 5 } }));

    expect(processor.process()).toBe(true);
    const steps = processor.port.postMessage.mock.calls
      .map(([event]) => event as { type: string; step?: number })
      .filter((event) => event.type === 'step')
      .map((event) => event.step);

    expect(steps).toEqual([4, 5]);
  });

  it('emits production swing and tied-note timing', () => {
    const processor = new Processor();
    const steps = new Array(128).fill(false) as boolean[];
    const parameterLocks = new Array(128).fill(null) as ({ tie?: boolean } | null)[];
    steps[1] = true;
    steps[2] = true;
    parameterLocks[2] = { tie: true };

    start(processor, state({
      swing: 50,
      tracks: [{
        id: 'track-1',
        sampleId: 'kick',
        steps,
        stepCount: 16,
        muted: false,
        soloed: false,
        transpose: 0,
        swing: 0,
        parameterLocks,
      }],
    }), 1);

    processor.process();
    const notes = stepNotes(processor);

    expect(notes).toHaveLength(1);
    expect(notes[0]?.time).toBeCloseTo(0.03125, 8);
    // Finite sample trigger playback owns its natural/AHD lifetime, so gate
    // percentage does not shorten the complete two-step tied span.
    expect(notes[0]?.duration).toBeCloseTo(0.25, 8);
  });

  it('serializes gate duration and envelope locks into note events', () => {
    const processor = new Processor();
    const steps = new Array(128).fill(false) as boolean[];
    const parameterLocks = new Array(128).fill(null) as ({ attack?: number; decay?: number; release?: number } | null)[];
    steps[0] = true;
    parameterLocks[0] = { attack: 0, decay: .5, release: 2 };
    start(processor, state({
      tracks: [{
        id: 'envelope-track',
        sampleId: 'synth:lead',
        steps,
        stepCount: 16,
        muted: false,
        soloed: false,
        transpose: 0,
        swing: 0,
        gate: 50,
        parameterLocks,
      }],
    }));

    processor.process();
    const [note] = stepNotes(processor);
    expect(note?.duration).toBeCloseTo(.0625, 8);
    expect(note?.envelopeLock).toEqual({ attack: 0, decay: .5, release: 2 });
  });

  it('carries stable MIDI velocity and loop-varying deterministic note gain', () => {
    vi.stubGlobal('currentTime', 0.3);
    const processor = new Processor();
    start(processor, state({
      loopRegion: { start: 0, end: 0 },
      tracks: [{
        id: 'track-humanized',
        sampleId: 'sampled:piano',
        steps: [true],
        stepCount: 1,
        muted: false,
        soloed: false,
        transpose: 0,
        swing: 0,
        parameterLocks: [null],
      }],
    }));

    processor.process();
    const notes = stepNotes(processor);

    expect(notes.length).toBeGreaterThanOrEqual(3);
    expect(notes.slice(0, 3).map(note => note.midiVelocity)).toEqual([90, 90, 90]);
    expect(notes.slice(0, 3).map(note => note.loopIteration)).toEqual([0, 1, 2]);
    expect(new Set(notes.slice(0, 3).map(note => note.noteGain)).size).toBeGreaterThan(1);
    expect(notes.every(note => note.hasExplicitLock === false)).toBe(true);
  });

  it('keeps explicit locks exact across loop iterations', () => {
    vi.stubGlobal('currentTime', 0.3);
    const processor = new Processor();
    start(processor, state({
      loopRegion: { start: 0, end: 0 },
      tracks: [{
        id: 'track-locked',
        sampleId: 'sampled:piano',
        steps: [true],
        stepCount: 1,
        muted: false,
        soloed: false,
        transpose: 0,
        swing: 0,
        parameterLocks: [{ volume: 0.5 }],
      }],
    }));

    processor.process();
    const notes = stepNotes(processor);

    expect(notes.length).toBeGreaterThanOrEqual(3);
    expect(notes.every(note => note.midiVelocity === 64)).toBe(true);
    expect(notes.every(note => note.noteGain === 0.1)).toBe(true);
  });
});

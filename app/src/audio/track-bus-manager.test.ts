import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TrackBusManager } from './track-bus-manager';

/**
 * Phase 25: TrackBusManager Unit Tests
 *
 * Tests the manager that handles all TrackBus instances.
 * Verifies lazy creation, cleanup, and per-track controls.
 */

// Mock AudioContext and related nodes
function createMockGainNode() {
  const node = {
    gain: {
      value: 1,
      setValueAtTime: vi.fn((value: number) => { node.gain.value = value; }),
      linearRampToValueAtTime: vi.fn(),
      setTargetAtTime: vi.fn((value: number) => { node.gain.value = value; }),
    },
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  return node;
}

function createMockStereoPannerNode() {
  const node = {
    pan: {
      value: 0,
      setValueAtTime: vi.fn((value: number) => { node.pan.value = value; }),
      setTargetAtTime: vi.fn((value: number) => { node.pan.value = value; }),
      cancelScheduledValues: vi.fn(),
    },
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  return node;
}

function createMockDynamicsCompressorNode() {
  return {
    threshold: { value: 0 },
    knee: { value: 0 },
    ratio: { value: 0 },
    attack: { value: 0 },
    release: { value: 0 },
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
}

function createMockWaveShaperNode() {
  return {
    curve: null,
    oversample: 'none',
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
}

function createMockAudioContext() {
  return {
    createGain: vi.fn(() => createMockGainNode()),
    createStereoPanner: vi.fn(() => createMockStereoPannerNode()),
    createDynamicsCompressor: vi.fn(() => createMockDynamicsCompressorNode()),
    createWaveShaper: vi.fn(() => createMockWaveShaperNode()),
    currentTime: 0,
  } as unknown as AudioContext;
}

describe('TrackBusManager', () => {
  let context: AudioContext;
  let masterGain: GainNode;

  beforeEach(() => {
    context = createMockAudioContext();
    masterGain = createMockGainNode() as unknown as GainNode;
  });

  it('primes only cold limiters, sharing silent audio and retaining in-flight deadlines', () => {
    const sources: ReturnType<typeof createSource>[] = [];
    function createSource() {
      return {
        offset: { value: 1 }, start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn(),
        onended: null as (() => void) | null,
      };
    }
    const clock = Object.assign(context, {
      currentTime: 2,
      createConstantSource: () => {
        const source = createSource();
        sources.push(source);
        return source;
      },
    });
    const manager = new TrackBusManager(context, masterGain);
    const tracks = [{ id: 'hat' }, { id: 'kick' }];
    const first = manager.primeForPlayback(tracks);
    expect(first).toBeCloseTo(2.06);
    expect(sources).toHaveLength(1);
    expect(sources[0].offset.value).toBe(0);
    expect(sources[0].connect).toHaveBeenCalledTimes(2);
    for (const { id } of tracks) expect(sources[0].connect).toHaveBeenCalledWith(manager.getBusInput(id));
    expect(sources[0].start).toHaveBeenCalledWith(2);
    expect(sources[0].stop).toHaveBeenCalledWith(2.1);

    clock.currentTime = 2.02;
    expect(manager.primeForPlayback(tracks)).toBe(first);
    clock.currentTime = 3;
    sources[0].onended!();
    expect(sources[0].disconnect).toHaveBeenCalledOnce();
    expect(manager.primeForPlayback(tracks)).toBeLessThanOrEqual(clock.currentTime);
    expect(sources).toHaveLength(1);

    manager.removeBus('hat');
    expect(manager.primeForPlayback(tracks)).toBeCloseTo(3.06);
    expect(sources).toHaveLength(2);
    expect(sources[1].connect).toHaveBeenCalledExactlyOnceWith(manager.getBusInput('hat'));
    manager.dispose();
    expect(sources[1].disconnect).toHaveBeenCalledOnce();
    expect(sources[0].disconnect).toHaveBeenCalledOnce();
  });

  describe('initialization', () => {
    it('should start with no buses', () => {
      const manager = new TrackBusManager(context, masterGain);
      expect(manager.getBusCount()).toBe(0);
      expect(manager.getActiveTrackIds()).toEqual([]);
    });
  });

  describe('getOrCreateBus', () => {
    it('should create a bus lazily when first requested', () => {
      const manager = new TrackBusManager(context, masterGain);

      const bus = manager.getOrCreateBus('track-1');
      expect(bus).toBeDefined();
      expect(manager.getBusCount()).toBe(1);
      expect(manager.getActiveTrackIds()).toContain('track-1');
    });

    it('should return same bus for same track ID', () => {
      const manager = new TrackBusManager(context, masterGain);

      const bus1 = manager.getOrCreateBus('track-1');
      const bus2 = manager.getOrCreateBus('track-1');

      expect(bus1).toBe(bus2);
      expect(manager.getBusCount()).toBe(1);
    });

    it('should create separate buses for different tracks', () => {
      const manager = new TrackBusManager(context, masterGain);

      const bus1 = manager.getOrCreateBus('track-1');
      const bus2 = manager.getOrCreateBus('track-2');

      expect(bus1).not.toBe(bus2);
      expect(manager.getBusCount()).toBe(2);
    });
  });

  describe('getBusInput', () => {
    it('should return the input node for a track', () => {
      const manager = new TrackBusManager(context, masterGain);

      const input = manager.getBusInput('track-1');
      expect(input).toBeDefined();
      expect(input).toHaveProperty('gain');
    });
  });

  describe('hasBus', () => {
    it('should return false for non-existent bus', () => {
      const manager = new TrackBusManager(context, masterGain);
      expect(manager.hasBus('track-1')).toBe(false);
    });

    it('should return true for existing bus', () => {
      const manager = new TrackBusManager(context, masterGain);
      manager.getOrCreateBus('track-1');
      expect(manager.hasBus('track-1')).toBe(true);
    });
  });

  describe('volume control', () => {
    it('should set volume for existing bus', () => {
      const manager = new TrackBusManager(context, masterGain);
      manager.getOrCreateBus('track-1');

      manager.setTrackVolume('track-1', 0.5);
      expect(manager.getTrackVolume('track-1')).toBe(0.5);
    });

    it('should return default 1 for non-existent bus', () => {
      const manager = new TrackBusManager(context, masterGain);
      expect(manager.getTrackVolume('track-1')).toBe(1);
    });

    it('should retain volume set before lazy bus creation', () => {
      const manager = new TrackBusManager(context, masterGain);

      manager.setTrackVolume('track-1', 0.25);
      expect(manager.getTrackVolume('track-1')).toBe(0.25);
      expect(manager.hasBus('track-1')).toBe(false);

      const bus = manager.getOrCreateBus('track-1');
      expect(bus.getVolume()).toBe(0.25);
      expect(manager.getTrackVolume('track-1')).toBe(0.25);
    });
  });

  describe('mute control', () => {
    it('should set muted state for existing bus', () => {
      const manager = new TrackBusManager(context, masterGain);
      manager.getOrCreateBus('track-1');

      manager.setTrackMuted('track-1', true);
      expect(manager.isTrackMuted('track-1')).toBe(true);

      manager.setTrackMuted('track-1', false);
      expect(manager.isTrackMuted('track-1')).toBe(false);
    });

    it('should return false for non-existent bus', () => {
      const manager = new TrackBusManager(context, masterGain);
      expect(manager.isTrackMuted('track-1')).toBe(false);
    });
  });

  describe('pan control', () => {
    it('should set pan for existing bus', () => {
      const manager = new TrackBusManager(context, masterGain);
      manager.getOrCreateBus('track-1');

      manager.setTrackPan('track-1', -0.5);
      expect(manager.getTrackPan('track-1')).toBe(-0.5);
    });

    it('should return 0 for non-existent bus', () => {
      const manager = new TrackBusManager(context, masterGain);
      expect(manager.getTrackPan('track-1')).toBe(0);
    });

    it('retains pan set before lazy bus creation and applies it on creation', () => {
      const manager = new TrackBusManager(context, masterGain);

      manager.setTrackPan('track-1', -0.2);
      expect(manager.getTrackPan('track-1')).toBe(-0.2);
      expect(manager.hasBus('track-1')).toBe(false);

      const bus = manager.getOrCreateBus('track-1');
      expect(bus.getPan()).toBe(-0.2);
    });
  });

  describe('removeBus', () => {
    it('should remove an existing bus', () => {
      const manager = new TrackBusManager(context, masterGain);
      manager.getOrCreateBus('track-1');
      expect(manager.getBusCount()).toBe(1);

      manager.removeBus('track-1');
      expect(manager.getBusCount()).toBe(0);
      expect(manager.hasBus('track-1')).toBe(false);
    });

    it('should not throw when removing non-existent bus', () => {
      const manager = new TrackBusManager(context, masterGain);
      expect(() => manager.removeBus('track-1')).not.toThrow();
    });

    it('clears retained volume and pan even when no bus exists', () => {
      const manager = new TrackBusManager(context, masterGain);
      manager.setTrackVolume('track-1', 0.25);
      manager.setTrackPan('track-1', 0.2);
      manager.removeBus('track-1');
      expect(manager.getTrackVolume('track-1')).toBe(1);
      expect(manager.getTrackPan('track-1')).toBe(0);
    });
  });

  describe('dispose', () => {
    it('should dispose all buses', () => {
      const manager = new TrackBusManager(context, masterGain);
      manager.getOrCreateBus('track-1');
      manager.getOrCreateBus('track-2');
      expect(manager.getBusCount()).toBe(2);

      manager.dispose();
      expect(manager.isDisposed()).toBe(true);
      expect(manager.getActiveTrackIds()).toEqual([]);
    });

    it('should throw when accessing after dispose', () => {
      const manager = new TrackBusManager(context, masterGain);
      manager.dispose();

      expect(() => manager.getOrCreateBus('track-1')).toThrow('disposed');
    });

    it('should be idempotent', () => {
      const manager = new TrackBusManager(context, masterGain);
      manager.dispose();
      manager.dispose(); // Should not throw
      expect(manager.isDisposed()).toBe(true);
    });
  });
});

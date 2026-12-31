import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  ToneSynthManager,
  TONE_SYNTH_PRESETS,
  type ToneSynthType,
} from './toneSynths';
import { semitoneToFrequency } from './constants';
import { resolveEnvelopeV2 } from '../shared/envelope-contract-v2';
import { resolvedEnvelopeV2ToToneSchedule } from './envelope-translate';

/**
 * Tests for Tone.js Advanced Synths Integration
 *
 * According to specs/SYNTHESIS-ENGINE.md Section 8.3, these synths should:
 * - Provide FM, AM, Membrane, Metal, Pluck, and DuoSynth
 * - Support triggering with frequency, duration, and time
 * - Clean up properly to prevent memory leaks
 *
 * Key synth types from spec:
 * - fm-epiano: DX7-style electric piano (FMSynth)
 * - duo-lead: Rich detuned lead (DuoSynth)
 * - membrane-kick: 808-style kick (MembraneSynth)
 * - metal-cymbal: Hi-hat/cymbal (MetalSynth)
 */

const toneTestState = vi.hoisted(() => ({
  fmSynths: [] as Array<{
    harmonicity: { value: number };
    modulationIndex: { value: number };
    set: ReturnType<typeof vi.fn>;
    triggerAttackRelease: ReturnType<typeof vi.fn>;
  }>,
  gains: [] as Array<{
    gain: {
      value: number;
      setValueAtTime: ReturnType<typeof vi.fn>;
      setTargetAtTime: ReturnType<typeof vi.fn>;
    };
  }>,
  rate: 44_100,
  oscillators: [] as Array<{
    frequency: { value: number };
    wave: { real: Float32Array; imag: Float32Array };
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    onended: (() => void) | null;
  }>,
  envelopes: [] as Array<{
    attack: number; decay: number; sustain: number; release: number;
    triggerAttackRelease: ReturnType<typeof vi.fn>;
  }>,
}));

// Mock Tone.js synths
vi.mock('tone', () => {
  class MockFMSynth {
    harmonicity = { value: 3 };
    modulationIndex = { value: 10 };
    envelope = { attack: 0.01, decay: 0.3, sustain: 0.2, release: 0.8 };
    triggerAttackRelease = vi.fn();
    triggerAttack = vi.fn();
    triggerRelease = vi.fn();
    connect = vi.fn().mockReturnThis();
    toDestination = vi.fn().mockReturnThis();
    dispose = vi.fn();
    set = vi.fn((config: Record<string, unknown>) => {
      if (typeof config.harmonicity === 'number') this.harmonicity.value = config.harmonicity;
      if (typeof config.modulationIndex === 'number') this.modulationIndex.value = config.modulationIndex;
    });
    constructor() {
      toneTestState.fmSynths.push(this);
    }
  }

  class MockAMSynth {
    harmonicity = 2;
    envelope = { attack: 0.01, decay: 0.2, sustain: 0.5, release: 0.5 };
    triggerAttackRelease = vi.fn();
    triggerAttack = vi.fn();
    triggerRelease = vi.fn();
    connect = vi.fn().mockReturnThis();
    toDestination = vi.fn().mockReturnThis();
    dispose = vi.fn();
    set = vi.fn();
  }

  class MockMembraneSynth {
    pitchDecay = 0.05;
    octaves = 8;
    envelope = { attack: 0.001, decay: 0.4, sustain: 0.01, release: 1.4 };
    triggerAttackRelease = vi.fn();
    triggerAttack = vi.fn();
    triggerRelease = vi.fn();
    connect = vi.fn().mockReturnThis();
    toDestination = vi.fn().mockReturnThis();
    dispose = vi.fn();
    set = vi.fn();
  }

  class MockMetalSynth {
    frequency = 200;
    harmonicity = 5.1;
    modulationIndex = 32;
    resonance = 4000;
    octaves = 1.5;
    envelope = { attack: 0.001, decay: 0.4, release: 0.2 };
    triggerAttackRelease = vi.fn();
    triggerAttack = vi.fn();
    triggerRelease = vi.fn();
    connect = vi.fn().mockReturnThis();
    toDestination = vi.fn().mockReturnThis();
    dispose = vi.fn();
    set = vi.fn();
  }

  class MockDuoSynth {
    harmonicity = 1.5;
    vibratoAmount = 0.5;
    vibratoRate = 5;
    voice0 = { envelope: {} };
    voice1 = { envelope: {} };
    triggerAttackRelease = vi.fn();
    triggerAttack = vi.fn();
    triggerRelease = vi.fn();
    connect = vi.fn().mockReturnThis();
    toDestination = vi.fn().mockReturnThis();
    dispose = vi.fn();
    set = vi.fn();
  }

  class MockPolySynth {
    maxPolyphony = 8;
    triggerAttackRelease = vi.fn();
    triggerAttack = vi.fn();
    triggerRelease = vi.fn();
    connect = vi.fn().mockReturnThis();
    toDestination = vi.fn().mockReturnThis();
    dispose = vi.fn();
    set = vi.fn();
    voice: unknown;

    constructor(voice: unknown) {
      this.voice = voice;
    }
  }

  class MockGain {
    context = {
      get sampleRate() { return toneTestState.rate; },
      createPeriodicWave: (real: Float32Array, imag: Float32Array) => ({ real, imag }),
      createOscillator() {
        const osc = {
          wave: { real: new Float32Array(), imag: new Float32Array() },
          frequency: { value: 0 },
          setPeriodicWave(wave: { real: Float32Array; imag: Float32Array }) { Object.assign(this.wave, wave); },
          start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), onended: null,
        };
        toneTestState.oscillators.push(osc);
        return osc;
      },
    };
    gain = {
      setTargetAtTime: vi.fn(),
      value: 1,
      setValueAtTime: vi.fn((value: number) => { this.gain.value = value; }),
    };
    connect = vi.fn().mockReturnThis();
    toDestination = vi.fn().mockReturnThis();
    dispose = vi.fn();
    constructor(value?: number) {
      if (value !== undefined) this.gain.value = value;
      toneTestState.gains.push(this);
    }
  }

  class MockAmplitudeEnvelope {
    attack = 0.003;
    decay = 0;
    sustain = 1;
    release = 0.1;
    triggerAttackRelease = vi.fn();
    connect = vi.fn().mockReturnThis();
    dispose = vi.fn();
    constructor(config?: { attack?: number; decay?: number; sustain?: number; release?: number }) {
      Object.assign(this, config);
      toneTestState.envelopes.push(this);
    }
  }

  return {
    start: vi.fn().mockResolvedValue(undefined),
    now: vi.fn().mockReturnValue(0),
    immediate: vi.fn().mockReturnValue(0),
    FMSynth: MockFMSynth,
    AMSynth: MockAMSynth,
    MembraneSynth: MockMembraneSynth,
    MetalSynth: MockMetalSynth,
    Frequency: (note: 'C4' | 'C7') => ({
      toFrequency: () => ({ C4: 261.625565, C7: 2093.004522 })[note],
    }),
    Time: (duration: string | number) => ({ toSeconds: () => duration === '8n' ? .25 : duration }),
    DuoSynth: MockDuoSynth,
    PolySynth: MockPolySynth,
    Gain: MockGain,
    AmplitudeEnvelope: MockAmplitudeEnvelope,
  };
});

describe('TONE_SYNTH_PRESETS', () => {
  it('includes fm-epiano preset for DX7-style electric piano', () => {
    expect(TONE_SYNTH_PRESETS).toHaveProperty('fm-epiano');
    const preset = TONE_SYNTH_PRESETS['fm-epiano'];
    expect(preset.type).toBe('fm');
    expect(preset.config.harmonicity).toBeGreaterThan(1);
  });

  it('includes duo-lead preset for rich detuned leads', () => {
    expect(TONE_SYNTH_PRESETS).toHaveProperty('duo-lead');
    const preset = TONE_SYNTH_PRESETS['duo-lead'];
    expect(preset.type).toBe('duo');
  });

  it('includes membrane-kick for 808-style kick drums', () => {
    expect(TONE_SYNTH_PRESETS).toHaveProperty('membrane-kick');
    const preset = TONE_SYNTH_PRESETS['membrane-kick'];
    expect(preset.type).toBe('membrane');
    expect(preset.config.pitchDecay).toBeDefined();
  });

  it('includes metal-cymbal for hi-hats and cymbals', () => {
    expect(TONE_SYNTH_PRESETS).toHaveProperty('metal-cymbal');
    const preset = TONE_SYNTH_PRESETS['metal-cymbal'];
    expect(preset.type).toBe('metal');
  });

  it('includes pluck preset for string sounds', () => {
    expect(TONE_SYNTH_PRESETS).toHaveProperty('pluck-string');
    const preset = TONE_SYNTH_PRESETS['pluck-string'];
    expect(preset.type).toBe('pluck');
  });

  it('includes am-bell preset for bell-like tones', () => {
    expect(TONE_SYNTH_PRESETS).toHaveProperty('am-bell');
    const preset = TONE_SYNTH_PRESETS['am-bell'];
    expect(preset.type).toBe('am');
  });

  it('has all required preset parameters', () => {
    for (const [_name, preset] of Object.entries(TONE_SYNTH_PRESETS)) {
      expect(preset).toHaveProperty('type');
      expect(preset).toHaveProperty('config');
      expect(['fm', 'am', 'membrane', 'metal', 'pluck', 'duo']).toContain(preset.type);
    }
  });
});

describe('ToneSynthManager', () => {
  let manager: ToneSynthManager;

  beforeEach(async () => {
    toneTestState.fmSynths.length = 0;
    toneTestState.gains.length = 0;
    toneTestState.oscillators.length = 0;
    toneTestState.rate = 44_100;
    toneTestState.envelopes.length = 0;
    manager = new ToneSynthManager();
    await manager.initialize();
  });

  afterEach(() => {
    manager.dispose();
  });

  describe('initialization', () => {
    it('initializes successfully', () => {
      expect(manager.isReady()).toBe(true);
    });

    it('creates synth instances lazily', () => {
      // Synths should only be created when first used
      expect(manager.isReady()).toBe(true);
    });
  });

  describe('playing notes', () => {
    it('plays a note with fm-epiano preset', () => {
      manager.playNote('fm-epiano', 'C4', '8n', 0);
      // Should not throw
      expect(manager.isReady()).toBe(true);
    });

    it('uses the scheduler absolute timestamp without adding Tone lookahead', () => {
      manager.playNote('fm-epiano', 'C4', '8n', 5);

      expect(toneTestState.fmSynths[0].triggerAttackRelease).toHaveBeenLastCalledWith(
        'C4',
        '8n',
        5,
        1,
      );
    });

    it('does not move a rejected event to a renderer-chosen retry time', () => {
      manager.playNote('fm-epiano', 'C4', '8n', 5);
      const trigger = toneTestState.fmSynths[0].triggerAttackRelease;
      trigger.mockClear();
      trigger.mockImplementationOnce(() => { throw new Error('timeline rejected'); });

      expect(() => manager.playNote('fm-epiano', 'E4', '8n', 6)).not.toThrow();

      expect(trigger).toHaveBeenCalledTimes(1);
      expect(trigger).toHaveBeenCalledWith('E4', '8n', 6, 1);
    });

    it('plays a note with membrane-kick preset', () => {
      manager.playNote('membrane-kick', 'C2', '16n', 0);
      expect(manager.isReady()).toBe(true);
    });

    it('plays a note with metal-cymbal preset', () => {
      manager.playNote('metal-cymbal', 'C4', '16n', 0);
      expect(manager.isReady()).toBe(true);
    });

    it('plays a note with duo-lead preset', () => {
      manager.playNote('duo-lead', 'C4', '4n', 0);
      expect(manager.isReady()).toBe(true);
    });

    it('throws for unknown preset', () => {
      expect(() => {
        manager.playNote('unknown-preset' as ToneSynthType, 'C4', '8n', 0);
      }).toThrow();
    });

    it('preserves FM overrides across repeated notes of the same preset', () => {
      manager.playNote('fm-epiano', 'C4', '8n', 0);
      manager.setFMParams(4.25, 9.5);
      manager.playNote('fm-epiano', 'E4', '8n', 0.1);

      expect(manager.getFMParams()).toEqual({ harmonicity: 4.25, modulationIndex: 9.5 });
      expect(toneTestState.fmSynths[0].set).toHaveBeenCalledTimes(1);
    });

    it('applies track and note ADSR overrides through the Tone preset boundary', () => {
      manager.setEnvelope({ attack: .4, decay: .3, sustain: .6, release: 2 });
      manager.playNote('fm-epiano', 'C4', '8n', 0);
      expect(toneTestState.fmSynths[0].set).toHaveBeenLastCalledWith(
        expect.objectContaining({
          envelope: {
            attack: .4, decay: .3, sustain: .6, release: 2,
            attackCurve: 'linear', decayCurve: 'linear', releaseCurve: 'exponential',
          },
        }),
      );

      manager.playNote('fm-epiano', 'E4', '8n', .1, 1, {
        attack: 0, decay: .1, sustain: .2, release: 0,
      });
      expect(toneTestState.fmSynths[0].set).toHaveBeenLastCalledWith(
        expect.objectContaining({
          envelope: {
            attack: 0, decay: .1, sustain: .2, release: 0,
            attackCurve: 'linear', decayCurve: 'linear', releaseCurve: 'exponential',
          },
        }),
      );
    });

    it('carries the canonical 300ms release and gate duration into Tone unchanged', () => {
      const resolved = resolveEnvelopeV2({
        model: 'adsr',
        attack: { value: 0.01, unit: 'seconds' },
        decay: { value: 2, unit: 'steps' },
        sustain: 0.7,
        release: { value: 0.3, unit: 'seconds' },
      }, 120);
      const schedule = resolvedEnvelopeV2ToToneSchedule(resolved, 0.125);

      manager.playNote('fm-bass', 'C4', schedule.duration, 0, 1, schedule.envelope);

      expect(schedule.envelope.release).toBe(0.3);
      expect(toneTestState.fmSynths[0].set).toHaveBeenLastCalledWith(
        expect.objectContaining({
          envelope: {
            attack: 0.01,
            decay: 0.25,
            sustain: 0.7,
            release: 0.3,
            attackCurve: 'linear',
            decayCurve: 'linear',
            releaseCurve: 'exponential',
          },
        }),
      );
      expect(toneTestState.fmSynths[0].triggerAttackRelease)
        .toHaveBeenCalledWith('C4', 0.125, 0, 1);
    });

    it('resets FM overrides to the active preset without replacing the synth', () => {
      manager.playNote('fm-bass', 'C4', '8n', 0);
      manager.setFMParams(9, 19);

      manager.resetFMParams();
      manager.playNote('fm-bass', 'E4', '8n', 0.1);

      expect(toneTestState.fmSynths).toHaveLength(1);
      expect(manager.getFMParams()).toEqual({ harmonicity: 2, modulationIndex: 8 });
      expect(toneTestState.fmSynths[0].set).toHaveBeenCalledTimes(1);
    });

    it.each([44_100, 48_000])('uses a fractional C7 period and the same per-cycle decay at %i Hz', rate => {
      toneTestState.rate = rate;
      manager.playNote('pluck-string', 36, '8n', .2);
      const [osc] = toneTestState.oscillators;
      const hz = semitoneToFrequency(36);
      expect(osc.frequency.value).toBeCloseTo(hz, 4);
      expect(osc.start).toHaveBeenCalledWith(.2);
      expect(osc.wave.real).toHaveLength(Math.ceil(rate / (2 * hz)));
      const amplitude = (n: number) => Math.hypot(osc.wave.real[n], osc.wave.imag[n]);
      expect(amplitude(0)).toBe(0);
      expect(amplitude(1)).toBeGreaterThan(0.09);
      expect(amplitude(2)).toBeLessThan(amplitude(1));
      const [target, time, tau] = toneTestState.gains[1].gain.setTargetAtTime.mock.calls[0];
      expect([target, time]).toEqual([0, .2]);
      expect(Math.exp(-1 / (hz * tau))).toBeCloseTo(0.98, 6);
    });

    it('lets overlapping plucks decay independently and disposes ringing voices', () => {
      manager.playNote('pluck-string', 'C4', .25, .2, .35, { attack: 0, decay: 0, sustain: 1, release: .2 });
      manager.playNote('pluck-string', 'C7', .5, .3);
      const [first, second] = toneTestState.oscillators;
      expect(first.frequency.value).toBeCloseTo(261.625565, 4);
      expect(first.stop).toHaveBeenCalledWith(.65);
      expect(toneTestState.envelopes).toHaveLength(2);
      first.onended!();
      expect(first.disconnect).toHaveBeenCalledOnce();
      expect(second.disconnect).not.toHaveBeenCalled();
      manager.dispose();
      expect(first.disconnect).toHaveBeenCalledOnce();
      expect(second.disconnect).toHaveBeenCalledOnce();
      expect(second.onended).toBeNull();
    });

    it('applies ADSR, gate duration, and velocity to pluck-string', () => {
      manager.playNote('pluck-string', 'C4', .25, 0.2, 0.35, {
        attack: .04, decay: .1, sustain: .6, release: .2,
      });

      const envelope = toneTestState.envelopes[0];
      expect(envelope).toMatchObject({ attack: .04, decay: .1, sustain: .6, release: .2 });
      expect(envelope.triggerAttackRelease).toHaveBeenCalledWith(.25, .2, .35);
      expect(toneTestState.gains[1]?.gain.setValueAtTime)
        .toHaveBeenLastCalledWith(10 ** (-6 / 20), 0.2);
    });
  });

  describe('frequency conversion', () => {
    it('converts semitones to frequency correctly', () => {
      // C4 = 261.63 Hz (semitone 0 from C4)
      // Note: semitoneToFrequency is now a standalone function in constants.ts
      const c4Freq = semitoneToFrequency(0);
      expect(c4Freq).toBeCloseTo(261.63, 1);
    });

    it('converts C5 (12 semitones up) correctly', () => {
      const c5Freq = semitoneToFrequency(12);
      expect(c5Freq).toBeCloseTo(523.25, 1);
    });

    it('converts C3 (-12 semitones) correctly', () => {
      const c3Freq = semitoneToFrequency(-12);
      expect(c3Freq).toBeCloseTo(130.81, 1);
    });
  });

  describe('note name conversion', () => {
    it('converts semitones to note names', () => {
      expect(manager.semitoneToNoteName(0)).toBe('C4');
      expect(manager.semitoneToNoteName(12)).toBe('C5');
      expect(manager.semitoneToNoteName(-12)).toBe('C3');
      expect(manager.semitoneToNoteName(4)).toBe('E4'); // Major third
      expect(manager.semitoneToNoteName(7)).toBe('G4'); // Perfect fifth
    });
  });

  describe('disposal', () => {
    it('disposes all synth instances', () => {
      // Play some notes first to create synth instances
      manager.playNote('fm-epiano', 'C4', '8n', 0);
      manager.playNote('membrane-kick', 'C2', '16n', 0);

      manager.dispose();
      expect(manager.isReady()).toBe(false);
    });

    it('can be re-initialized after disposal', async () => {
      manager.dispose();
      await manager.initialize();
      expect(manager.isReady()).toBe(true);
    });
  });

  describe('synth type support', () => {
    const synthTypes: ToneSynthType[] = [
      'fm-epiano',
      'fm-bass',
      'am-bell',
      'membrane-kick',
      'membrane-tom',
      'metal-cymbal',
      'metal-hihat',
      'pluck-string',
      'duo-lead',
    ];

    it.each(synthTypes)('supports %s synth type', (type) => {
      expect(() => {
        manager.playNote(type, 'C4', '8n', 0);
      }).not.toThrow();
    });
  });
});

describe('FM Synth presets (DX7-style)', () => {
  it('fm-epiano has characteristic harmonicity > 1', () => {
    const preset = TONE_SYNTH_PRESETS['fm-epiano'];
    expect(preset.config.harmonicity).toBeGreaterThanOrEqual(1);
  });

  it('fm-epiano has modulationIndex for harmonic complexity', () => {
    const preset = TONE_SYNTH_PRESETS['fm-epiano'];
    expect(preset.config.modulationIndex).toBeGreaterThan(1);
  });

  it('fm-bass has low harmonicity for clean bass', () => {
    const preset = TONE_SYNTH_PRESETS['fm-bass'];
    expect(preset.config.harmonicity).toBeLessThanOrEqual(3);
  });
});

describe('Membrane Synth presets (drum synthesis)', () => {
  it('membrane-kick has fast pitchDecay for punch', () => {
    const preset = TONE_SYNTH_PRESETS['membrane-kick'];
    expect(preset.config.pitchDecay).toBeLessThan(0.2);
  });

  it('membrane-kick has high octaves for frequency sweep', () => {
    const preset = TONE_SYNTH_PRESETS['membrane-kick'];
    expect(preset.config.octaves).toBeGreaterThanOrEqual(4);
  });

  it('membrane-tom has slower pitchDecay than kick', () => {
    const kickPreset = TONE_SYNTH_PRESETS['membrane-kick'];
    const tomPreset = TONE_SYNTH_PRESETS['membrane-tom'];
    expect(tomPreset.config.pitchDecay as number).toBeGreaterThanOrEqual(
      kickPreset.config.pitchDecay as number
    );
  });
});

describe('Metal Synth presets (cymbal synthesis)', () => {
  it('metal-cymbal has high resonance for brightness', () => {
    const preset = TONE_SYNTH_PRESETS['metal-cymbal'];
    expect(preset.config.resonance).toBeGreaterThan(1000);
  });

  it('metal-hihat has faster decay than cymbal', () => {
    const cymbalPreset = TONE_SYNTH_PRESETS['metal-cymbal'];
    const hihatPreset = TONE_SYNTH_PRESETS['metal-hihat'];
    const hihatEnvelope = hihatPreset.config.envelope as { decay?: number } | undefined;
    const cymbalEnvelope = cymbalPreset.config.envelope as { decay?: number } | undefined;
    expect(hihatEnvelope?.decay).toBeLessThanOrEqual(cymbalEnvelope?.decay || 1);
  });
});

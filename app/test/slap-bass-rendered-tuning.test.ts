import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import manifest from '../public/instruments/slap-bass/manifest.json';
import { observeBass } from '../scripts/matrix-pitch-evidence';
import { mixToMono } from '../scripts/sample-quality-core';
import { renderCorrection } from '../scripts/sample-tuning-check';
import { midiToFrequency } from '../src/audio/instrument-ranges';
import { sampleCache } from '../src/audio/lru-sample-cache';
import { nearestSampleNote } from '../src/audio/sample-selection';
import { SampledInstrument } from '../src/audio/sampled-instrument';
import { requireOfflineAudio } from '../src/test/session-render';

afterEach(() => {
  vi.unstubAllGlobals();
  sampleCache.clear();
});

it.each([44_100, 48_000])('corrects all Slap Bass E2 and C4 loud strikes without detuning soft ones at %i Hz', async rate => {
  const { OfflineAudioContext } = await requireOfflineAudio();
  const context = new OfflineAudioContext(2, rate, rate);
  vi.stubGlobal('fetch', async (url: string) => new Response(Uint8Array.from(readFileSync('public' + url.split('?')[0]))));
  const instrument = new SampledInstrument(manifest.id, '/instruments');
  instrument.initialize(context as unknown as AudioContext, context.destination as unknown as AudioNode);
  await instrument.ensureLoaded();
  expect(await instrument.waitForBackgroundLoad()).toBe('complete');
  const roots = manifest.samples.map(s => s.note);
  for (const [root, correction, first, last] of [[40, -57, 39, 43], [60, -18, 59, 64]]) {
    const notes = Array.from({ length: 45 }, (_, i) => 28 + i).filter(note => nearestSampleNote(roots, note) === root);
    expect(notes).toEqual(Array.from({ length: last - first + 1 }, (_, i) => first + i));
    for (const midi of notes) {
      const play = (velocity: number) => instrument.playNote(midi + '-' + velocity, midi, 0, .65, 1, velocity)!;
      const soft = play(40);
      const loud = play(90);
      const semitones = midi - root;
      expect(soft.playbackRate.value).toBeCloseTo(2 ** (semitones / 12), 6);
      expect(loud.playbackRate.value).toBeCloseTo(2 ** (semitones / 12 + correction / 1200), 6);
      expect(loud.buffer).not.toBe(soft.buffer);
      // Replay the same attack at the previous and actual production rates.
      expect(loud.buffer?.sampleRate).toBe(rate);
      const attack = loud.buffer as unknown as Parameters<typeof renderCorrection>[0];
      const error = async (cents: number) => {
        const pcm = mixToMono(await renderCorrection(attack, cents));
        const audible = (value: number) => Math.abs(value) > 0.001;
        const fit = observeBass(pcm.subarray(pcm.findIndex(audible), pcm.findLastIndex(audible) + 1), rate);
        expect(fit?.confidence, 'MIDI ' + midi).toBeGreaterThanOrEqual(.8);
        // Growlybass sounds one octave below its written note.
        return 1200 * Math.log2(fit!.hz / midiToFrequency(midi - 12));
      };
      const before = await error(semitones * 100);
      const after = await error(1200 * Math.log2(loud.playbackRate.value));
      expect(Math.abs(after - before - correction), 'applied correction at ' + midi).toBeLessThan(1.5);
      expect(Math.abs(after), 'MIDI ' + midi).toBeLessThan(6);
      expect(Math.abs(after)).toBeLessThan(Math.abs(before));
    }
  }
  instrument.dispose();
});

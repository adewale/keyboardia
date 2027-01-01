import { describe, expect, it } from 'vitest';
import { INSTRUMENT_GROUPS } from './instrument-catalog';
import { recommendedTrackTranspose } from './track-transpose';
import { getInaudibleWarning, getInstrumentRange } from '../audio/instrument-ranges';
import { SCHEDULER_BASE_MIDI_NOTE } from '../audio/constants';
import { MAX_TRANSPOSE, MIN_TRANSPOSE } from './constants';

describe('recommendedTrackTranspose', () => {
  it('keeps every untuned step within its instrument range and the transpose control', () => {
    for (const group of Object.values(INSTRUMENT_GROUPS)) {
      for (const { id } of group.instruments) {
        const transpose = recommendedTrackTranspose(id);
        const note = SCHEDULER_BASE_MIDI_NOTE + transpose;
        const range = getInstrumentRange(id);
        expect(note, id).toBeGreaterThanOrEqual(range.optimalMin ?? range.minMidi);
        expect(note, id).toBeLessThanOrEqual(range.optimalMax ?? range.maxMidi);
        expect(transpose, id).toBeGreaterThanOrEqual(MIN_TRANSPOSE);
        expect(transpose, id).toBeLessThanOrEqual(MAX_TRANSPOSE);
        if (group === INSTRUMENT_GROUPS.bass) {
          const sub = ['subbass', 'synth:sub', 'advanced:sub-bass'].includes(id);
          expect(note, id).toBe(sub ? 36 : 48);
        } else {
          expect(note, id).toBe(id === 'tone:membrane-kick' ? 36 : 60);
        }
      }
    }
  });

  it('computes laptop speaker warnings at the actual sub-bass register', () => {
    for (const id of ['subbass', 'synth:sub', 'advanced:sub-bass', 'tone:membrane-kick']) {
      expect(getInaudibleWarning(id, recommendedTrackTranspose(id))).toContain('65 Hz');
      expect(getInaudibleWarning(id, 0)).toBeNull();
    }
  });

  it.each(['recording-123', 'slice-123-0', 'mic:bass', 'unknown', 'constructor'])(
    'keeps unknown or user-recorded %s at its natural pitch', id => {
      expect(recommendedTrackTranspose(id)).toBe(0);
    },
  );
});

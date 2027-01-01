import { INSTRUMENT_GROUPS } from './instrument-catalog';

/**
 * A new, untouched track plays MIDI 60 plus transpose. This includes the
 * procedural bass voices, which now generate their octave banks from C4.
 * Never apply this recommendation when loading or changing an existing track.
 */
export function recommendedTrackTranspose(sampleId: string): number {
  if (sampleId === 'subbass' || sampleId === 'synth:sub' ||
      sampleId === 'advanced:sub-bass' || sampleId === 'tone:membrane-kick') {
    return -24; // C2
  }
  return INSTRUMENT_GROUPS.bass.instruments.some(({ id }) => id === sampleId) ? -12 : 0;
}

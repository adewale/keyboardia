/** Signed semitones with a true minus, `+0` at rest: the row's chip and the dock's readout. */
export function formatTranspose(transpose: number): string {
  if (!Number.isFinite(transpose) || transpose === 0) return '+0';
  return transpose > 0 ? `+${transpose}` : `−${Math.abs(transpose)}`;
}

/** The transpose a track accepts, in semitones either side of its base. */
export const TRANSPOSE_LIMIT = 24;

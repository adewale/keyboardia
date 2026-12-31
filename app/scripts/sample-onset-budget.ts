/**
 * Subtract the decoded onset and the playback offset on a common clock.
 * Converting the offset back to floating-point milliseconds before subtraction
 * can turn an exact 5 ms margin into 5.0000000000000036 ms. One nanosecond
 * is less than 1/20,000 of a frame at either supported sample rate.
 */
export function remainingOnsetNs(leadingMs: number, startSeconds: number): number {
  return Math.max(0, Math.round(leadingMs * 1e6) - Math.round(startSeconds * 1e9));
}

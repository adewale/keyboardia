// A queued note can arrive after freeze, or before a pending suspend()
// finishes. Only the engine restoring that page may restart its clock.
const parked = new WeakSet<AudioContext>();

export function setAudioContextParked(context: AudioContext, value: boolean): void {
  if (value) parked.add(context);
  else parked.delete(context);
}

export function canResumeAudioContext(context: AudioContext): boolean {
  return !('startRendering' in context) && context.state !== 'closed' && !parked.has(context);
}

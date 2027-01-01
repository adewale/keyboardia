import { logger } from '../utils/logger';

// Only synchronous startup dispatch can leave a partial chord behind if the
// next renderer throws. Optional calls avoid allocating callbacks while playing.
export let onStartFailure: ((cancel: () => void) => void) | undefined;

export function startScheduling(scheduler: { stop(): void }, begin: () => void): void {
  const outer = onStartFailure;
  const pending: (() => void)[] = [];
  onStartFailure = cancel => pending.push(cancel);
  try {
    begin();
  } catch (error) {
    onStartFailure = outer;
    pending.push(() => scheduler.stop());
    for (const cancel of pending.reverse()) {
      try {
        cancel();
      } catch (cleanupError) {
        logger.audio.warn('Failed to cancel playback startup', cleanupError);
      }
    }
    throw error;
  } finally {
    onStartFailure = outer;
  }
}

/** What the copy status line (CopyStatus.tsx) can say. */
export type CopyStatusMessage =
  | { kind: 'copying'; source: string }
  | { kind: 'pasted'; source: string; target: string }
  | { kind: 'cancelled' };

/** A message shown once copy mode has ended. */
export type CopyResultMessage = Exclude<CopyStatusMessage, { kind: 'copying' }>;

/** How long a result stays up before the line clears, in ms. */
export const COPY_STATUS_RESULT_MS: Record<CopyResultMessage['kind'], number> = {
  pasted: 4000,
  cancelled: 2500,
};

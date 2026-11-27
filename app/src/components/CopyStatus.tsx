/**
 * The copy status line (specs/PIANO-ROLL-DOCK.md, Row access, copy and
 * compatibility). It sits at the transport's lower edge, where it is on
 * screen whichever row started the copy, and says what copy mode is waiting
 * for: it names the source and explains Paste, Copy-again and Escape. After a
 * paste or a cancel it confirms what happened, briefly.
 *
 * A polite live region, always in the document so its first message is
 * announced; empty, it shows nothing and takes no space.
 */
import { Copy, Paste } from '../icons';
import './CopyStatus.css';

export type CopyStatusMessage =
  | { kind: 'copying'; source: string }
  | { kind: 'pasted'; source: string; target: string }
  | { kind: 'cancelled' };

/** How long a result stays up before the line clears, in ms. */
export const COPY_STATUS_RESULT_MS: Record<'pasted' | 'cancelled', number> = {
  pasted: 4000,
  cancelled: 2500,
};

export function CopyStatus({ message }: { message: CopyStatusMessage | null }) {
  return (
    <div className="copy-status-anchor">
      <span className="copy-status" role="status" aria-live="polite" data-kind={message?.kind} data-testid="copy-status">
        {message?.kind === 'copying' && (
          <>
            <Copy size={14} aria-hidden="true" />
            <span>Copying <b>{message.source}</b>. Press Paste on another row; Copy again or Esc cancels.</span>
          </>
        )}
        {message?.kind === 'pasted' && (
          <>
            <Paste size={14} aria-hidden="true" />
            <span>Pasted <b>{message.source}</b> into <b>{message.target}</b>.</span>
          </>
        )}
        {message?.kind === 'cancelled' && (
          <>
            <Copy size={14} aria-hidden="true" />
            <span>Copy cancelled.</span>
          </>
        )}
      </span>
    </div>
  );
}

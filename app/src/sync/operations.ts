import { parseEditId } from '../shared/message-types';

// The save queue and socket must agree on which local edits a grid contains.
// Track only the unacknowledged edits of each session in insertion order.
const pending = new Map<string, Set<string>>();

export function newEditorId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('');
}

export function registerEdit(sessionId: string, id: string): void {
  if (!id.startsWith('G')) return;
  let ids = pending.get(sessionId);
  if (!ids) pending.set(sessionId, (ids = new Set()));
  ids.add(id);
}

export function retireEdit(sessionId: string, id: string): void {
  const ids = pending.get(sessionId);
  if (ids?.delete(id) && !ids.size) pending.delete(sessionId);
}

export function hasPendingGrid(sessionId: string): boolean {
  return pending.has(sessionId);
}

export function captureGridEdits(sessionId: string): string[] {
  const ids = pending.get(sessionId);
  if (!ids) return [];
  const ranges = new Map<string, string[]>();
  for (const id of ids) {
    const stream = id.slice(0, id.indexOf('.'));
    const range = ranges.get(stream);
    if (range) range[1] = id;
    else ranges.set(stream, [id]);
  }
  return [...ranges.values()].flat();
}

export function isCovered(id: string, resolved: readonly string[]): boolean {
  const edit = parseEditId(id);
  return (
    !!edit &&
    resolved.some((value) => {
      const other = parseEditId(value);
      return other?.stream === edit.stream && other.seq >= edit.seq;
    })
  );
}

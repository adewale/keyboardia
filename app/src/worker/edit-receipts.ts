import { parseEditId } from '../shared/message-types';

const MAX_STREAMS = 128;
type Range = [stream: string, first: number, last: number];
export interface RejectedEdits { revision: number; ranges: Range[] }

export function isGridReceiptList(ids: unknown): ids is string[] {
  return Array.isArray(ids) && ids.length <= MAX_STREAMS &&
    ids.every(id => parseEditId(id)?.stream.startsWith('G'));
}

// An ordered stream can be summarized by its latest resolved command.
// Title and grid streams are separate because a grid save never commits a title.
export class EditReceipts {
  private readonly latest = new Map<string, number>();
  private rejected?: RejectedEdits;

  restore(ids: string[], rejected?: RejectedEdits) {
    this.record(ids);
    this.rejected = rejected;
  }

  snapshot(): string[] {
    return Array.from(this.latest, ([stream, seq]) => stream + '.' + seq);
  }

  covers(id: string): boolean {
    const edit = parseEditId(id);
    return !!edit && (this.latest.get(edit.stream) ?? 0) >= edit.seq;
  }

  // Persist the returned delta alongside the state and revision in one put.
  record(ids: readonly string[]): { resolvedEditIds?: string[] } {
    let changed = false;
    for (const id of ids) {
      const edit = parseEditId(id);
      if (!edit || (this.latest.get(edit.stream) ?? 0) >= edit.seq) continue;
      this.latest.delete(edit.stream);
      this.latest.set(edit.stream, edit.seq);
      if (this.latest.size > MAX_STREAMS) this.latest.delete(this.latest.keys().next().value!);
      changed = true;
    }
    return changed ? { resolvedEditIds: this.snapshot() } : {};
  }

  // A rejection leaves the revision unchanged. An HTTP save captured before
  // that rejection may arrive afterwards, even following object eviction.
  reject(id: string, revision: number) {
    const edit = parseEditId(id);
    const delta = this.record([id]);
    if (!edit || !edit.stream.startsWith('G') || !delta.resolvedEditIds) return delta;
    if (this.rejected?.revision !== revision) this.rejected = { revision, ranges: [] };
    const ranges = this.rejected.ranges;
    const prior = ranges.findIndex(([stream]) => stream === edit.stream);
    const first = prior < 0 ? edit.seq : ranges.splice(prior, 1)[0][1];
    ranges.push([edit.stream, first, edit.seq]);
    if (ranges.length > MAX_STREAMS) ranges.shift();
    return { ...delta, rejectedEdits: this.rejected };
  }

  conflicts(ids: readonly string[], revision: number): boolean {
    if (!ids.length || this.rejected?.revision !== revision) return false;
    const captured = new Map<string, Range>();
    for (const id of ids) {
      const edit = parseEditId(id);
      if (!edit) continue;
      const { stream, seq } = edit;
      const prior = captured.get(stream);
      if (prior) {
        prior[1] = Math.min(prior[1], seq);
        prior[2] = Math.max(prior[2], seq);
      } else captured.set(stream, [stream, seq, seq]);
    }
    return this.rejected.ranges.some(([stream, first, last]) => {
      const range = captured.get(stream);
      return range && range[1] <= last && first <= range[2];
    });
  }
}

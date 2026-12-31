import { expect, it } from 'vitest';
import { EditReceipts, isGridReceiptList } from './edit-receipts';

const stream = (n: number) => 'G' + n.toString(16).padStart(24, '0') + '.';

it('keeps the latest 128 streams by progress, with no history growth per command', () => {
  const receipts = new EditReceipts();
  for (let i = 0; i < 128; i++) receipts.record([stream(i) + 1]);
  receipts.record([stream(0) + 99, stream(128) + 1]);
  expect(receipts.snapshot()).toHaveLength(128);
  expect(receipts.covers(stream(0) + 98)).toBe(true);
  expect(receipts.covers(stream(0) + 100)).toBe(false);
  expect(receipts.covers(stream(1) + 1)).toBe(false);
  expect(receipts.covers(stream(2) + 1)).toBe(true);
  expect(receipts.record([stream(0) + 1])).toEqual({});
});

it('accepts only bounded, well-formed grid ranges and never a name or transport sequence', () => {
  expect(isGridReceiptList([stream(42) + 1])).toBe(true);
  for (const invalid of [null, 7, [stream(1) + 0], ['N' + 'a'.repeat(24) + '.1'],
    [stream(1) + '9007199254740992'], Array(129).fill(stream(1) + 1)]) {
    expect(isGridReceiptList(invalid)).toBe(false);
  }
});

it('survives wake, detects interior rejections and leaves a fresh range writable', () => {
  const before = new EditReceipts();
  const first = stream(1);
  before.reject(first + 2, 7);
  const checkpoint = before.reject(first + 4, 7);
  const after = new EditReceipts();
  if (!('rejectedEdits' in checkpoint)) throw new Error('missing rejection checkpoint');
  after.restore(before.snapshot(), checkpoint.rejectedEdits);
  expect(after.conflicts([first + 5, first + 1], 7)).toBe(true);
  expect(after.conflicts([first + 5], 7)).toBe(false);
  expect(after.conflicts([stream(2) + 2], 7)).toBe(false);
  expect(after.conflicts([first + 2], 8)).toBe(false);
});

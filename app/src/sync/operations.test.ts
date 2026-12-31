import { describe, expect, it } from 'vitest';
import {
  captureGridEdits,
  hasPendingGrid,
  isCovered,
  newEditorId,
  registerEdit,
  retireEdit,
} from './operations';
import { parseEditId } from '../shared/message-types';

describe('ordered edit receipts', () => {
  it('keeps capture boundaries separate for each editor, room and title', () => {
    const first = 'G' + newEditorId();
    const other = 'G' + newEditorId();
    const rename = 'N' + first.slice(1) + '.4';
    const ids = [first + '.2', other + '.3', first + '.5', first + '.6'];
    for (const id of [...ids, rename]) registerEdit('session', id);
    expect(captureGridEdits('session')).toEqual([ids[0], ids[3], ids[1]]);
    expect(hasPendingGrid('other')).toBe(false);
    retireEdit('session', ids[0]);
    expect(captureGridEdits('session')).toEqual([ids[1], ids[2], ids[3]]);
    for (const id of ids) retireEdit('session', id);
    expect(hasPendingGrid('session')).toBe(false);
    expect(captureGridEdits('session')).toEqual([]);
  });

  it('never resolves another editor or a later operation through a shared sequence number', () => {
    const editor = newEditorId();
    const stream = 'G' + editor;
    const receipt = [stream + '.10'];
    expect(isCovered(stream + '.9', receipt)).toBe(true);
    expect(isCovered(stream + '.10', receipt)).toBe(true);
    expect(isCovered(stream + '.11', receipt)).toBe(false);
    expect(isCovered('N' + editor + '.1', receipt)).toBe(false);
    expect(isCovered('G' + newEditorId() + '.1', receipt)).toBe(false);
    for (const suffix of ['0', '01', '1.2', '-1', '9007199254740992']) {
      const invalid = stream + '.' + suffix;
      expect(parseEditId(invalid)).toBeUndefined();
      expect(isCovered(invalid, [invalid])).toBe(false);
    }
  });
});

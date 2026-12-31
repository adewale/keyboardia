import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  groupHasOnlyZombies,
  healthBelongsToRun,
  parseWallTimeout,
  signalExitCode,
  waitForOwnedHealth,
} from '../scripts/e2e-full-stack-lifecycle';

describe('full-stack E2E ownership and lifecycle', () => {
  it('accepts health only from the Worker nonce started by this run', () => {
    expect(healthBelongsToRun({ status: 'ok', runId: 'current' }, 'current')).toBe(true);
    expect(healthBelongsToRun({ status: 'ok', runId: 'stale' }, 'current')).toBe(false);
    expect(healthBelongsToRun({ status: 'ok' }, 'current')).toBe(false);
  });

  it('uses conventional non-zero signal exit codes', () => {
    expect(signalExitCode('SIGINT')).toBe(130);
    expect(signalExitCode('SIGTERM')).toBe(143);
  });

  it('rejects invalid wall-clock limits', () => {
    expect(() => parseWallTimeout('999')).toThrow(/at least 1000/);
    expect(parseWallTimeout('60000')).toBe(60_000);
  });

  it('fails immediately when Wrangler exits before becoming ready', async () => {
    const child = new EventEmitter() as ChildProcess;
    const readiness = waitForOwnedHealth(child, 'http://127.0.0.1:1', 'run', 60_000, 10_000);
    child.emit('exit', 1, null);
    await expect(readiness).rejects.toThrow(/exited before readiness/);
  });
});

describe('Linux E2E process group cleanup', () => {
  let proc: string;

  function stat(pid: number, row: string) {
    const dir = join(proc, String(pid));
    mkdirSync(dir);
    writeFileSync(join(dir, 'stat'), pid + ' ' + row);
  }

  beforeEach(() => {
    proc = mkdtempSync(join(tmpdir(), 'keyboardia-proc-'));
    stat(1, '(tail) S 0 1 1 0');
    stat(101, '(workerd) Z 1 100 100 0');
  });
  afterEach(() => rmSync(proc, { recursive: true, force: true }));

  it('accepts only a positively identified zombie-only group', () => {
    stat(102, '(worker ) Z 1 999 fake\nname) Z 1 100 100 0');
    mkdirSync(join(proc, '103')); // Exited between readdir and readFile.
    expect(groupHasOnlyZombies(100, proc)).toBe(true);
    expect(groupHasOnlyZombies(999, proc)).toBe(false);
  });

  it.each(['R', 'S', 'D', 'T'])('preserves a live %s child after its group leader exits', state => {
    stat(102, `(node) ${state} 1 100 100 0`);
    expect(groupHasOnlyZombies(100, proc)).toBe(false);
  });

  it('fails closed on incomplete evidence', () => {
    stat(102, '(unreadable)');
    expect(groupHasOnlyZombies(100, proc)).toBe(false);
    expect(groupHasOnlyZombies(100, join(proc, 'missing'))).toBe(false);
  });
});

import { afterEach, expect, it, vi } from 'vitest';
import { RecoveryManager } from './RecoveryManager';

afterEach(() => { vi.useRealTimers(); });

it.each(['throws', 'refused'])('releases the latch when sending a recovery request %s', outcome => {
  vi.useFakeTimers();
  const manager = new RecoveryManager();
  expect(manager.request('gap', () => {
    if (outcome === 'throws') throw new Error('no socket');
    return false;
  })).toBe(false);
  expect(manager.isInProgress).toBe(false);
  expect(vi.getTimerCount()).toBe(0);
  expect(manager.request('gap', () => true)).toBe(true);
  expect(manager.isInProgress).toBe(true);
  expect(manager.request('gap', () => true)).toBe(false);
  manager.complete();
  expect(vi.getTimerCount()).toBe(0);
});

it('does not reset a replacement request from a reentrant failed send', () => {
  vi.useFakeTimers();
  const manager = new RecoveryManager();
  const send = vi.fn();
  const accepted = manager.request('old', () => {
    manager.reset();
    manager.request('new', send);
    return false;
  });
  expect(accepted).toBe(false);
  expect(send).toHaveBeenCalledOnce();
  expect(manager.isInProgress).toBe(true);
  expect(vi.getTimerCount()).toBe(1);
  manager.reset();
});

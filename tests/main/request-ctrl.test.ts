import { describe, it, expect, beforeEach } from 'vitest';
import { acquireLock, releaseLock, isBusy, cancelAll, newAbortController } from '../../src/main/request-ctrl';

describe('request-ctrl', () => {
  beforeEach(() => { cancelAll(); });

  it('lock: acquire returns token, second acquire returns null', () => {
    expect(isBusy()).toBe(false);
    const t1 = acquireLock();
    expect(t1).not.toBeNull();
    expect(isBusy()).toBe(true);
    const t2 = acquireLock();
    expect(t2).toBeNull();
  });

  it('lock: release with correct token unlocks', () => {
    const t = acquireLock();
    expect(t).not.toBeNull();
    releaseLock(t!);
    expect(isBusy()).toBe(false);
    const t2 = acquireLock();
    expect(t2).not.toBeNull();
    releaseLock(t2!);
  });

  it('lock: wrong token does not unlock', () => {
    const t = acquireLock();
    expect(t).not.toBeNull();
    releaseLock(Symbol('wrong'));
    expect(isBusy()).toBe(true);
    releaseLock(t!);
  });

  it('cancelAll aborts current controller and releases lock', () => {
    acquireLock();
    const c = newAbortController();
    expect(c.signal.aborted).toBe(false);
    cancelAll();
    expect(c.signal.aborted).toBe(true);
    expect(isBusy()).toBe(false);
  });

  it('newAbortController aborts previous one', () => {
    const c1 = newAbortController();
    expect(c1.signal.aborted).toBe(false);
    const c2 = newAbortController();
    expect(c1.signal.aborted).toBe(true);
    expect(c2.signal.aborted).toBe(false);
    cancelAll();
  });
});

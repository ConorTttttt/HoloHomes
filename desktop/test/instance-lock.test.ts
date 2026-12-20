import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { acquireInstanceLock } from '../src/main/instance-lock.ts';

test('acquireInstanceLock rejects duplicate live launches and releases cleanly', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-lock-'));
  try {
    const lockFile = path.join(tmp, 'holohomes-desktop.lock');
    const first = acquireInstanceLock(lockFile, 'default', { pid: 1001, isAlive: () => true });
    assert.equal(existsSync(lockFile), true);

    assert.throws(
      () => acquireInstanceLock(lockFile, 'default', { pid: 1002, isAlive: pid => pid === 1001 }),
      /already running/i,
    );

    first.release();
    assert.equal(existsSync(lockFile), false);

    // After release, another launch succeeds.
    const second = acquireInstanceLock(lockFile, 'default', { pid: 1002, isAlive: () => true });
    second.release();
    assert.equal(existsSync(lockFile), false);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('acquireInstanceLock reclaims stale lockfiles from exited PIDs', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-lock-stale-'));
  try {
    const lockFile = path.join(tmp, 'holohomes-desktop.lock');
    writeFileSync(
      lockFile,
      JSON.stringify({
        pid: 999999,
        profile: 'default',
        startedAt: '2026-01-01T00:00:00.000Z',
        hostname: os.hostname(),
      }),
    );

    const handle = acquireInstanceLock(lockFile, 'default', { pid: 2020, isAlive: () => false });
    assert.equal(handle.payload.pid, 2020);
    handle.release();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('distinct profile directories allow concurrent locks', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-lock-multi-'));
  try {
    const host = acquireInstanceLock(path.join(tmp, 'host.lock'), 'host', { pid: 101, isAlive: () => true });
    const guest = acquireInstanceLock(path.join(tmp, 'guest.lock'), 'guest', { pid: 102, isAlive: () => true });
    host.release();
    guest.release();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

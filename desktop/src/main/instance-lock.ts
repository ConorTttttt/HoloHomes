import { closeSync, existsSync, mkdirSync, openSync, readFileSync, unlinkSync, writeSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface InstanceLockPayload {
  pid: number;
  profile: string;
  startedAt: string;
  hostname: string;
}

export interface InstanceLockHandle {
  lockFile: string;
  payload: InstanceLockPayload;
  release(): void;
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    // EPERM means the process exists and belongs to another user.
    return code === 'EPERM';
  }
}

function readExistingLock(lockFile: string): InstanceLockPayload | null {
  if (!existsSync(lockFile)) return null;
  try {
    const raw = readFileSync(lockFile, 'utf8');
    const parsed = JSON.parse(raw) as Partial<InstanceLockPayload>;
    if (typeof parsed.pid === 'number' && Number.isInteger(parsed.pid)) {
      return {
        pid: parsed.pid,
        profile: typeof parsed.profile === 'string' ? parsed.profile : 'unknown',
        startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : '',
        hostname: typeof parsed.hostname === 'string' ? parsed.hostname : '',
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Acquires an atomic exclusive lockfile for a participant profile directory so two HoloHomes
 * desktop instances never open the same Holochain conductor databases concurrently.
 * Automatically reclaims stale locks whose owning PID is no longer alive on this host.
 */
export function acquireInstanceLock(
  lockFile: string,
  profile: string,
  opts?: { pid?: number; isAlive?: (pid: number) => boolean },
): InstanceLockHandle {
  const target = path.resolve(lockFile);
  mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  const pid = opts?.pid ?? process.pid;
  const aliveCheck = opts?.isAlive ?? isPidAlive;

  const payload: InstanceLockPayload = {
    pid,
    profile,
    startedAt: new Date().toISOString(),
    hostname: os.hostname(),
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(target, 'wx', 0o600);
      try {
        writeSync(fd, JSON.stringify(payload, null, 2), null, 'utf8');
      } finally {
        closeSync(fd);
      }
      let released = false;
      return {
        lockFile: target,
        payload,
        release() {
          if (released) return;
          released = true;
          const current = readExistingLock(target);
          if (!current || current.pid === pid) {
            try {
              unlinkSync(target);
            } catch {
              /* already removed */
            }
          }
        },
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
      const existing = readExistingLock(target);
      if (existing && existing.pid !== pid && existing.hostname === os.hostname() && aliveCheck(existing.pid)) {
        throw new Error(
          `HoloHomes is already running for profile "${existing.profile}" (process ${existing.pid}). ` +
            'Close the existing window or launch with a separate --profile name for isolated testing.',
        );
      }
      if (existing && existing.hostname && existing.hostname !== os.hostname()) {
        throw new Error(
          `This participant directory appears to be locked by another host (${existing.hostname}, profile "${existing.profile}").`,
        );
      }
      // Stale lockfile from a crash or previous exited process: reclaim and retry once.
      try {
        unlinkSync(target);
      } catch {
        /* raced with another cleanup */
      }
    }
  }

  throw new Error(`Could not acquire desktop instance lock at ${target}.`);
}

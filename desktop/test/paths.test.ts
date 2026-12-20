import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  clearMediaCache,
  ensureDesktopDirs,
  inspectStorageUsage,
  parseDesktopCliArgs,
  resolveDesktopPaths,
  sanitizeProfileName,
} from '../src/main/paths.ts';

test('sanitizeProfileName accepts valid names and rejects traversal', () => {
  assert.equal(sanitizeProfileName(undefined), 'default');
  assert.equal(sanitizeProfileName('  Guest-01  '), 'guest-01');
  assert.throws(() => sanitizeProfileName('../evil'));
  assert.throws(() => sanitizeProfileName('bad name'));
});

test('resolveDesktopPaths respects XDG dirs, isolates profiles, and refuses /tmp defaults', () => {
  const home = '/home/alice';
  const defaultPaths = resolveDesktopPaths({
    platform: 'linux',
    homeDir: home,
    env: {
      XDG_DATA_HOME: '/tmp/should-ignore',
      XDG_CONFIG_HOME: '/custom/config',
      XDG_CACHE_HOME: '/custom/cache',
      XDG_STATE_HOME: '/custom/state',
    },
  });
  assert.equal(defaultPaths.dataRoot, '/home/alice/.local/share/holohomes');
  assert.equal(defaultPaths.configRoot, '/custom/config/holohomes');
  assert.equal(defaultPaths.cacheRoot, '/custom/cache/holohomes');
  assert.equal(defaultPaths.stateRoot, '/custom/state/holohomes');
  assert.notEqual(defaultPaths.participantDir, defaultPaths.keystoreDir);
  assert.notEqual(defaultPaths.mediaCacheDir, defaultPaths.participantDir);

  const hostProfile = resolveDesktopPaths({
    profile: 'host-test',
    platform: 'linux',
    homeDir: home,
    env: {},
  });
  assert.ok(hostProfile.dataRoot.endsWith('holohomes/profiles/host-test'));
  assert.notEqual(hostProfile.lockFile, defaultPaths.lockFile);
});

test('parseDesktopCliArgs parses profile, invite, no-media, and unyt-url flags', () => {
  const parsed = parseDesktopCliArgs(
    ['--profile', 'guest-1', '--invite=/abs/invite.json', '--no-media', '--unyt-url', 'http://127.0.0.1:9999/unyt.happ'],
    {},
  );
  assert.equal(parsed.profile, 'guest-1');
  assert.equal(parsed.invitePath, '/abs/invite.json');
  assert.equal(parsed.noMedia, true);
  assert.equal(parsed.unytDownloadUrl, 'http://127.0.0.1:9999/unyt.happ');
});

test('clearMediaCache clears only mediaCacheDir and preserves participant/keystore data', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-desktop-paths-'));
  try {
    const paths = resolveDesktopPaths({ explicitDataDir: tmp });
    ensureDesktopDirs(paths);
    mkdirSync(path.join(paths.mediaCacheDir, 'listing-1'), { recursive: true });
    writeFileSync(path.join(paths.mediaCacheDir, 'listing-1', 'photo.webp'), 'x'.repeat(2048));
    writeFileSync(path.join(paths.participantDir, 'participant-profile.json'), '{"keep":true}');
    writeFileSync(path.join(paths.keystoreDir, 'lair-data'), 'secret-key-blob');

    const before = inspectStorageUsage(paths);
    assert.ok((before.find(s => s.id === 'media_cache')?.bytes ?? 0) >= 2048);

    const cleared = clearMediaCache(paths);
    assert.ok(cleared.clearedBytes >= 2048);
    assert.equal(existsSync(path.join(paths.mediaCacheDir, 'listing-1')), false);
    assert.equal(existsSync(path.join(paths.participantDir, 'participant-profile.json')), true);
    assert.equal(existsSync(path.join(paths.keystoreDir, 'lair-data')), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('parseDesktopCliArgs keeps a short, plain window label', async () => {
  const { parseDesktopCliArgs } = await import('../src/main/paths.ts');
  assert.equal(parseDesktopCliArgs(['--label', 'Demo host']).windowLabel, 'Demo host');
  assert.equal(parseDesktopCliArgs(['--label=<script>Guest</script>']).windowLabel, 'scriptGuestscript');
  assert.equal(parseDesktopCliArgs([]).windowLabel, undefined);
});

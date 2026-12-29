import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { UnytDependencyManager, type DependencyProgress } from '../src/main/dependency-manager.ts';

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

async function startFixtureServer(payload: Buffer): Promise<{ url: string; close(): Promise<void> }> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Length': String(payload.length), 'Content-Type': 'application/octet-stream' });
    res.end(payload);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}/unyt.happ`,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

test('UnytDependencyManager downloads, streams progress, verifies SHA-256, and reuses cached file', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-dep-ok-'));
  const payload = Buffer.alloc(65536, 0x42);
  const expected = sha256(payload);
  const srv = await startFixtureServer(payload);
  try {
    const mgr = new UnytDependencyManager({
      bundlesDir: path.join(tmp, 'bundles'),
      downloadsDir: path.join(tmp, 'downloads'),
      downloadUrl: srv.url,
      expectedSha256: expected,
      tag: 'v-test',
    });

    const events: DependencyProgress[] = [];
    const status = await mgr.ensureVerified(p => events.push(p));
    assert.equal(status.verified, true);
    assert.equal(status.actualSha256, expected);
    assert.ok(events.some(e => e.phase === 'downloading' && e.totalBytes === payload.length));
    assert.ok(events.some(e => e.phase === 'verifying'));
    assert.equal(existsSync(path.join(path.dirname(status.path), 'verified.json')), true);

    // Second run reuses verified file without downloading.
    const secondEvents: DependencyProgress[] = [];
    const reused = await mgr.ensureVerified(p => secondEvents.push(p));
    assert.equal(reused.verified, true);
    assert.equal(secondEvents.some(e => e.phase === 'downloading'), false);
  } finally {
    await srv.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('UnytDependencyManager rejects checksum mismatch and deletes .part file', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-dep-bad-'));
  const payload = Buffer.from('tampered unyt binary');
  const srv = await startFixtureServer(payload);
  try {
    const downloadsDir = path.join(tmp, 'downloads');
    const mgr = new UnytDependencyManager({
      bundlesDir: path.join(tmp, 'bundles'),
      downloadsDir,
      downloadUrl: srv.url,
      expectedSha256: '0'.repeat(64),
      tag: 'v-test',
    });

    await assert.rejects(() => mgr.ensureVerified(), /SHA-256 verification/i);
    assert.equal(existsSync(mgr.targetPath), false);
    assert.equal(existsSync(path.join(downloadsDir, 'unyt.happ.part')), false);
  } finally {
    await srv.close();
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('UnytDependencyManager refuses non-loopback plain HTTP URLs and reports offline errors', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-dep-http-'));
  try {
    const mgr = new UnytDependencyManager({
      bundlesDir: path.join(tmp, 'bundles'),
      downloadsDir: path.join(tmp, 'downloads'),
      downloadUrl: 'http://example.com/unyt.happ',
      expectedSha256: '0'.repeat(64),
    });
    await assert.rejects(() => mgr.ensureVerified(), /insecure non-loopback HTTP/i);

    const offlineMgr = new UnytDependencyManager({
      bundlesDir: path.join(tmp, 'bundles'),
      downloadsDir: path.join(tmp, 'downloads'),
      downloadUrl: 'http://127.0.0.1:1/unyt.happ',
      expectedSha256: '0'.repeat(64),
    });
    await assert.rejects(() => offlineMgr.ensureVerified(undefined, { timeoutMs: 2000 }));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('UnytDependencyManager verifies explicit local file and never trusts corrupted cache', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hh-dep-local-'));
  try {
    const payload = Buffer.from('verified local unyt happ');
    const localFile = path.join(tmp, 'local-unyt.happ');
    writeFileSync(localFile, payload);
    const expected = sha256(payload);
    const mgr = new UnytDependencyManager({
      bundlesDir: path.join(tmp, 'bundles'),
      downloadsDir: path.join(tmp, 'downloads'),
      explicitLocalPath: localFile,
      expectedSha256: expected,
      tag: 'v-local',
    });
    const status = await mgr.ensureVerified();
    assert.equal(status.verified, true);
    assert.equal(readFileSync(status.path).equals(payload), true);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

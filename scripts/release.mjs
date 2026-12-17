#!/usr/bin/env node
// HoloHomes release tooling (docs/REPRODUCIBLE_BUILDS.md, docs/RELEASE_PROCESS.md).
//
//   node scripts/release.mjs manifest --dist <dir> --config <file>
//       Writes <dir>/holohomes-manifest.json (reproducible: the same for every canonical build of a
//       commit) and <dir>/build-info.json (variable: build time and CI run), plus SHA256SUMS.
//   node scripts/release.mjs verify-dna [--dist <dir>]
//       Compares a build with release/dna-identity.json and explains any difference.
//   node scripts/release.mjs verify-artefacts --happ <file> --manifest <file> [--identity <file>]
//       Checks a supplied hApp against its manifest: checksum, unpacked DNA hash and every zome's wasm.
//   node scripts/release.mjs compare <distA> <distB>
//       Byte-compares two builds' artefacts; for wasm that differs, says which sections differ.
//
// Needs `hc` (0.7.1) on PATH for DNA hashes and unpacking. No output contains machine paths.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { identityFile, identityLabel } from './dna-identity.mjs';

/** The Holochain conductor version HoloHomes runs on (flake.nix pins the same release). */
const SUPPORTED_HOLOCHAIN = '0.7.1';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INTEGRITY = ['rentals_integrity', 'agent_linking_integrity'];
const COORDINATOR = ['rentals', 'agent_linking'];
const ZOMES = [...INTEGRITY, ...COORDINATOR];
const WASM_DIR = path.join(ROOT, 'target', 'wasm32-unknown-unknown', 'release');
const DNA_FILE = path.join(ROOT, 'dnas', 'rentals', 'workdir', 'rentals.dna');
const HAPP_FILE = path.join(ROOT, 'workdir', 'holo_airbnb.happ');
// release/dna-identity.json, unless an experimental identity is declared (scripts/dna-identity.mjs).
const IDENTITY_FILE = identityFile();
export const MANIFEST_NAME = 'holohomes-manifest.json';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const fileInfo = (file) => { const b = readFileSync(file); return { sha256: sha256(b), bytes: b.length }; };
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
const tryRun = (cmd, args, opts) => { try { return run(cmd, args, opts); } catch { return null; } };
const dnaHash = (dnaFile) => run('hc', ['dna', 'hash', dnaFile]).split('\n').pop().trim();
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value, null, 2) + '\n');
const fail = (msg) => { console.error(msg); process.exit(1); };

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    else out._.push(argv[i]);
  }
  return out;
}

// Toolchain identification, without paths.
function toolchain() {
  const vv = run('rustc', ['-vV']);
  const field = (k) => (vv.match(new RegExp(`^${k}: (.*)$`, 'm')) ?? [])[1] ?? null;
  return {
    rustc: run('rustc', ['-V']).replace(/^rustc /, ''),
    rustcCommit: field('commit-hash'),
    llvm: field('LLVM version'),
    cargo: run('cargo', ['-V']).replace(/^cargo /, ''),
    target: 'wasm32-unknown-unknown',
    hc: (tryRun('hc', ['--version']) ?? '').replace(/^holochain_cli /, '') || null,
    holochain: (tryRun('holochain', ['--version']) ?? '').replace(/^holochain /, '') || null,
  };
}

function source() {
  // Only this checkout's own repository: an exported tree inside another git checkout (CI's .hc-tmp)
  // must not report that checkout's commit.
  const top = tryRun('git', ['-C', ROOT, 'rev-parse', '--show-toplevel']);
  const own = top !== null && path.resolve(top) === ROOT;
  if (process.env.HH_SOURCE_COMMIT) return { commit: process.env.HH_SOURCE_COMMIT, modified: process.env.HH_SOURCE_MODIFIED === 'false' ? false : null };
  if (!own) return { commit: null, modified: null };
  const status = run('git', ['-C', ROOT, 'status', '--porcelain', '--untracked-files=no']);
  return { commit: run('git', ['-C', ROOT, 'rev-parse', 'HEAD']), modified: status.length > 0 };
}

// Reads the zome wasm a DNA bundle contains (hc dna unpack), keyed by zome name.
function unpackDnaWasm(dnaFile) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), 'hh-dna-'));
  try {
    run('hc', ['dna', 'unpack', '-f', '-o', path.join(dir, 'dna'), dnaFile]);
    const manifest = readFileSync(path.join(dir, 'dna', 'dna.yaml'), 'utf8');
    const out = {};
    // dna.yaml lists `- name: <zome>` followed by its `path:`.
    for (const m of manifest.matchAll(/- name: (\S+)\s*\n\s*hash: .*\n\s*path: (\S+)/g)) {
      out[m[1]] = fileInfo(path.join(dir, 'dna', m[2].replace(/^['"]|['"]$/g, '')));
    }
    return out;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

function unpackHappDna(happFile) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), 'hh-happ-'));
  try {
    run('hc', ['app', 'unpack', '-f', '-o', path.join(dir, 'app'), happFile]);
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    return { error: `cannot unpack ${path.basename(happFile)}: ${String(e.stderr ?? e.message).trim().split('\n').pop()}` };
  }
  const dnas = readdirSync(path.join(dir, 'app')).filter((f) => f.endsWith('.dna'));
  if (dnas.length !== 1) { rmSync(dir, { recursive: true, force: true }); return { error: `expected one DNA in ${path.basename(happFile)}, found ${dnas.length}` }; }
  return { dir, dnaFile: path.join(dir, 'app', dnas[0]) };
}

function buildManifest(configText) {
  const pkg = readJson(path.join(ROOT, 'package.json'));
  const zomes = { integrity: {}, coordinator: {} };
  for (const z of INTEGRITY) zomes.integrity[z] = fileInfo(path.join(WASM_DIR, `${z}.wasm`));
  for (const z of COORDINATOR) zomes.coordinator[z] = fileInfo(path.join(WASM_DIR, `${z}.wasm`));
  const tc = toolchain();
  return {
    schema: 'holohomes-build-manifest/1',
    application: { name: 'holohomes', version: pkg.version, happ: 'holo_airbnb.happ', role: 'rentals' },
    source: source(),
    // DNA identity: what peers must share to be on the same network. The hash here is the DNA's
    // own; a network seed (network.json) gives each network's cells a different, derived hash.
    dna: { name: 'rentals', hash: dnaHash(DNA_FILE), file: 'rentals.dna', ...fileInfo(DNA_FILE) },
    zomes,
    happ: { file: 'holo_airbnb.happ', ...fileInfo(HAPP_FILE) },
    toolchain: tc,
    // The conductor this hApp runs on, not the one on the build machine's PATH (recorded under
    // toolchain): the zomes are built with hdk 0.7.1, which a 0.7.0 conductor cannot install.
    supportedConductor: { holochain: SUPPORTED_HOLOCHAIN },
    buildConfig: { id: `${configText.match(/^scheme=(.*)$/m)?.[1] ?? 'unknown'}-${sha256(configText).slice(0, 12)}`, description: configText.trim().split('\n') },
  };
}

function assertNoMachinePaths(value, label) {
  const text = JSON.stringify(value);
  const hit = text.match(/(\/home\/|\/Users\/|\/root\/|\/tmp\/|\/mnt\/|\/nix\/store\/|[A-Z]:\\\\)/);
  if (hit) fail(`${label} would contain a machine path (${hit[0]}); refusing to write it`);
}

const commands = {
  manifest(a) {
    const dist = path.resolve(a.dist ?? path.join(ROOT, 'dist'));
    if (!a.config) fail('manifest needs --config <file> (scripts/build-canonical.sh writes it)');
    mkdirSync(dist, { recursive: true });
    const manifest = buildManifest(readFileSync(a.config, 'utf8'));
    assertNoMachinePaths(manifest, 'the manifest');
    copyFileSync(HAPP_FILE, path.join(dist, 'holo_airbnb.happ'));
    copyFileSync(DNA_FILE, path.join(dist, 'rentals.dna'));
    mkdirSync(path.join(dist, 'wasm'), { recursive: true });
    for (const z of ZOMES) copyFileSync(path.join(WASM_DIR, `${z}.wasm`), path.join(dist, 'wasm', `${z}.wasm`));
    writeJson(path.join(dist, MANIFEST_NAME), manifest);
    // Variable release metadata, kept out of the reproducible manifest.
    const info = {
      schema: 'holohomes-build-info/1',
      builtAt: new Date().toISOString(),
      ci: process.env.GITHUB_RUN_ID ? { runId: process.env.GITHUB_RUN_ID, runAttempt: process.env.GITHUB_RUN_ATTEMPT, workflow: process.env.GITHUB_WORKFLOW, ref: process.env.GITHUB_REF } : null,
    };
    writeJson(path.join(dist, 'build-info.json'), info);
    const sums = ['holo_airbnb.happ', 'rentals.dna', MANIFEST_NAME, ...ZOMES.map((z) => `wasm/${z}.wasm`)]
      .map((f) => `${sha256(readFileSync(path.join(dist, f)))}  ${f}`).join('\n') + '\n';
    writeFileSync(path.join(dist, 'SHA256SUMS'), sums);
    console.log(`DNA ${manifest.dna.hash}`);
    console.log(`hApp sha256 ${manifest.happ.sha256}`);
    console.log(`build config ${manifest.buildConfig.id}; manifest written to ${path.relative(process.cwd(), dist) || '.'}/${MANIFEST_NAME}`);
  },

  'verify-dna'(a) {
    const identity = readJson(a.identity ?? IDENTITY_FILE);
    const manifest = a.dist ? readJson(path.join(a.dist, MANIFEST_NAME)) : null;
    const built = manifest
      ? { hash: manifest.dna.hash, integrity: Object.fromEntries(INTEGRITY.map((z) => [z, manifest.zomes.integrity[z].sha256])), toolchain: manifest.toolchain, config: manifest.buildConfig.id }
      : { hash: dnaHash(DNA_FILE), integrity: Object.fromEntries(INTEGRITY.map((z) => [z, fileInfo(path.join(WASM_DIR, `${z}.wasm`)).sha256])), toolchain: toolchain(), config: null };
    const changed = INTEGRITY.filter((z) => built.integrity[z] !== identity.integrityZomes[z]?.sha256);
    if (built.hash === identity.dnaHash && changed.length === 0) {
      console.log(`DNA identity matches ${identityLabel(a.identity ?? IDENTITY_FILE)}: ${built.hash}`);
      return;
    }
    const lines = [`UNEXPECTED DNA IDENTITY CHANGE`, `  expected ${identity.dnaHash} (${identityLabel(a.identity ?? IDENTITY_FILE)})`, `  built    ${built.hash}`];
    if (changed.length) lines.push(`  integrity wasm that differs: ${changed.join(', ')}`);
    else lines.push('  every integrity wasm matches: the difference is in the DNA manifest (name, network seed, properties or zome list)');
    const drift = [];
    if (built.toolchain.rustcCommit !== identity.toolchain.rustcCommit) drift.push(`compiler ${built.toolchain.rustc} instead of ${identity.toolchain.rustc}`);
    if (built.config && built.config !== identity.buildConfig) drift.push(`build configuration ${built.config} instead of ${identity.buildConfig}`);
    if (drift.length) lines.push(`  cause: BUILD DRIFT, ${drift.join('; ')}. Build with \`npm run build:canonical\` in \`nix develop\`.`);
    else lines.push('  cause: same toolchain and configuration, so integrity source or a dependency of it changed (a protocol change).',
      '  If that is intended, follow docs/DNA_VERSIONING.md: it is a new network, and release/dna-identity.json is updated by hand in the same change.');
    fail(lines.join('\n'));
  },

  'verify-artefacts'(a) {
    if (!a.happ || !a.manifest) fail('verify-artefacts needs --happ <file> --manifest <file>');
    const manifest = readJson(a.manifest);
    const problems = [];
    const happ = fileInfo(a.happ);
    if (happ.sha256 !== manifest.happ.sha256) problems.push(`hApp sha256 ${happ.sha256} is not the manifest's ${manifest.happ.sha256}`);
    const { dir, dnaFile, error } = unpackHappDna(a.happ);
    if (error) fail(`ARTEFACTS DO NOT MATCH THE MANIFEST\n  ${[...problems, error].join('\n  ')}`);
    try {
      const hash = dnaHash(dnaFile);
      if (hash !== manifest.dna.hash) problems.push(`DNA hash ${hash} is not the manifest's ${manifest.dna.hash}`);
      const wasm = unpackDnaWasm(dnaFile);
      for (const [kind, zomes] of Object.entries(manifest.zomes)) {
        for (const [z, info] of Object.entries(zomes)) {
          if (!wasm[z]) problems.push(`${kind} zome ${z} is missing from the hApp`);
          else if (wasm[z].sha256 !== info.sha256) problems.push(`${kind} zome ${z} sha256 ${wasm[z].sha256} is not the manifest's ${info.sha256}`);
        }
      }
      for (const z of Object.keys(wasm)) if (!manifest.zomes.integrity[z] && !manifest.zomes.coordinator[z]) problems.push(`zome ${z} is in the hApp but not the manifest`);
      if (a.identity !== undefined) {
        const identity = readJson(a.identity === true ? IDENTITY_FILE : a.identity);
        if (manifest.dna.hash !== identity.dnaHash) problems.push(`manifest DNA ${manifest.dna.hash} is not the canonical ${identity.dnaHash}`);
      }
      if (problems.length) fail(`ARTEFACTS DO NOT MATCH THE MANIFEST\n  ${problems.join('\n  ')}`);
      console.log(`verified: hApp sha256 ${happ.sha256}; DNA ${hash}; ${Object.keys(wasm).length} zomes match the manifest`);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  },

  compare(a) {
    const [x, y] = a._;
    if (!x || !y) fail('compare needs two dist directories');
    const files = ['holo_airbnb.happ', 'rentals.dna', MANIFEST_NAME, ...ZOMES.map((z) => `wasm/${z}.wasm`)];
    let same = true;
    for (const f of files) {
      const [ax, bx] = [path.join(x, f), path.join(y, f)];
      if (!existsSync(ax) || !existsSync(bx)) { console.log(`MISSING  ${f}`); same = false; continue; }
      const [ba, bb] = [readFileSync(ax), readFileSync(bx)];
      if (ba.equals(bb)) { console.log(`same     ${f}  ${sha256(ba)}`); continue; }
      same = false;
      console.log(`DIFFERS  ${f}  ${sha256(ba)} vs ${sha256(bb)}`);
      if (f.endsWith('.wasm')) {
        const sa = wasmSections(ba), sb = wasmSections(bb);
        const names = [...new Set([...sa.keys(), ...sb.keys()])];
        for (const n of names) {
          const [u, v] = [sa.get(n), sb.get(n)];
          if (!u || !v || !u.equals(v)) console.log(`           section ${n}: ${u?.length ?? 'absent'} vs ${v?.length ?? 'absent'} bytes`);
        }
      }
    }
    if (!same) fail('builds differ');
    console.log('all artefacts byte-identical');
  },
};

// Splits a wasm module into its sections (custom sections by name), for explaining differences.
export function wasmSections(buf) {
  const out = new Map();
  let p = 8;
  const leb = () => { let r = 0, s = 0, x; do { x = buf[p++]; r += (x & 0x7f) * 2 ** s; s += 7; } while (x & 0x80); return r; };
  while (p < buf.length) {
    const id = buf[p++]; const len = leb(); const start = p; let name = `${id}`;
    if (id === 0) { const n = leb(); name = `custom:${buf.subarray(p, p + n).toString()}`; }
    const key = out.has(name) ? `${name}#${start}` : name;
    out.set(key, buf.subarray(start, start + len));
    p = start + len;
  }
  return out;
}

const a = args(process.argv.slice(2));
const cmd = a._.shift();
if (!commands[cmd]) fail(`usage: release.mjs ${Object.keys(commands).join('|')} ...`);
commands[cmd](a);

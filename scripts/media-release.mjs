#!/usr/bin/env node
// Release checks for the OPTIONAL shared-media DNA and the combined hApp (docs/SHARED_MEDIA_ARCHITECTURE.md).
// The rentals-only artefacts and their manifest (scripts/release.mjs) are untouched: everything here
// is written beside them, so an Alpha 1.1 build directory stays byte-for-byte what it was.
//
//   node scripts/media-release.mjs stage --dist <dir>
//       Copies media.dna, holo_airbnb_media.happ, holo_airbnb_media_provider.happ and the media wasm into <dir>, and writes
//       <dir>/media-manifest.json (reproducible) and <dir>/MEDIA_SHA256SUMS.
//   node scripts/media-release.mjs verify --dist <dir> [--identity <file>]
//       Checks the staged media artefacts against the experimental media identity: the media DNA
//       hash, its integrity wasm, and that the combined hApp holds exactly the roles rentals and
//       media whose DNA hashes are the expected rentals and media identities. Never updates the identity.
//   node scripts/media-release.mjs compare <distA> <distB>
//       Byte-compares two builds' media artefacts.
//
// Needs `hc` on PATH. No output contains machine paths.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { identityFile as activeRentalsIdentityFile, readIdentity as readRentalsIdentity } from './dna-identity.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WASM_DIR = path.join(ROOT, 'target', 'wasm32-unknown-unknown', 'release');
const MEDIA_DNA = path.join(ROOT, 'dnas', 'media', 'workdir', 'media.dna');
const COMBINED_HAPP = path.join(ROOT, 'workdir-media', 'holo_airbnb_media.happ');
const PROVIDER_HAPP = path.join(ROOT, 'workdir-media-provider', 'holo_airbnb_media_provider.happ');
const DEFAULT_IDENTITY = path.join(ROOT, 'release', 'experimental', 'shared-media-dna-identity.json');
const INTEGRITY = ['media_integrity'];
const COORDINATOR = ['media'];
const ZOMES = [...INTEGRITY, ...COORDINATOR];
const ROLES = ['rentals', 'media'];
const MANIFEST = 'media-manifest.json';
const FILES = ['holo_airbnb_media.happ', 'holo_airbnb_media_provider.happ', 'media.dna', MANIFEST, ...ZOMES.map((z) => `wasm/${z}.wasm`)];

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const fileInfo = (file) => { const b = readFileSync(file); return { sha256: sha256(b), bytes: b.length }; };
const run = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const dnaHash = (file) => run('hc', ['dna', 'hash', file]).split('\n').pop().trim();
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const writeJson = (file, v) => writeFileSync(file, JSON.stringify(v, null, 2) + '\n');
const fail = (msg) => { console.error(msg); process.exit(1); };

function args(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) out[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    else out._.push(argv[i]);
  }
  return out;
}

/** The roles of a hApp bundle, each with its DNA hash, read from the bundle itself (hc app unpack). */
export function happRoles(happFile) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), 'hh-media-happ-'));
  try {
    run('hc', ['app', 'unpack', '-f', '-o', path.join(dir, 'app'), happFile]);
    const yaml = readFileSync(path.join(dir, 'app', 'happ.yaml'), 'utf8');
    const roles = [];
    // happ.yaml: `- name: <role>` ... `path: <file>.dna` for each role, in order.
    for (const m of yaml.matchAll(/^- name: (\S+)[\s\S]*?\n\s+path: (\S+)/gm)) {
      const file = path.join(dir, 'app', m[2].replace(/^['"]|['"]$/g, ''));
      roles.push({ role: m[1], dnaHash: dnaHash(file) });
    }
    const dnas = readdirSync(path.join(dir, 'app')).filter((f) => f.endsWith('.dna')).length;
    return { roles, dnaFiles: dnas };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

const commands = {
  stage(a) {
    const dist = path.resolve(a.dist ?? path.join(ROOT, 'dist'));
    for (const f of [MEDIA_DNA, COMBINED_HAPP, PROVIDER_HAPP, ...ZOMES.map((z) => path.join(WASM_DIR, `${z}.wasm`))]) {
      if (!existsSync(f)) fail(`missing ${path.relative(ROOT, f)}: run npm run build:canonical (or build:happ) first`);
    }
    mkdirSync(path.join(dist, 'wasm'), { recursive: true });
    copyFileSync(COMBINED_HAPP, path.join(dist, 'holo_airbnb_media.happ'));
    copyFileSync(PROVIDER_HAPP, path.join(dist, 'holo_airbnb_media_provider.happ'));
    copyFileSync(MEDIA_DNA, path.join(dist, 'media.dna'));
    for (const z of ZOMES) copyFileSync(path.join(WASM_DIR, `${z}.wasm`), path.join(dist, 'wasm', `${z}.wasm`));
    const { roles, dnaFiles } = happRoles(COMBINED_HAPP);
    const provider = happRoles(PROVIDER_HAPP);
    const manifest = {
      schema: 'holohomes-media-manifest/1',
      experimental: true,
      dna: { name: 'media', hash: dnaHash(MEDIA_DNA), file: 'media.dna', ...fileInfo(MEDIA_DNA) },
      zomes: {
        integrity: Object.fromEntries(INTEGRITY.map((z) => [z, fileInfo(path.join(WASM_DIR, `${z}.wasm`))])),
        coordinator: Object.fromEntries(COORDINATOR.map((z) => [z, fileInfo(path.join(WASM_DIR, `${z}.wasm`))])),
      },
      combinedHapp: { file: 'holo_airbnb_media.happ', ...fileInfo(COMBINED_HAPP), roles, dnaFiles },
      // The availability-provider bundle: the media role only (no rentals cell, no private data).
      providerHapp: { file: 'holo_airbnb_media_provider.happ', ...fileInfo(PROVIDER_HAPP), roles: provider.roles, dnaFiles: provider.dnaFiles },
    };
    writeJson(path.join(dist, MANIFEST), manifest);
    writeFileSync(path.join(dist, 'MEDIA_SHA256SUMS'),
      FILES.map((f) => `${sha256(readFileSync(path.join(dist, f)))}  ${f}`).join('\n') + '\n');
    console.log(`media DNA ${manifest.dna.hash}`);
    console.log(`combined hApp sha256 ${manifest.combinedHapp.sha256} (roles ${roles.map((r) => `${r.role}=${r.dnaHash}`).join(', ')})`);
  },

  verify(a) {
    const dist = path.resolve(a.dist ?? path.join(ROOT, 'dist'));
    const identityFile = path.resolve(ROOT, a.identity ?? DEFAULT_IDENTITY);
    const identity = readJson(identityFile);
    if (identity.experimental !== true) fail(`${path.relative(ROOT, identityFile)} is not marked "experimental": true`);
    const problems = [];
    const manifest = readJson(path.join(dist, MANIFEST));
    // Recompute from the staged files: the manifest is a claim, the bundles are the evidence.
    const mediaHash = dnaHash(path.join(dist, 'media.dna'));
    if (mediaHash !== identity.dnaHash) problems.push(`media DNA ${mediaHash} is not the expected ${identity.dnaHash}`);
    if (mediaHash !== manifest.dna.hash) problems.push(`media DNA ${mediaHash} is not the manifest's ${manifest.dna.hash}`);
    for (const z of INTEGRITY) {
      const got = fileInfo(path.join(dist, 'wasm', `${z}.wasm`)).sha256;
      const want = identity.integrityZomes?.[z]?.sha256;
      if (!want) problems.push(`${path.relative(ROOT, identityFile)} records no sha256 for ${z}`);
      else if (got !== want) problems.push(`integrity zome ${z} sha256 ${got} is not the expected ${want}`);
    }
    const happFile = path.join(dist, 'holo_airbnb_media.happ');
    const happSha = fileInfo(happFile).sha256;
    if (happSha !== manifest.combinedHapp.sha256) problems.push(`combined hApp sha256 ${happSha} is not the manifest's ${manifest.combinedHapp.sha256}`);
    const { roles, dnaFiles } = happRoles(happFile);
    const names = roles.map((r) => r.role);
    if (names.join(',') !== ROLES.join(',') || dnaFiles !== ROLES.length) problems.push(`combined hApp roles are [${names.join(', ')}] with ${dnaFiles} DNA files, expected [${ROLES.join(', ')}]`);
    const activeRentalsHash = (() => {
      try {
        return readRentalsIdentity(activeRentalsIdentityFile()).dnaHash;
      } catch {
        return identity.rentalsDnaHash;
      }
    })();
    const want = { rentals: activeRentalsHash, media: identity.dnaHash };
    for (const r of roles) if (want[r.role] && r.dnaHash !== want[r.role]) problems.push(`role ${r.role} has DNA ${r.dnaHash}, expected ${want[r.role]}`);
    const providerFile = path.join(dist, 'holo_airbnb_media_provider.happ');
    const providerSha = fileInfo(providerFile).sha256;
    if (providerSha !== manifest.providerHapp?.sha256) problems.push(`provider hApp sha256 ${providerSha} is not the manifest's ${manifest.providerHapp?.sha256}`);
    const provider = happRoles(providerFile);
    if (provider.roles.map((r) => r.role).join(',') !== 'media' || provider.dnaFiles !== 1) problems.push(`provider hApp roles are [${provider.roles.map((r) => r.role).join(', ')}], expected [media] only`);
    else if (provider.roles[0].dnaHash !== identity.dnaHash) problems.push(`provider hApp media DNA ${provider.roles[0].dnaHash}, expected ${identity.dnaHash}`);
    // The rentals role must be the same DNA as the rentals-only hApp built beside it.
    const rentalsManifest = path.join(dist, 'holohomes-manifest.json');
    if (existsSync(rentalsManifest)) {
      const rentals = readJson(rentalsManifest).dna.hash;
      const role = roles.find((r) => r.role === 'rentals')?.dnaHash;
      if (role !== rentals) problems.push(`combined hApp rentals role ${role} differs from the rentals-only build's ${rentals}`);
    }
    if (problems.length) fail(`MEDIA ARTEFACTS DO NOT MATCH ${path.relative(ROOT, identityFile)} (EXPERIMENTAL)\n  ${problems.join('\n  ')}`);
    console.log(`media DNA identity matches ${path.relative(ROOT, identityFile)} (EXPERIMENTAL): ${mediaHash}`);
    console.log(`combined hApp sha256 ${happSha}: roles ${roles.map((r) => `${r.role}=${r.dnaHash}`).join(', ')}`);
    console.log(`provider hApp sha256 ${providerSha}: media only`);
  },

  compare(a) {
    const [x, y] = a._;
    if (!x || !y) fail('compare needs two dist directories');
    let same = true;
    for (const f of FILES) {
      const [ax, bx] = [path.join(x, f), path.join(y, f)];
      if (!existsSync(ax) || !existsSync(bx)) { console.log(`MISSING  ${f}`); same = false; continue; }
      const [ba, bb] = [readFileSync(ax), readFileSync(bx)];
      if (ba.equals(bb)) console.log(`same     ${f}  ${sha256(ba)}`);
      else { same = false; console.log(`DIFFERS  ${f}  ${sha256(ba)} vs ${sha256(bb)}`); }
    }
    if (!same) fail('media builds differ');
    console.log('all media artefacts byte-identical');
  },
};

const a = args(process.argv.slice(2));
const cmd = a._.shift();
if (!commands[cmd]) fail(`usage: media-release.mjs ${Object.keys(commands).join('|')} ...`);
commands[cmd](a);

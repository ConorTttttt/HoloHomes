#!/usr/bin/env node
// Which DNA identity file this checkout's builds are checked against.
//
//   1. $HH_DNA_IDENTITY_FILE, when set (a path relative to the repository root, or absolute);
//   2. else the path named in release/experimental/ACTIVE, when that file exists: a feature
//      branch building an EXPERIMENTAL DNA declares it there, by hand, in a reviewed commit;
//   3. else release/dna-identity.json, the canonical Alpha 1 identity.
//
// Experimental identities never replace the canonical one: release/dna-identity.json is not
// read or written for them, and scripts/package-alpha.sh refuses to package any build that is
// not the canonical identity. Nothing here updates an identity file.
//
//   node scripts/dna-identity.mjs            prints the resolved path
//   node scripts/dna-identity.mjs --field X  prints a field of it (e.g. dnaHash)
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CANONICAL_IDENTITY_FILE = path.join(ROOT, 'release', 'dna-identity.json');
const MARKER = path.join(ROOT, 'release', 'experimental', 'ACTIVE');

export function identityFile() {
  const named = process.env.HH_DNA_IDENTITY_FILE || (existsSync(MARKER) ? readFileSync(MARKER, 'utf8').trim() : '');
  return named ? path.resolve(ROOT, named) : CANONICAL_IDENTITY_FILE;
}

export const isExperimental = (file = identityFile()) => path.resolve(file) !== CANONICAL_IDENTITY_FILE;

export function readIdentity(file = identityFile()) {
  const identity = JSON.parse(readFileSync(file, 'utf8'));
  if (isExperimental(file) && identity.experimental !== true) {
    throw new Error(`${path.relative(ROOT, file)} is not marked "experimental": true; refusing to use it in place of the canonical identity`);
  }
  return identity;
}

/** A label for logs: the file, and EXPERIMENTAL when it is not the canonical identity. */
export const identityLabel = (file = identityFile()) =>
  isExperimental(file) ? `${path.relative(ROOT, file)} (EXPERIMENTAL, not a release identity)` : 'release/dna-identity.json';

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const i = process.argv.indexOf('--field');
  const file = identityFile();
  console.log(i > 0 ? readIdentity(file)[process.argv[i + 1]] : file);
}

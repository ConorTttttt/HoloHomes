# Release process (supervised Alpha 1)

How to produce, check and hand out the HoloHomes hApp for a supervised test network. There is no public
release: nothing here publishes, tags or merges, and each of those needs the project owner's separate
authorisation. Background: [REPRODUCIBLE_BUILDS.md](REPRODUCIBLE_BUILDS.md) (how the build is made
reproducible), [DNA_VERSIONING.md](DNA_VERSIONING.md) (when the DNA may change),
[NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md) (running the network).

## What is distributed

One package, made from the canonical build by `bash scripts/package-alpha.sh` (step 4):
`holohomes-<version>.tar.gz` and its `.sha256`.

| In the package | Who needs it | Purpose |
|---|---|---|
| `artefacts/holo_airbnb.happ` | operator and every participant | the application |
| `artefacts/rentals.dna` | anyone checking | the DNA on its own (its hash is the DNA identity) |
| `artefacts/holohomes-manifest.json` | operator; participants who want to check | what the hApp is: commit, DNA hash, every zome's sha256, toolchain, build configuration, supported conductor |
| `artefacts/build-info.json` | anyone | build time and CI run; not part of what is verified |
| `artefacts/dna-identity.json` | anyone | the canonical DNA identity the build must have |
| `artefacts/unyt-requirements.json` | everyone | the Unyt release, its sha256 digests, licences and how it is fetched |
| `docs/` | everyone | tester and operator guides, physical test, checklist, troubleshooting, known limitations |
| `RELEASE_NOTES.md`, `README.txt` | everyone | what this is, and how to check it |
| `SHA256SUMS` | anyone | `sha256sum -c SHA256SUMS` |

Distributed separately:
- `network.json`, written by the operator when the network starts. It is public and holds no keys.
- The hApp sha256 and the DNA identity, sent a second way (step 5).

Not distributed:
- **Third-party binaries.** Every machine fetches Unyt itself with `npm run fetch -w unyt`, from Unyt's GitHub
  release; the script refuses files whose sha256 differs from the pinned digests. `unyt.happ` is built from
  `unyt-app`, licensed FSL-1.1-ALv2 (`unyt-sandbox` is Apache-2.0, `smart_agreement_library` is MIT). FSL allows
  redistribution for non-competing purposes with the licence included, but whether to bundle it is the owner's
  decision, so the package does not. Holochain 0.7.1 comes from `nix develop`.
- **Anything private:** keys, keystores, connection files (`devnet.json`), conductor databases, participants'
  identities, the executor's credentials, any machine's own network settings. `package-alpha.sh` refuses to package such
  files and any file that names private key material or a home directory.

## 1. Preconditions

- The commit is on `integration/alpha-1` (or the branch the owner names), the working tree is clean, and
  `release/dna-identity.json` holds the DNA the release is meant to have.
- These workflows passed for that commit: `CI`, `Integration`, including the scheduled or manually
  started live and network suites, and `Reproducible build`.

## 2. Build, and compare two independent builds

```bash
nix develop
npm run build:canonical            # dist/, refuses a non-canonical toolchain, checks the DNA identity
npm run verify:reproducible        # two more builds of HEAD from other paths, byte-compared
```

Then download the CI artefact `holohomes-canonical-<commit>` from the `Integration` run of the same commit,
and compare:

```bash
node scripts/release.mjs compare dist <downloaded directory>
```

The release candidate is the build that every one of these agrees on, byte for byte. If they differ, stop:
the difference is a reproducibility defect to investigate (`compare` names the differing wasm sections). Do not choose one build over the other.

## 3. Record

Record these in the integration report or the release notes:

- source commit;
- DNA hash;
- hApp sha256;
- manifest sha256 (from `SHA256SUMS`);
- build configuration id;
- the CI run used for comparison.

## 4. Package

```bash
bash scripts/package-alpha.sh dist <new output directory>
```

The script checks the build again against its `SHA256SUMS`, its manifest and `release/dna-identity.json`. It requires
a manifest from an unmodified checkout that names Holochain 0.7.1, then assembles the package and makes a
reproducible tarball (fixed file order, owner and times). It never overwrites an existing package.

## 5. Hand out

Give testers the tarball and its `.sha256` through the supervised channel. Send the hApp sha256 and the DNA identity
a second way too (for example in the invitation message), so a swapped file is noticed.

Testers check before installing:

```bash
sha256sum -c holohomes-<version>.tar.gz.sha256
tar -xzf holohomes-<version>.tar.gz && (cd holohomes-<version> && sha256sum -c SHA256SUMS)
npm run preflight -w unyt -- --role <operator|host|guest> --happ holohomes-<version>/artefacts/holo_airbnb.happ …
# or, in a checkout of the same commit (needs hc):
npm run verify:artefacts -- --happ <dir>/holo_airbnb.happ --manifest <dir>/holohomes-manifest.json --identity
```

`verify:artefacts` unpacks the hApp, recomputes the DNA hash, and compares every zome with the manifest.
`--identity` also requires the manifest's DNA to be the one in `release/dna-identity.json`. `preflight` checks the
package, the runtime and the machine ([ALPHA_OPERATOR_GUIDE.md](ALPHA_OPERATOR_GUIDE.md)).

## 6. Start the network

The operator starts a new network with the distributed files ([ALPHA_OPERATOR_GUIDE.md](ALPHA_OPERATOR_GUIDE.md),
[NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md)):

```bash
npm run net:operator -w unyt -- --public-url http://<operator-ip>:47300 \
  --happ <dir>/holo_airbnb.happ --manifest <dir>/holohomes-manifest.json --data <new directory>
```

The operator refuses the hApp unless its sha256 matches the manifest's and the manifest's DNA is the
canonical one. It writes `network.json` with the hApp's sha256, version, DNA identity and build
configuration. Each participant joins with `--happ <dir>/holo_airbnb.happ`. A participant whose hApp
differs is refused before anything is installed.

## 7. Afterwards

- Keep the release's `dist/` directory, the package and its `network.json`. With the commit, they are enough to rebuild and
  check what ran.
- A tag (`git tag v0.1.0-alpha.1 <commit>`; draft notes in [releases/](releases/)), a merge into `main`, a GitHub release, or any public download
  needs the owner's authorisation. CI artefacts expire (30 days) and are not a release.

# Release process (supervised Alpha 1)

How to produce, check and hand out the HoloHomes hApp for a supervised test network. There is no public
release: nothing here publishes, tags or merges, and each of those needs the project owner's separate
authorisation. Background: [REPRODUCIBLE_BUILDS.md](REPRODUCIBLE_BUILDS.md) (how the build is made
reproducible), [DNA_VERSIONING.md](DNA_VERSIONING.md) (when the DNA may change),
[NETWORK_TOPOLOGY.md](NETWORK_TOPOLOGY.md) (running the network).

## What is distributed

| File | Who needs it | Purpose |
|---|---|---|
| `holo_airbnb.happ` | operator and every participant | the application |
| `holohomes-manifest.json` | operator; participants who want to check | what the hApp is: commit, DNA hash, every zome's sha256, toolchain, build configuration |
| `SHA256SUMS` | anyone | `sha256sum -c SHA256SUMS` |
| `unyt/vendor/unyt.happ` | everyone | not ours: fetched and sha256-checked by `npm run fetch -w unyt` |
| `network.json` | participants | written by the operator when the network starts; public (no keys) |

`build-info.json` (build time, CI run) travels with the artefacts but is not part of what is verified.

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

## 4. Hand out

Give testers the three files above through the supervised channel. Send the hApp sha256 and DNA hash a
second way too (for example in the invitation message), so a swapped file is noticed.

Testers check before installing:

```bash
sha256sum -c SHA256SUMS
# or, in a checkout of the same commit (needs hc):
npm run verify:artefacts -- --happ holo_airbnb.happ --manifest holohomes-manifest.json --identity
```

`verify:artefacts` unpacks the hApp, recomputes the DNA hash, and compares every zome with the manifest.
`--identity` also requires the manifest's DNA to be the one in `release/dna-identity.json`.

## 5. Start the network

The operator starts a new network with the distributed files (NETWORK_TOPOLOGY.md):

```bash
npm run net:operator -w unyt -- --public-url http://<operator-ip>:47300 \
  --happ <dir>/holo_airbnb.happ --manifest <dir>/holohomes-manifest.json --data <new directory>
```

The operator refuses the hApp unless its sha256 matches the manifest's and the manifest's DNA is the
canonical one. It writes `network.json` with the hApp's sha256, version, DNA identity and build
configuration. Each participant joins with `--happ <dir>/holo_airbnb.happ`. A participant whose hApp
differs is refused before anything is installed.

## 6. Afterwards

- Keep the release's `dist/` directory and its `network.json`. With the commit, they are enough to rebuild and
  check what ran.
- A tag (`git tag alpha-1.1 <commit>`), a merge into `main`, a GitHub release, or any public download
  needs the owner's authorisation. CI artefacts expire (30 days) and are not a release.

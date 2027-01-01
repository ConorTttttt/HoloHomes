# DNA versioning

The HomesDemo DNA hash decides who is on the same network: peers whose DNA hashes differ never see each
other's data. This page describes what changes the DNA hash, how each version is recorded, the one-time
Alpha 1.1 change, and the procedures for changing the integrity code (a new DNA) and the coordinators
(the same DNA).

## What the DNA hash covers

| Changes the DNA hash | Does not change it |
|---|---|
| any byte of `rentals_integrity.wasm` or `agent_linking_integrity.wasm`: integrity source, any crate compiled into them (hdi, serde, h3o, geohash, `geo_utils`, `identity_attestation`, …), `Cargo.lock` versions of those, the compiler, compiler flags, path remapping, the release profile | coordinator zomes (`rentals`, `agent_linking`) |
| the DNA manifest's integrity part: DNA name, zome names and order, `network_seed`, `properties` | the hApp manifest's description, `workdir/happ.yaml` fields outside the DNA |
| | the UI, the Unyt client, the executor, docs |

Formatting counts. `cargo fmt` on the integrity crates moves panic locations, and so changes the
DNA; that is why CI formats only the coordinator crates. A network's seed turns the DNA identity into
that network's cell DNA hash (`network.json` → `homesdemoDnaHash`); the identity itself is the
seedless hash.

## Versions

`release/dna-identity.json` holds the current expected DNA and its history.

| DNA version | DNA hash | Built with | Status |
|---|---|---|---|
| alpha-1 | `uhC0ki0TWdZc_MypS7Ob5O1_CwRfeUgmvq61rNI0fPedrXM1zgTjN` | rustc 1.99.0 (rustup), no remapping; the wasm held `/home/<user>/…` paths | superseded. Reproducible only on the original machine layout. |
| alpha-1 (Nix) | `uhC0khTWwmkzSsWrGJVmS_ufeVJCKtMOeI8l6sVQ-G_9asVNErvxt` | rustc 1.95.0 (holonix), no remapping: CI's hApp before this change | never used on a network |
| **alpha-1.1** | **`uhC0k18eo63w7zqkRpSijxb0LnP4RpjoHkssbhYhA3pvy0cAW8Ax4`** | rustc 1.99.0, canonical flags and remapping (`hh-canonical-1-b0b52d7c6854`) | **current** |

The integrity source of alpha-1 and alpha-1.1 is identical. The hash changed once, with the owner's authorisation (2026-12-17), because the wasm no longer contains machine paths. No validation rule,
entry type or link type changed.

The HomesDemo rename changed the experimental booking-agreements DNA that this branch builds, from
`uhC0kuiG1qUda_u7e61gCbIv6tVRsBKQQIkknJOblnPjzKrYuQ690` to
`uhC0kTZP8-TK_nLPD3bLYB3sUlWHwXGnGS8-pDMOLGC5ig86AnjP4`
(`release/experimental/booking-agreements-v2-dna-identity.json`). Nothing moves across: data folders, browser storage,
invitations, app ids and escrow agreement titles were renamed too. Settle or abandon any test escrow with the older build.

## What the one-time change means for existing data

alpha-1 and alpha-1.1 are separate networks. Nothing moves across automatically, and the tools refuse to
mix them.

- **Agent keys (test identities).** A key lives in a conductor's keystore, not in the DNA. The network
  tools give each new data directory a new key, so a participant on the alpha-1.1 network has a new agent
  key. Signed identity attestations (Flowsta) name the key, so they would need to be issued again.
- **Records** (listings, booking requests, terms, messages, reviews, receipts, escrow service records)
  stay on the alpha-1 network's DHT and in the data directories of the conductors that held them. They are
  not copied or migrated. A host recreates listings on the new network.
- **Escrow agreements and locked funds.** The Unyt hApp and its DNA did not change, but each test network
  has its own Unyt network (its own seed and progenitor), so an alpha-1 network's locks stay in that
  network's Unyt cells. **They are not migrated.** To close them, run the alpha-1 network with its
  original hApp and data, and let its executor settle or refund each lock (ESCROW_RECOVERY.md). Otherwise
  they stay locked: HHT test credits, with no monetary value.
- **Existing data directories are kept.** `net:operator` refuses a data directory whose `network.json`
  predates canonical builds or names another hApp, and `net:join` refuses one whose installed apps belong
  to another network. In both cases nothing is changed: use a new `--data` directory for the new network.
  As of 2026-12-17, the alpha-1 networks found were all on the development machine:
  - the rehearsal and test networks on its scratch disk, kept;
  - the single-conductor devnets in `unyt/.devnet/` of each checkout, also kept. `npm run devnet`
    deletes and recreates its conductor on every start, by design, so a devnet always runs the current
    build and never an old DNA by accident.

## Procedure: an intentional DNA change (integrity or build configuration)

A new DNA means a new network: plan it as a protocol upgrade, never as a routine build.

1. Make the change on a branch. CI's `DNA identity` steps fail with "integrity change" (or "build
   drift" for a toolchain or flag change). That failure is the signal; do not silence it.
2. Decide whether it is intended. Build drift that nobody intended is a defect: fix the toolchain or the
   configuration, not the expected hash.
3. Build with `npm run build:canonical` (`HH_SKIP_IDENTITY_CHECK=1`) and run `npm run verify:reproducible`.
4. Edit `release/dna-identity.json` by hand, in the same pull request:
   - the new `dnaHash`, the integrity zome checksums, the toolchain and `buildConfig`;
   - a new `dnaVersion`;
   - the previous entry moved into `history` with a note.

   CI never updates this file. The `Reproducible build` workflow marks a pull request that changes it,
   so reviewers see the protocol change.
5. Plan existing networks: announce the change; settle or refund open escrow locks on the old network;
   start a new network with a new `--data` directory (RELEASE_PROCESS.md). Records do not carry over.
6. Re-run the legacy compatibility build (`scripts/build-legacy-happ.sh`). Old coordinators only share
   the new network if their integrity code is unchanged, so suite 11 shows whether that still holds.
7. Record the change in INTEGRATION_REPORT.md and here, in the version table.

Changing the compiler or flags in `scripts/canonical-env.sh`, `rust-toolchain.toml` or `flake.nix` also goes
through these steps. Bump `HH_BUILD_SCHEME` when the flags or the remapping scheme change.

## Procedure: a coordinator-only update (same DNA)

A coordinator change leaves the DNA hash as it is: old and new coordinators share one network, and suite 11
tests exactly that against the `55fc01b` coordinator.

1. Change only coordinator crates. CI's `DNA identity` step must still pass: that is how a
   coordinator-only change is confirmed.
2. Build and record as in RELEASE_PROCESS.md. The manifest shows the same DNA hash with new coordinator
   checksums and a new hApp sha256.
3. Make sure the new coordinator reads data the old one wrote, and that the old coordinator, still on
   other peers, copes with the new one's data (booking synchronisation tests, suite 11).

**Limitation (Alpha 1.1):** the network tools pin one hApp per network. `network.json` records the
hApp's sha256, and `net:join` refuses any other hApp, so a coordinator update cannot be rolled
onto a running test network with these tools. Two options for now:

- start a new network with the updated hApp;
- update each conductor's coordinators through Holochain's admin API, which preserves the data. Then
  the operator must hand out a revised `network.json`, because the tools will otherwise refuse the new hApp.

Automating this (`net:operator --coordinator-update`, accepting a list of hApp checksums with one DNA
identity) is a follow-up. See KNOWN_LIMITATIONS.md.

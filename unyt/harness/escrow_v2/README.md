# Escrow template harness

Runs `unyt/templates/holohomes_booking_escrow_v2/execution_code.rhai` (and, as a regression check,
the unchanged v1 template) through Unyt's own Rhai engine, the published `rave_engine` crate,
natively. No conductor and no network are involved. It is one execution at a time, with
`previous_execution` carried the way the Unyt DNA carries it and the executed time injected.

Each run checks conservation in the booking's own unit:
`paid out + newly locked == parked this run + carried lock`. A refused run (the script throws)
must leave the state as it was. Every scenario runs in units 0, 1 and 2 (HHT-GBP/EUR/USD), with
whole and cent amounts. `the_template_pays_the_shared_payout_vectors` drives the template to each
outcome in `unyt/test/fixtures/agreements-v2-vectors.json`. It checks that the template pays exactly
what `payoutV2` in `unyt/lib/agreementsV2.ts` says, and so what the coordinator's estimates and
the UI fixtures show.

```sh
cd unyt/harness/escrow_v2
systemd-run --user --scope --unit=hh-escrow-harness -p MemoryMax=2500M -p MemorySwapMax=0 \
  env CARGO_TARGET_DIR=/mnt/holochain/cargo-target/holohomes-escrow-harness CARGO_BUILD_JOBS=2 cargo test
```

The crate is its own workspace, so it never joins the DNA build. `Cargo.toml` pins
`holo_hash`, `holochain_integrity_types` and `holochain_zome_types` to the DNA's versions
(hdk 0.7.1 / hdi 0.8.1). Without the pins, `rave_engine` resolves a second
`holochain_wasmer_common` and fails to compile.

**What this is not.** `rave_engine` 0.13.0 is the published engine. The pinned Unyt sandbox
(`unyt/vendor/VERSION`) does not state its engine version. The DNA-side rules (conservation as the
DNA enforces it, executor authority, the time bounds) are exercised only by the live suites.

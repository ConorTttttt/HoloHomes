# HoloHomes Alpha 1.4 — Integration Report

**Branch:** `integration/alpha-1.4`  
**Base:** `integration/alpha-1.3` (`c2a49a8`)  
**Merged feature branches (`--no-ff`, history-preserving):**
- `feat/booking-agreements-v2` (`ac9b6ac`)
- `feat/marketplace-ux-v2` (`5a8966d`)

**Verified code / canonical-build commit:** `257fb0d909d7d6dc9921cfec36e60173584980eb`  
**Experimental Rentals v2 DNA:** `uhC0kuiG1qUda_u7e61gCbIv6tVRsBKQQIkknJOblnPjzKrYuQ690`  
**Shared Media DNA (unchanged):** `uhC0kzpL3xNvACIRnO4Yj--jzOikhlKTdS2gnUTD9mR79XeDKoNjm`  
**Pinned Unyt hApp SHA-256:** `e8a283195718bbad94d746ab31cf9a67d452f593ebb67bd8697c36d9aaf72dcd`

> **TEST NETWORK ONLY.** HHT test credits (`HHT-GBP`, `HHT-EUR`, `HHT-USD`) have no monetary value.
> The escrow executor is a trusted local test operator. This branch targets a **draft PR** against
> `integration/alpha-1.3` — it is not merged, tagged, or released.

---

## 1. Key Commits & Conflict Resolutions

- `ffa81b3` / `647a5fc` — History-preserving merges of `feat/booking-agreements-v2` (`ac9b6ac`) and `feat/marketplace-ux-v2` (`5a8966d`). Resolved the 3 overlapping files deliberately:
  - `ui/src/contracts/bookingAgreementsV2.ts`: kept `ac9b6ac` verbatim (latest authoritative contract).
  - `ui/src/contracts/fixtures/quote.gbp.json`: byte-identical; kept `ac9b6ac`.
  - `ui/src/lib/bookingLifecycle.ts`: combined all v2 statuses/deadlines/labels with UX v2 `formatDeadline`, `staySection()`, cautious `PaymentFailed`/`Settled` wording, and `hostAttention()`.
- `02b0146` — Live `HolochainAdapter` v2 agreements implementation (all 14 externs, 64-byte signature round-trip, live `detectAgreementsV2()` capability probe), `resolvePublicPromotionCode()`, `SpecialOffer` message rendering, `process_host_duties` single-flight polling, and `PendingHost` retry button.
- `ffb7fba` — V2 recovery profile (`V2_ESCROW_PROFILE`) in `unyt/lib/recovery.ts`, distinguishing same-identity executor restart from unsupported failover; fixed bug omitting `allocated.fee` in `guestShareOfLock` during low-award `dispute_resolved` verification.
- `0279b51` / `72b2499` — Live v2 Unyt escrow (`20-escrow-v2.test.ts`), 12-stage recovery (`21-recovery-v2.test.ts`), Scenarios A–E + promotions + auto-accept (`22-acceptance-scenarios-v2.test.ts`), independent network suite (`23-independent-v2-network.test.ts`), Sweettest versioning (`legacy-alpha-1-3-tests` + `agreements_v2_compat.rs`), `.demo/alpha-1.4` default demo dir, 7 v2 sample listings, desktop `0.1.0-alpha.4`.
- `0a2488c` — UI polish discovered during live validation: `HostTerms.tsx` attaches `escrow_service` on manual escrow policies; `EscrowPanel.tsx` adds explicit headlines for `PaymentReconciling`, `InspectionPending`, `DepositClaimed`, `DepositDisputed` and net host payouts; `EscrowQuote.tsx` explicitly labels the host-paid service fee in v2 `Agreed price breakdown`.
- `7020a34` — Verified 6-conductor independent v2 network suite (with `media-provider`, concurrent photo upload + offline-host retrieval, guest restart recovery & full refund), `agreements_v2_compat.rs`, `scripts/test-sweettests-v2.sh`, `unyt/devnet/devnet.ts` v2 booking policies, and CI workflow updates.
- `257fb0d` — Added `e2e/tests/live-08-agreements-v2.spec.ts`, updated `e2e/helpers/holohomes.ts` and `e2e/tests/live-04-pending-refund.spec.ts` for v2, and updated `desktop/scripts/e2e-packaged-desktop.mjs` for v2 booking policies and production check-in date gating.

---

## 2. Canonical Build & Two-Checkout Reproducibility

`bash scripts/verify-reproducible.sh HEAD` at `257fb0d909d7d6dc9921cfec36e60173584980eb` succeeded with **byte-identical** outputs across two independent checkout paths (second path containing a space):

| Artefact | SHA-256 |
|---|---|
| `holo_airbnb.happ` | `5adfcd309f61fc439140a70a02bd258799e5132e66a6e7c1341eabef8d009920` |
| `rentals.dna` | `c07c83a3fd781572c59560ebc8f72bd3a5c4b93f7e5dd21d58f07c1fbf3f0e52` |
| `holohomes-manifest.json` | `6a59f5bfc731a59fece3c4a1cd0f8d2297a4f0fa7fe9b23859823e8d79b3e3c5` |
| `wasm/rentals_integrity.wasm` | `ff7dbec8ae201305913084e24483e89a78c2e6a682771172822cc1df980e2973` |
| `wasm/agent_linking_integrity.wasm` | `084e4508996e628af1b154ed5b6d1ff1e22589c91a54035f8cc539689d888bc1` |
| `wasm/rentals.wasm` | `679b6cd5880248f9f443ef9204d0cb81249027c205c3325d1f88b651e52724f6` |
| `wasm/agent_linking.wasm` | `e9d6905e81f610b222a460b649e23eb077d2a030ae2fa40771dda3efa1756c4a` |
| `holo_airbnb_media.happ` | `6b53ef2d056f936c2eb7536b820660b6e7fc578bcf725857143a0c61514402b8` |
| `holo_airbnb_media_provider.happ` | `c3c7019037d11d4d6d2b95f09a196f3ac6f62e84bf509a4edb110642a8471937` |
| `media.dna` | `b404bef2f985ae8913369a69f74b216c41546e21f7efe411a4f25798` |
| `media-manifest.json` | `888fcd9b8ece0c508c7e1634fd9c6c9eb94d9bce8695b0d342e1bb1594851b60` |
| `wasm/media_integrity.wasm` | `797dea6c8c9ba985bac5dae59723562aeebf10ce30e54ee766ef6ff3eeeac927` |
| `wasm/media.wasm` | `bd64fb61572f1468e5b6d274149a88a25b4771cdecc56bdb523a6f627e257b2a` |

Packaging guardrails verified:
- `scripts/package-alpha.sh` refused the active experimental DNA.
- `desktop/scripts/package-linux.sh` without `--experimental-local` refused the active experimental DNA.
- `release/dna-identity.json` and `release/experimental/shared-media-dna-identity.json` are untouched.

---

## 3. Complete Unique Test Results

| Suite | Passed | Failed | Skipped / Preserved | Notes |
|---|---:|---:|---:|---|
| Rust `rentals_integrity --lib` | 20 | 0 | 0 | Deadline tiers, bands, validation |
| Rust `rentals --lib` | 50 | 0 | 0 | Shared vectors, DST, reconciliation |
| Rust `geo_utils` | 9 | 0 | 0 | Geohash / H3 |
| Rust `media_integrity --lib` | 6 | 0 | 0 | Media chunk & manifest validation |
| Rhai harness (`unyt/harness/escrow_v2`) | 20 | 0 | 0 | `rave_engine` 0.13.0, 54 payout vectors |
| Unyt unit (`npm run test:unit -w unyt`) | 119 | 0 | 0 | Includes 5 new v2 recovery tests |
| Standalone unit | 17 | 0 | 0 | |
| UI unit (`npm run test -w ui`) | 220 | 0 | 0 | Re-run after `EscrowQuote.tsx` fix |
| Desktop unit (`npm --prefix desktop run test`) | 29 | 0 | 0 | |
| Fixture drift (`generate-v2-fixtures.ts --check`) | 8 files | 0 | 0 | |
| Sweettests v2 (`scripts/test-sweettests-v2.sh`) | 25 | 0 | 8 preserved | 8 Alpha 1.3 tests gated behind `legacy-alpha-1-3-tests` |
| Live Unyt v2 escrow (`20-escrow-v2.test.ts`) | 5 (13 scenarios) | 0 | 0 | 13/13 `conservation_sum_micros = 0` |
| Live v2 recovery (`21-recovery-v2.test.ts`) | 2 (12 stages) | 0 | 0 | Independent & full restarts, failover refusal |
| Live v2 scenarios (`22-acceptance-scenarios-v2.test.ts`) | 4 | 0 | 0 | Scenarios A–E, offers, auto-accept, race |
| Independent 6-conductor v2 (`23-independent-v2-network.test.ts`) | 1 | 0 | 0 | Includes offline-host photo retrieval (`594 ms`) & guest restart (`27 ms`) |
| Browser mock Playwright (`e2e.sh mock`) | 35 | 0 | 0 | 6.2 m |
| Browser manual-executor (`e2e.sh live-manual`) | 2 | 0 | 10 auto-only | `live-04`, `live-07` |
| Browser live v2 (`e2e.sh live`) | 3 | 0 | 4 legacy v1 | `live-06`, `live-07`, `live-08`; `live-01/02/03/05` preserved as Alpha 1.3 |
| Clean `.deb` verification (`verify-clean-desktop.mjs`) | PASS | 0 | 0 | Fresh 3.1 s (`gnome_libsecret`), return 0.7 s, `basic_text` refused |
| Portable `.tar.gz` clean launch | PASS | 0 | 0 | `ready`, `gnome_libsecret`, DNA + Unyt verified |
| Packaged desktop acceptance (`e2e-packaged-desktop.mjs`) | 22/22 steps | 0 | 0 | 4m18s, lock 9.4 s, zero orphan conductors, restart persistence verified |

---

## 4. Packaged Desktop & Installer Details

- **Debian package:** `/mnt/holochain/hh-tmp/alpha-1.4/packages/holohomes-desktop_0.1.0~alpha.4+experimental_amd64.deb` (122 MB, SHA-256 `627d4dd5e56d211268c64a7ebb3faab5bf75b304e97f2751582685ce3c63f751`)
- **Portable archive:** `/mnt/holochain/hh-tmp/alpha-1.4/packages/holohomes-desktop-0.1.0-alpha.4-experimental-linux-x64.tar.gz` (164 MB, SHA-256 `af4bf0a01f1231910a3ca59810182bf6104bdd89383eef98cd4720de8d1767a7`)
- **Hygiene audit:** Passed (no `unyt.happ`, no sourcemaps, no secrets, no home/build-machine paths).
- **Packaged desktop acceptance metrics** (`/mnt/holochain/e14/results.json`):
  - Operator ready: `22,819 ms`
  - Host launch / provision / memory: `1,155 ms` / `38,626 ms` / `2,181 MB` (890 MB Electron + 1,292 MB conductor)
  - Guest launch / provision / discovery / memory: `1,288 ms` / `45,290 ms` / `1,668 ms` / `2,291 MB`
  - Authorise → escrow lock: `9,387 ms`
  - Clean shutdown: `1,313 ms` (host) / `132 ms` (guest), zero orphaned conductors, locks released
  - Restart persistence: `26,815 ms` (host) / `25,981 ms` (guest)

---

## 5. Readiness Assessment for Supervised Testers

**Ready for supervised experimental testing** on isolated test networks using HHT test credits only. All v2 financial, recovery, privacy, media, desktop packaging, reproducibility, and acceptance checks pass on real Holochain 0.7.1 + pinned Unyt conductors. Not ready for real money or unattended public networks due to the documented trust/liveness constraints (single trusted executor with no failover, host-attested `accepted_at` timestamp, coordinator-enforced private-offer redemption limits, and multi-day inspection timing exercised deterministically via elapsed UTC timestamps rather than multi-day wall-clock waits).

See also:
- [ALPHA_1_4_FINANCIAL_VALIDATION.md](ALPHA_1_4_FINANCIAL_VALIDATION.md)
- [ALPHA_1_4_MIGRATION.md](ALPHA_1_4_MIGRATION.md)
- [ALPHA_1_4_USER_TESTING.md](ALPHA_1_4_USER_TESTING.md)

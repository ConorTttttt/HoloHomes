# HomesDemo Alpha 1.3 → Alpha 1.4 Migration & Compatibility

**Branch:** `integration/alpha-1.4`  
**Experimental v2 Rentals DNA:** `uhC0kTZP8-TK_nLPD3bLYB3sUlWHwXGnGS8-pDMOLGC5ig86AnjP4` (before the HomesDemo rename: `uhC0kuiG1qUda_u7e61gCbIv6tVRsBKQQIkknJOblnPjzKrYuQ690`, a separate network)  
**Alpha 1.3 Rentals DNA (preserved untouched):** see `release/dna-identity.json` on `integration/alpha-1.3` (`c2a49a8`)  
**Shared Media DNA (unchanged):** `uhC0kzpL3xNvACIRnO4Yj--jzOikhlKTdS2gnUTD9mR79XeDKoNjm`

---

## 1. Non-Destructive Side-by-Side Policy

Alpha 1.4 runs under a **new experimental rentals DNA identity** (`release/experimental/booking-agreements-v2-dna-identity.json`).

- **Never automatically delete, migrate, or reinstall an existing Alpha 1.3 participant.**
- **Existing open Alpha 1.3 bookings and escrows MUST remain on the Alpha 1.3 network until settled or cancelled.** A Unyt escrow lock belongs to one agreement, one template (`v1`), and one executor key.
- **Demo data isolation:** Alpha 1.4 defaults its local full demo directory to `.demo/alpha-1.4/` (previously `.demo/full/` in Alpha 1.3), so existing Alpha 1.3 demo state is never overwritten.
- **Release identities untouched:** `release/dna-identity.json` and `release/experimental/shared-media-dna-identity.json` were not overwritten. Both `scripts/package-alpha.sh` and `desktop/scripts/package-linux.sh` (without `--experimental-local`) refuse to package an active experimental DNA.

---

## 2. Version Compatibility Matrix

| Component / Suite | Alpha 1.3 DNA (`v1`) | Alpha 1.4 Experimental DNA (`v2`) | Status |
|---|---|---|---|
| Listings, search, availability, gallery, identity | Supported | Supported | Passed on v2 Sweettests |
| Private messaging & private arrival info (without v1 escrow) | Supported | Supported | Passed on v2 Sweettests & live-06 |
| Host property visibility (hide/restore) | Supported | Supported | Passed on v2 (`live-07`) |
| `accept_booking_with_escrow` (no booking policy, guest-paid fee) | Supported | **Refused with `[POLICY_REQUIRED]` (zero writes)** | Verified in `agreements_v2_compat.rs` |
| Booking policy, v2 quotes, host-paid fee, deposit inspection | Not supported | Supported | Verified live (`20-escrow-v2.test.ts`) |
| Promotions, signed private offers, automatic acceptance | Not supported | Supported | Verified live (`22-acceptance-scenarios-v2.test.ts`, `23-independent-v2-network.test.ts`) |
| Frontend `HolochainAdapter` agreements capability probe | `adapter.agreements === undefined` | Enabled via live zome probe | Verified in `terms.test.ts` |

---

## 3. Sweettest Versioning (Phase 7)

The 8 Alpha 1.3 Sweettests that drive the legacy v1-escrow flow were **not deleted or weakened**. They remain intact behind Cargo feature `legacy-alpha-1-3-tests` (run on the frozen Alpha 1.3 DNA):

| File | Legacy-Gated Tests (`legacy-alpha-1-3-tests`) | Active v2 Tests | v2 Result |
|---|---:|---:|---|
| `availability.rs` | 0 | 3 | 3/3 passed |
| `bookings.rs` | 0 | 2 | 2/2 passed |
| `gallery.rs` | 0 | 2 | 2/2 passed |
| `geo_search.rs` | 0 | 1 | 1/1 passed |
| `identity.rs` | 0 | 1 | 1/1 passed |
| `v2_features.rs` | 0 | 6 | 6/6 passed |
| `private_locations.rs` | 2 | 2 | 2/2 passed |
| `private_messaging.rs` | 1 | 3 | 3/3 passed |
| `lifecycle.rs` | 4 | 0 | Replaced by `agreements_v2` + `20-escrow-v2.test.ts` + `21-recovery-v2.test.ts` |
| `pricing.rs` | 1 | 0 | Replaced by `agreements_v2` + `20-escrow-v2.test.ts` + `agreements-v2-vectors.json` |
| `agreements_v2.rs` | 0 | 3 | 3/3 passed |
| `agreements_v2_compat.rs` | 0 | 2 | 2/2 passed (`[POLICY_REQUIRED]` zero-write + v2 compat) |
| **Total** | **8 preserved** | **25 active** | **25/25 passed** |

### Multi-Test Process Stall Root Cause

Measured directly on `gallery` running 2 tests back-to-back in one process under `MemoryMax=5G` (`scripts/test-sweettests-v2.sh` diagnostic):

| Elapsed | Process RSS | Open FDs | Threads |
|---|---:|---:|---:|
| 5 s (test 1 start) | 514 MB | 66 | 106 |
| 30 s (end of test 1) | 1,987 MB | 173 | 164 |
| 55 s (end of test 2) | 2,818 MB | 275 | 173 |

In-process Sweettest conductors retain ~1.2–1.5 GB RSS and ~100 FDs per test without reclaiming them when the test finishes. Running 3–4 tests in one process exhausts the 5 GB memory cap. Running **one test per process** via `scripts/test-sweettests-v2.sh` resolves this reliably.

---

## 4. Live Browser Spec Versioning

| Spec | Status on Alpha 1.4 v2 | Notes |
|---|---|---|
| `live-04-pending-refund.spec.ts` | **Passed** (`live-manual`) | Updated panel headline regex for UX v2 (`Waiting for escrow lock`) |
| `live-06-private-arrival.spec.ts` | **Passed** (`live`) | Uses v2 booking policy via updated helpers |
| `live-07-host-visibility.spec.ts` | **Passed** (`live` & `live-manual`) | Independent of escrow version |
| `live-08-agreements-v2.spec.ts` | **Passed** (`live`) | New v2 spec: host-paid fee `200 HHT-GBP`, date gating, post-lock full refund |
| `live-01`, `live-02`, `live-03`, `live-05` | **Legacy Alpha 1.3 (unsupported on v2)** | Untouched; assume v1 guest-paid fee and immediate check-in/out on future stays (`EARLY_CHECK_IN_MICROS = 12 h` forbids this on v2). Replaced on v2 by `live-08`, `20-escrow-v2.test.ts`, and `22-acceptance-scenarios-v2.test.ts`. |

---

## 5. Steps for Hosts Moving from Alpha 1.3 to Alpha 1.4

1. Settle or cancel any active bookings on Alpha 1.3 before stopping that network.
2. Install the Alpha 1.4 experimental desktop package alongside (or in a separate `--profile`) from Alpha 1.3.
3. Re-publish listings on the Alpha 1.4 network and configure **Booking preferences & promotions** (time zone, payment mode, refundable deposit, cancellation policy, acceptance mode).
4. Keep Alpha 1.3 data directories untouched until you are certain no open bookings or receipts remain.

# Alpha 1.1 integration report

Branch `integration/alpha-1.1`, created on 2026-12-18 from `feat/private-messaging`. It is not merged into `main`,
and `integration/alpha-1` is unchanged. No release was published and no tag created.

Related: [FINANCIAL_RECONCILIATION.md](FINANCIAL_RECONCILIATION.md), [NETWORK_RELIABILITY.md](NETWORK_RELIABILITY.md),
[PRIVATE_MESSAGING.md](PRIVATE_MESSAGING.md), [HOST_PROPERTY_MANAGEMENT.md](HOST_PROPERTY_MANAGEMENT.md),
[KNOWN_LIMITATIONS.md](KNOWN_LIMITATIONS.md).

## 1. Branch history

Ancestry, checked with `git merge-base --is-ancestor` before merging:

| Branch | Head | Relation to `feat/private-messaging` | Action |
|---|---|---|---|
| `feat/private-property-locations` | `02e2d71` | ancestor | already contained |
| `feat/property-accuracy-and-offers` | `d2dfaaf` | ancestor | already contained |
| `feat/wallet-onboarding`, `integration/alpha-1`, escrow recovery | — | ancestors | already contained |
| `feat/private-arrival-ui` | `7a48d6b` | not contained; ancestor of host-property-management | merged through host-property-management |
| `feat/host-property-management` | `f8a1ee0` | not contained | merged: `cd4be5b` |
| `feat/standalone-wallet` | `bf7efca` | diverged at `161bce9`, 4 commits behind `integration/alpha-1` | **not merged** (see below) |

`feat/host-property-management` and `feat/private-arrival-ui` change only the UI, e2e tests and docs. Neither touches
`dnas/`, `unyt/` or `workdir/`, so the merge leaves the DNA as it was:
`git diff origin/feat/private-messaging integration/alpha-1.1 -- dnas` contains only the formatting of one Sweettest
file (`v2_features.rs`, not part of any wasm).

Commits on top of the merge:

| Commit | Change |
|---|---|
| `195d5d8` | Payout reconciliation in `unyt/lib/recovery.ts`: owed, visible and collected are separate states |
| `751c168` | Escrow panel keeps collecting until every owed payout is received; wallet shows released-but-arriving funds |
| `921612d` | Browser live tests wait for every receiver's receipts before reading balances |
| `7421be1` | Per-cell write lanes |
| `5c96fff` | Inbox shows when messages were last checked, a bounded Check now and a catching-up state |
| `851c1f9` | Live test 17: financial reconciliation |
| `76a62a0` | `cargo fmt` on one Sweettest (CI format check; also applied to `feat/private-messaging`) |
| `5f6dab4`, `b26877d`, `73b4e10` | Live test 18 (reconnection); test-network settings, measured |
| `e86556f` | Live test 16 MSG 8: five-party privacy scan |
| `c923ad2` | Mock private messaging browser test; welcome-guide race in mock specs |
| `83b24b7` | Browser live fixes found by running every merged spec together |
| `7e13129`, `4b7530f`, this commit | Documentation |

### Standalone wallet: not integrated

`feat/standalone-wallet` (43 files, about 6,100 lines: a standalone launcher, a wallet connection service, invite
parsing and a reworked onboarding flow) stays a separate stream for these reasons:

- **Incompatible network identity.** `inviteParser.ts` and the launcher's tests hard-code the canonical Alpha 1 DNA
  `uhC0k18eo63w…`. On this branch, which runs the experimental messaging DNA `uhC0kc-yCQS…`, every invite and
  connection would be classed as an incompatible network.
- **Not independently verified for settlement.** Its own documentation says its browser suite does not cover
  settlement, and it has no live conductor run against the private-messaging DNA.
- **Conflicts.** A trial merge (`git merge-tree`, nothing written) conflicts in `ui/src/App.tsx` (identity and
  conversation state) and `ui/src/unyt/session.ts` (its connection service against this branch's shared write lanes).
  Both are safety-relevant areas, so they should be merged deliberately, not as a side effect of this milestone.
- **Base.** It is 4 commits behind `integration/alpha-1` and has not taken the escrow-recovery changes.

To integrate it later: rebase onto `integration/alpha-1.1`, read the accepted DNA from the build manifest instead of a
literal, route its session writes through `sharedWriteLanes`, then run its mock and live onboarding suites and live
tests 01–02 against the experimental DNA.

## 2. Conflicts and resolutions

| File | Conflict | Resolution |
|---|---|---|
| `ui/src/adapters/MockHolochainAdapter.ts` | Messaging added `PrivateMessagingAdapter` and a `_myAgent` field; host management added `get myAgent`, `switchMockAgent`, `setMockHostOffline`, `setMockNextUpdateListingError`, `applyMockStateMutator` | The class implements all three adapter interfaces. The constructor sets `_myAgent` before it creates the mock messaging store and seeds it. Every host-management test hook is kept. |
| `ui/src/components/ListingDetail.tsx` | Messaging added `onContactHost`; host management added `previewMode` | Both props kept. In preview mode the host sees the guest view; private location and arrival data are not shown. |
| `ui/src/components/TripsView.tsx` | Icon imports; the arrival guide's Contact host called `setMessageBooking`, which messaging had removed | Imports merged. Contact host in the arrival guide now calls `onOpenConversation(booking)`, which opens the booking's private conversation. Covered by `mock-private-messaging.spec.ts`. |
| `ui/src/components/HostDashboard.tsx` | Icon imports | Merged. |
| `ui/src/App.tsx` | The mock `switchAgent` hook called `setAllMessages([])` (the removed plaintext store) | Replaced with `clearConversationStore(); setConversations([]); setOpenConversation(null);`. The identity effect still keys on `adapterAgentVersion`, so a switch also drops decrypted messages and arrival data. |
| `ui/src/adapters/seedData.ts` | Both bumped `SEED_STORAGE_VERSION` | Set to 6, so either branch's stored mock data is reseeded. |

Checks after the merge:

- No plaintext message method came back: a search for `send_message`, `get_messages_for_booking`, `setAllMessages`
  and `allMessages` across `ui/`, `unyt/` and `dnas/` finds nothing.
- Public listing previews, map pins and notifications use only the public listing and its area cell. Covered by the
  host-management preview test, the private-arrival mock tests and live MSG 8.
- The host dashboard opens booking conversations and manages arrival information. Guest Trips opens the arrival
  guide and conversations, and the guide's Contact host opens the same conversation.

## 3. Financial investigation

Details: [FINANCIAL_RECONCILIATION.md](FINANCIAL_RECONCILIATION.md).

- **Accounting is correct.** Over every live booking run (live test 17: REC 1 x 5 trials of simultaneous GBP and EUR,
  REC 2 delayed collection with message traffic and concurrent host collection, REC 3 guest frozen through
  settlement, REC 4 everything at once), each receiver ended with exactly its share and exactly one receipt. No
  distribution was missing, duplicated, or wrong.
- **−185 is the "released, awaiting the guest's receipt" state.** The guest can see Settled before its own deposit
  is collectable (7 of 12 bookings, window up to 8.3 s). The browser test read the guest's balance after waiting
  only for the host's receipts, and the escrow panel could stop polling inside that window.
- **Unproven:** which of the two produced the original −185 (that run's logs were not kept).
- **Fixed:** every browser test waits for each receiver's own receipts before reading balances (with structured,
  message-free diagnostics); the panel keeps collecting while anything is owed; the wallet shows *released,
  arriving* money separately and never in the balance. Expected amounts and timeouts are unchanged.
- **Verified:** scenario J & K passed 5 of 5 times on a fresh state (alone, in the full live run, and on three new
  devnets). Two further repeats in one devnet were refused at setup because the spec books fixed dates that
  the first repeat already held; the spec is not repeatable within one devnet.
- **Concurrency:** per-cell write lanes (one write in flight per cell, the person's actions first, background work
  coalesced); retries only for errors that wrote nothing. REC 4 proves at most one lock, one settlement, one
  `EscrowExecuted` and one receipt each, with exact deltas, under messages, checkout, acceptance, arrival updates
  and simultaneous collection. Longest wait for a person's write behind background work: 889 ms.

## 4. Network reconnection

Details and every run: [NETWORK_RELIABILITY.md](NETWORK_RELIABILITY.md).

The 0.4 s to 300 s+ variance has three causes in Holochain 0.7.1 / kitsune2 0.5.1, all found in the pinned sources
and confirmed by measurement and a transport trace:

1. a peer whose connection fails is quarantined as unresponsive until its next agent-info re-sign (about every
   15 minutes by default): the long tail;
2. an op is not re-sent for 5 minutes after its first publish, so a returning node waits for gossip;
3. after a restart, requests sent before the node knows its relay address are lost and wait out the 60 s request
   timeout, holding validation and zome calls.

Test networks now refresh agent info every 15 s, allow re-publishing after 20 s and poll the bootstrap server every
10 s (`unyt/lib/conductor.ts`). Faster gossip and shorter request timeouts were measured and rejected.

| Case (receipt seen by the sender) | Before | After |
|---|---|---|
| Online delivery | median 2.1 s, worst 3.0 s | median 0.6–3.3 s per run, worst 2.4–4.0 s |
| 45 s interruption | 3.4–4.3 s | 3.0–6.6 s (6 of 6) |
| 150 s interruption | did not recover in 15 minutes; 801 s in one run | 22.6–46.6 s (3 of 3) |
| Conductor restart (from launch) | 64.8–67.8 s | 65–68 s: unchanged, bounded by the request timeout |

Targets: online under 3 s met at the median, not always at the worst (up to 4.0 s on a loaded machine); normal
reconnection under 30 s met; degraded under 60 s met for outages, **not** for conductor restarts (about 65 s). The
launcher and hc-spin still use Holochain's defaults.

## 5. Privacy results

- **Five parties, live** (test 16 MSG 8, independent conductors): the executor, a second guest and an unrelated
  peer are refused arrival information and hold, in their full HoloHomes and Unyt states, no street address,
  arrival instructions, door code, coordinates (text or encoded), dispute detail or message text. The public
  dispute event names the category only. Positive controls: the host holds its private details, the scanned parties
  hold the sealed ciphertext. MSG 1–7 (message plaintext, booking notes, cancellation reasons, signals) pass as before.
- Booking request notes and cancellation explanations are scanned for in the unrelated peer's state by MSG 7
  (and travel privately in MSG 5), not by MSG 8 itself.
- **Metadata that remains visible** (unchanged, [COMMUNICATION_PRIVACY.md](COMMUNICATION_PRIVACY.md)): who talks
  to whom about which booking or listing, when, and how much (ciphertext sizes); that arrival information was
  delivered and its version; dispute categories.
- **Browser:** identity switching closes the open conversation and leaves no decrypted message on the page or in
  browser storage (mock messaging spec); public listing previews and the host's guest preview show no private
  address, postcode or code (host-management and private-arrival specs); the live private-arrival spec checks the
  public listing, the unrelated party's refusal and the guest's decrypted guide.
- **Hidden properties** keep the booked guest's arrival information and conversation (MSG 8, live-07, mock specs).

## 6. Test results (final source)

Counts are unique tests. Each suite ran once on the final source unless noted; nothing was added across branches.
Runs at commits `c923ad2` (conductor suites, Sweettests, Rust) and `83b24b7` (browser live; it changed only e2e
files).

| Suite | Passed | Failed | Skipped |
|---|---|---|---|
| Rust unit: geo_utils, identity_attestation, rentals_integrity, rentals (lib) | 58 | 0 | 0 |
| Sweettests | 26 | 0 | 0 |
| UI unit | 165 | 0 | 0 |
| Unyt unit | 99 | 0 | 0 |
| Live 01–12 | 61 | 0 | 1 (SYNC 6, see below) |
| Live 13 network booking | 7 | 0 | 0 |
| Live 14 network interruptions | 10 | 0 | 0 |
| Live 15 private arrival | 2 | 0 | 0 |
| Live 16 private messaging (incl. MSG 8) | 8 | 0 | 0 |
| Live 17 financial reconciliation | 4 | 0 | 0 |
| Live 18 reconnection | 1 | 0 | 0 |
| Browser mock (incl. host management, private arrival, offers, messaging) | 24 | 0 | 0 |
| Browser live (incl. live-06 private arrival, live-07 host visibility) | 10 | 0 | 1 (live-04, manual-executor only) |
| Browser live-manual (executor driven by the test) | 2 | 0 | 9 (live-only specs) |
| **Total** | **477** | **0** | **11** |

Notes:
- Before the final browser live run, two full runs failed 4 and 2 tests. All were test defects, fixed in
  `83b24b7` and described there (a stale wallet read, a spec opening another booking's guide, a guest out of test
  credit after every merged spec, a refresh nudge on a button already replaced by Retry). The logs are kept.
- Live 16 ran at `e86556f` with the final network settings; its run before that failed MSG 8 on a race in the new
  test itself (fixed there; log kept).
- **SYNC 6** (live 11) is skipped on this branch by design: it needs an acceptance written by an *older coordinator
  of the same DNA* (a legacy hApp). An experimental DNA has no older coordinator, so the test reports itself
  inapplicable with that reason. `integration/alpha-1` keeps and runs it.
- **Unverified:** physical (multi-machine, internet) networks; the GitHub workflows (section 8 of the delivery
  message); `feat/standalone-wallet` (not integrated).

## 7. DNA identity

- Experimental messaging DNA **`uhC0kc-yCQSH7wgR2RtWsxGERabwV7JdaLkahBGWzEVQkKY1Qh4cy`**, unchanged by the merge.
- `scripts/verify-reproducible.sh` on `c923ad2`: two exported checkouts at different paths (one with a space), each
  with its own target directory, byte-identical artefacts: hApp `b7299fabd40d9a1ae7355b453e0e36a91e9f3a3d7d0059e29c0a0b9f726ed7d4`,
  DNA bundle `5c53970a…`, integrity wasm `bd6032fd…` / `084e4508…`; matches
  `release/experimental/private-messaging-dna-identity.json`.
- `release/dna-identity.json` (Alpha 1, `uhC0k18eo63w…`) is unchanged. `scripts/package-alpha.sh` refuses the build
  ("experimental builds are never packaged") and writes nothing.

## 8. Remaining release blockers

1. **Experimental DNA.** Alpha 1.1 runs a new DNA (private locations and messaging). Releasing it needs a decided
   migration for Alpha 1 participants (a new network; nothing moves automatically) and a release identity.
2. **Restart reconnection (~65 s)** misses the 60 s target, and the launcher and hc-spin do not carry the
   test-network settings, so participants there can be excluded for up to ~15 minutes after an outage.
3. **Standalone wallet** not integrated (section 1).
4. **No internet multi-machine run** of the integrated branch.
5. **Executor trust and recovery limits** (unchanged: one executor key per lock, no failover).

## 9. Next milestone

- Carry the measured network settings into the launcher configuration (or upstream), and pursue the restart case
  upstream (fail fast before the relay address is known).
- Rebase `feat/standalone-wallet` onto this branch (DNA from the manifest, write lanes), verify its settlement path.
- A physical-network rehearsal on the experimental DNA, then the DNA migration plan and a release candidate.

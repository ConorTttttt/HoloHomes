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
| later | Live test 18 (reconnection), privacy scan MSG 8, mock messaging browser test, documentation |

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

See [FINANCIAL_RECONCILIATION.md](FINANCIAL_RECONCILIATION.md).

## 4. Network reconnection

See [NETWORK_RELIABILITY.md](NETWORK_RELIABILITY.md).

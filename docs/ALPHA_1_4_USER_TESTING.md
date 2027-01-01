# HomesDemo Alpha 1.4 — Supervised User Testing Guide

> **TEST NETWORK ONLY.** All payments use `HHT-GBP`, `HHT-EUR`, or `HHT-USD` test credits, which
> have **no monetary value**. The escrow executor is a trusted test operator running locally.
> Never use real payment information or personal addresses.

---

## 1. Installer & Checksums (Experimental Linux x86_64)

Built from commit `257fb0d909d7d6dc9921cfec36e60173584980eb` (reproducible byte-identically from two checkout paths):

These two packages predate the HomesDemo rename. Build a current one with `npm run desktop:package`; its files are named
`homesdemo-desktop…` as in the commands below, and it runs on a new network.

| Artefact | Path | Size | SHA-256 |
|---|---|---:|---|
| Debian installer | `/mnt/holochain/hh-tmp/alpha-1.4/packages/holohomes-desktop_0.1.0~alpha.4+experimental_amd64.deb` | 122 MB | `627d4dd5e56d211268c64a7ebb3faab5bf75b304e97f2751582685ce3c63f751` |
| Portable archive | `/mnt/holochain/hh-tmp/alpha-1.4/packages/holohomes-desktop-0.1.0-alpha.4-experimental-linux-x64.tar.gz` | 164 MB | `af4bf0a01f1231910a3ca59810182bf6104bdd89383eef98cd4720de8d1767a7` |

Embedded DNA identities:
- **Rentals v2 DNA (experimental):** `uhC0kuiG1qUda_u7e61gCbIv6tVRsBKQQIkknJOblnPjzKrYuQ690`
- **Media DNA (unchanged):** `uhC0kzpL3xNvACIRnO4Yj--jzOikhlKTdS2gnUTD9mR79XeDKoNjm`
- **Unyt bundle (`unyt.happ`, fetched on first launch, NOT bundled):** SHA-256 `e8a283195718bbad94d746ab31cf9a67d452f593ebb67bd8697c36d9aaf72dcd`

---

## 2. Exact Commands to Start the Isolated Alpha 1.4 Demo

Alpha 1.4 uses **`.demo/alpha-1.4/`** by default and never touches an existing Alpha 1.3 `.demo/full/` directory.

```bash
# Verify installer checksum
sha256sum -c homesdemo-desktop_0.1.0~alpha.4+experimental_amd64.deb.sha256

# Option A: Install Debian package
sudo apt install ./homesdemo-desktop_0.1.0~alpha.4+experimental_amd64.deb

# Option B: Or unpack portable archive
tar xzf homesdemo-desktop-0.1.0-alpha.4-experimental-linux-x64.tar.gz

# Start isolated demo with 7 v2 sample listings and both desktop windows
npm run demo:full -- --sample-listings

# Inspect status, stop, resume, or reset only this demo
npm run demo:status
npm run demo:stop
npm run demo:resume
npm run demo:reset -- --confirm <demo-id>
```

To use an unpacked portable binary or separate data directory:

```bash
HOMESDEMO_DEMO_DIR=/mnt/holochain/hh-tmp/my-a14-demo \
  npm run demo:full -- --sample-listings --app /path/to/homesdemo-desktop
```

### Test-Credit Balances & Permissions

- Each participant receives a mutual-credit limit of **5,000** per currency (`HHT-GBP`, `HHT-EUR`, `HHT-USD`), allowing spending down to `-5,000` in each currency independently.
- On the devnet (`npm run devnet -w unyt`), the default test-credit limit is **1,000** per currency.
- The **trusted test executor** (`homesdemo-ops`) runs in the operator conductor and holds the sole key authorized to execute RAVEs for escrow locks it is named on.

---

## 3. Sample Listings Walkthrough (7 Seeded Properties Covering All 8 Configurations)

When started with `--sample-listings`, the sample host seeds 7 v2 listings:

| Sample Listing | Currency | Features Demonstrated |
|---|---|---|
| **Oxford Terrace · Escrow & Deposit (Moderate)** | GBP | Escrow required, refundable deposit (`125`), Moderate policy, host-paid fee |
| **Camden Studio · No Escrow** | GBP | No escrow (`NoEscrow` policy), direct arrangement, no deposit |
| **Bath Georgian Flat · Flexible & Refundable Deposit** | GBP | Flexible cancellation (full refund up to 24 h before arrival), refundable deposit (`100`) |
| **Edinburgh Loft · Late/Strict Cancellation Policy** | GBP | Strict cancellation policy, late-cancel host compensation (cleaning fee refunded) |
| **Shoreditch Loft · Instant Booking (Auto-Accept)** | GBP | Automatic acceptance (instant booking when host is online) |
| **Bristol Harbourside · Public Promotion WELCOME15** | GBP | Public promotion code **`WELCOME15`** (15% off accommodation); also supports personalised private offers |
| **Dublin Quay Suite · EUR Personalised Offer Ready** | EUR | Multi-currency `HHT-EUR` escrow, ready for signed personalised private offers sent in Messages |

---

## 4. What to Test Manually

1. **Booking policy setup (Host):** On a listing you publish, open **Booking preferences & promotions**, enter a property time zone (e.g. `Europe/London`), choose `Require escrow` or `No escrow payment`, refundable deposit, cancellation policy, and `Manual` or `Instant booking`.
2. **Pre-booking disclosure (Guest):** Select dates and verify `GuestTerms` shows the currency, cancellation policy, host-paid service fee (`paid by host`), refundable deposit, payment window, and instant-booking forecast before requesting.
3. **Public promotion (`WELCOME15`):** Open **Bristol Harbourside**, expand **Special offers**, enter `WELCOME15`, click **Apply**, and confirm the discounted total flows into the request and payment breakdown.
4. **Personalised private offer:** Open **Dublin Quay Suite**, message the host, send a signed private offer from the host conversation, and verify the guest sees a clean offer card (not raw hex) and can apply it.
5. **Escrow lock & single confirmation:** Request, accept (`Accept agreed terms`), review breakdown, click **Pay** and confirm once. Confirm wallet shows the amount as **held in escrow** and private arrival details unlock (if configured).
6. **Production check-in date gating:** On a future-dated stay (>12 h before arrival), verify **I've arrived** and **Check out** are hidden.
7. **Post-lock cancellation & refund:** From **More options and details**, cancel the paid booking, review the exact cancellation quote before confirming, and verify the full refund returns to your balance after collection.
8. **Host filters, guest filters & identity isolation:** Test host reservation filters, guest trip filters, collapsible history, saved notes, and switching identities — notes, private messages, private offers, and arrival details remain strictly isolated per agent.
9. **Restart persistence:** Run `npm run demo:stop`, then `npm run demo:resume`, and confirm identities, balances, listings, bookings, and messages persist.

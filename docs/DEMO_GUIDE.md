# HoloHomes Live Unyt Wallet & Booking Demo Guide

Quick-start guide for launching the compatible Holochain `0.7.1` conductor, live Unyt devnet, escrow executor, price oracle, and React frontend from the repository root.

---

## 1. Prerequisites

The simplest route is the Nix shell, which provides Holochain 0.7.1 and Node 24:

```bash
nix develop
npm ci
npm run fetch -w unyt            # the pinned Unyt hApp (sha256-checked)
npm run build:happ               # workdir/holo_airbnb.happ (or npm run build:canonical for dist/)
```

Without Nix you need:
1. **Node.js `>= 24.0.0`**, for example `nvm use 24`.
2. **A Holochain 0.7.1 conductor**:
   ```bash
   bash scripts/resolve-holochain.sh || bash scripts/install-holochain-0.7.1.sh
   ```
   `scripts/install-holochain-0.7.1.sh` reuses `$HOME/unyt-tools/holochain-0.7.1/bin/holochain` when present, or
   installs `holochain 0.7.1` locally into `.tools/holochain-0.7.1/bin/holochain`. `HOLOCHAIN_BIN` overrides both.

> **The devnet is disposable.** Every start deletes and recreates its conductor (`unyt/.devnet/conductor`, or
> `$HOLOHOMES_DEVNET_DIR/conductor`), so nothing from an earlier demo survives. To keep an earlier devnet's data, start
> the new one in another directory: `HOLOHOMES_DEVNET_DIR=<new directory> npm run demo`. To run the canonical
> build, add `HH_HAPP=dist/holo_airbnb.happ`. For a network that keeps its data across restarts, use the network
> tools ([ALPHA_OPERATOR_GUIDE.md](ALPHA_OPERATOR_GUIDE.md)).

---

## 2. One-Command Demo Launch (`npm run demo`)

```bash
nvm use 24 # ensure Node >= 24 is on PATH
npm run demo
```

What `npm run demo` (`scripts/demo.mjs`) does:
1. Resolves a Holochain 0.7.1 conductor (`HOLOCHAIN_BIN`, `.tools/`, or `PATH`) and checks its version.
2. Picks free ports (defaulting to `47201` admin / `47202` app / `5173` UI, or respects `HOLOHOMES_DEVNET_ADMIN_PORT`, `HOLOHOMES_DEVNET_APP_PORT`, and `UI_PORT`).
3. Starts the live Unyt + HoloHomes devnet, executor (`holohomes-ops`), and price oracle (`npm run devnet -w unyt`).
4. Starts the Vite frontend (`npm run dev -w ui`) serving `/@holohomes-devnet/devnet.json` (dev builds only).
5. Prints session URLs and test agent public keys. Pressing `Ctrl+C` (`SIGINT` / `SIGTERM`) shuts down both the frontend and the devnet conductor cleanly.

If running alongside another local devnet on default ports (`47201`/`47202`/`5173`), run on explicit isolated ports:
```bash
HOLOHOMES_DEVNET_ADMIN_PORT=47401 HOLOHOMES_DEVNET_APP_PORT=47402 UI_PORT=5175 npm run demo
```

Optional flags:
```bash
npm run demo -- --no-executor --no-oracle
```

---

## 3. Opening Separate Browser Contexts (Guest, Host, Executor)

> **Warning:** Devnet identities (`?devnet=...`) use ephemeral local test keys with **no real monetary value** and are restricted strictly to Vite `DEV` mode (`ui/dist/` contains no devnet wiring). Always use separate browser profiles, containers, or incognito windows so identities do not share storage or tabs:

- **Guest:** `http://localhost:<uiPort>/?devnet=guest`
- **Host:** `http://localhost:<uiPort>/?devnet=host`
- **Executor:** `http://localhost:<uiPort>/?devnet=holohomes-ops`

Seeded listings (visible via **Explore** -> search `"London"` with a wide radius such as `500 km`):
- **Example HoloHomes Cottage** (`50 HHT-GBP` / night)
- **Example HoloHomes Apartment (EUR)** (`60 HHT-EUR` / night)

All devnet identities start with a **1,000 mutual-credit limit** in each unit (`HHT-GBP`, `HHT-EUR`, `HHT-USD`).

---

## 4. Walkthrough: Completing a Live Test Booking

1. **Inspect initial Travel Wallets:** Open **Wallet** in both Guest and Host sessions (`0` ledger balance, `1,000` spending capacity per currency).
2. **Discover & quote:** In Guest -> **Explore**, open **Example HoloHomes Cottage**, advance the availability calendar to future dates, and pick 3 nights. Review the live `PaymentBreakdownCard` quote (`150` stay + `50` deposit + `5` fee = `205 HHT-GBP`, spending capacity `1,000 HHT-GBP`) and click **Request Booking**.
3. **Host accepts with escrow:** In Host -> **Hosting** -> **Requests**, click **Accept with HHT escrow**.
4. **Guest authorises payment:** In Guest -> **Trips** -> **Upcoming & active**, review the pre-authorisation breakdown and click **Pay 205 HHT-GBP**.
5. **Executor locks funds:** Within a few seconds the executor locks `205 HHT-GBP` in Unyt. Guest Wallet updates to `-205 HHT-GBP` (`795 HHT-GBP` capacity, `205 HHT-GBP` held in escrow); Host Wallet shows `150 HHT-GBP` pending host payouts.
6. **Check-in & Check-out:** Guest clicks **I've arrived** and **Check out**. The executor settles the Smart Agreement (`150 HHT-GBP` to Host, `50 HHT-GBP` deposit return to Guest, `5 HHT-GBP` service fee).
7. **Collect pending payouts:** If Host stayed on **Wallet** (where `EscrowPanel` does not auto-collect individual RAVEs), the green `"1 incoming payment ready to collect"` card appears — click **Collect pending payments** to write the Unyt receipt and settle `150 HHT-GBP` into Host's verified ledger (`1,150 HHT-GBP` capacity, `0 HHT-GBP` pending payouts).

---

## 5. Manual Two-Terminal Startup & Automated Tests

**Start manually:**
```bash
# Terminal 1: Unyt + HoloHomes devnet + executor
HOLOCHAIN_BIN="$(bash scripts/resolve-holochain.sh)" npm run devnet -w unyt

# Terminal 2: React frontend
npm run dev -w ui
```

**Run automated suites:**
```bash
# Mock wallet browser tests (start Vite separately or pass HOLOHOMES_UI_URL)
npm run test:e2e:mock

# Live end-to-end Playwright suite (with devnet + Vite running)
HOLOHOMES_UI_URL=http://localhost:5175 npm run test:e2e:live

# Existing Unyt live integration suite (starts ephemeral holochain 0.7.1 per file)
HC_TMP=/tmp npm run test:live -w unyt

# Unit tests & production build
npm run test -w ui
npm run test:unit -w unyt
npm run build -w ui
```

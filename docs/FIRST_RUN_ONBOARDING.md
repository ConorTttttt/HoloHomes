# First-Run Onboarding & Connection Diagnostics Guide

This guide documents the 6-step first-run onboarding wizard, interrupted-setup recovery, and user-facing connection diagnostics introduced in HoloHomes Alpha 1.1.

---

## 1. Overview of the 6-Step Journey

Ordinary participants launch HoloHomes at a clean URL (for example `http://127.0.0.1:48700/`) without developer query parameters, pre-seeded guest/host identities, or manual config edits.

| Step | Name | Purpose |
| --- | --- | --- |
| **1** | **Welcome** | Introduces HoloHomes peer-to-peer stays, local device identity, and Unyt escrow protection. Users can skip and browse at any time. |
| **2** | **Identity** | Establishes the participant's local HoloHomes & Travel Wallet handle (stored in the local Lair keystore) and explains optional Flowsta Vault verification separately. |
| **3** | **Join community** | Accepts `network.json`, drag-and-drop, `holohomes-invite:v1:...` QR invite URIs, or QR images; validates canonical DNA & bootstrap reachability; displays trust details before joining. |
| **4** | **Wallet setup** | Checks for an existing compatible wallet first (preventing duplicate installs), then provisions paired HoloHomes + Unyt cells via the launcher bridge and explains HHT test credits have no monetary value. |
| **5** | **Verify ledger** | Confirms the live Unyt ledger connection and displays real `HHT-GBP`, `HHT-EUR`, and `HHT-USD` available balances, mutual-credit capacity, and escrowed funds separately. |
| **6** | **Ready** | Lets the participant choose a starting focus (`Explore places to stay`, `Start hosting`, `Explore both`) and open Explore, Hosting, or Travel Wallet. |

---

## 2. Step-by-Step Walkthrough (Captured Live)

### Step 1 — Welcome
![Step 1: Welcome](screenshots/standalone-01-welcome.png)

### Step 2 — Identity (Application Key vs Flowsta Verification)
![Step 2: Identity](screenshots/standalone-02-identity.png)

- **Application & wallet identity**: Choose a personal handle (lowercase letters, numbers, and hyphens; reserved roles such as `holohomes-ops` and `admin` are refused). Your Holochain `AgentPubKey` is generated and persisted in your local Lair keystore.
- **Flowsta Vault verification**: Presented separately as an optional way to link cryptographic review continuity across devices. It is never required to join a community or pay for stays, and does not perform KYC.

### Step 3 — Join an Authorised Test Community & Trust Review
![Step 3: Community Trust Review](screenshots/standalone-03-community-trust.png)

Before installing anything, the wizard parses and validates the invitation and displays:
- Community name and canonical Alpha 1.1 DNA verification status
- Supported test credits (`HHT-GBP`, `HHT-EUR`, `HHT-USD`) and mutual-credit limit
- Escrow executor public key (shortened)
- Bootstrap server reachability
- Non-monetary test-network warning

Invitations created before canonical builds (`schema < 2`), with a mismatched DNA identity, or for another hApp checksum are rejected with a clear message (`IncompatibleNetwork`).

### Step 4 — Travel Wallet Setup
![Step 4: Wallet Setup](screenshots/standalone-04-wallet-setup.png)

- If a compatible Unyt wallet is already installed for this participant, Step 4 detects it and skips installation.
- In browser preview or standard `hc-spin` without a launcher bridge, Step 4 honestly reports that automatic wallet provisioning is unavailable and allows continuing to browse without simulating wallet creation.

### Step 5 — Live Ledger Verification & Authorised Test Credits
![Step 5: Wallet Verification](screenshots/standalone-05-wallet-verification.png)

`TestCreditOnboardingCard` reads the live Unyt ledger and displays each currency independently (`HHT-GBP`, `HHT-EUR`, `HHT-USD`), separating **Available balance**, **Mutual-credit capacity**, and **Escrowed funds**. If operator approval or network confirmation is still pending, it shows a **Pending approval / activation** state with a **Request authorised test credits** action.

### Step 6 — Completion & Starting Focus
![Step 6: Completion](screenshots/standalone-06-completion.png)

---

## 3. Travel Wallet, Connection Diagnostics & Mobile Layout

### Connected Travel Wallet
![Travel Wallet](screenshots/standalone-07-travel-wallet.png)

### User-Facing Connection Diagnostics
![Connection Diagnostics](screenshots/standalone-08-connection-diagnostics.png)

`ConnectionDiagnosticsPanel` shows a plain-language **Application readiness** summary (`Starting application services`, `Joining community`, `Preparing wallet`, `Connecting`, `Synchronising`, `Ready`, `Temporarily offline`, `Action required`) and separated status rows for:
- **HoloHomes connection**
- **Participant identity** (local keystore key kept distinct from optional Flowsta verification)
- **Test community membership** (honestly distinguishing experimental vs canonical DNA builds)
- **Wallet connection**
- **Optional media service** (honestly shown as `Not configured (optional)` when absent; never blocks core stays, private messaging, or wallet settlement)
- **Synchronisation state & last refresh timestamp**

Raw technical identifiers (agent key hashes, expected DNA hash, media `installed`/`ready` flags, and active test-network reconnection intervals) remain tucked inside **View connection details** and **Technical identifiers** so first-time users see clear, approachable status copy. Setup progress (wizard step) is tracked separately from live component readiness. See [docs/LAUNCHER_SERVICE_ARCHITECTURE.md](LAUNCHER_SERVICE_ARCHITECTURE.md) for the extensible service contract.

### Mobile Responsive Layout (`390×844`)
![Mobile Travel Wallet](screenshots/standalone-09-mobile-wallet.png)

---

## 4. Resuming Interrupted Setup & Browsing Without a Wallet

- Progress (`currentStep` and `interrupted` flag) is saved per agent under `holohomes:onboarding-progress:v1:<agentKey>` (whitelisted non-sensitive UI metadata only; zero keys or credentials).
- Closing or skipping mid-setup (Steps 2–5) lets the user browse stays immediately. Reopening the wizard from **Account** (`Resume setup wizard`) or **Connection status** (`Resume onboarding`) returns directly to the interrupted step.

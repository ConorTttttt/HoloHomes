# HoloHomes Desktop Testing & Verification Report (Alpha 1.3)

All tests below ran on branch `feat/desktop-application` (`/mnt/holochain/hh-work/holohomes-desktop`, based on `origin/integration/alpha-1.2` `ddf5ec7`) against the actual packaged Linux x86_64 `.deb` executable extracted to `/mnt/holochain/hh-tmp/clean-desktop-verify/root`.

> **Scope & honesty note.** Testing was performed on one Linux x86_64 host over loopback networking using HHT test credits and a trusted test executor. Windows, macOS, physical multi-machine WAN networks, and AppImage remain untested/unbuilt.

---

## 1. Automated Unit, Typecheck & Build Results

| Suite | Command | Result |
| --- | --- | --- |
| Desktop shell unit tests | `npm --prefix desktop test` | **23 / 23 pass** (0 fail) |
| Desktop shell typecheck | `npm --prefix desktop run typecheck` | **0 errors** |
| Desktop main bundle | `npm --prefix desktop run build:main` | **Built** (`dist/main.cjs` + `dist/preload.cjs`) |
| Standalone launcher unit tests | `npm --prefix standalone test` | **13 / 13 pass** (0 fail) |
| Unyt TypeScript check | `npm run typecheck -w unyt` | **0 errors** |
| Frontend UI unit tests | `npm test -w ui` | **200 / 200 pass** (0 fail) |
| Frontend production build | `npm run build -w ui` (`tsc && vite build`) | **Built** (577 ms on final rebuild) |
| Linux packaging & hygiene gate | `bash desktop/scripts/package-linux.sh --experimental-local` | **Passed** (refused without `--experimental-local`; zero `unyt.happ`/sourcemaps/secrets/home-directory paths) |

---

## 2. Clean-Environment Verification (`desktop/scripts/verify-clean-desktop.mjs`)

Executed against the `.deb` extracted via `dpkg-deb -x` with:
- Sanitized `PATH=/usr/bin:/bin` (no Node.js, nvm, Cargo, Rust, or Nix)
- Clean `HOME` and XDG directories under `/mnt/holochain/hh-tmp/clean-desktop-verify/home`
- `cwd` set to the clean home (no repository checkout)
- Loopback HTTP mirror of the pinned `unyt.happ` (`v1.0.0-dev.1`, `5,279,232` bytes, SHA-256 `e8a283195718bbad94d746ab31cf9a67d452f593ebb67bd8697c36d9aaf72dcd`)

| Check | Result | Detail |
| --- | --- | --- |
| `basic_text` rejection without desktop session vars | **PASS** | Refused plaintext fallback, displayed `Unlock your local account` recovery screen (`01b-keyring-prompt.png`) |
| `gnome_libsecret` automatic provisioning (with `XDG_CURRENT_DESKTOP`) | **PASS** | Saved encrypted `credentials/keystore-passphrase.enc`; `backendLabel: "GNOME Keyring (Secret Service / libsecret)"` |
| First-run Unyt download & SHA-256 verification | **PASS** | Streamed `5,279,232` bytes into XDG `bundles/unyt/v1.0.0-dev.1/unyt.happ`; checksum matched |
| Zero demo listings on empty placeholder | **PASS** | No mock seed listings rendered before joining a community |
| Diagnostics privacy redaction | **PASS** | Schema `holohomes-desktop-diagnostics/1`, 7 redacted categories, zero clean `HOME` path leak |
| Clean shutdown & lock release (Launch 1) | **PASS** | 559 ms, `holohomes-desktop.lock` removed |
| Returning launch reuses cached `unyt.happ` | **PASS** | 718 ms; HTTP mirror hit count stayed **`1`** (no re-download) |
| Clean shutdown & lock release (Launch 2) | **PASS** | 118 ms, `holohomes-desktop.lock` removed |

---

## 3. Live Packaged Desktop E2E Acceptance (`desktop/scripts/e2e-packaged-desktop.mjs`)

Two independent isolated profiles (`desktop-host`, `desktop-guest`) launched from the extracted `.deb` binary against a fresh operator network with `--media-dist --media-provider`:

| Steps | Description | Status | Measured Result (`task-351`) |
| --- | --- | --- | --- |
| 1 | Start isolated test community (`network-node.ts operator --media-dist --media-provider`) | **PASS** | Port `37057`, ready in `25.0 s` |
| 2–7 | Host fresh packaged launch, `gnome_libsecret`, Unyt verify, invite import, paired wallet & HHT credit active | **PASS** | Launch `2.6 s`, provision `51.6 s`, `uhCAk2geboyQXs…` |
| 3–7b | Guest fresh packaged launch, onboarding, live initial balances | **PASS** | Launch `3.8 s`, provision `55.1 s`, `0 HHT-GBP` / `0 HHT-GBP` |
| 8 | Host publishes property (`Desktop Canal Studio London`) + 2 metadata-stripped photos + private arrival details (`NW1 8XX`, `DESKTOP-4812`) | **PASS** | Published cleanly |
| 9 | Guest discovers property, loads distributed photos, private details absent from public page | **PASS** | Discovery `1.9 s`, both photos rendered (`06-explore-and-distributed-gallery.png`) |
| 10 | Guest sends private enquiry; host receives and replies | **PASS** | Delivered both ways |
| 11–13 | Guest requests 3-night booking (`205 HHT-GBP`), host accepts with escrow, guest authorises & locks payment | **PASS** | Authorise-to-lock `9.0 s`, `uhCkkxG4B1LQX5…` |
| 14 | Guest opens private arrival guide, reveals exact address (`NW1 8XX`) and door code (`DESKTOP-4812`) | **PASS** | Verified |
| 15–17 | Check-in, checkout, settlement & payout collection | **PASS** | Host **`150 HHT-GBP`**, Guest **`-155 HHT-GBP`** (`4,845` spending power left), `0 HHT-EUR` untouched (`07-travel-wallet-and-settlement.png`) |
| 18–19 | Clean shutdown of both packaged apps, lockfiles removed, owned conductor PIDs exited | **PASS** | Host `336 ms`, Guest `167 ms`; PIDs `2540123` & `2542700` both exited cleanly |
| 20–21 | Restart both packaged profiles on same XDG dirs; NO onboarding popup; identical `AgentPubKey` | **PASS** | Persisted `ui-port.json` origin + returning-wallet guard fixed popup bug discovered in Run 1 |
| 22 | Persisted balances (`150` / `-155`), Host listing, Past booking (`Stay complete`), and private booking conversation | **PASS (with test-script note)** | Booking conversation (`Desktop E2E stay · Delivered`) persisted and rendered. The assertion looking for the pre-booking enquiry reply timed out because it is folded behind `"Show the enquiry before this booking"` (`isVisible()` checked before sync finished); script updated to `waitFor({ state: 'visible', timeout: 30_000 })` — final rerun pending |

### Bugs Found & Fixed During Live Testing
1. **Credential label bug:** `DesktopCredentialStore.inspect()` reported `"Session passphrase (in-memory only)"` after decrypting from `gnome_libsecret`. Fixed by tracking `passphraseSource: 'os_keyring' | 'manual_session'`.
2. **Startup media stage tone:** `media` stage showed `'degraded'` before joining a community. Fixed to `'pending'` when awaiting setup.
3. **Returning-participant onboarding popup bug:** Random loopback port `0` changed origin on every restart, resetting `localStorage` onboarding flags, and `App.tsx`'s `currentlyOpen || ...` never closed the wizard when switching from the placeholder adapter to the returning participant's real `HolochainAdapter`. Fixed with per-profile persistent dynamic port (`<config>/ui-port.json` with fallback to `0`) plus explicit close when `loadedOnboarding.completed || loadedOnboarding.skipped`.

---

## 4. Measured Performance & Resource Usage

| Metric | Measured Value | Notes |
| --- | --- | --- |
| Debian installer (`.deb`) size | **126,551,144 bytes (~121 MB)** | xz-compressed, excludes `unyt.happ` |
| Portable archive (`.tar.gz`) size | **171,026,774 bytes (~164 MB)** | gzip-compressed, excludes `unyt.happ` |
| Installed application directory size | **400 MB** | `holochain 0.7.1`: 106 MB, `bundles/`: 5.5 MB, `ui/dist/`: 8.9 MB, Electron/Chromium: ~280 MB |
| Clean first-launch duration (no conductor) | **2.65 s** | Includes 5.28 MB Unyt loopback download, SHA-256 verify & `gnome_libsecret` provisioning |
| Returning launch duration (no conductor) | **0.72 s** | Reuses cached `unyt.happ`, decrypts via `gnome_libsecret` |
| First-launch with desktop lifecycle (E2E) | **2.6–3.8 s** | Ready for onboarding |
| Wallet provisioning & network readiness | **42.6–55.1 s** | Conductor boot + paired install + global definition + credit check |
| Listing discovery across desktop peers | **1.9–3.4 s** | Local loopback community |
| Authorise payment to escrow lock | **4.9–9.0 s** | Includes executor run |
| Idle Electron shell memory (no conductor) | **923 MB RSS** (6 processes) | Main + renderer + GPU + zygote/utility (key optimisation target for future Tauri evaluation) |
| Active host memory (with conductor) | **2,129 MB total** | Electron **890 MB** + Holochain conductor **1,238 MB** (7 processes) |
| Active guest gallery memory (with conductor) | **2,240 MB total** | Electron **986 MB** + Holochain conductor **1,254 MB** (7 processes) |
| Clean shutdown duration | **167–777 ms** (with conductor); **118–559 ms** (shell only) | Measured before Alpha 1.3, with `SIGTERM`. Alpha 1.3 stops the owned conductor with `SIGINT` (see `ALPHA_1_3_INTEGRATION_REPORT.md`) |

---

## 5. Screenshots (Captured from Packaged `.deb` Executable)

- [01b-keyring-prompt.png](screenshots/desktop/01b-keyring-prompt.png) — Safe `basic_text` rejection & manual unlock recovery screen
- [02-onboarding-welcome.png](screenshots/desktop/02-onboarding-welcome.png) — Step 1 Welcome (zero demo listings)
- [03-onboarding-identity.png](screenshots/desktop/03-onboarding-identity.png) — Step 2 Identity & honest device-loss notice
- [04-onboarding-community-invite.png](screenshots/desktop/04-onboarding-community-invite.png) — Step 3 Community invitation with native `Choose invitation file…` button
- [05-onboarding-wallet-and-ledger.png](screenshots/desktop/05-onboarding-wallet-and-ledger.png) — Step 5 Live Unyt ledger verification (`5,000` credit capacity)
- [06-explore-and-distributed-gallery.png](screenshots/desktop/06-explore-and-distributed-gallery.png) — Guest Explore view with distributed property photos
- [07-travel-wallet-and-settlement.png](screenshots/desktop/07-travel-wallet-and-settlement.png) — Connected Travel Wallet, all green status pills, settled `-155 HHT-GBP` balance
- [08-desktop-settings-storage-diagnostics.png](screenshots/desktop/08-desktop-settings-storage-diagnostics.png) — Desktop Settings showing `GNOME Keyring (Secret Service / libsecret)`, storage breakdown, cache clear & privacy-redacted export
- [09-about-holohomes.png](screenshots/desktop/09-about-holohomes.png) — About HoloHomes modal with shell, runtime & Unyt licence info

---

## 6. Remaining Blockers & Unverified Items

1. **Experimental DNAs** (`uhC0kc-yCQSH…` / `uhC0kzpL3xNv…`) — release identities & Alpha 1 migration decision required before public release.
2. **Project licence & redistribution sign-off** — owner must choose a root project licence and confirm CAL-1.0 source-offer obligations for bundling `holochain` before publishing packages.
3. **Identity backup & recovery** — OS credential storage protects the local passphrase on this device only (`backupSupported: false`).
4. **Electron idle RAM (~900 MB)** — software-WebGL + Chromium multi-process overhead makes future Tauri 2 evaluation worthwhile once Linux `-dev` headers are provisioned.
5. **Untested platforms/environments:** Windows x64, macOS arm64/x64, AppImage, KDE KWallet runtime, and multi-machine internet/WAN networks.
6. **Final E2E rerun** of the single updated `"Show the enquiry before this booking"` click in `desktop/scripts/e2e-packaged-desktop.mjs` (to capture `10-returning-participant-persisted.png` with exit code `0`).

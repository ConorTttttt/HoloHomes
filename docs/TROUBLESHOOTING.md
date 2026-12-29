# Troubleshooting

Find the symptom, then the fix. For a supervised test, run `npm run diagnose -w unyt -- --name <role> --data <dir>`
and send the report to the operator if the fix here does not help ([ALPHA_TESTER_GUIDE.md](ALPHA_TESTER_GUIDE.md#reporting-a-problem)).

## Preflight

`npm run preflight -w unyt -- --role … ` prints one line per check. What a `FAIL` or `WARN` means:

| Check | Fix |
|---|---|
| Node.js | Run inside `nix develop` (Node 24). |
| Holochain conductor | Needs exactly 0.7.1. Run inside `nix develop`, or set `HOLOCHAIN_BIN` to a 0.7.1 `holochain`. `scripts/install-holochain-0.7.1.sh` builds one. |
| Bootstrap and relay server (operator) | `kitsune2-bootstrap-srv` comes with `nix develop`. |
| Dependencies installed | Run `npm ci` in the checkout. |
| Unyt hApp / agreement library | Run `npm run fetch -w unyt`. It downloads the pinned Unyt release and refuses a file whose sha256 differs. |
| SHA256SUMS | A packaged file is damaged or was changed. Download the package again and check `sha256sum -c holohomes-0.1.0-alpha.1.tar.gz.sha256` first. |
| Build manifest | The hApp is not the one its manifest describes. Use the files from one package, unmodified. |
| Canonical DNA | The build is not the Alpha 1.1 DNA. Use the distributed package; do not build your own for the test. |
| Checkout (WARN) | The tools and UI come from another commit than the hApp. Run `git checkout <commit>`, using the commit the warning names. |
| Conductor for this build | The build declares another Holochain version than this machine's. Use the distributed package and `nix develop`. |
| network.json | Format 1 (from before canonical builds), or another hApp or DNA than yours. Ask the operator for the current `network.json`, and check that you have the same package. |
| Free storage | Free some space, or put `--data` on a disk with at least 2 GB free. |
| Free memory (WARN) | Close other programs. A node uses about 1.5 GB. |
| Data directory | It belongs to another network, another participant or an older build. It is left as it is. Use a new `--data` directory. Never reuse another participant's. |
| Listen port (operator) | Something already uses 47300; often the operator is already running. |
| Bootstrap and relay reachable | The operator is not running, the address in `network.json` is wrong, or a firewall blocks TCP 47300. Try `curl http://<operator>:47300/health` from this machine. |
| Clock (WARN) | This machine's clock is more than 30 s off the operator's. Turn on automatic time synchronisation. |
| UI port 5173 (WARN) | Something uses 5173. Vite then picks the next free port; open the URL it prints. |

## Joining and the network

| Symptom | Cause and fix |
|---|---|
| `join` waits for the global definition for minutes | This machine cannot reach the operator, or the operator is not running. Check `curl <bootstrapUrl>/health` from this machine. |
| `join` refuses: hApp is not the network's | This machine has another build. Use the distributed `holo_airbnb.happ`. Check the package with `sha256sum -c SHA256SUMS`. |
| `join` refuses: installed apps do not match the network | The `network.json` is not the operator's current one, or the Unyt hApp differs (`npm run fetch -w unyt`). |
| `join` or `net:operator` refuses a data directory | It belongs to another network or build, and is left untouched. Use a new `--data` directory. |
| The operator works locally but peers never see it | `--public-url` is `127.0.0.1`, or an address the other machines cannot reach. |
| Peers cannot see each other's data | They run different DNA hashes. Everyone must run the same canonical `.happ` ([RELEASE_PROCESS.md](RELEASE_PROCESS.md)). |
| A new listing does not appear in the other person's search | Wait up to a minute: new records spread on a cycle. Search a wider radius around the listing's place. |

## In the app

| Symptom | Cause and fix |
|---|---|
| The page says there is no running devnet, or the browser shows no "DEV" badge | Start `net:join` first, then `npm run dev -w ui`, then reload. Open the URL with `?devnet=host` or `?devnet=guest`. |
| "Unknown devnet agent" | The `?devnet=` name is not the name you joined with. |
| A guest sees **Synchronising** after the host accepted | The host's records have not reached the guest yet. An escrow acceptance resolves when its terms arrive, usually within seconds. It never turns into a booking without escrow. |
| **The escrow service is temporarily unavailable**, or a payment stays **Processing** | The operator's executor is not running. The operator starts it with `npm run executor -w unyt -- --devnet "$PWD/<data>/devnet.json"`; it reconciles before running anything. Nothing is lost while it is stopped. |
| The price changed between request and payment | The host changed the listing's price before accepting. The payment step shows a notice with the new total; the guest must acknowledge it before paying. |
| Wallet shows "May be out of date" or "disconnected" | The node stopped or restarted. Start it again with the same command; the wallet reconnects on its own, or press **Refresh**. |
| Wallet shows no wallet | This installation has no Unyt account: open the UI as a participant that joined with `net:join` (`?devnet=<name>`). Standalone wallet provisioning is not part of Alpha 1. |
| A payout or refund is **pending** | It has been paid out by the executor but not yet received into your balance. Open the booking in Trips, or **Collect pending payments** in Wallet. Collecting twice is harmless. |
| "source chain head has moved" | Two writes to your account happened at once. The app retries this itself; if it is still shown, try the action again. |
| **Leave a review** is not offered | Reviews open after the check-out date (UTC) of a completed stay, for the guest only, once. |

## Development and builds

| Symptom | Cause and fix |
|---|---|
| "missing field access" when installing an app | The conductor is 0.7.0. Use `nix develop`, or set `HOLOCHAIN_BIN` to a 0.7.1 binary. |
| `Failed to canonicalize resource path ... rentals.wasm` | An old `build:happ`. Pull, and use `npm run build:happ` (it stages wasm from any `CARGO_TARGET_DIR`). |
| `build:canonical` refuses: rustc … is not the canonical 1.99.0 | Run it in `nix develop`, or let rustup read `rust-toolchain.toml`. Check `RUSTC`/`RUSTUP_TOOLCHAIN` are unset. |
| `nix develop` builds fail to link when the checkout path contains spaces | Use a checkout path without spaces for Nix builds (rustup builds are not affected). |
| CI: UNEXPECTED DNA IDENTITY CHANGE | "Build drift": fix the toolchain or flags. "Integrity change": either revert it, or follow [DNA_VERSIONING.md](DNA_VERSIONING.md). |
| Disk fills during live tests | Each conductor uses about 0.5 GB. Set `HC_TMP` (and `TMPDIR`) to a roomy disk. |
| Live suite killed by the OOM killer | Run it in a memory-capped service, one heavy suite at a time ([ESCROW_RECOVERY.md](ESCROW_RECOVERY.md#testing)). |
| A browser suite reuses an old devnet | `scripts/e2e.sh` refuses an existing `HOLOHOMES_E2E_DIR`. Give it a new directory. |

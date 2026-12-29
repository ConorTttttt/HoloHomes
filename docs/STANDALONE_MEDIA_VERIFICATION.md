# Alpha 1.2: standalone media verification

What was verified on `integration/alpha-1.2`: the standalone launcher with the optional shared-media role,
real photographs through the browser file picker, an independent media provider, offline hosts, provider
restarts and the effect of media traffic on escrow payments.

> **Scope.** One Linux machine, loopback networking, its own bootstrap/relay server, the developer-assisted
> standalone launcher (`standalone/server.ts`) serving the **production** bundle (`ui/dist/`), HHT test
> credits and a trusted test executor. No `?devnet=` URLs and no predefined identities. The media DNA is
> **experimental**. This is not a packaged desktop app, not a WAN test and not production readiness.

## Identities and artefacts

| Artefact | Value |
|---|---|
| Rentals DNA (experimental, unchanged) | `uhC0kc-yCQSH7wgR2RtWsxGERabwV7JdaLkahBGWzEVQkKY1Qh4cy` |
| Media DNA (experimental) | `uhC0kzpL3xNvACIRnO4Yj--jzOikhlKTdS2gnUTD9mR79XeDKoNjm` |
| Rentals-only hApp `holo_airbnb.happ` | `278cf9cafc3df2c25f7fb780432099d1e10bb604cd18ed4255628ae8359fa356` |
| Combined hApp `holo_airbnb_media.happ` (rentals + media) | `d8724576ae1eebcfa7cb2a072cde134fe2f36050b8547f82631b64edfc9ca753` |
| Provider hApp `holo_airbnb_media_provider.happ` (media only) | `c3c7019037d11d4d6d2b95f09a196f3ac6f62e84bf509a4edb110642a8471937` |

The rentals hApp checksum differs from the media branch's (`b7299fab…`) because the rentals **coordinator**
gained the gallery functions (docs/GALLERY_MUTATION_ARCHITECTURE.md). The integrity zome, and therefore the DNA
hash, is unchanged. Each network's seeded media DNA hash differs per network, by design: e.g.
`uhC0kOQQy08iNZuwxLVurLi0KE_Bq2l1CMn0XOJzWAk6X4eaOxyR9` in the passing run.

## 1. Standalone acceptance with five real photographs

`e2e/tests/standalone-live-media.spec.ts`, run by `scripts/e2e-standalone-media.sh` (6 GB cap).
**Passed in run `media-accept-11` (11.4 min): all 26 steps and B0–B3.**
Repeated on the final source (`b091735`) as run `media-accept-12` (11.3 min): **passed again**. Figures below are
run 11. Run 12 differed most in B2: the full gallery arrived 147.1 s after the provider restart (run 11: 58.3 s),
inside the 96–168 s arc re-declaration range of section 3. The wallet was back 24.9 s after the restart.

Fixtures: five 3840×2160 JPEGs (0.8–3.2 MB) re-encoded by `e2e/media-live/make-real-photos.py` with sensitive
EXIF: camera make and model, owner name, body serial number, GPS. Each went through the real
`<input type=file>`, so the browser decoded it, stripped metadata and made the variants.

| Steps | What was checked | Result |
|---|---|---|
| 1 | Fresh operator advertises media in `network.json` (`required:false, experimental:true`, seeded `dnaHash`, both hApp checksums) | pass |
| 2–3 | Host and guest onboard through the production UI; both launchers plan `combined`; launcher reports media `available` (2–3 known media peers, write lane isolated) | pass |
| 4 | Independent provider (`network-node.ts media-provider`) ready, with its seeded DNA equal to the network's | pass, 8.9 s |
| 5–8 | Property with 5 photographs through the file picker; every card shows "Metadata stripped" | processing 9.4 s; publish + listing 7.7 s |
| — | Host's displayed images: blob URLs from verified bytes, real decodes, 5 distinct photographs, **no marker** (owner, serial, make, model, `Exif\0\0`, `GPSInfo`) in any byte | pass |
| 9–10 | Provider's DHT storage grew by at least all fullscreen variants (≥ 2.4 MB) | 4.04 MB stored |
| 11–13 | Guest discovers the listing; grid and fullscreen images are **byte-identical (sha256)** to the host's; no HTTP image requested (only map tiles allowed) | discovery 1.4 s, gallery 1.0 s |
| 14–15 | Private enquiry and reply | 1.0 s delivery |
| 16–19 | Request, accept with escrow, pay, FundsLocked | authorise to lock 10.0 s |
| 20 | Private arrival information reaches the eligible guest | pass |
| 21–25 | Check-in, check-out, settlement: host +150, guest −155 (205 paid, 50 deposit back), other currencies untouched | pass, exact |
| 26 | Both launchers restarted on the same data: same agent keys, balances, completed booking, same photographs | pass, wallet back in 76.8 s |

## 2. Offline host and provider behaviour (phase B)

| Case | Result |
|---|---|
| B0: host and guest stopped; only the independent provider online | provider `cellReady`, 4 known peers |
| B1: brand-new guest, host offline | all 5 photographs, sha256-identical; **3.7 s** from join to full gallery |
| B2: provider restarted on the same data, then another brand-new guest | provider cell ready 2.1 s after restart; all 5 photographs **58.3 s** after the restart |
| B3: every holder offline, brand-new guest | the grid shows "Finding this photo on the network… Attempt n of 7", then **"Photo unavailable — No one holding this photo is online right now. Booking and messaging still work."** with *Try again*, after **150 s**. No substitute or stock image, and the booking quote still works. |

**Retention:** a photograph is retrievable only while a peer holding it is online. Nothing enforces a replica
count (docs/MEDIA_PROVIDER_GUIDE.md).

## 3. Provider restart delay (the "128 s" in MEDIA_BENCHMARKS.md)

Measured stage by stage with `e2e/media-live/restart-probe.ts`: independent conductors, a host publishes,
a full-arc provider replicates, the host goes offline, the provider restarts on the same data, and a new
guest joins at once. Once a second it records the provider's own agent info, the guest's view of the
provider, and each read with how long it blocked.

| Variant (2–3 trials each) | Provider back | Guest knows provider | Provider re-declares storage arc | Guest sees arc | First verified retrieval |
|---|---|---|---|---|---|
| Alpha 1.1 network settings, unbounded read | 1.4 s | 12–13 s | 118–143 s | 128–147 s | **193 s** (both trials) |
| + gossip initiate 30 s | 1.3 s | 11–14 s | 97–127 s | 99–136 s | 119–138 s |
| Alpha 1.2: 30 s read bound (default gossip) | 1.3–2.2 s | 13–14 s | 96–150 s | 98–158 s | **107–160 s**, 0.8–9 s after the arc |

Findings:

1. **Peer discovery is not the bottleneck.** The guest has the provider's new agent info within about 13 s.
2. **The restarted provider re-declares its storage arc only after 96–150 s** (168 s in a first, shared-seed
   run). Until then nobody routes reads to it. A 30 s gossip interval did not change this materially, so
   gossip tuning is **not** claimed as a fix. This is Holochain 0.7.1 / kitsune2 behaviour and is left unchanged.
3. **The guest's first read blocked for the whole client timeout (180 s)**, failing with `iroh connect timed
   out` on the offline host's stale address. It therefore missed the provider's return by 50–65 s.
   **Fixed:** media reads are bounded at 30 s (`MEDIA_READ_TIMEOUT_MS`, writes are not bounded) and retried.
   In every trial the bound fired exactly once, then reads succeeded within 0.8–9 s of the arc appearing.
4. **The UI's visible attempts ended before the provider's warm-up** (B2 failed in run 9: honest
   "unavailable", but permanently). **Fixed:** after the 7 visible attempts the photo stays "unavailable" with
   *Try again*, and the page re-checks quietly every 60 s, at most 10 times. B2 then passed.

Not done: request timeouts were not lowered (docs/NETWORK_RELIABILITY.md measured the quarantine cost of
that), and no retries are unbounded.

## 4. Media and payment concurrency

`e2e/media-live/media-payment-concurrency.test.ts`: guest, host and executor each on their own conductor,
all running the combined bundle, with the executor loop as its own process. **3/3 pass (run `mp-2`).** Media
load: the host publishes a photograph every 2 s, and the guest re-fetches every photograph and variant pass
after pass with an empty cache, so every read reaches the DHT. The suite asserts that media operations
completed **inside** each financial step.

| Scenario | request→host | accept→guest terms | authorise→locked | checkout→settled | settled→reconciled | media ops during accept / lock / settle |
|---|---|---|---|---|---|---|
| MP 1 baseline (no media), run mp-1 | 0.2 s | 2.9 s | 5.8 s | 1.9 s | 1.1 s | — |
| MP 1 baseline (no media), run mp-2 | 0.02 s | 3.7 s | 7.6 s | 8.9 s | 0.2 s | — |
| MP 2 EUR under media load | 0.02 s | 5.5 s | 6.8 s | 3.3 s | 0.2 s | 106 / 175 / 131 |
| MP 3 GBP under media load | 0.02 s | 3.0 s | 5.8 s | 2.7 s | 1.2 s | 117 / 176 / 105 |
| MP 3 EUR (same time) | 0.02 s | 3.2 s | 6.0 s | 2.8 s | 1.2 s | 8 / 163 / 112 |

* **Financial invariants held in every scenario:** guest +70 (deposit back), host +140, fee receiver +5,
  matching to the micro-unit in each currency. There was exactly one settlement run and exactly one receipt
  per receiver, so nothing was paid twice and no commit conflict surfaced.
* **Latency:** step times under media load were within the spread of the two baselines. Single runs on one
  machine are noisy (the baseline's settlement step took 1.9 s and 8.9 s in the two runs), so this shows no
  measurable degradation. It is not a precise overhead figure.
* **Media throughput during payments:** MP 2 had 7 publications (4.35 MB) and 102 full photo retrievals
  (62.6 MB, 40 passes); MP 3 had 8 publications and 118 retrievals (73.1 MB). Media errors: 0.
* **Memory:** peak RSS guest 1.24 GB, host 1.19 GB, executor 1.48 GB; cgroup peak 5.35 GB.
* Media writes are isolated from the booking/escrow write lanes (separate cell, separate source chain), as
  the launcher reports (`writeLaneIsolated: true`).

## 5. Defects found by these runs and fixed

| Found by | Defect | Fix |
|---|---|---|
| acceptance run 4 | A Standalone Launcher page **loaded the mock demo seed** (stock photographs) before the participant's session | empty, unpersisted placeholder adapter on launcher pages (`buildEmptyMockState`), with a unit test |
| run 3 | Fullscreen viewer: the next photo's caption could briefly sit over the previous photo's revoked blob URL | remount the main photo per item |
| integration | Saving a listing with photos **threw on a rentals-only install** | publish only when cross-agent retrieval is available |
| probe | First media read blocked 180 s on stale peers | 30 s read bound |
| run 9 | A guest arriving just after a provider restart saw "unavailable" permanently | bounded background re-checks |

Runs 1–10 also exposed test-only problems (mobile carousel duplicates, a hidden locator, the Trips view not
opened after restart). Two runs were killed by systemd-oomd because of the machine's memory, not the suite.
None of these were counted as passes.

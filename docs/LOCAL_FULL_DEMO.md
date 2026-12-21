# Local full demo (Alpha 1.4)

One command starts a complete, isolated HoloHomes test community on this computer and opens two
copies of the production desktop app, one for a host and one for a guest, so one person can try
HoloHomes from beginning to end.

**TEST NETWORK ONLY.** HHT test credits have no monetary value. The demo uses the experimental
Alpha 1.4 v2 network identity (`uhC0kuiG1qUda_u7e61gCbIv6tVRsBKQQIkknJOblnPjzKrYuQ690`) and never
connects to, reads or changes any Alpha 1.3 or other HoloHomes network, identity or keystore.

For a step-by-step walkthrough written for non-specialists, see
[DESKTOP_USER_TESTING.md](DESKTOP_USER_TESTING.md).

## Commands

Run from the repository root:

| Command | What it does |
|---|---|
| `npm run demo:full` | Creates the community the first time, or resumes it, then opens both windows. |
| `npm run demo:full -- --sample-listings` | The same, plus a third independent host seeding 7 v2 sample listings (escrow, no escrow, refundable deposit, flexible, strict/late, auto-accept, public promo `WELCOME15`, EUR offer-ready). |
| `npm run demo:status` | Shows what is running, the community, both participants, memory and disk use, and today's test dates. |
| `npm run demo:stop` | Stops everything cleanly, desktops first and the operator last. All data is kept. |
| `npm run demo:resume` | Starts a stopped demo again on the same data. |
| `npm run demo:reset` | Deletes this demo's data, only after you type its id. `-- --confirm <id>` confirms non-interactively. |

Other options:

- `--app <path>` chooses which packaged desktop executable to run. Without it the demo uses the
  first one it finds from:
  1. `HOLOHOMES_DESKTOP_APP`
  2. `desktop/dist-packages/*-linux-x64/holohomes-desktop`
  3. `/opt/holohomes-desktop/holohomes-desktop` (the installed `.deb`)
- `--no-desktops` starts only the network services (operator, executor, photo provider), with no
  windows.

The demo keeps its data in `.demo/alpha-1.4/` by default (leaving any existing Alpha 1.3
`.demo/full/` directory untouched). Set `HOLOHOMES_DEMO_DIR=/some/dedicated/dir`
to keep it elsewhere; directories that are too broad, such as `/` or your home folder, are refused.
Every command acts only on the demo in that directory.

### Before the first run

The demo checks all of these at start-up and tells you what is missing:

- Linux with a graphical session (`DISPLAY` or `WAYLAND_DISPLAY`), and `systemd --user`.
- Node.js 24 or later, for the network tools.
- At least 6 GiB of free memory (3 GiB with `--no-desktops`) and 5 GiB of free disk space.
- The built hApps in `dist/`, from `npm run build:happ` or the canonical build.
- The pinned Unyt bundle in `unyt/vendor/unyt.happ`. Its SHA-256 is checked.
- A packaged desktop app whose bundled hApps are byte-identical to `dist/`. Build one with
  `npm run desktop:package` or install the `.deb`.
- `kitsune2-bootstrap-srv` on `PATH` (for example `~/.cargo/bin`). It is used only by the operator.

The desktop windows themselves need no developer tools: they run with
`PATH=/usr/local/bin:/usr/bin:/bin` and the Holochain runtime bundled in the app.

## What runs

Each part has its own conductor, keystore, agent key and storage under the demo directory. The parts
share only the community's bootstrap and relay server on `127.0.0.1`.

| Part | systemd user service | Memory cap | Role |
|---|---|---|---|
| Operator | `hh-demo-<id>-operator` | 3 GiB | Bootstrap and relay server, Unyt progenitor, HHT test-credit currencies, and the escrow executor. The executor runs in the operator's conductor because a lock can name only one executor key. |
| Photo provider | `hh-demo-<id>-media` | 2 GiB | An independent shared-photo provider. |
| Sample host (optional) | `hh-demo-<id>-sample` | 2 GiB | A third participant with an example listing. |
| Host window | `hh-demo-<id>-host` | 4 GiB | The packaged desktop app, labelled "HoloHomes — Demo host". |
| Guest window | `hh-demo-<id>-guest` | 4 GiB | The packaged desktop app, labelled "HoloHomes — Demo guest". |

`<id>` is the first 8 hex digits of the SHA-256 of the demo directory's path, so two demo
directories never share service names.

- **Memory limits.** Every service runs with `MemorySwapMax=0`.
- **Stopping.** Each service is stopped only by its own name. `KillMode=mixed` sends `SIGTERM` only
  to the main process, which then stops its own conductor with `SIGINT`, the one signal on which
  Holochain 0.7.1 shuts down cleanly.
- **Closing the terminal.** The services keep running if you close the terminal. Use
  `npm run demo:stop` to stop them.

The participants are real:

- Each window joins by verifying the community invitation (`<demo>/network.json`), which is offered
  to it automatically.
- Each joining participant gets a real Unyt test-credit line of 5,000 HHT in each of HHT-GBP,
  HHT-EUR and HHT-USD. Balances start at 0 and may go negative down to that limit.
- Nothing is mocked, and no `?devnet` URL is used.

## Data and persistence

Everything is stored under the demo directory:

```text
<demo>/
  holohomes-demo.json      state: id, fixed operator port, network seed, options
  network.json             community invitation, with no secrets
  operator/  media/  sample/
  host-desktop/  guest-desktop/   each with data/ config/ cache/ state/ (desktop --data-dir layout)
  logs/<part>.log          appended across sessions
```

- **What survives a restart.** `demo:stop` followed by `demo:resume` keeps every identity, listing,
  booking, message, photo and balance. The operator port and the network seed never change.
- **Keystore passphrases.** Each desktop keeps its passphrase encrypted with the OS keyring
  (GNOME Keyring or KWallet), in `<desktop>/config/credentials/keystore-passphrase.enc`.
- **Reset.** `demo:reset` refuses symbolic links, stops this demo's services, and then removes only
  the demo directory.

## Test dates

The real lifecycle rules apply. There is no test clock, because a review is valid only after
check-out by the integrity rules, and simulating time would mean weakening those rules. Use these
dates, which `demo:full` and `demo:status` print for today:

| Purpose | Dates (UTC) |
|---|---|
| Booking, payment, stay and settlement | Any check-in from **tomorrow** on. Payment is due by the earlier of 2 days after the host accepts and 00:00 UTC on the check-in day, so a check-in today cannot be paid. Everything up to settlement can be done today, even for a stay weeks ahead. |
| Check-out and settlement | The guest can check out and settle at any time. A host-only settlement is possible from check-out + 1 day. |
| Review | From 00:00 UTC on the check-out day. Before that the trip shows *"You can only leave a review after your stay has checked out."* |
| Free cancellation | Book further ahead, for example a check-in date 3 weeks away. The escrow panel shows the exact free-cancellation deadline. |
| Arrival information | Released the number of hours before check-in that the host chose. Set a large value, for example 720 h, to see it straight away. |

The quickest path to a review is to book check-in **tomorrow** and check-out **the day after**,
which are the dates `demo:full` prints. Do everything else today, then come back from 00:00 UTC on
the check-out date to write the review.

## Disputes and the escrow executor

The operator runs the escrow executor continuously: payments lock, check-outs settle and refunds
are paid without anyone acting. A dispute (**Report a problem (dispute)** in the escrow panel) holds
the funds until the executor resolves it. As the operator, run:

```bash
npm run executor -w unyt -- --devnet <demo>/operator/devnet.json --resolve <booking-hash> <host-amount>
npm run recovery:status -w unyt -- --devnet <demo>/operator/devnet.json     # read-only report
```

`<demo>/operator/devnet.json` holds the operator's test signing keys and is created with mode
`0600`. It must never be shared.

## Automated acceptance

[`desktop/scripts/e2e-demo-acceptance.mjs`](../desktop/scripts/e2e-demo-acceptance.mjs) runs
`npm run demo:full --sample-listings` exactly as a person would, then drives both windows through:

- the 20 personal-workflow steps;
- `demo:stop` and `demo:resume`, checking persistence after the resume;
- `demo:reset`.

It writes screenshots to `docs/screenshots/desktop-demo/`. It needs a new, empty demo directory:

```bash
HOLOHOMES_DEMO_DIR=/mnt/holochain/hh-tmp/demo-accept-1 \
  node desktop/scripts/e2e-demo-acceptance.mjs --app <extracted>/opt/holohomes-desktop/holohomes-desktop
```

Only for this test, it sets `HOLOHOMES_DEMO_DEBUG_PORTS` so that Playwright can attach to the two
windows over a loopback-only DevTools port. Normal demo runs never open such a port.

## Troubleshooting

- **A window was closed.** Run `npm run demo:resume`. Running parts are left alone and stopped
  ones are started.
- **A window says "Still synchronising".** This is normal for up to about 30 s after a resume. The
  first answers from the other participants arrive as their nodes warm up. The app is usable
  meanwhile, and lists fill in as data arrives.
- **Something looks stuck.** Run `npm run demo:status` and look at `<demo>/logs/<part>.log`. Each
  desktop also logs to `<demo>/<part>-desktop/state/logs/desktop.log`.
- **Start again from scratch.** Run `npm run demo:reset`, then `npm run demo:full`.

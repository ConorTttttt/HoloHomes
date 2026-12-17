# Alpha tester guide

For hosts and guests taking part in a supervised HoloHomes Alpha 1 test. The person running the test (the
**operator**) gives you a package and a `network.json`, and tells you whether you are the **host** or the **guest**.

## Before you start: what this test is

- **Test credits only.** Payments use HHT-GBP, HHT-EUR and HHT-USD, test credits with **no monetary value**. Each
  participant gets a test credit limit to spend from. Nothing you do here involves real money, and nothing can be
  exchanged for money.
- **A supervised network.** You join a private network run by the operator, with a few known participants. Your
  machine keeps its own identity and data; nobody else holds your keys.
- **A trusted executor.** The operator's machine runs the escrow executor, which locks, settles and refunds payments.
  If it is offline, escrowed bookings wait for it. No one else can act in its place.
- **What others can see.** Listings, booking requests, **messages** and reviews are published to the test network.
  Every participant's machine can read them, and they cannot be deleted. Do not put real personal details,
  addresses, phone numbers or anything private into listings, messages or reviews.
- **The wallet is a test wallet.** It works because you join through the supported process below, which sets up your
  Unyt account. HoloHomes cannot yet create a wallet for an ordinary installation.
- **Temporary.** A later version with a new DNA needs a new network. Nothing from this test carries over.

## What you need

| | Host or guest machine |
|---|---|
| OS | Linux x86_64 with [Nix](https://nixos.org/download): the tested platform. macOS with Nix should work but is untested. |
| Memory | 8 GB RAM (your node uses about 1.5 GB, plus a browser) |
| Disk | 20 GB free for the first setup (Nix downloads the toolchain), then about 1 GB for your data |
| Network | The same LAN as the operator, or a route to the operator's port 47300. No inbound ports needed. |
| Clock | Automatic time synchronisation on |
| Browser | A current Chrome, Chromium, Firefox or Edge |

## 1. Set up (once)

```bash
git clone https://github.com/ConorTttttt/HoloHomes.git holohomes
cd holohomes
git checkout <release commit>             # from the package README.txt, or from the operator
nix develop                               # takes a while the first time
npm ci
npm run fetch -w unyt                     # the Unyt release, checked against its published sha256

# Put the package and network.json from the operator in this folder, then:
sha256sum -c holohomes-0.1.0-alpha.1.tar.gz.sha256
tar -xzf holohomes-0.1.0-alpha.1.tar.gz
(cd holohomes-0.1.0-alpha.1 && sha256sum -c SHA256SUMS)
```

Compare the hApp sha256 in `holohomes-0.1.0-alpha.1/README.txt` with the one the operator sent you separately. They
must be identical.

In every new terminal, go to the `holohomes` folder, run `nix develop`, and set:

```bash
A=holohomes-0.1.0-alpha.1/artefacts
ROLE=host                                 # or: ROLE=guest
```

## 2. Preflight

```bash
npm run preflight -w unyt -- --role $ROLE --network network.json --happ $A/holo_airbnb.happ --data hh-alpha1-$ROLE
```

You should see `PASS` on every line and `Ready.` at the end. Preflight changes nothing. If a line says `FAIL`, it
says what to do; see also [TROUBLESHOOTING.md](TROUBLESHOOTING.md#preflight). Send the output to the operator if
you are stuck.

## 3. Join the network

```bash
npm run net:join -w unyt -- --network network.json --name $ROLE --happ $A/holo_airbnb.happ --data hh-alpha1-$ROLE
```

This starts your node and creates your identity and storage in `hh-alpha1-$ROLE/`. It can take a minute:

```
[join] joining HoloHomes Test through http://…:47300 as guest
[join] waiting for the network's global definition (arrives from the operator over the network)…
[join] waiting for the escrow services…
[join] joined in 61 s as uhCAk…
[join] UI: npm run dev -w ui, then http://localhost:5173/?devnet=guest. Ctrl-C to stop this node.
```

Leave it running. In a **second terminal** (`nix develop`, in the `holohomes` folder):

```bash
npm run dev -w ui
```

Then open **http://localhost:5173/?devnet=host** (host) or **http://localhost:5173/?devnet=guest** (guest). A
"DEV" badge names who you are.

**Your identity stays on this machine.** `hh-alpha1-$ROLE/` holds your keys and data, and `unyt/.devnet/devnet.json`
holds the keys the browser uses. Never copy or send either of them. Another person's folder will not work for you,
and the tools refuse it.

## 4. Taking part

The operator guides you through the scenario ([PHYSICAL_NETWORK_TEST.md](PHYSICAL_NETWORK_TEST.md)). What you will
use:

| Where | What |
|---|---|
| **Explore** | Search near a place on the map, open a listing, pick dates, **Request Booking** |
| **Trips** (guest) | Your requests and stays: review the payment terms, **Pay**, **I've arrived**, **Check out**, **Cancel booking**, **Leave a review** |
| **Switch to Hosting** (host) | Publish a listing (**Publish listing**), see requests, **Accept with HHT escrow** |
| **Wallet** | Balances per currency, what is held in escrow, pending refunds and payouts, **Collect pending payments**, activity |
| Messages on a booking | Write to the other party |

Things that are normal on a peer-to-peer network:
- A new listing can take up to a minute to appear in the other person's search.
- After the host accepts, the guest may see **Synchronising** for a few seconds while the payment terms arrive.
- After you pay, **Processing** lasts until the executor locks the payment, usually under 10 s.
- Payouts and refunds appear in the wallet as **pending** until you collect them. Opening the booking in Trips
  collects that booking's automatically; **Collect pending payments** in the Wallet collects them all. Collecting
  twice is harmless: the second time reports it was already collected.

**Stopping and restarting.** Ctrl-C in both terminals stops you; your data stays. To come back, run the same
`net:join` command and `npm run dev -w ui` again, then reload the page. It rejoins with the same identity, usually
within a minute, and your bookings, messages and balances are still there.

## Reporting a problem

1. Note the time, what you did, and what you saw (a screenshot helps).
2. Create a diagnostic report, with your node running if possible:

   ```bash
   npm run diagnose -w unyt -- --name $ROLE --data hh-alpha1-$ROLE
   ```

   It writes `holohomes-diagnostics-<role>-<time>.json` and prints a summary.

3. **Open the file and read it** before sending it to the operator.

**What the report contains:**
- versions: HoloHomes, Holochain, Unyt, Node and your OS;
- the network seed and whether your DNA is the canonical one;
- whether your node is running, and how many peers it knows;
- your bookings' states;
- your test-credit balances;
- grouped recent warnings from your node's log.

**What it leaves out:**
- keys, tokens and credentials;
- message and review text, and listing titles and addresses;
- network addresses;
- full agent keys or hashes. These are shortened to 8 characters, enough to match your report with the operator's.

The report only reads. It authorises nothing and writes nothing to the network.

## When the test ends

Stop your node with Ctrl-C. The operator will say when the test network is finished. After that, you may delete
`hh-alpha1-$ROLE/` and `unyt/.devnet/devnet.json`; nothing else on your machine was changed by the test.

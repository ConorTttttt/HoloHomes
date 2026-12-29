# Trying HoloHomes on your own computer (Alpha 1.4)

This guide walks you through HoloHomes from start to finish. You play both sides: a **host** who
lists a home, and a **guest** who books it. You need no knowledge of Holochain, Unyt or
peer-to-peer networks. Type the commands exactly as shown.

> **This is a test.** Everything happens inside a private test community on your own computer.
> The money is **HHT test credits, which have no monetary value**. No card, bank or real payment is
> ever involved, and nothing you do here reaches any real HoloHomes network.

## Words used in this guide

| Word | Meaning |
|---|---|
| Community | A group of people using HoloHomes together. The demo creates a private one that exists only on your computer. |
| Identity | Your account. It is created on your computer and protected by your computer's password keyring. There is no central server holding it. |
| HHT test credits | Play money for testing, in HHT-GBP, HHT-EUR and HHT-USD. Each participant may go up to 5,000 below zero in each currency. |
| Escrow | When a guest pays, the payment is **locked**: neither side can take it until the stay ends. It is then split automatically: the host is paid and the guest's deposit comes back. |
| Operator | The demo's background service that runs the community and the escrow. You never need to touch it. |

## Part A: one-time setup

Whoever prepares the computer does this once. It needs Ubuntu or Debian Linux with a desktop
session, 16 GB of memory or more, and 10 GB of free disk space.

1. **Install the HoloHomes desktop app.** From the folder containing the installer:

   ```bash
   sha256sum -c holohomes-desktop_0.1.0~alpha.4+experimental_amd64.deb.sha256
   sudo apt install ./holohomes-desktop_0.1.0~alpha.4+experimental_amd64.deb
   ```

   The first command must print `OK`. The app is installed as **HoloHomes (Experimental)**. It brings
   its own Holochain runtime and needs no developer tools to run.

   If you can't use `apt`, unpack the portable archive instead:

   ```bash
   tar xzf holohomes-desktop-0.1.0-alpha.4-experimental-linux-x64.tar.gz
   ```

   Then pass the unpacked `holohomes-desktop` launcher with `--app` in step 3.

2. **Get the test community tools.** These are the network tools for the operator, escrow and photo
   provider. They need Node.js 24 or later and the Rust toolchain described in the repository
   README.

   ```bash
   git clone <repository> holohomes && cd holohomes
   git checkout integration/alpha-1.4
   npm ci
   npm run fetch -w unyt          # the pinned Unyt bundle, checked against its SHA-256
   npm run build:canonical        # the community's application bundles (reproducible)
   cargo install kitsune2-bootstrap-srv --version 0.5.1   # if `kitsune2-bootstrap-srv` is not found
   ```

3. **Check everything is in place.** Run:

   ```bash
   npm run demo:full
   ```

   The first start takes 1–2 minutes. If anything is missing, it says exactly what and stops
   without changing anything.

## Part B: start the demo

From the `holohomes` folder:

```bash
npm run demo:full -- --sample-listings
```

`--sample-listings` adds a third, independent host with 7 v2 sample homes covering escrow, no
escrow, refundable deposit, flexible, strict/late cancellation, instant booking (auto-accept),
public promotion `WELCOME15`, and personalised EUR private offers. Alpha 1.4 stores demo state in
`.demo/alpha-1.4/` so any existing Alpha 1.3 `.demo/full/` directory is preserved. For the full
Alpha 1.4 testing walkthrough, see [ALPHA_1_4_USER_TESTING.md](ALPHA_1_4_USER_TESTING.md). When it
finishes, two windows open:

- **HoloHomes — Demo host**, where you are the host;
- **HoloHomes — Demo guest**, where you are the guest.

The terminal also prints the **test dates** to use (see *Dates* below).

Each window first shows the startup screen. Every line on it reflects real progress, not an
animation:

![Startup screen](screenshots/desktop-demo/01-startup-screen.png)

| Line | What is happening |
|---|---|
| Starting HoloHomes | The app checks its built-in runtime and the verified wallet bundle. |
| Opening your identity | Your identity is unlocked with your computer's keyring. |
| Starting your local node | Your own copy of HoloHomes starts on your computer. |
| Connecting to your community | It contacts the community. |
| Synchronising listings | It waits for other members to answer. |
| Connecting your wallet | It checks your test-credit wallet. |
| Ready | You can use HoloHomes. |

On the very first start, the middle lines say **"Starts when you join a community in the next
step."** That is expected.

If a line turns **amber** ("Still synchronising…"), you can carry on: lists fill in as data arrives.
If a line turns **red**, the screen explains what happened and offers **Retry startup**,
**Restart local service**, **View diagnostics** and, where it is safe, **Open HoloHomes anyway**.
If your computer's keyring is locked or unavailable, it offers **Retry OS keyring**, or lets you
enter a passphrase for this session only (**Unlock & continue**). That passphrase is never saved.

## Part C: the 20 steps

Do the steps in order, switching windows as indicated.

### Getting started (both windows)

1. **Create your identity.** In the **host** window, the welcome screen opens by itself. Press
   **Continue**. Choose a handle, such as `demo-host`, and a display name, such as `Host Clara`.

   ![Welcome](screenshots/desktop-demo/02-onboarding-welcome.png)
   ![Identity](screenshots/desktop-demo/03-onboarding-identity.png)

2. **Join the community.** The invitation is already filled in. Press **Verify invitation**. The
   green box shows the community's details and **Test network. HHT credits have no monetary
   value.** Press **Continue**, then **Set up community & wallet**, and wait about 40–60 seconds while
   your wallet is created. Then press **Continue**, choose whether you mainly host or travel, and
   finish with **Go to Hosting** or **Start exploring stays**.

   Repeat steps 1–2 in the **guest** window, for example as `demo-guest` / `Guest Ben`.

   ![Join](screenshots/desktop-demo/04-onboarding-community.png)

3. **Check your balances.** The wallet step shows **0** in each currency and **5,000** of credit you
   may use. The **Wallet** page, at the top, shows the same.

   ![Wallet step](screenshots/desktop-demo/05-onboarding-wallet.png)

### As the host (host window)

4. **Create a property.** Choose **Switch to Hosting**, then **List your home**. Give it a title,
   a description, the number of guests and the rooms.

5. **Add photographs.** Drag photos in, or press to choose them. They are shrunk and stored on your
   computer and with the community's photo provider.

   ![Photos](screenshots/desktop-demo/09-host-photos.png)

6. **Set the location.** Type an address and confirm the pin on the map. Guests only ever see an
   *approximate* area. The exact address stays private.

   ![Location](screenshots/desktop-demo/07-host-location.png)

7. **Set pricing and offers.** Set a nightly price in GBP, for example 50, and publish. Then, on the
   property card, use **Manage pricing & offers** to change the weekly or monthly discount, or to add
   a special offer. The preview on the right shows exactly what a guest pays.

   ![Pricing](screenshots/desktop-demo/08-host-pricing.png)
   ![Offers](screenshots/desktop-demo/10-host-offers.png)

   Then add the private arrival information. Press **Check-in & arrival**, fill in the exact address
   and the instructions, and press **Save**. Enter a door code and **Hours before check-in** (use
   `720` so that it is released straight away in this test), then press **Save** again. Only a guest
   with a paid booking ever sees this.

8. **Hide and show again.** Use the property's visibility switch (**Live on HoloHomes**) to hide it, and confirm. Check in the
   guest window that it disappears from search. Then press **Show property again**.

### As the guest (guest window)

9. **Discover.** In **Explore**, search for the town you used, such as London. The property appears
   with its photographs.

10. **Approximate location.** Open the property. The map shows only an area, with the note that the
    exact address is shared after booking.

    ![Guest view](screenshots/desktop-demo/11-guest-listing-approximate-location.png)

11. **Contact the host privately.** Press **Contact host** and send a question. In the **host**
    window, open **Messages** and reply. Messages are end-to-end encrypted between the two of you.

    ![Messages](screenshots/desktop-demo/12-private-messages.png)

12. **Request a booking.** Pick dates in the calendar (see *Dates* below) and press **Request Booking**. The quote
    shows the stay, the refundable deposit and the escrow fee.

    ![Quote](screenshots/desktop-demo/13-guest-booking-quote.png)

### Back to the host

13. **Accept.** In **Hosting**, under the booking requests, press **Accept with HHT escrow**.

    ![Request](screenshots/desktop-demo/14-host-booking-request.png)

### Back to the guest

14. **Authorise the full payment.** In **Trips**, the booking says **Payment required**. Check the
    breakdown, then press **Pay 205 HHT-GBP** (your amount) and confirm.

    ![Pay](screenshots/desktop-demo/15-guest-authorise-payment.png)

15. **Escrow lock.** After a few seconds the trip shows **Confirmed: your payment is locked**.

    ![Locked](screenshots/desktop-demo/16-escrow-locked.png)

16. **Private arrival information.** Press **Arrival Guide**. The exact address, the instructions
    and the door code are shown. Press **Refresh arrival information** if the host saved them only a
    moment ago.

    ![Arrival](screenshots/desktop-demo/17-guest-arrival-guide.png)

17. **Complete the stay.** Press **I've arrived**, or **Guest has arrived** in the host window.
    Then, in the guest window, press **Check out** and confirm.

18. **Settle.** Within about 10 seconds the trip shows **Stay complete**, and the deposit is back in
    the guest's balance.

    ![Settled](screenshots/desktop-demo/19-guest-wallet-settled.png)

19. **Host payout.** In the **host** window, open **Wallet** and press **Collect pending payments**.
    The stay price arrives, for example +150 HHT-GBP. The guest's balance shows what the stay cost,
    for example −155: the stay plus the fee, with the deposit returned.

    ![Payout](screenshots/desktop-demo/18-host-payout-collected.png)

20. **Review.** Reviews open from 00:00 UTC on the **check-out date** (a fixed rule that can't be
    sped up). Before then, the trip says *"You can only leave a review after your stay has checked
    out."* Come back on that date, then press **Leave a review** in **Trips → Past**.

    ![Review note](screenshots/desktop-demo/20-review-opens-after-checkout.png)

## Dates

The real rules apply, so pick dates like this. The terminal prints today's values when you run
`npm run demo:full` or `npm run demo:status`.

- **For the steps above, including the review:** check in **tomorrow** and check out **the day
  after**. Do steps 12–19 today and the review on the check-out date.
- **A check-in today can't be paid.** Payment must happen before the check-in day starts (00:00
  UTC), and within 2 days of the host accepting.
- **Free cancellation:** pick a check-in date about 3 weeks away. The escrow panel shows the exact
  free-cancellation deadline.

## More things to try

| Situation | How to try it | What should happen |
|---|---|---|
| Guest cancels before paying | **Trips → Cancel booking** | The booking moves to *Cancelled*. Nothing was paid. |
| Guest cancels after paying, before the free-cancellation deadline | **Cancel stay (full refund …)** on a far-ahead booking | The full amount comes back within a few seconds. |
| Guest cancels after the deadline | The same, on a booking whose deadline has passed | The panel shows beforehand how much comes back. The host keeps the policy share, and the cleaning fee is refunded. |
| Host cancels | **Cancel stay (guest gets a full refund)** in the host window | The guest gets everything back. |
| Host declines | **Decline** on a request | The guest sees *Declined*. |
| Dispute | **Report a problem (dispute)**, then pick a reason and press **Open dispute** | The funds stay locked: *Dispute open: funds held*. Settling it is an operator action; see [LOCAL_FULL_DEMO.md](LOCAL_FULL_DEMO.md#disputes-and-the-escrow-executor). |
| One side offline | Close the host window, send a message or a booking request from the guest, then run `npm run demo:resume` | The host window reopens and the request or message appears once it has synchronised, usually within 30 s. |
| Everything restarts | `npm run demo:stop`, then `npm run demo:resume` | Both windows come back with the same identities, balances, listings, trips, messages and photographs. |

## Stopping, resuming and starting over

```bash
npm run demo:status    # what is running, who is in it, the test dates
npm run demo:stop      # stop everything; nothing is lost
npm run demo:resume    # start again where you left off
npm run demo:reset     # delete this demo completely (asks you to type its id)
```

Closing a window does not stop the community: use `npm run demo:stop`. After a restart, each window
needs about half a minute to catch up. During that time the startup screen may say **"Still
synchronising"**; you can already use the app.

## Reporting a problem

Please include:

- what you did, what you expected, and what happened, with a screenshot;
- the output of `npm run demo:status`;
- the diagnostic report: in the window, open **Account**, scroll to the desktop settings, and use
  **Export diagnostic report…**, then **Save redacted report…**. It removes passphrases, keys, tokens,
  your home-folder path and exact coordinates.

/// Subject: holohomes_booking_escrow_v2 — one stateful escrow per HoloHomes booking (booking
/// agreements v2, docs/BOOKING_AGREEMENTS_V2.md). Differences from v1 (holohomes_booking_escrow,
/// unchanged, still used by every v1 agreement):
///   - the guest pays accommodation + deposit; the HoloHomes fee comes out of what the host earns;
///   - payment is locked until `lock_deadline` (payment_deadline + grace), so a payment in flight
///     at the deadline is not refunded as expired;
///   - checkout settles the accommodation only; the deposit stays locked for inspection;
///   - cancellation by the guest only counts before `check_in_at`; checkout only after it.
/// One unit per booking: `terms.unit`, the index of the listing currency's HHT unit.
///
/// Users:
/// - Guest (`guest_spender`, `guest_signal`): parks `terms.total`; signals `{ kind, booking_ref }`
///   with kind checkout | cancel | dispute | accept_claim.
/// - Host (`host_signal`): signals kind checkout | cancel | dispute | release_deposit |
///   claim_deposit (with `amount`, `category`).
/// - Executor (AuthorizedExecutor): runs the agreement; chooses only `resolution_host_amount`,
///   bounded by the script, while a stay or a deposit claim is disputed.
///
/// Inputs:
/// - consumed_inputs.guest_spender_allocations (ProvidedBy guest_spender, aggregate): parked funds.
/// - consumed_inputs.guest_instruction / host_instruction (ProvidedBy, aggregate, consumed).
/// - inputs.terms (Fixed): the v2 terms (see runtime_input_signature.json).
/// - inputs.previous_execution (Custom GetPreviousExecution): `{ id, output }`.
/// - inputs.resolution_host_amount (ExecutorProvided, optional).
///
/// Summary (phases in `carryover.phase`), F = service fee, A = accommodation, D = deposit:
/// - new:             payment ≥ total and now ≤ lock_deadline → lock total (excess returned).
///                    A cancel signal, or a run after lock_deadline, returns everything parked.
/// - locked:          dispute → disputed. Host cancel → everything to the guest. Guest cancel
///                    before check_in_at: by cancel_deadline everything back, after it the host
///                    gets L − min(F, L), the fee min(F, L), the guest the rest (L = late share).
///                    Guest checkout (now ≥ check_in_at), or host checkout after host_settle_after
///                    → host A − F, fee F; D stays locked → inspection (or closed when D = 0).
/// - disputed:        award W ≤ A + D: host W − min(F, W), fee min(F, W), guest A + D − W.
/// - inspection:      host release, or a run after inspection_ends with no claim → D to the guest.
///                    Host claim C (0 < C ≤ D, before inspection_ends) → deposit_claimed.
/// - deposit_claimed: guest accept, or a run after claim_response_until → host C, guest D − C.
///                    Guest dispute → deposit_disputed.
/// - deposit_disputed: award W ≤ C → host W, guest D − W.
/// - closed:          nothing more can be paid out; a payment parked after closing is returned.
/// Every run that is not a payout or a state change throws, so it records nothing.
/// Times compare as the fixed-width "YYYY-MM-DDTHH:MM:SS" (UTC) prefix of RFC 3339.

fn units(unit, x) {
    let m = #{};
    m[unit] = x;
    m
}

/// Appends a payment, skipping zero: a zero MonetaryUnit amount can never be collected.
fn pay(unit, receiver, x, sources) {
    if to_num(x) > 0.0 {
        this.push(#{ "receiver": receiver, "amounts": units(unit, x), "sources": sources });
    }
}

fn payload_of(signal) {
    let p = signal.data;
    if type_of(p) == "map" && type_of(p.payload) == "map" {
        p = p.payload;
    }
    p
}

fn smaller(a, b) {
    if is_greater_than_eq(a, b) { b } else { a }
}

fn same(a, b) {
    is_greater_than_eq(a, b) && is_greater_than_eq(b, a)
}

let t = inputs.terms.data;
let unit = t.unit;
if type_of(unit) != "string" || unit == "" {
    throw "escrow: terms.unit must be a unit index string";
}
if t.terms_version != "2" {
    throw "escrow: these are not v2 terms";
}

// ── Terms must be internally consistent on every run ────────────────────────────────────
if !same(t.total, add_fuel(t.accommodation, t.deposit)) {
    throw "escrow: total must equal accommodation + deposit";
}
if !same(t.host_payout, sub_fuel(t.accommodation, t.service_fee)) || !is_greater_than_eq(t.accommodation, t.service_fee) {
    throw "escrow: host_payout must equal accommodation - service_fee";
}
if !is_greater_than_eq(t.accommodation, t.late_cancel_host_amount) || to_num(t.late_cancel_host_amount) < 0.0 {
    throw "escrow: late_cancel_host_amount must be between 0 and accommodation";
}
if to_num(t.deposit) < 0.0 || to_num(t.service_fee) < 0.0 || to_num(t.accommodation) <= 0.0 {
    throw "escrow: amounts must not be negative";
}

// ── Previous state ──────────────────────────────────────────────────────────────────────
let prev_id = ();
let carried = "0";
let state = #{
    "phase": "new",
    "booking_ref": t.booking_ref,
    "terms_hash": t.terms_hash,
    "guest_checkout": false,
    "host_checkout": false,
    "disputes": [],
    "claim": "0",
    "claim_category": ""
};
let prev = inputs.previous_execution ?? ();
if type_of(prev) == "map" && type_of(prev.data) == "map" {
    prev_id = prev.data.id;
    let out = prev.data.output;
    let locked = out.locked ?? ();
    if type_of(locked) == "map" {
        carried = locked[unit] ?? "0";
    }
    let co = out.carryover ?? ();
    if type_of(co) != "map" || type_of(co.phase) != "string" {
        throw "escrow: previous execution carries no escrow state";
    }
    if co.booking_ref != t.booking_ref {
        throw "escrow: previous execution belongs to another booking";
    }
    state = co;
}
let lock_sources = [];
if type_of(prev_id) == "string" && to_num(carried) > 0.0 {
    lock_sources.push(prev_id);
}

// ── Newly parked payment ────────────────────────────────────────────────────────────────
let spent = "0";
let spend_sources = [];
for s in consumed_inputs.guest_spender_allocations ?? [] {
    for k in s.data.amount.keys() {
        if k != unit {
            throw "escrow: only unit " + unit + " (the booking's currency) can be committed";
        }
    }
    spent = add_fuel(spent, s.data.amount[unit] ?? "0");
    spend_sources.push(s.data.source);
}

let now = executed_timestamp.sub_string(0, 19);
let stay_started = now >= t.check_in_at;

// ── Newly parked signals (consumed by this run) ─────────────────────────────────────────
let new_signals = 0;
let guest_cancel = false;
let host_cancel = false;
let dispute_opened = false;
let host_release = false;
let host_claim = "0";
let host_claim_category = "";
let guest_accepts_claim = false;
for s in consumed_inputs.guest_instruction ?? [] {
    let p = payload_of(s);
    if type_of(p) != "map" || p.booking_ref != t.booking_ref {
        continue;
    }
    new_signals += 1;
    if p.kind == "checkout" { state.guest_checkout = true; }
    // A guest cancel only counts before arrival; after it the stay is checked out instead.
    if p.kind == "cancel" && !stay_started { guest_cancel = true; }
    if p.kind == "accept_claim" { guest_accepts_claim = true; }
    if p.kind == "dispute" {
        dispute_opened = true;
        state.disputes.push(#{ "by": "guest", "reason": p.reason ?? "" });
    }
}
for s in consumed_inputs.host_instruction ?? [] {
    let p = payload_of(s);
    if type_of(p) != "map" || p.booking_ref != t.booking_ref {
        continue;
    }
    new_signals += 1;
    if p.kind == "checkout" { state.host_checkout = true; }
    if p.kind == "cancel" { host_cancel = true; }
    if p.kind == "release_deposit" { host_release = true; }
    if p.kind == "claim_deposit" && type_of(p.amount) == "string" {
        host_claim = p.amount;
        host_claim_category = p.category ?? "other";
    }
    if p.kind == "dispute" {
        dispute_opened = true;
        state.disputes.push(#{ "by": "host", "reason": p.reason ?? "" });
    }
}

let allocs = [];
let new_lock = "0";
let outcome = "";
let paid_host = "0";
let paid_guest = "0";
let paid_fee = "0";

if state.phase == "new" {
    if spend_sources.is_empty() {
        throw "escrow: no payment has been parked yet";
    }
    if guest_cancel || host_cancel || now > t.lock_deadline {
        allocs.pay(unit, t.guest, spent, spend_sources);
        paid_guest = spent;
        state.phase = "closed";
        outcome = if now > t.lock_deadline { "expired" } else { "cancelled_before_confirmation" };
    } else if !is_greater_than_eq(spent, t.total) {
        throw "escrow: parked payment " + spent + " does not cover the total " + t.total;
    } else {
        let excess = sub_fuel(spent, t.total);
        if to_num(excess) > 0.0 {
            allocs.pay(unit, t.guest, excess, spend_sources);
            paid_guest = excess;
        } else {
            allocs.push(#{ "receiver": executor_pub_key, "amounts": #{}, "sources": spend_sources });
        }
        new_lock = t.total;
        state.phase = "locked";
        outcome = "locked";
    }
} else if state.phase == "closed" {
    if spend_sources.is_empty() {
        throw "escrow: this booking's escrow is closed; nothing more can be paid out";
    }
    allocs.pay(unit, t.guest, spent, spend_sources);
    paid_guest = spent;
    outcome = "late_payment_returned";
} else {
    // What must be locked in each open phase.
    let expected_lock = if state.phase == "locked" || state.phase == "disputed" { t.total } else { t.deposit };
    if !same(carried, expected_lock) {
        throw "escrow: carried lock " + carried + " is not the expected " + expected_lock + " in phase " + state.phase;
    }
    // A payment parked to an already-paid booking is returned at once.
    if !spend_sources.is_empty() {
        allocs.pay(unit, t.guest, spent, spend_sources);
        paid_guest = spent;
    }

    if state.phase == "locked" && dispute_opened {
        state.phase = "disputed";
        new_lock = carried;
        outcome = "disputed";
    } else if state.phase == "locked" && host_cancel {
        allocs.pay(unit, t.guest, t.total, lock_sources);
        paid_guest = add_fuel(paid_guest, t.total);
        state.phase = "closed";
        outcome = "host_cancelled_full_refund";
    } else if state.phase == "locked" && guest_cancel {
        if now <= t.cancel_deadline {
            allocs.pay(unit, t.guest, t.total, lock_sources);
            paid_guest = add_fuel(paid_guest, t.total);
            outcome = "guest_cancelled_full_refund";
        } else {
            let gross = t.late_cancel_host_amount;
            let fee = smaller(t.service_fee, gross);
            let to_host = sub_fuel(gross, fee);
            let to_guest = sub_fuel(t.total, gross);
            allocs.pay(unit, t.host, to_host, lock_sources);
            allocs.pay(unit, t.fee_receiver, fee, lock_sources);
            allocs.pay(unit, t.guest, to_guest, lock_sources);
            paid_host = to_host;
            paid_fee = fee;
            paid_guest = add_fuel(paid_guest, to_guest);
            outcome = "guest_cancelled_late";
        }
        state.phase = "closed";
    } else if state.phase == "locked" && stay_started && (state.guest_checkout || (state.host_checkout && now >= t.host_settle_after)) {
        allocs.pay(unit, t.host, t.host_payout, lock_sources);
        allocs.pay(unit, t.fee_receiver, t.service_fee, lock_sources);
        paid_host = t.host_payout;
        paid_fee = t.service_fee;
        if to_num(t.deposit) > 0.0 {
            new_lock = t.deposit;
            state.phase = "inspection";
            outcome = "accommodation_settled";
        } else {
            state.phase = "closed";
            outcome = "settled";
        }
    } else if state.phase == "disputed" && type_of(inputs.resolution_host_amount) == "map" {
        let award = inputs.resolution_host_amount.data;
        if to_num(award) < 0.0 || !is_greater_than_eq(t.total, award) {
            throw "escrow: the award must be between 0 and accommodation + deposit (" + t.total + ")";
        }
        let fee = smaller(t.service_fee, award);
        let to_host = sub_fuel(award, fee);
        let to_guest = sub_fuel(t.total, award);
        allocs.pay(unit, t.host, to_host, lock_sources);
        allocs.pay(unit, t.fee_receiver, fee, lock_sources);
        allocs.pay(unit, t.guest, to_guest, lock_sources);
        paid_host = to_host;
        paid_fee = fee;
        paid_guest = add_fuel(paid_guest, to_guest);
        state.phase = "closed";
        outcome = "dispute_resolved";
    } else if state.phase == "inspection" && to_num(host_claim) > 0.0 && now <= t.inspection_ends && !host_release {
        if !is_greater_than_eq(t.deposit, host_claim) {
            throw "escrow: a claim cannot exceed the deposit (" + t.deposit + ")";
        }
        state.claim = host_claim;
        state.claim_category = host_claim_category;
        state.phase = "deposit_claimed";
        new_lock = carried;
        outcome = "deposit_claimed";
    } else if state.phase == "inspection" && (host_release || now > t.inspection_ends) {
        // Host inactivity never keeps the deposit: after inspection_ends it goes back.
        allocs.pay(unit, t.guest, t.deposit, lock_sources);
        paid_guest = add_fuel(paid_guest, t.deposit);
        state.phase = "closed";
        outcome = "deposit_released";
    } else if state.phase == "deposit_claimed" && dispute_opened && !guest_accepts_claim && now <= t.claim_response_until {
        state.phase = "deposit_disputed";
        new_lock = carried;
        outcome = "deposit_disputed";
    } else if state.phase == "deposit_claimed" && (guest_accepts_claim || now > t.claim_response_until) {
        let to_guest = sub_fuel(t.deposit, state.claim);
        allocs.pay(unit, t.host, state.claim, lock_sources);
        allocs.pay(unit, t.guest, to_guest, lock_sources);
        paid_host = state.claim;
        paid_guest = add_fuel(paid_guest, to_guest);
        state.phase = "closed";
        outcome = "deposit_claim_settled";
    } else if state.phase == "deposit_disputed" && type_of(inputs.resolution_host_amount) == "map" {
        let award = inputs.resolution_host_amount.data;
        if to_num(award) < 0.0 || !is_greater_than_eq(state.claim, award) {
            throw "escrow: a deposit award must be between 0 and the claim (" + state.claim + ")";
        }
        let to_guest = sub_fuel(t.deposit, award);
        allocs.pay(unit, t.host, award, lock_sources);
        allocs.pay(unit, t.guest, to_guest, lock_sources);
        paid_host = award;
        paid_guest = add_fuel(paid_guest, to_guest);
        state.phase = "closed";
        outcome = "deposit_dispute_resolved";
    } else if new_signals > 0 || !spend_sources.is_empty() {
        // Record what was signalled (e.g. a host checkout before host_settle_after, or a cancel
        // after arrival, which does not count); keep the lock.
        new_lock = carried;
        outcome = "held";
    } else {
        throw "escrow: nothing to execute in phase " + state.phase;
    }
}

let output = #{
    "unyt_allocation": allocs,
    "carryover": state,
    "computed_values": #{
        "booking_ref": t.booking_ref,
        "terms_hash": t.terms_hash,
        "terms_version": "2",
        "unit": unit,
        "outcome": outcome,
        "phase": state.phase,
        "paid_host": paid_host,
        "paid_guest": paid_guest,
        "paid_fee": paid_fee,
        "locked": new_lock,
        "executed_at": now
    }
};
if to_num(new_lock) > 0.0 {
    output.locked = units(unit, new_lock);
}
return #{ "output": output };

/// Subject: holohomes_booking_escrow — HoloHomes_Booking_v1 / Settlement_v1 / Refund_v1 /
/// Dispute_v1 as execution paths of ONE stateful escrow per HoloHomes booking, so the guest's
/// funds stay locked under a single agreement (a Unyt lock belongs to one agreement and one
/// executor) from payment to settlement, refund or dispute resolution. One unit per booking:
/// `terms.unit`, the index of the listing currency's HHT unit (HHT-GBP, HHT-EUR or HHT-USD).
///
/// Users:
/// - Guest (`guest_spender`, `guest_signal`): parks exactly `terms.total`, and signed signals
///   `{ kind: "checkout" | "cancel" | "dispute", booking_ref, reason? }`.
/// - Host (`host_signal`): signed signals `{ kind: "checkout" | "cancel" | "dispute", booking_ref, reason? }`.
/// - Executor (AuthorizedExecutor, the HoloHomes test executor): runs the agreement. It chooses
///   nothing about amounts or receivers except `resolution_host_amount` on a disputed booking.
///
/// Inputs:
/// - consumed_inputs.guest_spender_allocations (ProvidedBy guest_spender, aggregate): parked funds in `terms.unit`,
///   each `{ amount, source }` (the name Unyt derives for a spend role).
/// - consumed_inputs.guest_instruction (ProvidedBy guest_signal, aggregate, consumed): each the
///   `guest_instruction` key of a parked data payload, `{ kind, booking_ref, reason? }`.
/// - consumed_inputs.host_instruction (ProvidedBy host_signal, aggregate, consumed): likewise.
/// - inputs.terms (Fixed): the booking's financial terms, written into the agreement by the
///   guest when it is created and checked against the host-signed HoloHomes terms.
/// - inputs.previous_execution (Custom GetPreviousExecution): `{ id, output }`; `output.locked`
///   is the escrowed balance, `output.carryover` the escrow state.
/// - inputs.resolution_host_amount (ExecutorProvided, optional): the arbitrator's award to the
///   host out of accommodation + deposit, only read while the escrow is disputed.
///
/// Summary (phases carried in `carryover.phase`):
/// - new:      the parked payment must cover `total`. Any excess goes straight back to the
///             guest. A cancel signal (either party) or a run after `payment_deadline` returns
///             everything (expired / cancelled before confirmation). Otherwise `total` is locked.
/// - locked:   dispute signal → disputed (lock held). Host cancel → full refund. Guest cancel
///             → full refund up to `cancel_deadline`, after it the host gets
///             `late_cancel_host_amount`, HoloHomes the service fee, the guest the rest.
///             Guest checkout, or host checkout once `host_settle_after` has passed → settle:
///             host gets accommodation, guest gets the deposit back, HoloHomes gets the fee.
/// - disputed: only `resolution_host_amount` closes it: host gets that award (0 ≤ award ≤
///             accommodation + deposit), HoloHomes the fee, the guest the remainder.
/// - closed:   nothing can be paid out again. A payment parked after closing is returned.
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

let t = inputs.terms.data;
// The booking's unit. Fixed in the agreement's terms, so it cannot change between runs.
let unit = t.unit;
if type_of(unit) != "string" || unit == "" {
    throw "escrow: terms.unit must be a unit index string";
}

// ── Terms must be internally consistent on every run ────────────────────────────────────
let expected_total = add_fuel(add_fuel(t.accommodation, t.deposit), t.service_fee);
if !is_greater_than_eq(t.total, expected_total) || !is_greater_than_eq(expected_total, t.total) {
    throw "escrow: total must equal accommodation + deposit + service_fee";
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
    "disputes": []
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

// ── Newly parked signals (consumed by this run) ─────────────────────────────────────────
let new_signals = 0;
let guest_cancel = false;
let host_cancel = false;
let dispute_opened = false;
for s in consumed_inputs.guest_instruction ?? [] {
    let p = payload_of(s);
    if type_of(p) != "map" || p.booking_ref != t.booking_ref {
        continue;
    }
    new_signals += 1;
    if p.kind == "checkout" { state.guest_checkout = true; }
    if p.kind == "cancel" { guest_cancel = true; }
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
    if p.kind == "dispute" {
        dispute_opened = true;
        state.disputes.push(#{ "by": "host", "reason": p.reason ?? "" });
    }
}

let now = executed_timestamp.sub_string(0, 19);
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
    if guest_cancel || host_cancel || now > t.payment_deadline {
        // Never confirmed: everything parked, even a partial payment, goes back to the guest.
        allocs.pay(unit, t.guest, spent, spend_sources);
        paid_guest = spent;
        state.phase = "closed";
        outcome = if now > t.payment_deadline { "expired" } else { "cancelled_before_confirmation" };
    } else if !is_greater_than_eq(spent, t.total) {
        // Nothing moves; the guest can top up (all parked spends are summed) or cancel.
        throw "escrow: parked payment " + spent + " does not cover the total " + t.total;
    } else {
        let excess = sub_fuel(spent, t.total);
        if to_num(excess) > 0.0 {
            allocs.pay(unit, t.guest, excess, spend_sources);
            paid_guest = excess;
        } else {
            // Pure hold of freshly parked funds: a NAME-ONLY allocation (empty amounts) makes the
            // parked sources count as conserved input without creating a deposit to collect.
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
    // locked or disputed: the carried lock must be exactly the booking total.
    if !is_greater_than_eq(carried, t.total) || !is_greater_than_eq(t.total, carried) {
        throw "escrow: carried lock " + carried + " is not the booking total " + t.total;
    }
    // A second payment for an already-paid booking is returned at once.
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
            let to_guest = sub_fuel(sub_fuel(t.total, t.late_cancel_host_amount), t.service_fee);
            allocs.pay(unit, t.host, t.late_cancel_host_amount, lock_sources);
            allocs.pay(unit, t.fee_receiver, t.service_fee, lock_sources);
            allocs.pay(unit, t.guest, to_guest, lock_sources);
            paid_host = t.late_cancel_host_amount;
            paid_fee = t.service_fee;
            paid_guest = add_fuel(paid_guest, to_guest);
            outcome = "guest_cancelled_late";
        }
        state.phase = "closed";
    } else if state.phase == "locked" && (state.guest_checkout || (state.host_checkout && now >= t.host_settle_after)) {
        allocs.pay(unit, t.host, t.accommodation, lock_sources);
        allocs.pay(unit, t.guest, t.deposit, lock_sources);
        allocs.pay(unit, t.fee_receiver, t.service_fee, lock_sources);
        paid_host = t.accommodation;
        paid_fee = t.service_fee;
        paid_guest = add_fuel(paid_guest, t.deposit);
        state.phase = "closed";
        outcome = "settled";
    } else if state.phase == "disputed" && type_of(inputs.resolution_host_amount) == "map" {
        let award = inputs.resolution_host_amount.data;
        let pool = add_fuel(t.accommodation, t.deposit);
        if to_num(award) < 0.0 || !is_greater_than_eq(pool, award) {
            throw "escrow: the award must be between 0 and accommodation + deposit (" + pool + ")";
        }
        let to_guest = sub_fuel(pool, award);
        allocs.pay(unit, t.host, award, lock_sources);
        allocs.pay(unit, t.fee_receiver, t.service_fee, lock_sources);
        allocs.pay(unit, t.guest, to_guest, lock_sources);
        paid_host = award;
        paid_fee = t.service_fee;
        paid_guest = add_fuel(paid_guest, to_guest);
        state.phase = "closed";
        outcome = "dispute_resolved";
    } else if new_signals > 0 || !spend_sources.is_empty() {
        // Record what was signalled (e.g. a host checkout before host_settle_after); keep the lock.
        new_lock = carried;
        outcome = "held";
    } else {
        throw "escrow: nothing to execute in phase " + state.phase;
    }
    // Conservation (paid + new lock == parked + carried lock) is enforced by the Unyt DNA's
    // Rule 7 on every validating peer; the branches above pay out exactly `carried` or keep it.
}

let output = #{
    "unyt_allocation": allocs,
    "carryover": state,
    "computed_values": #{
        "booking_ref": t.booking_ref,
        "terms_hash": t.terms_hash,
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

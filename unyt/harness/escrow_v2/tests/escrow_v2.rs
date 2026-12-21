//! Drives `templates/holohomes_booking_escrow_v2/execution_code.rhai` through the real Unyt Rhai
//! engine (rave_engine 0.13.0), one execution at a time, carrying `previous_execution` the way the
//! DNA does. Every run is checked for conservation in its own unit:
//!     paid out this run + newly locked == parked this run + previously locked,
//! and every scenario runs in each listing currency (HHT-GBP/EUR/USD = units 0/1/2).

use hdi::prelude::{ActionHash, ActionHashB64, AgentPubKey, AgentPubKeyB64, Timestamp};
use rave_engine::prelude::{PresetVariables, RhaiEngine};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

const UNITS: [&str; 3] = ["0", "1", "2"];
const SCALE: i128 = 1_000_000;

fn agent(seed: u8) -> String {
    AgentPubKeyB64::from(AgentPubKey::from_raw_32(vec![seed; 32])).to_string()
}
fn action(seed: u8) -> String {
    ActionHashB64::from(ActionHash::from_raw_32(vec![seed; 32])).to_string()
}
fn host() -> String { agent(1) }
fn guest() -> String { agent(2) }
fn fee() -> String { agent(3) }
fn executor() -> String { agent(4) }

fn template(dir: &str) -> Vec<u8> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../templates")
        .join(dir)
        .join("execution_code.rhai");
    let code = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    rmp_serde::to_vec(&code).unwrap()
}

/// "123.45" → micro-units. Amounts in these tests never exceed 6 decimals.
fn micros(s: &str) -> i128 {
    let (int, frac) = s.split_once('.').unwrap_or((s, ""));
    let mut f = frac.to_string();
    assert!(f.len() <= 6, "amount {s} has more than 6 decimals");
    while f.len() < 6 { f.push('0'); }
    let sign = if int.starts_with('-') { -1 } else { 1 };
    int.trim_start_matches('-').parse::<i128>().unwrap() * SCALE * sign + sign * f.parse::<i128>().unwrap()
}

/// "YYYY-MM-DDTHH:MM:SS" (UTC) → Timestamp.
fn at(s: &str) -> Timestamp {
    let n = |r: std::ops::Range<usize>| s[r].parse::<i64>().unwrap();
    let (y, m, d) = (n(0..4), n(5..7), n(8..10));
    let (hh, mm, ss) = (n(11..13), n(14..16), n(17..19));
    // days_from_civil (Howard Hinnant).
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = if y2 >= 0 { y2 } else { y2 - 399 } / 400;
    let yoe = y2 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146097 + doe - 719468;
    Timestamp::from_micros((days * 86400 + hh * 3600 + mm * 60 + ss) * 1_000_000)
}

#[derive(Clone)]
struct Money { accommodation: &'static str, deposit: &'static str, service_fee: &'static str, late_cancel_host: &'static str }

const STD: Money = Money { accommodation: "150", deposit: "50", service_fee: "5", late_cancel_host: "75" };
/// Cents everywhere, as EUR/USD listings produce.
const CENTS: Money = Money { accommodation: "149.99", deposit: "40.01", service_fee: "5.25", late_cancel_host: "74.99" };

fn add(a: &str, b: &str) -> String { fmt(micros(a) + micros(b)) }
fn sub(a: &str, b: &str) -> String { fmt(micros(a) - micros(b)) }
fn fmt(m: i128) -> String {
    let (i, f) = (m / SCALE, (m % SCALE).abs());
    if f == 0 { return i.to_string(); }
    let mut s = format!("{i}.{f:06}");
    while s.ends_with('0') { s.pop(); }
    s
}

fn terms(unit: &str, m: &Money) -> Value {
    json!({
        "booking_ref": action(10), "terms_hash": action(11), "terms_version": "2",
        "host": host(), "guest": guest(), "fee_receiver": fee(),
        "accommodation": m.accommodation, "deposit": m.deposit, "service_fee": m.service_fee,
        "total": add(m.accommodation, m.deposit),
        "host_payout": sub(m.accommodation, m.service_fee),
        "late_cancel_host_amount": m.late_cancel_host,
        "payment_deadline": "2027-01-08T12:00:00", "lock_deadline": "2027-01-08T12:10:00",
        "cancel_deadline": "2027-01-08T15:00:00",
        "check_in_at": "2027-01-15T15:00:00", "check_out_at": "2027-01-18T11:00:00",
        "host_settle_after": "2027-01-19T11:00:00", "inspection_ends": "2027-01-19T11:00:00",
        "claim_response_until": "2027-01-22T11:00:00",
        "policy": "flexible_v1", "unit": unit
    })
}

#[derive(Default)]
struct Step {
    pay: Vec<(&'static str, &'static str)>, // (unit, amount)
    guest: Vec<Value>,
    host: Vec<Value>,
    award: Option<&'static str>,
}

fn sig(kind: &str) -> Value { json!({ "kind": kind, "booking_ref": action(10) }) }
fn claim(amount: &str) -> Value {
    json!({ "kind": "claim_deposit", "booking_ref": action(10), "amount": amount, "category": "damage" })
}

struct Escrow {
    code: Vec<u8>,
    terms: Value,
    unit: String,
    prev: Option<Value>,
    locked: i128,
    runs: u8,
    /// Net received per receiver over the agreement's life.
    received: BTreeMap<String, i128>,
    parked: i128,
}

impl Escrow {
    fn new(unit: &str, m: &Money) -> Self {
        Self::with(template("holohomes_booking_escrow_v2"), terms(unit, m), unit)
    }
    fn with(code: Vec<u8>, terms: Value, unit: &str) -> Self {
        Escrow { code, terms, unit: unit.into(), prev: None, locked: 0, runs: 0, received: BTreeMap::new(), parked: 0 }
    }

    /// One execution. Err(message) if the script threw (the DNA then records nothing).
    fn run(&mut self, when: &str, step: Step) -> Result<Value, String> {
        self.runs += 1;
        let spends: Vec<Value> = step.pay.iter().enumerate()
            .map(|(i, (u, a))| json!({ "data": { "amount": { *u: *a }, "source": action(100 + self.runs * 8 + i as u8) } }))
            .collect();
        let wrap = |v: &Vec<Value>| v.iter().map(|p| json!({ "data": p })).collect::<Vec<_>>();
        let mut inputs = Map::new();
        inputs.insert("terms".into(), json!({ "data": self.terms }));
        if let Some(p) = &self.prev { inputs.insert("previous_execution".into(), json!({ "data": p })); }
        if let Some(a) = step.award { inputs.insert("resolution_host_amount".into(), json!({ "data": a })); }
        let input = json!({
            "consumed_inputs": {
                "guest_spender_allocations": spends,
                "guest_instruction": wrap(&step.guest),
                "host_instruction": wrap(&step.host),
            },
            "inputs": Value::Object(inputs),
        });
        let preset = PresetVariables {
            ea_id: ActionHash::from_raw_32(vec![9; 32]),
            executor: AgentPubKey::from_raw_32(vec![4; 32]),
            executed_timestamp: at(when),
        };
        let out = RhaiEngine::new()
            .execute(&input, self.code.clone(), Some(preset))
            .map_err(|e| format!("{e:?}"))?
            .output;
        let out = serde_json::to_value(&out).unwrap();

        // Conservation, in this booking's unit only.
        let mut paid = 0i128;
        for a in out["unyt_allocation"].as_array().cloned().unwrap_or_default() {
            for (u, amt) in a["amounts"].as_object().unwrap() {
                assert_eq!(u, &self.unit, "a payout in another unit: {a}");
                let x = micros(amt.as_str().unwrap());
                assert!(x > 0, "a zero or negative payout: {a}");
                paid += x;
                *self.received.entry(a["receiver"].as_str().unwrap().to_string()).or_default() += x;
            }
        }
        let parked: i128 = step.pay.iter().map(|(_, a)| micros(a)).sum();
        let new_lock = match out.get("locked") {
            Some(Value::Object(m)) if !m.is_empty() => {
                assert_eq!(m.len(), 1, "locked in more than one unit");
                micros(m[&self.unit].as_str().unwrap())
            }
            _ => 0,
        };
        assert_eq!(paid + new_lock, parked + self.locked,
            "conservation broken at {when}: paid {paid} + locked {new_lock} != parked {parked} + carried {}", self.locked);
        assert_eq!(out["computed_values"]["locked"].as_str().map(micros).unwrap_or(0), new_lock);
        self.parked += parked;
        self.locked = new_lock;
        self.prev = Some(json!({ "id": action(200 + self.runs), "output": out }));
        Ok(out)
    }

    fn ok(&mut self, when: &str, step: Step) -> Value {
        self.run(when, step).unwrap_or_else(|e| panic!("run at {when} failed: {e}"))
    }
    fn outcome(&mut self, when: &str, step: Step) -> String {
        self.ok(when, step)["computed_values"]["outcome"].as_str().unwrap().to_string()
    }
    fn refused(&mut self, when: &str, step: Step, needle: &str) {
        let before = (self.prev.clone(), self.locked);
        match self.run(when, step) {
            Ok(out) => panic!("expected a refusal containing {needle:?}, got {out}"),
            Err(e) => assert!(e.contains(needle), "refusal {e} does not mention {needle:?}"),
        }
        (self.prev, self.locked) = before;
    }
    fn got(&self, who: &str) -> String { fmt(*self.received.get(who).unwrap_or(&0)) }
    /// At close: nothing locked and every parked micro-unit went to someone.
    fn closed_and_conserved(&self) {
        assert_eq!(self.locked, 0, "funds still locked");
        assert_eq!(self.received.values().sum::<i128>(), self.parked, "parked != paid out");
    }
    fn pay_total(&mut self, when: &str) -> String {
        let total: &'static str = Box::leak(self.terms["total"].as_str().unwrap().to_string().into_boxed_str());
        let unit: &'static str = Box::leak(self.unit.clone().into_boxed_str());
        self.outcome(when, Step { pay: vec![(unit, total)], ..Default::default() })
    }
}

fn each(f: impl Fn(&str, &Money)) {
    for u in UNITS { for m in [&STD, &CENTS] { f(u, m); } }
}

#[test]
fn checkout_settles_accommodation_and_holds_the_deposit_then_returns_it_after_inspection() {
    each(|u, m| {
        let mut e = Escrow::new(u, m);
        assert_eq!(e.pay_total("2027-01-08T11:59:00"), "locked");
        e.refused("2027-01-16T10:00:00", Step::default(), "nothing to execute");
        // A guest checkout before arrival does not settle.
        assert_eq!(e.outcome("2027-01-15T14:00:00", Step { guest: vec![sig("checkout")], ..Default::default() }), "held");
        assert_eq!(e.outcome("2027-01-18T10:00:00", Step { guest: vec![sig("checkout")], ..Default::default() }), "accommodation_settled");
        assert_eq!(e.got(&host()), sub(m.accommodation, m.service_fee));
        assert_eq!(e.got(&fee()), m.service_fee);
        assert_eq!(fmt(e.locked), m.deposit);
        // Inspection is still open; nothing happens on its own yet.
        e.refused("2027-01-19T10:59:59", Step::default(), "nothing to execute");
        // Host silence never keeps the deposit.
        assert_eq!(e.outcome("2027-01-19T11:00:01", Step::default()), "deposit_released");
        assert_eq!(e.got(&guest()), m.deposit);
        e.closed_and_conserved();
        e.refused("2027-01-20T00:00:00", Step { host: vec![claim("1")], ..Default::default() }, "closed");
    });
}

#[test]
fn the_host_can_release_the_deposit_early() {
    each(|u, m| {
        let mut e = Escrow::new(u, m);
        e.pay_total("2027-01-08T10:00:00");
        e.outcome("2027-01-18T10:00:00", Step { guest: vec![sig("checkout")], ..Default::default() });
        assert_eq!(e.outcome("2027-01-18T12:00:00", Step { host: vec![sig("release_deposit")], ..Default::default() }), "deposit_released");
        assert_eq!(e.got(&guest()), m.deposit);
        e.closed_and_conserved();
    });
}

#[test]
fn a_claim_accepted_or_unanswered_pays_the_host_only_the_claim() {
    for accept in [true, false] {
        each(|u, m| {
            let mut e = Escrow::new(u, m);
            e.pay_total("2027-01-08T10:00:00");
            e.outcome("2027-01-18T10:00:00", Step { guest: vec![sig("checkout")], ..Default::default() });
            // A claim above the deposit is refused outright.
            let over: &'static str = Box::leak(add(m.deposit, "0.01").into_boxed_str());
            e.refused("2027-01-18T12:00:00", Step { host: vec![claim(over)], ..Default::default() }, "cannot exceed the deposit");
            assert_eq!(e.outcome("2027-01-18T12:00:00", Step { host: vec![claim("30")], ..Default::default() }), "deposit_claimed");
            // The claim stays locked; host silence after the inspection deadline changes nothing now.
            e.refused("2027-01-21T00:00:00", Step::default(), "nothing to execute");
            let out = if accept {
                e.outcome("2027-01-19T09:00:00", Step { guest: vec![sig("accept_claim")], ..Default::default() })
            } else {
                e.outcome("2027-01-22T11:00:01", Step::default())
            };
            assert_eq!(out, "deposit_claim_settled");
            assert_eq!(e.got(&host()), add(&sub(m.accommodation, m.service_fee), "30"));
            assert_eq!(e.got(&guest()), sub(m.deposit, "30"));
            e.closed_and_conserved();
        });
    }
}

#[test]
fn a_disputed_claim_is_bounded_by_the_claim() {
    each(|u, m| {
        let mut e = Escrow::new(u, m);
        e.pay_total("2027-01-08T10:00:00");
        e.outcome("2027-01-18T10:00:00", Step { guest: vec![sig("checkout")], ..Default::default() });
        e.outcome("2027-01-18T12:00:00", Step { host: vec![claim("30")], ..Default::default() });
        assert_eq!(e.outcome("2027-01-19T12:00:00", Step { guest: vec![sig("dispute")], ..Default::default() }), "deposit_disputed");
        // No deadline settles a disputed claim: only the executor's bounded award.
        e.refused("2027-02-01T00:00:00", Step::default(), "nothing to execute");
        e.refused("2027-01-25T00:00:00", Step { award: Some("30.01"), ..Default::default() }, "between 0 and the claim");
        assert_eq!(e.outcome("2027-01-25T00:00:00", Step { award: Some("12.5"), ..Default::default() }), "deposit_dispute_resolved");
        assert_eq!(e.got(&guest()), sub(m.deposit, "12.5"));
        e.closed_and_conserved();
    });
}

#[test]
fn a_late_claim_does_not_count_and_the_deposit_goes_back() {
    each(|u, m| {
        let mut e = Escrow::new(u, m);
        e.pay_total("2027-01-08T10:00:00");
        e.outcome("2027-01-18T10:00:00", Step { guest: vec![sig("checkout")], ..Default::default() });
        assert_eq!(e.outcome("2027-01-19T11:00:01", Step { host: vec![claim("30")], ..Default::default() }), "deposit_released");
        e.closed_and_conserved();
    });
}

#[test]
fn a_payment_in_the_grace_window_locks_and_a_later_one_is_returned() {
    each(|u, m| {
        let mut e = Escrow::new(u, m);
        assert_eq!(e.pay_total("2027-01-08T12:09:59"), "locked");
        let mut late = Escrow::new(u, m);
        assert_eq!(late.pay_total("2027-01-08T12:10:01"), "expired");
        assert_eq!(late.got(&guest()), late.terms["total"].as_str().unwrap());
        late.closed_and_conserved();
    });
}

#[test]
fn guest_cancellation_before_and_after_the_cancel_deadline() {
    each(|u, m| {
        let mut early = Escrow::new(u, m);
        early.pay_total("2027-01-08T10:00:00");
        assert_eq!(early.outcome("2027-01-08T15:00:00", Step { guest: vec![sig("cancel")], ..Default::default() }), "guest_cancelled_full_refund");
        early.closed_and_conserved();
        assert_eq!(early.got(&guest()), early.terms["total"].as_str().unwrap());

        let mut late = Escrow::new(u, m);
        late.pay_total("2027-01-08T10:00:00");
        assert_eq!(late.outcome("2027-01-10T00:00:00", Step { guest: vec![sig("cancel")], ..Default::default() }), "guest_cancelled_late");
        assert_eq!(late.got(&host()), sub(m.late_cancel_host, m.service_fee));
        assert_eq!(late.got(&fee()), m.service_fee);
        assert_eq!(late.got(&guest()), sub(&add(m.accommodation, m.deposit), m.late_cancel_host));
        late.closed_and_conserved();
        // No second refund: the escrow is closed.
        late.refused("2027-01-10T00:01:00", Step { guest: vec![sig("cancel")], ..Default::default() }, "closed");
    });
}

#[test]
fn the_late_share_smaller_than_the_fee_goes_to_the_fee_only() {
    let m = Money { accommodation: "100", deposit: "0", service_fee: "5", late_cancel_host: "3" };
    for u in UNITS {
        let mut e = Escrow::new(u, &m);
        e.pay_total("2027-01-08T10:00:00");
        e.outcome("2027-01-10T00:00:00", Step { guest: vec![sig("cancel")], ..Default::default() });
        assert_eq!(e.got(&host()), "0");
        assert_eq!(e.got(&fee()), "3");
        assert_eq!(e.got(&guest()), "97");
        e.closed_and_conserved();
    }
}

#[test]
fn a_guest_cancel_after_arrival_does_not_refund_and_checkout_still_settles() {
    each(|u, m| {
        let mut e = Escrow::new(u, m);
        e.pay_total("2027-01-08T10:00:00");
        assert_eq!(e.outcome("2027-01-16T00:00:00", Step { guest: vec![sig("cancel")], ..Default::default() }), "held");
        // Cancel and checkout racing in one run after arrival: checkout wins, cancel is void.
        assert_eq!(e.outcome("2027-01-17T00:00:00", Step { guest: vec![sig("cancel"), sig("checkout")], ..Default::default() }), "accommodation_settled");
        assert_eq!(e.got(&guest()), "0");
    });
}

#[test]
fn cancel_racing_checkout_before_arrival_cancels() {
    each(|u, m| {
        let mut e = Escrow::new(u, m);
        e.pay_total("2027-01-08T10:00:00");
        assert_eq!(e.outcome("2027-01-08T11:00:00", Step { guest: vec![sig("checkout"), sig("cancel")], ..Default::default() }), "guest_cancelled_full_refund");
        e.closed_and_conserved();
    });
}

#[test]
fn host_cancellation_refunds_everything_even_after_arrival() {
    each(|u, m| {
        let mut e = Escrow::new(u, m);
        e.pay_total("2027-01-08T10:00:00");
        assert_eq!(e.outcome("2027-01-16T00:00:00", Step { host: vec![sig("cancel")], ..Default::default() }), "host_cancelled_full_refund");
        assert_eq!(e.got(&guest()), e.terms["total"].as_str().unwrap());
        e.closed_and_conserved();
    });
}

#[test]
fn host_checkout_settles_only_after_host_settle_after() {
    each(|u, m| {
        let mut e = Escrow::new(u, m);
        e.pay_total("2027-01-08T10:00:00");
        assert_eq!(e.outcome("2027-01-18T12:00:00", Step { host: vec![sig("checkout")], ..Default::default() }), "held");
        // The host's earlier checkout is remembered; a later run settles.
        assert_eq!(e.outcome("2027-01-19T11:00:00", Step { host: vec![sig("checkout")], ..Default::default() }), "accommodation_settled");
    });
}

#[test]
fn a_stay_dispute_award_is_bounded_and_the_fee_comes_out_of_the_host_share() {
    each(|u, m| {
        let mut e = Escrow::new(u, m);
        e.pay_total("2027-01-08T10:00:00");
        assert_eq!(e.outcome("2027-01-16T00:00:00", Step { host: vec![sig("dispute")], ..Default::default() }), "disputed");
        let over: &'static str = Box::leak(add(e.terms["total"].as_str().unwrap(), "0.01").into_boxed_str());
        e.refused("2027-01-20T00:00:00", Step { award: Some(over), ..Default::default() }, "between 0 and accommodation + deposit");
        assert_eq!(e.outcome("2027-01-20T00:00:00", Step { award: Some("100"), ..Default::default() }), "dispute_resolved");
        assert_eq!(e.got(&host()), sub("100", m.service_fee));
        assert_eq!(e.got(&fee()), m.service_fee);
        e.closed_and_conserved();
    });
}

#[test]
fn no_deposit_closes_at_checkout() {
    let m = Money { accommodation: "120", deposit: "0", service_fee: "5", late_cancel_host: "60" };
    for u in UNITS {
        let mut e = Escrow::new(u, &m);
        e.pay_total("2027-01-08T10:00:00");
        assert_eq!(e.outcome("2027-01-18T10:00:00", Step { guest: vec![sig("checkout")], ..Default::default() }), "settled");
        assert_eq!(e.got(&host()), "115");
        e.closed_and_conserved();
    }
}

#[test]
fn payments_are_checked_for_amount_and_unit_and_extra_is_returned() {
    each(|u, m| {
        let mut e = Escrow::new(u, m);
        e.refused("2027-01-08T10:00:00", Step { pay: vec![(Box::leak(u.to_string().into_boxed_str()), "1")], ..Default::default() }, "does not cover");
        let other = UNITS.iter().find(|x| **x != u).unwrap();
        e.refused("2027-01-08T10:00:00", Step { pay: vec![(other, "500")], ..Default::default() }, "can be committed");
        let unit: &'static str = Box::leak(u.to_string().into_boxed_str());
        let over: &'static str = Box::leak(add(e.terms["total"].as_str().unwrap(), "7.5").into_boxed_str());
        assert_eq!(e.outcome("2027-01-08T10:00:00", Step { pay: vec![(unit, over)], ..Default::default() }), "locked");
        assert_eq!(e.got(&guest()), "7.5");
        // A second payment to a locked booking goes straight back.
        assert_eq!(e.outcome("2027-01-09T10:00:00", Step { pay: vec![(unit, "3")], ..Default::default() }), "held");
        assert_eq!(e.got(&guest()), "10.5");
        // And to a closed one.
        e.outcome("2027-01-09T11:00:00", Step { host: vec![sig("cancel")], ..Default::default() });
        assert_eq!(e.outcome("2027-01-09T12:00:00", Step { pay: vec![(unit, "2")], ..Default::default() }), "late_payment_returned");
        e.closed_and_conserved();
    });
}

#[test]
fn inconsistent_terms_are_refused() {
    for (field, value, needle) in [
        ("total", "205", "total must equal"),
        ("host_payout", "150", "host_payout must equal"),
        ("terms_version", "1", "not v2 terms"),
        ("late_cancel_host_amount", "151", "late_cancel_host_amount"),
    ] {
        let mut t = terms("0", &STD);
        t[field] = json!(value);
        let mut e = Escrow::with(template("holohomes_booking_escrow_v2"), t, "0");
        e.refused("2027-01-08T10:00:00", Step { pay: vec![("0", "200")], ..Default::default() }, needle);
    }
}

#[test]
fn signals_for_another_booking_are_ignored() {
    let mut e = Escrow::new("1", &STD);
    e.pay_total("2027-01-08T10:00:00");
    let foreign = json!({ "kind": "cancel", "booking_ref": action(77) });
    e.refused("2027-01-08T11:00:00", Step { host: vec![foreign], ..Default::default() }, "nothing to execute");
}

#[test]
fn the_executed_timestamp_reaches_the_script_as_utc() {
    let mut e = Escrow::new("2", &STD);
    let out = e.ok("2027-01-08T10:00:00", Step { pay: vec![("2", "200")], ..Default::default() });
    assert_eq!(out["computed_values"]["executed_at"], "2027-01-08T10:00:00");
}

/// The v1 template is unchanged and still runs the v1 money flow (the fee paid by the guest).
#[test]
fn the_v1_template_still_runs_v1_terms() {
    let t = json!({
        "booking_ref": action(10), "terms_hash": action(11), "host": host(), "guest": guest(), "fee_receiver": fee(),
        "accommodation": "150", "deposit": "50", "service_fee": "5", "total": "205", "late_cancel_host_amount": "75",
        "payment_deadline": "2027-01-08T00:00:00", "cancel_deadline": "2027-01-08T00:00:00",
        "host_settle_after": "2027-01-19T00:00:00", "policy": "flexible_v1", "unit": "0"
    });
    let mut e = Escrow::with(template("holohomes_booking_escrow"), t, "0");
    assert_eq!(e.outcome("2027-01-07T10:00:00", Step { pay: vec![("0", "205")], ..Default::default() }), "locked");
    assert_eq!(e.outcome("2027-01-18T10:00:00", Step { guest: vec![sig("checkout")], ..Default::default() }), "settled");
    assert_eq!(e.got(&host()), "150");
    assert_eq!(e.got(&fee()), "5");
    assert_eq!(e.got(&guest()), "50");
    e.closed_and_conserved();
}

/// The template pays exactly what `payoutV2` (unyt/lib/agreementsV2.ts) says, for every shared
/// payout vector (GBP, EUR, USD, with and without an offer).
#[test]
fn the_template_pays_the_shared_payout_vectors() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../test/fixtures/agreements-v2-vectors.json");
    let vectors: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    let leak = |v: &Value| -> &'static str { Box::leak(v.as_str().unwrap().to_string().into_boxed_str()) };
    let mut checked = 0;
    for v in vectors["payouts"].as_array().unwrap() {
        let unit = match v["currency"].as_str().unwrap() { "HHT-GBP" => "0", "HHT-EUR" => "1", "HHT-USD" => "2", c => panic!("{c}") };
        let m = Money { accommodation: leak(&v["accommodation"]), deposit: leak(&v["deposit"]), service_fee: leak(&v["service_fee"]), late_cancel_host: leak(&v["late_host_gross"]) };
        let amount = leak(&v["amount"]);
        let outcome = v["outcome"].as_str().unwrap();
        let mut e = Escrow::new(unit, &m);
        e.pay_total("2027-01-08T10:00:00");
        let checkout = |e: &mut Escrow| { e.outcome("2027-01-18T10:00:00", Step { guest: vec![sig("checkout")], ..Default::default() }); };
        let last = match outcome {
            "host_cancelled_full_refund" => e.ok("2027-01-09T00:00:00", Step { host: vec![sig("cancel")], ..Default::default() }),
            "guest_cancelled_full_refund" => e.ok("2027-01-08T11:00:00", Step { guest: vec![sig("cancel")], ..Default::default() }),
            "guest_cancelled_late" => e.ok("2027-01-10T00:00:00", Step { guest: vec![sig("cancel")], ..Default::default() }),
            "accommodation_settled" => e.ok("2027-01-18T10:00:00", Step { guest: vec![sig("checkout")], ..Default::default() }),
            "deposit_released" => { checkout(&mut e); e.ok("2027-01-18T12:00:00", Step { host: vec![sig("release_deposit")], ..Default::default() }) }
            "deposit_claim_settled" => {
                checkout(&mut e);
                e.outcome("2027-01-18T12:00:00", Step { host: vec![claim(amount)], ..Default::default() });
                e.ok("2027-01-19T09:00:00", Step { guest: vec![sig("accept_claim")], ..Default::default() })
            }
            "deposit_dispute_resolved" => {
                checkout(&mut e);
                e.outcome("2027-01-18T12:00:00", Step { host: vec![claim(m.deposit)], ..Default::default() });
                e.outcome("2027-01-19T09:00:00", Step { guest: vec![sig("dispute")], ..Default::default() });
                e.ok("2027-01-25T00:00:00", Step { award: Some(amount), ..Default::default() })
            }
            "dispute_resolved" => {
                e.outcome("2027-01-16T00:00:00", Step { guest: vec![sig("dispute")], ..Default::default() });
                e.ok("2027-01-20T00:00:00", Step { award: Some(amount), ..Default::default() })
            }
            o => panic!("unhandled vector outcome {o}"),
        };
        let cv = &last["computed_values"];
        let want_outcome = if outcome == "accommodation_settled" && micros(m.deposit) == 0 { "settled" } else { outcome };
        assert_eq!(cv["outcome"], want_outcome, "{v}");
        for (field, key) in [("paid_host", "host"), ("paid_fee", "fee"), ("paid_guest", "guest"), ("locked", "locked")] {
            assert_eq!(micros(cv[field].as_str().unwrap()), micros(v[key].as_str().unwrap()), "{field} for {v}");
        }
        checked += 1;
    }
    assert_eq!(checked, 54);
}

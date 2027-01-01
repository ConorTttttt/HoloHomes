//! The integrity zome's v2 rules against `unyt/test/fixtures/agreements-v2-vectors.json`, the
//! vectors generated from `unyt/lib/agreementsV2.ts`: the Rust and TypeScript rules must agree.

use hdk::prelude::Timestamp;
use rentals_integrity::*;
use serde_json::Value;

const VECTORS: &str =
    include_str!("../../../../../../unyt/test/fixtures/agreements-v2-vectors.json");

fn vectors() -> Value {
    serde_json::from_str(VECTORS).unwrap()
}

fn ts(v: &Value) -> Timestamp {
    Timestamp::from_micros(v.as_i64().unwrap())
}

#[test]
fn payment_windows_match() {
    for v in vectors()["payment_windows"].as_array().unwrap() {
        let lead = v["lead_micros"].as_i64().unwrap();
        assert_eq!(
            payment_window(lead),
            v["window_micros"].as_i64(),
            "lead {lead}"
        );
    }
}

#[test]
fn deadlines_match() {
    let all = vectors();
    let cases = all["deadlines"].as_array().unwrap();
    assert_eq!(cases.len(), 48);
    for v in cases {
        let policy = escrow_policy(v["policy"].as_str().unwrap()).unwrap();
        let got = derive_deadlines_v2(
            policy,
            ts(&v["check_in_at"]),
            ts(&v["check_out_at"]),
            ts(&v["accepted_at"]),
        );
        let want = &v["deadlines"];
        match got {
            None => assert!(want.is_null(), "{v}"),
            Some(d) => {
                assert_eq!(d.payment_deadline, ts(&want["payment_deadline"]), "{v}");
                assert_eq!(d.lock_deadline, ts(&want["lock_deadline"]), "{v}");
                assert_eq!(d.cancel_deadline, ts(&want["cancel_deadline"]), "{v}");
                assert_eq!(d.host_settle_after, ts(&want["host_settle_after"]), "{v}");
                assert_eq!(d.inspection_ends, ts(&want["inspection_ends"]), "{v}");
                assert_eq!(
                    d.claim_response_until,
                    ts(&want["claim_response_until"]),
                    "{v}"
                );
                // Never an already-expired agreement: the deadline is after acceptance and before arrival.
                assert!(
                    d.payment_deadline > ts(&v["accepted_at"])
                        && d.lock_deadline <= ts(&v["check_in_at"]),
                    "{v}"
                );
            }
        }
    }
}

#[test]
fn late_shares_match() {
    for v in vectors()["late_shares"].as_array().unwrap() {
        let policy = escrow_policy(v["policy"].as_str().unwrap()).unwrap();
        let nights = parse_amount(v["discounted_nights"].as_str().unwrap()).unwrap();
        assert_eq!(
            format_amount(late_cancel_host_amount(policy, nights)),
            v["late_host_gross"].as_str().unwrap(),
            "{v}"
        );
    }
}

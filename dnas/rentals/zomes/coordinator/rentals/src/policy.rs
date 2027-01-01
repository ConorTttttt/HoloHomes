//! v2 listing booking policies (docs/BOOKING_AGREEMENTS_V2.md §4) and the exact arrival and
//! departure instants (§2.1).
//!
//! The time-zone database lives here, in the coordinator, never in validation: integrity only
//! checks that an instant lies in the band of its calendar date, and every honest reader
//! recomputes the exact instant with [`local_instant`].

use chrono::{LocalResult, NaiveDate, NaiveTime, TimeZone};
use chrono_tz::Tz;
use hdk::prelude::*;
use rentals_integrity::*;

use crate::{decode_entry, guest_error, must_get_record};

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct BookingPolicyView {
    pub policy: BookingPolicy,
    /// The revision a request names: the create or update action of this version.
    pub revision: ActionHash,
    pub updated_at: Timestamp,
}

/// Coded guest errors: "[CODE] message", matching the frontend contract's `ERROR_CODES`.
pub(crate) fn coded(code: &str, message: impl Into<String>) -> WasmError {
    guest_error(format!("[{code}] {}", message.into()))
}

/// The UTC instant of local `minutes` after midnight on the calendar date whose UTC midnight is
/// `date`, in zone `tz`.
///
/// Daylight saving: a local time inside a spring-forward gap moves forward by the gap (the first
/// valid instant after it); an ambiguous local time in a fall-back overlap takes the earlier
/// instant.
pub fn local_instant(date: Timestamp, minutes: u16, tz: &str) -> Result<Timestamp, String> {
    let zone: Tz = tz.parse().map_err(|_| format!("Unknown time zone {tz}"))?;
    let days = date.as_micros().div_euclid(MICROS_PER_DAY);
    let naive_date =
        NaiveDate::from_num_days_from_ce_opt((days + 719_163) as i32).ok_or("Date out of range")?;
    let time = NaiveTime::from_hms_opt(minutes as u32 / 60, minutes as u32 % 60, 0)
        .ok_or("Time out of range")?;
    let local = naive_date.and_time(time);
    let instant = match zone.from_local_datetime(&local) {
        LocalResult::Single(t) => t,
        LocalResult::Ambiguous(earlier, _) => earlier,
        LocalResult::None => {
            // Inside a gap: walk forward minute by minute to the first local time that exists.
            let mut probe = local;
            let mut found = None;
            for _ in 0..(3 * 60) {
                probe += chrono::Duration::minutes(1);
                if let LocalResult::Single(t) | LocalResult::Ambiguous(t, _) =
                    zone.from_local_datetime(&probe)
                {
                    found = Some(t);
                    break;
                }
            }
            found.ok_or("No valid local time near the requested one")?
        }
    };
    Ok(Timestamp::from_micros(instant.timestamp_micros()))
}

/// The arrival and departure instants of a stay under `policy`.
pub fn stay_instants(
    policy: &BookingPolicy,
    check_in: Timestamp,
    check_out: Timestamp,
) -> Result<(Timestamp, Timestamp), String> {
    Ok((
        local_instant(check_in, policy.check_in_minutes, &policy.time_zone)?,
        local_instant(check_out, policy.check_out_minutes, &policy.time_zone)?,
    ))
}

/// Every revision of a listing's policy written by the listing's host, newest last.
fn policy_revisions(
    listing_hash: &ActionHash,
    host: &AgentPubKey,
) -> ExternResult<Vec<BookingPolicyView>> {
    let links = get_links(
        LinkQuery::try_new(listing_hash.clone(), LinkTypes::ListingToBookingPolicy)?,
        GetStrategy::Network,
    )?;
    let mut views = Vec::new();
    for link in links.into_iter().filter(|l| &l.author == host) {
        let Some(hash) = link.target.into_action_hash() else {
            continue;
        };
        let Some(record) = get(hash.clone(), GetOptions::default())? else {
            continue;
        };
        if record.action().author() != host {
            continue;
        }
        if let Ok(policy) = decode_entry::<BookingPolicy>(&record) {
            if &policy.listing_hash == listing_hash {
                views.push(BookingPolicyView {
                    policy,
                    revision: hash,
                    updated_at: record.action().timestamp(),
                });
            }
        }
    }
    views.sort_by_key(|v| v.updated_at);
    Ok(views)
}

pub(crate) fn listing_host(listing_hash: &ActionHash) -> ExternResult<AgentPubKey> {
    Ok(must_get_record(listing_hash.clone(), false)?
        .action()
        .author()
        .clone())
}

/// The listing's current booking policy, if its host published one.
#[hdk_extern]
pub fn get_booking_policy(listing_hash: ActionHash) -> ExternResult<Option<BookingPolicyView>> {
    let host = listing_host(&listing_hash)?;
    Ok(policy_revisions(&listing_hash, &host)?.pop())
}

/// One revision, checked to belong to the listing and its host.
pub(crate) fn policy_revision(
    revision: &ActionHash,
    listing_hash: &ActionHash,
) -> ExternResult<BookingPolicyView> {
    let record = must_get_record(revision.clone(), false)?;
    let policy: BookingPolicy = decode_entry(&record)?;
    if &policy.listing_hash != listing_hash
        || record.action().author() != &listing_host(listing_hash)?
    {
        return Err(coded(
            "POLICY_CHANGED",
            "This booking policy does not belong to this listing",
        ));
    }
    Ok(BookingPolicyView {
        policy,
        revision: revision.clone(),
        updated_at: record.action().timestamp(),
    })
}

/// Host: publishes the listing's booking policy, or a new revision of it. Requests already made
/// keep the revision they named.
#[hdk_extern]
pub fn set_booking_policy(policy: BookingPolicy) -> ExternResult<BookingPolicyView> {
    let me = agent_info()?.agent_initial_pubkey;
    if listing_host(&policy.listing_hash)? != me {
        return Err(guest_error(
            "Only the listing's host can set its booking policy",
        ));
    }
    policy
        .time_zone
        .parse::<Tz>()
        .map_err(|_| guest_error(format!("Unknown time zone {}", policy.time_zone)))?;
    if let Some(service) = &policy.escrow_service {
        let listing: Listing = decode_entry(&must_get_record(policy.listing_hash.clone(), false)?)?;
        let service: EscrowService = decode_entry(&must_get_record(service.clone(), false)?)?;
        if escrow_currency_for(&listing.currency) != Some(service.currency.as_str()) {
            return Err(guest_error(format!(
                "This listing is priced in {}: its escrow service must settle in {}",
                listing.currency,
                escrow_currency_for(&listing.currency).unwrap_or("a supported currency")
            )));
        }
    }
    let previous = policy_revisions(&policy.listing_hash, &me)?.pop();
    if let Some(p) = &previous {
        if p.policy == policy {
            return Ok(p.clone());
        }
    }
    let hash = match &previous {
        None => create_entry(&EntryTypes::BookingPolicy(policy.clone()))?,
        Some(p) => update_entry(
            original_policy_action(&p.revision)?,
            &EntryTypes::BookingPolicy(policy.clone()),
        )?,
    };
    create_link(
        policy.listing_hash.clone(),
        hash.clone(),
        LinkTypes::ListingToBookingPolicy,
        (),
    )?;
    let record = must_get_record(hash.clone(), true)?;
    Ok(BookingPolicyView {
        policy,
        revision: hash,
        updated_at: record.action().timestamp(),
    })
}

/// The create action of a policy revision chain (updates name it as their original).
fn original_policy_action(revision: &ActionHash) -> ExternResult<ActionHash> {
    let record = must_get_record(revision.clone(), true)?;
    Ok(match &record.action().data {
        ActionData::Update(u) => u.original_action_address.clone(),
        _ => revision.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const H: i64 = 3_600_000_000;
    // UTC midnights.
    const DEC_22_2026: i64 = 1_797_897_600_000_000;
    const MAR_29_2026: i64 = 1_774_742_400_000_000; // BST starts 01:00 UTC
    const OCT_25_2026: i64 = 1_792_886_400_000_000; // BST ends 01:00 UTC

    #[test]
    fn london_arrival_in_winter_is_utc() {
        let at = local_instant(
            Timestamp::from_micros(DEC_22_2026),
            15 * 60,
            "Europe/London",
        )
        .unwrap();
        assert_eq!(at.as_micros(), DEC_22_2026 + 15 * H);
    }

    #[test]
    fn far_zones_stay_in_the_validation_band() {
        for (tz, minutes) in [
            ("Pacific/Kiritimati", 0u16),
            ("Etc/GMT+12", 1439),
            ("Asia/Kolkata", 30),
            ("America/St_Johns", 600),
        ] {
            let date = Timestamp::from_micros(DEC_22_2026);
            let at = local_instant(date, minutes, tz).unwrap();
            assert!(arrival_band_problem(date, at).is_none(), "{tz} {minutes}");
        }
    }

    #[test]
    fn spring_forward_gap_moves_forward() {
        // 01:30 does not exist in London on 29 Mar 2026: clocks go 01:00 → 02:00 (BST).
        let at = local_instant(Timestamp::from_micros(MAR_29_2026), 90, "Europe/London").unwrap();
        assert_eq!(
            at.as_micros(),
            MAR_29_2026 + H,
            "the first valid local time, 02:00 BST = 01:00 UTC"
        );
        let after = local_instant(
            Timestamp::from_micros(MAR_29_2026),
            15 * 60,
            "Europe/London",
        )
        .unwrap();
        assert_eq!(after.as_micros(), MAR_29_2026 + 14 * H, "15:00 BST");
    }

    #[test]
    fn fall_back_overlap_takes_the_earlier_instant() {
        // 01:30 happens twice in London on 25 Oct 2026; the first is 00:30 UTC.
        let at = local_instant(Timestamp::from_micros(OCT_25_2026), 90, "Europe/London").unwrap();
        assert_eq!(at.as_micros(), OCT_25_2026 + H / 2);
    }

    #[test]
    fn stays_across_a_clock_change_are_exact() {
        let p = BookingPolicy {
            listing_hash: ActionHash::from_raw_36(vec![0; 36]),
            time_zone: "Europe/London".into(),
            check_in_minutes: 15 * 60,
            check_out_minutes: 11 * 60,
            payment: PaymentRequirement::Escrow,
            security_deposit: "100".into(),
            cancellation_policy: CancellationPolicy::Flexible,
            acceptance: AcceptanceMode::Manual,
            conditions: AutoAcceptConditions {
                min_notice_minutes: 0,
                min_nights: 1,
                max_nights: 30,
                max_guests: 4,
            },
            escrow_service: None,
            inspection_hours: 24,
        };
        let (a, b) = stay_instants(
            &p,
            Timestamp::from_micros(OCT_25_2026 - 86_400_000_000),
            Timestamp::from_micros(OCT_25_2026 + 86_400_000_000),
        )
        .unwrap();
        // Arrive 24 Oct 15:00 BST (14:00 UTC), leave 26 Oct 11:00 GMT (11:00 UTC): 45 h, not 44.
        assert_eq!(b.as_micros() - a.as_micros(), 45 * H);
    }

    #[test]
    fn unknown_zones_are_refused() {
        assert!(local_instant(Timestamp::from_micros(DEC_22_2026), 0, "Mars/Olympus").is_err());
    }
}

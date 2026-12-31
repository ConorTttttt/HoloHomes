use hdi::prelude::*;

use crate::{must_get_booking_request, must_get_listing, SealedBox, MAX_GUESTS_LIMIT};

pub const MICROS_PER_DAY: i64 = 86_400_000_000;
pub const MAX_STAY_DAYS: i64 = 365;
/// How far ahead of the host's answer a stay may begin.
pub const MAX_ADVANCE_DAYS: i64 = 730;
/// 2020-01-01 and 2200-01-01. `now` below usually comes from an action, whose author can put any
/// timestamp on it, so on its own it would let through dates that no calendar can display.
pub const EARLIEST_STAY_MICROS: i64 = 1_577_836_800_000_000;
pub const LATEST_STAY_MICROS: i64 = 7_258_118_400_000_000;
pub const MAX_MESSAGE_CHARS: usize = 2000;
pub const MAX_ADDRESS_CHARS: usize = 500;

/// A guest asking to stay. The host answers with a `BookingResponse`.
///
/// The network can see that this agent asked about this listing, and nothing else: the dates,
/// party size and message are a `BookingDetails` that only the guest and the host can open.
/// Validation cannot read them either, so the host's coordinator checks them after decrypting
/// and everything the network relies on is restated by the host in `BookingResponse::stay`.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct BookingRequest {
    /// The listing's original create action.
    pub listing_hash: ActionHash,
    /// `BookingDetails`, encrypted from the guest's agent key to the host's.
    pub sealed_details: SealedBox,
}

/// What a guest tells the host. Only ever stored encrypted.
#[derive(Serialize, Deserialize, SerializedBytes, Debug, Clone, PartialEq)]
pub struct BookingDetails {
    pub stay: Stay,
    pub guests: u32,
    pub message: String,
}

impl BookingDetails {
    /// The rules a readable request must meet. `now` is when the host answers it.
    pub fn check(&self, now: Timestamp) -> Result<(), String> {
        self.stay.check(now)?;
        if self.guests == 0 || self.guests > MAX_GUESTS_LIMIT {
            return Err(format!("guests must be between 1 and {MAX_GUESTS_LIMIT}"));
        }
        if self.message.chars().count() > MAX_MESSAGE_CHARS {
            return Err(format!(
                "Booking messages are limited to {MAX_MESSAGE_CHARS} characters"
            ));
        }
        Ok(())
    }
}

/// What a host tells one guest when answering. Only ever stored encrypted.
#[derive(Serialize, Deserialize, SerializedBytes, Debug, Clone, PartialEq)]
pub struct HostReply {
    pub note: String,
    /// Where the home actually is. Only sent when accepting.
    pub address: Option<ExactAddress>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ExactAddress {
    pub address: String,
    pub location: geo_utils::GeoPoint,
}

/// The nights of a stay.
#[derive(Serialize, Deserialize, SerializedBytes, Clone, Copy, PartialEq, Eq, Debug)]
pub struct Stay {
    pub check_in: Timestamp,
    pub check_out: Timestamp,
}

impl Stay {
    /// Whether two stays share at least one night.
    pub fn overlaps(&self, other: &Stay) -> bool {
        self.check_in < other.check_out && other.check_in < self.check_out
    }

    /// 1 to `MAX_STAY_DAYS` nights, starting no earlier than the day before `now` (a guest may
    /// arrive today) and no more than `MAX_ADVANCE_DAYS` after it.
    pub fn check(&self, now: Timestamp) -> Result<(), String> {
        let (check_in, check_out) = (self.check_in.as_micros(), self.check_out.as_micros());
        let nights = check_out.checked_sub(check_in);
        if !matches!(nights, Some(micros) if micros >= MICROS_PER_DAY) {
            return Err("A stay must be at least one night".into());
        }
        if !matches!(nights, Some(micros) if micros <= MAX_STAY_DAYS * MICROS_PER_DAY) {
            return Err(format!("A stay can be at most {MAX_STAY_DAYS} nights"));
        }
        if check_in < EARLIEST_STAY_MICROS || check_out > LATEST_STAY_MICROS {
            return Err("A stay must be on a realistic date".into());
        }
        let earliest = now.as_micros().saturating_sub(MICROS_PER_DAY);
        if check_in < earliest {
            return Err("A stay cannot start in the past".into());
        }
        let latest = now
            .as_micros()
            .saturating_add(MAX_ADVANCE_DAYS * MICROS_PER_DAY);
        if check_in > latest {
            return Err(format!(
                "A stay can start at most {MAX_ADVANCE_DAYS} days ahead"
            ));
        }
        Ok(())
    }

    pub fn to_link_tag(&self) -> Result<LinkTag, SerializedBytesError> {
        crate::encode_link_tag(*self)
    }
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum BookingDecision {
    Accepted,
    Declined,
}

/// The host's answer to a booking request. Only the listing's host can author a valid one.
#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct BookingResponse {
    pub request_hash: ActionHash,
    /// The listing the request was for. Repeated here so a host can check for double bookings
    /// from their own source chain, whatever a guest does with their request afterwards.
    pub listing_hash: ActionHash,
    pub decision: BookingDecision,
    /// The nights now taken: present exactly when the booking is accepted. Public, because the
    /// listing's calendar and the review rules depend on it.
    pub stay: Option<Stay>,
    /// `HostReply`, encrypted from the host's agent key to the guest's.
    pub sealed_reply: SealedBox,
}

pub fn validate_booking_request(
    action: &TypedAction<EntryCreationData>,
    request: &BookingRequest,
) -> ExternResult<ValidateCallbackResult> {
    check!(crate::check_sealed_size(&request.sealed_details));
    let (listing_record, _) = check!(must_get_listing(&request.listing_hash)?);
    reject_if!(
        !matches!(listing_record.action().data, ActionData::Create(_)),
        "listing_hash must be the listing's original create action"
    );
    reject_if!(
        listing_record.action().author() == action.author(),
        "Hosts cannot book their own listing"
    );
    Ok(ValidateCallbackResult::Valid)
}

pub fn validate_booking_response(
    action: &TypedAction<EntryCreationData>,
    response: &BookingResponse,
) -> ExternResult<ValidateCallbackResult> {
    check!(crate::check_sealed_size(&response.sealed_reply));
    match (response.decision, &response.stay) {
        (BookingDecision::Accepted, Some(stay)) => check!(stay.check(action.timestamp())),
        (BookingDecision::Declined, None) => {}
        _ => return crate::invalid("A response carries a stay exactly when it accepts one"),
    }
    let (_, request) = check!(must_get_booking_request(&response.request_hash)?);
    reject_if!(
        request.listing_hash != response.listing_hash,
        "The response must name the listing the request was for"
    );
    let (listing_record, _) = check!(must_get_listing(&request.listing_hash)?);
    reject_if!(
        listing_record.action().author() != action.author(),
        "Only the listing's host can respond to a booking request"
    );
    Ok(ValidateCallbackResult::Valid)
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_800_000_000_000_000;

    fn stay(check_in_days: i64, check_out_days: i64) -> Stay {
        Stay {
            check_in: Timestamp::from_micros(NOW + check_in_days * MICROS_PER_DAY),
            check_out: Timestamp::from_micros(NOW + check_out_days * MICROS_PER_DAY),
        }
    }

    #[test]
    fn stays_must_be_sane_and_not_in_the_past() {
        let now = Timestamp::from_micros(NOW);
        assert!(stay(0, 1).check(now).is_ok());
        assert!(stay(-1, 1).check(now).is_ok());
        assert!(stay(MAX_ADVANCE_DAYS, MAX_ADVANCE_DAYS + MAX_STAY_DAYS).check(now).is_ok());
        assert!(stay(-4, -2).check(now).is_err());
        assert!(stay(5, 5).check(now).is_err());
        assert!(stay(5, 4).check(now).is_err());
        assert!(stay(0, MAX_STAY_DAYS + 1).check(now).is_err());
        assert!(stay(MAX_ADVANCE_DAYS + 1, MAX_ADVANCE_DAYS + 2).check(now).is_err());
    }

    #[test]
    fn extreme_timestamps_are_rejected_without_overflowing() {
        let now = Timestamp::from_micros(NOW);
        for (check_in, check_out) in [
            (i64::MIN, i64::MAX),
            (i64::MAX, i64::MIN),
            (i64::MIN, i64::MIN + 2 * MICROS_PER_DAY),
            (i64::MAX - 2 * MICROS_PER_DAY, i64::MAX),
            (9_000_000_000_000_000_000, 9_000_000_000_000_000_000 + 2 * MICROS_PER_DAY),
        ] {
            let extreme = Stay {
                check_in: Timestamp::from_micros(check_in),
                check_out: Timestamp::from_micros(check_out),
            };
            assert!(extreme.check(now).is_err(), "{extreme:?}");
            // An author can also lie about when they wrote it.
            for claimed_now in [i64::MIN, check_in, check_out, i64::MAX] {
                assert!(extreme.check(Timestamp::from_micros(claimed_now)).is_err());
            }
        }
    }
}

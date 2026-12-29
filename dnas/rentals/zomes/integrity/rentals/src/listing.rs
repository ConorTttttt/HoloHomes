use std::collections::BTreeMap;

use geo_utils::{geohash, parse_public_cell, public_area_of_cell, GeoPoint, LISTING_GEOHASH_PRECISION};
use hdi::prelude::*;

pub const MAX_TITLE_CHARS: usize = 120;
pub const MAX_DESCRIPTION_CHARS: usize = 5000;
pub const MAX_GUESTS_LIMIT: u32 = 50;
pub const MAX_ROOMS_LIMIT: u32 = 50;
pub const MAX_BEDS_LIMIT: u32 = 100;
pub const MAX_AMENITIES: usize = 50;
pub const MAX_LABEL_CHARS: usize = 120;
pub const MAX_DISCOUNT_PERCENT: u8 = 90;

pub fn default_currency() -> String {
    "GBP".to_string()
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum CancellationPolicy {
    #[default]
    Flexible,
    Moderate,
    Strict,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug, Default)]
pub struct SpecialOffer {
    pub label: String,
    pub percent: u8,
    #[serde(default)]
    pub valid_from: Option<String>,
    #[serde(default)]
    pub valid_to: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug, Default)]
pub struct ListingDiscounts {
    #[serde(default)]
    pub weekly_percent: Option<u8>,
    #[serde(default)]
    pub monthly_percent: Option<u8>,
    #[serde(default)]
    pub special_offer: Option<SpecialOffer>,
}

#[hdk_entry_helper]
#[derive(Clone, PartialEq)]
pub struct Listing {
    pub title: String,
    pub description: String,
    /// The centre of the listing's public area (`h3_cell`), never the home itself. Validation
    /// requires it to be exactly that centre, so a listing cannot publish a finer point. The
    /// exact location lives only in the host's private `PropertyPrivateDetails`.
    pub location: GeoPoint,
    /// Geohash of `location` (the public centre) at `LISTING_GEOHASH_PRECISION`. Validation
    /// recomputes it; it carries no more than the cell.
    pub geohash: String,
    /// The public area: an H3 cell at `public_area_resolution`, as a hex string.
    pub h3_cell: String,
    /// The public area's H3 resolution, one of `geo_utils::PUBLIC_AREA_RESOLUTIONS` (7, 6 or 5).
    pub public_area_resolution: u8,
    pub max_guests: u32,
    pub status: ListingStatus,

    // ── v2 Pricing & HoloFuel fields ────────────────────────────────────
    #[serde(default)]
    pub nightly_price: f64,
    #[serde(default = "default_currency")]
    pub currency: String,
    #[serde(default)]
    pub cleaning_fee: f64,
    #[serde(default)]
    pub weekend_multiplier: Option<f64>,
    #[serde(default)]
    pub custom_day_prices: BTreeMap<String, f64>,
    #[serde(default)]
    pub accepts_holofuel: bool,
    #[serde(default)]
    pub nightly_price_hf: Option<f64>,
    #[serde(default)]
    pub discounts: Option<ListingDiscounts>,

    // ── v2 Property details ─────────────────────────────────────────────
    #[serde(default)]
    pub property_type: String,
    #[serde(default)]
    pub bedrooms: u32,
    #[serde(default)]
    pub beds: u32,
    #[serde(default)]
    pub bathrooms: f64,
    #[serde(default)]
    pub amenities: Vec<String>,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub cancellation_policy: CancellationPolicy,
    #[serde(default)]
    pub host_name: Option<String>,
    #[serde(default)]
    pub neighborhood: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum ListingStatus {
    Active,
    /// Hidden from search and closed to new bookings. Existing bookings and reviews stay.
    Archived,
}

fn is_valid_iso_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 10 || b[4] != b'-' || b[7] != b'-' {
        return false;
    }
    let digits_ok = b[0..4].iter().all(|c| c.is_ascii_digit())
        && b[5..7].iter().all(|c| c.is_ascii_digit())
        && b[8..10].iter().all(|c| c.is_ascii_digit());
    if !digits_ok {
        return false;
    }
    let month: u8 = s[5..7].parse().unwrap_or(0);
    let day: u8 = s[8..10].parse().unwrap_or(0);
    (1..=12).contains(&month) && (1..=31).contains(&day)
}

pub fn validate_listing(listing: &Listing) -> ExternResult<ValidateCallbackResult> {
    reject_if!(listing.title.trim().is_empty(), "A listing needs a title");
    reject_if!(
        listing.title.chars().count() > MAX_TITLE_CHARS,
        "Listing titles are limited to {MAX_TITLE_CHARS} characters"
    );
    reject_if!(
        listing.description.chars().count() > MAX_DESCRIPTION_CHARS,
        "Listing descriptions are limited to {MAX_DESCRIPTION_CHARS} characters"
    );
    reject_if!(
        listing.max_guests == 0 || listing.max_guests > MAX_GUESTS_LIMIT,
        "max_guests must be between 1 and {MAX_GUESTS_LIMIT}"
    );
    check!(listing.location.check().map_err(|e| e.to_string()));

    // The public location is the public area: a coarse H3 cell and its centre. Every public
    // coordinate must be derived from the cell, so nothing published is finer than the cell.
    let cell = check!(parse_public_cell(&listing.h3_cell).map_err(|e| e.to_string()));
    let area = check!(public_area_of_cell(cell).map_err(|e| format!(
        "h3_cell must be a public area cell at resolution 7, 6 or 5: {e}"
    )));
    reject_if!(
        area.resolution != listing.public_area_resolution,
        "public_area_resolution {} does not match the cell's resolution {}",
        listing.public_area_resolution,
        area.resolution
    );
    reject_if!(
        listing.location != area.centre,
        "location must be the centre of the public area cell, not a point inside it"
    );
    let expected_geohash = check!(
        geohash(listing.location, LISTING_GEOHASH_PRECISION).map_err(|e| e.to_string())
    );
    reject_if!(
        listing.geohash != expected_geohash,
        "geohash {} does not match the public centre (expected {expected_geohash})",
        listing.geohash
    );

    // v2 pricing & HoloFuel validation
    reject_if!(
        !listing.nightly_price.is_finite() || listing.nightly_price < 0.0,
        "nightly_price must be a finite non-negative number"
    );
    reject_if!(
        !matches!(listing.currency.as_str(), "GBP" | "EUR" | "USD" | "HF"),
        "currency must be one of GBP, EUR, USD, or HF"
    );
    reject_if!(
        !listing.cleaning_fee.is_finite() || listing.cleaning_fee < 0.0,
        "cleaning_fee must be a finite non-negative number"
    );
    if let Some(mult) = listing.weekend_multiplier {
        reject_if!(
            !mult.is_finite() || !(0.5..=5.0).contains(&mult),
            "weekend_multiplier must be between 0.5 and 5.0"
        );
    }
    if let Some(hf) = listing.nightly_price_hf {
        reject_if!(
            !hf.is_finite() || hf < 0.0,
            "nightly_price_hf must be a finite non-negative number"
        );
    }
    for (date_key, price) in &listing.custom_day_prices {
        reject_if!(
            !is_valid_iso_date(date_key),
            "custom_day_prices key '{date_key}' must be a valid YYYY-MM-DD date"
        );
        reject_if!(
            !price.is_finite() || *price < 0.0,
            "custom_day_prices value for '{date_key}' must be finite and non-negative"
        );
    }
    if let Some(discounts) = &listing.discounts {
        if let Some(weekly) = discounts.weekly_percent {
            reject_if!(
                weekly > MAX_DISCOUNT_PERCENT,
                "weekly_percent must be between 0 and {MAX_DISCOUNT_PERCENT}"
            );
        }
        if let Some(monthly) = discounts.monthly_percent {
            reject_if!(
                monthly > MAX_DISCOUNT_PERCENT,
                "monthly_percent must be between 0 and {MAX_DISCOUNT_PERCENT}"
            );
        }
        if let Some(offer) = &discounts.special_offer {
            reject_if!(
                offer.label.trim().is_empty() || offer.label.chars().count() > MAX_LABEL_CHARS,
                "special_offer label must be 1..={MAX_LABEL_CHARS} characters"
            );
            reject_if!(
                offer.percent > MAX_DISCOUNT_PERCENT,
                "special_offer percent must be between 0 and {MAX_DISCOUNT_PERCENT}"
            );
            if let Some(from) = &offer.valid_from {
                reject_if!(
                    !is_valid_iso_date(from),
                    "special_offer valid_from must be a valid YYYY-MM-DD date"
                );
            }
            if let Some(to) = &offer.valid_to {
                reject_if!(
                    !is_valid_iso_date(to),
                    "special_offer valid_to must be a valid YYYY-MM-DD date"
                );
            }
            if let (Some(from), Some(to)) = (&offer.valid_from, &offer.valid_to) {
                reject_if!(
                    from > to,
                    "special_offer valid_from cannot be after valid_to"
                );
            }
        }
    }

    // v2 property details validation
    reject_if!(
        listing.property_type.chars().count() > MAX_LABEL_CHARS,
        "property_type is limited to {MAX_LABEL_CHARS} characters"
    );
    reject_if!(
        listing.category.chars().count() > MAX_LABEL_CHARS,
        "category is limited to {MAX_LABEL_CHARS} characters"
    );
    reject_if!(
        listing.bedrooms > MAX_ROOMS_LIMIT,
        "bedrooms must be at most {MAX_ROOMS_LIMIT}"
    );
    reject_if!(
        listing.beds > MAX_BEDS_LIMIT,
        "beds must be at most {MAX_BEDS_LIMIT}"
    );
    reject_if!(
        !listing.bathrooms.is_finite()
            || listing.bathrooms < 0.0
            || listing.bathrooms > MAX_ROOMS_LIMIT as f64,
        "bathrooms must be between 0 and {MAX_ROOMS_LIMIT}"
    );
    reject_if!(
        listing.amenities.len() > MAX_AMENITIES,
        "amenities are limited to {MAX_AMENITIES} entries"
    );
    for amenity in &listing.amenities {
        reject_if!(
            amenity.trim().is_empty() || amenity.chars().count() > MAX_LABEL_CHARS,
            "each amenity must be 1..={MAX_LABEL_CHARS} characters"
        );
    }

    Ok(ValidateCallbackResult::Valid)
}

/// Location is fixed for the life of a listing, so its geo index links never go stale.
pub fn validate_listing_update(
    listing: &Listing,
    previous: &Listing,
) -> ExternResult<ValidateCallbackResult> {
    reject_if!(
        listing.location != previous.location
            || listing.h3_cell != previous.h3_cell
            || listing.public_area_resolution != previous.public_area_resolution,
        "A listing's public area cannot change; archive it and create a new listing (the exact address can be corrected privately within the same area)"
    );
    Ok(ValidateCallbackResult::Valid)
}

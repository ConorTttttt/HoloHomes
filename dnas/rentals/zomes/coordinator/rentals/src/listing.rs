use std::collections::BTreeMap;

use geo_utils::{
    geohash, geohash_index_cells, h3_index_cells, public_area, GeoError, GeoPoint,
    DEFAULT_PUBLIC_AREA_RESOLUTION, LISTING_GEOHASH_PRECISION,
};
use hdk::prelude::*;
use rentals_integrity::*;

use crate::{decode_entry, guest_error, link_strategy, must_get_record, records_for_links};

pub(crate) fn geo_error(e: GeoError) -> WasmError {
    guest_error(e.to_string())
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct CreateListingInput {
    pub title: String,
    pub description: String,
    /// The home's exact location. It is **not** published: the listing publishes only the
    /// public area that contains it, and the point itself goes into the host's private
    /// `PropertyPrivateDetails`. (`location` is accepted as an alias for older clients.)
    #[serde(alias = "location")]
    pub exact_location: GeoPoint,
    /// The public area's H3 resolution: 7 (default, towns and cities), 6 or 5 (rural).
    #[serde(default)]
    pub public_area_resolution: Option<u8>,
    /// The private address and arrival instructions, committed privately with the listing.
    #[serde(default)]
    pub private_details: Option<crate::arrival::PrivateDetailsInput>,
    /// Access codes, committed privately and released separately.
    #[serde(default)]
    pub access_details: Option<crate::arrival::AccessDetailsInput>,
    pub max_guests: u32,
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

/// Creates a listing that publishes only its public area, files it under index cells derived
/// from that area's centre, and commits the exact location (and any address and access
/// details) as private entries on the host's chain, all in one atomic commit.
#[hdk_extern]
pub fn create_listing(input: CreateListingInput) -> ExternResult<Record> {
    let exact = input.exact_location;
    exact.check().map_err(geo_error)?;
    let area = public_area(
        exact,
        input
            .public_area_resolution
            .unwrap_or(DEFAULT_PUBLIC_AREA_RESOLUTION),
    )
    .map_err(geo_error)?;
    // From here on only the public centre is used for anything published.
    let location = area.centre;
    let listing = Listing {
        title: input.title,
        description: input.description,
        location,
        geohash: geohash(location, LISTING_GEOHASH_PRECISION).map_err(geo_error)?,
        h3_cell: area.cell.to_string(),
        public_area_resolution: area.resolution,
        max_guests: input.max_guests,
        status: ListingStatus::Active,
        nightly_price: input.nightly_price,
        currency: input.currency,
        cleaning_fee: input.cleaning_fee,
        weekend_multiplier: input.weekend_multiplier,
        custom_day_prices: input.custom_day_prices,
        accepts_holofuel: input.accepts_holofuel,
        nightly_price_hf: input.nightly_price_hf,
        discounts: input.discounts,
        property_type: input.property_type,
        bedrooms: input.bedrooms,
        beds: input.beds,
        bathrooms: input.bathrooms,
        amenities: input.amenities,
        category: input.category,
        cancellation_policy: input.cancellation_policy,
        host_name: input.host_name,
        neighborhood: input.neighborhood,
    };
    if let Some(problem) = crate::pricing::listing_pricing_problem(&listing) {
        return Err(crate::guest_error(problem));
    }
    let listing_hash = create_entry(&EntryTypes::Listing(listing))?;

    let tag = GeoIndexTag { location }
        .to_link_tag()
        .map_err(|e| wasm_error!(e))?;
    for cell in geohash_index_cells(location).map_err(geo_error)? {
        create_link(
            geohash_bucket_path(&cell).path_entry_hash()?,
            listing_hash.clone(),
            LinkTypes::GeohashToListing,
            tag.clone(),
        )?;
    }
    for cell in h3_index_cells(location).map_err(geo_error)? {
        create_link(
            h3_bucket_path(cell).path_entry_hash()?,
            listing_hash.clone(),
            LinkTypes::H3CellToListing,
            tag.clone(),
        )?;
    }
    create_link(
        agent_info()?.agent_initial_pubkey,
        listing_hash.clone(),
        LinkTypes::HostToListings,
        (),
    )?;
    crate::arrival::commit_initial_private_details(
        &listing_hash,
        &area.cell.to_string(),
        exact,
        input.private_details.unwrap_or_default(),
        input.access_details,
    )?;
    must_get_record(listing_hash, true)
}

/// The newest version of a listing, given its original create action.
pub(crate) fn latest_listing_record(
    original_listing_hash: ActionHash,
    local_only: bool,
) -> ExternResult<Option<Record>> {
    let links = get_links(
        LinkQuery::try_new(original_listing_hash.clone(), LinkTypes::ListingUpdates)?,
        link_strategy(local_only),
    )?;
    let latest_hash = links
        .into_iter()
        .max_by(|a, b| a.timestamp.cmp(&b.timestamp))
        .and_then(|link| link.target.into_action_hash())
        .unwrap_or(original_listing_hash);
    get(latest_hash, crate::get_options(local_only))
}

#[hdk_extern]
pub fn get_listing(original_listing_hash: ActionHash) -> ExternResult<Option<Record>> {
    latest_listing_record(original_listing_hash, false)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ListingView {
    /// The listing's original create action, which bookings and updates refer to.
    pub listing_hash: ActionHash,
    /// The latest version of the listing.
    pub record: Record,
    pub listing: Listing,
}

/// Latest versions of every listing `host` has published.
#[hdk_extern]
pub fn get_listings_for_host(host: AgentPubKey) -> ExternResult<Vec<ListingView>> {
    listings_for_host(host, false)
}

#[hdk_extern]
pub fn get_my_listings() -> ExternResult<Vec<ListingView>> {
    listings_for_host(agent_info()?.agent_initial_pubkey, true)
}

fn listings_for_host(host: AgentPubKey, local_only: bool) -> ExternResult<Vec<ListingView>> {
    let links = get_links(
        LinkQuery::try_new(host, LinkTypes::HostToListings)?,
        link_strategy(local_only),
    )?;
    let mut views = Vec::new();
    for original in records_for_links(links, local_only)? {
        let listing_hash = original.action_address().clone();
        if let Some(record) = latest_listing_record(listing_hash.clone(), local_only)? {
            let listing = decode_entry(&record)?;
            views.push(ListingView {
                listing_hash,
                record,
                listing,
            });
        }
    }
    Ok(views)
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct UpdateListingInput {
    pub original_listing_hash: ActionHash,
    pub previous_listing_hash: ActionHash,
    pub title: String,
    pub description: String,
    pub max_guests: u32,
    pub status: ListingStatus,
    #[serde(default)]
    pub nightly_price: Option<f64>,
    #[serde(default)]
    pub currency: Option<String>,
    #[serde(default)]
    pub cleaning_fee: Option<f64>,
    #[serde(default)]
    pub weekend_multiplier: Option<f64>,
    #[serde(default)]
    pub custom_day_prices: Option<BTreeMap<String, f64>>,
    #[serde(default)]
    pub accepts_holofuel: Option<bool>,
    #[serde(default)]
    pub nightly_price_hf: Option<f64>,
    #[serde(default)]
    pub discounts: Option<ListingDiscounts>,
    #[serde(default)]
    pub property_type: Option<String>,
    #[serde(default)]
    pub bedrooms: Option<u32>,
    #[serde(default)]
    pub beds: Option<u32>,
    #[serde(default)]
    pub bathrooms: Option<f64>,
    #[serde(default)]
    pub amenities: Option<Vec<String>>,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub cancellation_policy: Option<CancellationPolicy>,
    #[serde(default)]
    pub host_name: Option<String>,
    #[serde(default)]
    pub neighborhood: Option<String>,
}

/// Updates everything except the location, which is fixed so the geo index stays correct.
#[hdk_extern]
pub fn update_listing(input: UpdateListingInput) -> ExternResult<Record> {
    let previous: Listing = decode_entry(&must_get_record(
        input.previous_listing_hash.clone(),
        false,
    )?)?;
    let updated = Listing {
        title: input.title,
        description: input.description,
        max_guests: input.max_guests,
        status: input.status,
        nightly_price: input.nightly_price.unwrap_or(previous.nightly_price),
        currency: input.currency.unwrap_or(previous.currency),
        cleaning_fee: input.cleaning_fee.unwrap_or(previous.cleaning_fee),
        weekend_multiplier: input.weekend_multiplier.or(previous.weekend_multiplier),
        custom_day_prices: input
            .custom_day_prices
            .unwrap_or(previous.custom_day_prices),
        accepts_holofuel: input.accepts_holofuel.unwrap_or(previous.accepts_holofuel),
        nightly_price_hf: input.nightly_price_hf.or(previous.nightly_price_hf),
        discounts: input.discounts.or(previous.discounts),
        property_type: input.property_type.unwrap_or(previous.property_type),
        bedrooms: input.bedrooms.unwrap_or(previous.bedrooms),
        beds: input.beds.unwrap_or(previous.beds),
        bathrooms: input.bathrooms.unwrap_or(previous.bathrooms),
        amenities: input.amenities.unwrap_or(previous.amenities),
        category: input.category.unwrap_or(previous.category),
        cancellation_policy: input
            .cancellation_policy
            .unwrap_or(previous.cancellation_policy),
        host_name: input.host_name.or(previous.host_name),
        neighborhood: input.neighborhood.or(previous.neighborhood),
        ..previous
    };
    if let Some(problem) = crate::pricing::listing_pricing_problem(&updated) {
        return Err(crate::guest_error(problem));
    }
    let updated_hash = update_entry(input.previous_listing_hash, &updated)?;
    create_link(
        input.original_listing_hash,
        updated_hash.clone(),
        LinkTypes::ListingUpdates,
        (),
    )?;
    must_get_record(updated_hash, true)
}

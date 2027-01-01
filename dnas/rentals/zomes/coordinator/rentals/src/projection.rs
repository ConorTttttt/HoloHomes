//! The one authoritative lifecycle projection the frontend reads (docs/BOOKING_AGREEMENTS_V2.md
//! §9, `BookingProjectionV2` in ui/src/contracts/bookingAgreementsV2.ts). It is derived from the
//! same `BookingView` and `BookingLifecycle` every coordinator check uses; it adds no state.

use hdk::prelude::*;
use rentals_integrity::*;

use crate::arrival::{eligibility_of, SharingEligibility};
use crate::booking::{resolve_booking, BookingView, LifecycleCtx};
use crate::bookings_v2::{money_v1, money_v2, MoneyBreakdownV2};
use crate::lifecycle::{
    BookingLifecycle, CancellationRoute, EscrowApplicability, LifecycleActions, LifecycleStatus,
    Party, ViewerRole,
};
use crate::payment::{BookingPaymentView, PaymentStatus};
use crate::policy::{get_booking_policy, policy_revision, stay_instants, BookingPolicyView};
use crate::{decode_entry, must_get_record, records_for_links};

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct DeadlinesV2View {
    pub check_in: Timestamp,
    pub check_out: Timestamp,
    pub check_in_at: Option<Timestamp>,
    pub check_out_at: Option<Timestamp>,
    pub payment_deadline: Option<Timestamp>,
    pub lock_deadline: Option<Timestamp>,
    pub free_cancellation_until: Option<Timestamp>,
    pub host_settle_after: Option<Timestamp>,
    pub inspection_ends: Option<Timestamp>,
    pub claim_response_until: Option<Timestamp>,
    pub review_opens_at: Option<Timestamp>,
    pub arrival_release_at: Option<Timestamp>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct CancellationQuoteV2 {
    pub route: CancellationRoute,
    pub cancelled_by: Party,
    pub currency: Option<String>,
    pub held: Option<String>,
    pub guest_refund: String,
    pub non_refundable: String,
    pub host_compensation: String,
    pub fee_amount: String,
    pub deposit_refund: String,
    pub late: bool,
    pub expected_outcome: String,
    pub policy: Option<String>,
    pub valid_until: Option<Timestamp>,
    pub requires_executor: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct DepositClaimView {
    pub amount: String,
    pub category: String,
    pub claimed_at: Timestamp,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct InspectionView {
    pub deposit: String,
    pub held: String,
    pub inspection_ends: Timestamp,
    pub claim: Option<DepositClaimView>,
    pub claim_response_until: Option<Timestamp>,
    pub max_claim: String,
    pub outcome: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ArrivalView {
    pub eligibility: SharingEligibility,
    pub reason: String,
    pub release_at: Option<Timestamp>,
}

/// Mirrors `BookingProjectionV2`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct BookingProjectionV2 {
    pub request_hash: ActionHash,
    pub listing_hash: ActionHash,
    pub guest: AgentPubKey,
    pub host: Option<AgentPubKey>,
    pub viewer: ViewerRole,
    pub status: LifecycleStatus,
    pub payment_status: Option<PaymentStatus>,
    pub escrow: EscrowApplicability,
    pub terms_version: Option<u8>,
    pub last_outcome: Option<String>,
    pub cancelled_by: Option<Party>,
    pub holds_dates: bool,
    pub stay_confirmed: bool,
    pub stay_completed: bool,
    pub synchronising: bool,
    pub awaiting_executor: bool,
    pub executor_delayed: bool,
    pub payment_window_open: bool,
    pub deadlines: DeadlinesV2View,
    pub actions: LifecycleActions,
    pub money: Option<MoneyBreakdownV2>,
    pub policy: Option<BookingPolicyView>,
    pub cancellation: Option<CancellationQuoteV2>,
    pub inspection: Option<InspectionView>,
    pub arrival: ArrivalView,
    pub problems: Vec<String>,
    pub digest: String,
    pub evaluated_at: Timestamp,
}

const DEPOSIT_OUTCOMES: [&str; 3] = [
    "deposit_released",
    "deposit_claim_settled",
    "deposit_dispute_resolved",
];

fn amt(s: &str) -> i128 {
    parse_amount(s).unwrap_or(0)
}

/// The exact cancellation quote in the contract's shape, from the lifecycle's estimate.
pub fn cancellation_quote(
    lc: &BookingLifecycle,
    payment: Option<&BookingPaymentView>,
) -> Option<CancellationQuoteV2> {
    let c = lc.cancellation.as_ref()?;
    let terms = payment.map(|p| &p.terms);
    let held = c.held.clone();
    let guest_refund = c
        .guest_refund
        .clone()
        .unwrap_or_else(|| held.clone().unwrap_or_else(|| "0".into()));
    let non_refundable = held.as_deref().map_or(0, amt) - amt(&guest_refund);
    let deposit = terms.map_or("0".to_string(), |t| t.deposit.clone());
    Some(CancellationQuoteV2 {
        route: c.route,
        cancelled_by: c.cancelled_by,
        currency: c.currency.clone(),
        held,
        guest_refund,
        non_refundable: format_amount(non_refundable.max(0)),
        host_compensation: c.host_amount.clone().unwrap_or_else(|| "0".into()),
        fee_amount: c.fee_amount.clone().unwrap_or_else(|| "0".into()),
        deposit_refund: if c.money_moves { deposit } else { "0".into() },
        late: c.late,
        expected_outcome: c
            .expected_outcome
            .clone()
            .unwrap_or_else(|| "cancelled".into()),
        policy: terms.map(|t| t.policy.clone()),
        valid_until: terms.map(|t| {
            if c.late || c.cancelled_by == Party::Host {
                t.v2.as_ref().map_or(t.cancel_deadline, |v| v.check_in_at)
            } else {
                t.cancel_deadline
            }
        }),
        requires_executor: c.requires_executor,
    })
}

fn inspection_view(lc: &BookingLifecycle, payment: &BookingPaymentView) -> Option<InspectionView> {
    let v2 = payment.terms.v2.as_ref()?;
    let s = &payment.state;
    let open = matches!(
        lc.status,
        LifecycleStatus::InspectionPending
            | LifecycleStatus::DepositClaimed
            | LifecycleStatus::DepositDisputed
    );
    let outcome = s
        .last_outcome
        .clone()
        .filter(|o| DEPOSIT_OUTCOMES.contains(&o.as_str()));
    if !open && outcome.is_none() {
        return None;
    }
    let claim = s
        .deposit_claim
        .as_ref()
        .map(|(amount, category, at)| DepositClaimView {
            amount: amount.clone(),
            category: category.clone(),
            claimed_at: *at,
        });
    Some(InspectionView {
        deposit: payment.terms.deposit.clone(),
        held: if outcome.is_some() {
            "0".into()
        } else {
            payment.terms.deposit.clone()
        },
        inspection_ends: v2.inspection_ends,
        claim_response_until: claim.as_ref().map(|_| v2.claim_response_until),
        claim,
        max_claim: payment.terms.deposit.clone(),
        outcome,
    })
}

/// Everything a reader can see that contradicts the signed records.
fn problems_of(view: &BookingView, policy: Option<&BookingPolicyView>) -> Vec<String> {
    let mut problems: Vec<String> = view
        .payment
        .as_ref()
        .map(|p| p.quote_problems.clone())
        .unwrap_or_default();
    if let (Some(rv2), Some(pv)) = (&view.request.v2, policy) {
        match stay_instants(&pv.policy, view.request.check_in, view.request.check_out) {
            Ok((ci, co)) if ci == rv2.check_in_at && co == rv2.check_out_at => {}
            Ok(_) => problems.push(
                "the request's arrival or departure instant differs from its policy's local times"
                    .into(),
            ),
            Err(e) => problems.push(format!("the policy's time zone cannot be read: {e}")),
        }
    }
    problems
}

/// Builds the projection; `release_hours` is the host's access release rule (host readers only).
pub fn project(
    view: &BookingView,
    host: Option<AgentPubKey>,
    listing_currency: &str,
    release_hours: Option<u32>,
    now: Timestamp,
) -> ExternResult<BookingProjectionV2> {
    let lc = view
        .lifecycle
        .clone()
        .ok_or_else(|| wasm_error!(WasmErrorInner::Guest("no lifecycle".into())))?;
    let payment = view.payment.as_ref();
    let policy = match &view.request.v2 {
        Some(rv2) => policy_revision(&rv2.policy_revision, &view.request.listing_hash).ok(),
        None => None,
    };
    let mut actions = lc.actions;
    if lc.viewer == ViewerRole::Guest && lc.status == LifecycleStatus::Requested {
        let current = get_booking_policy(view.request.listing_hash.clone())?;
        actions.can_reconfirm = match (&current, &view.request.v2) {
            (Some(c), Some(rv2)) => c.revision != rv2.policy_revision,
            (Some(_), None) => true,
            _ => false,
        };
    }
    let money = payment.and_then(|p| match &p.agreed_quote {
        Some(q) if q.v2.is_some() => money_v2(q, listing_currency, Some(&p.terms.currency)),
        _ => Some(money_v1(
            &p.terms,
            listing_currency,
            ((view.request.check_out.as_micros() - view.request.check_in.as_micros())
                / MICROS_PER_DAY) as u32,
        )),
    });
    let arrival_base = view
        .request
        .v2
        .as_ref()
        .map_or(view.request.check_in, |v| v.check_in_at);
    let elig = eligibility_of(&lc, view.request.check_out, now);
    let release_at = release_hours
        .map(|h| Timestamp::from_micros(arrival_base.as_micros() - h as i64 * MICROS_PER_HOUR));
    let d = &lc.deadlines;
    let mut p = BookingProjectionV2 {
        request_hash: view.request_hash.clone(),
        listing_hash: view.request.listing_hash.clone(),
        guest: view.request_record.action().author().clone(),
        host,
        viewer: lc.viewer,
        status: lc.status,
        payment_status: lc.payment_status,
        escrow: lc.escrow,
        terms_version: payment.map(|p| p.terms.terms_version()),
        last_outcome: lc.last_outcome.clone(),
        cancelled_by: lc.cancelled_by,
        holds_dates: lc.holds_dates,
        stay_confirmed: lc.stay_confirmed,
        stay_completed: lc.stay_completed,
        synchronising: lc.synchronising,
        awaiting_executor: lc.awaiting_executor,
        executor_delayed: lc.executor_delayed,
        payment_window_open: lc.payment_required,
        deadlines: DeadlinesV2View {
            check_in: d.check_in,
            check_out: d.check_out,
            check_in_at: d.check_in_at,
            check_out_at: d.check_out_at,
            payment_deadline: d.payment_deadline,
            lock_deadline: d.lock_deadline,
            free_cancellation_until: d.free_cancellation_until,
            host_settle_after: d.host_settle_after,
            inspection_ends: d.inspection_ends,
            claim_response_until: d.claim_response_until,
            review_opens_at: d.review_opens_at,
            arrival_release_at: release_at,
        },
        actions,
        money,
        policy: policy.clone(),
        cancellation: cancellation_quote(&lc, payment),
        inspection: payment.and_then(|p| inspection_view(&lc, p)),
        arrival: ArrivalView {
            eligibility: elig.eligibility,
            reason: elig.reason,
            release_at,
        },
        problems: problems_of(view, policy.as_ref()),
        digest: String::new(),
        evaluated_at: now,
    };
    // The digest covers everything but the evaluation time.
    let mut basis = p.clone();
    basis.evaluated_at = Timestamp::from_micros(0);
    let bytes = holochain_serialized_bytes::encode(&basis).map_err(|e| wasm_error!(e))?;
    p.digest = crate::offers::digest_hex(bytes)?[..32].to_string();
    Ok(p)
}

fn listing_context(listing_hash: &ActionHash) -> ExternResult<(AgentPubKey, String, Option<u32>)> {
    let record = must_get_record(listing_hash.clone(), false)?;
    let host = record.action().author().clone();
    let latest =
        crate::listing::latest_listing_record(listing_hash.clone(), false)?.unwrap_or(record);
    let currency = decode_entry::<Listing>(&latest)?.currency;
    let release = if host == agent_info()?.agent_initial_pubkey {
        crate::arrival::get_my_access_details(listing_hash.clone())?
            .map(|d| d.release_hours_before_check_in)
    } else {
        None
    };
    Ok((host, currency, release))
}

/// The projection of one booking for the calling agent.
#[hdk_extern]
pub fn get_booking_projection(
    request_hash: ActionHash,
) -> ExternResult<Option<BookingProjectionV2>> {
    let Some(record) = get(request_hash, GetOptions::default())? else {
        return Ok(None);
    };
    let request: BookingRequest = decode_entry(&record)?;
    let (host, currency, release) = listing_context(&request.listing_hash)?;
    let ctx = LifecycleCtx::new(true)?;
    let view = ctx.view(resolve_booking(record)?, Some(host.clone()), false)?;
    Ok(Some(project(
        &view,
        Some(host),
        &currency,
        release,
        ctx.now,
    )?))
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProjectionRole {
    Guest,
    Host,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct ListProjectionsInput {
    pub role: ProjectionRole,
}

/// Every booking of the caller as guest, or on the caller's listings as host.
#[hdk_extern]
pub fn list_booking_projections(
    input: ListProjectionsInput,
) -> ExternResult<Vec<BookingProjectionV2>> {
    let me = agent_info()?.agent_initial_pubkey;
    let ctx = LifecycleCtx::new(true)?;
    let mut out = Vec::new();
    let records = match input.role {
        ProjectionRole::Guest => {
            let links = get_links(
                LinkQuery::try_new(me, LinkTypes::GuestToBookingRequests)?,
                GetStrategy::Local,
            )?;
            records_for_links(links, true)?
        }
        ProjectionRole::Host => {
            let mut all = Vec::new();
            for l in get_links(
                LinkQuery::try_new(me, LinkTypes::HostToListings)?,
                GetStrategy::Local,
            )? {
                let Some(listing) = l.target.into_action_hash() else {
                    continue;
                };
                let links = get_links(
                    LinkQuery::try_new(listing, LinkTypes::ListingToBookingRequests)?,
                    GetStrategy::Network,
                )?;
                all.extend(records_for_links(links, false)?);
            }
            all
        }
    };
    for record in records {
        let request: BookingRequest = decode_entry(&record)?;
        let (host, currency, release) = listing_context(&request.listing_hash)?;
        let view = ctx.view(resolve_booking(record)?, Some(host.clone()), false)?;
        out.push(project(&view, Some(host), &currency, release, ctx.now)?);
    }
    Ok(out)
}

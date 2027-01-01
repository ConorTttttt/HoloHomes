//! The canonical booking lifecycle: one derived view of where a booking stands, for every
//! screen and every coordinator check.
//!
//! Nothing here is stored. The lifecycle is recomputed on every read from the authoritative
//! records:
//! - the guest's `BookingRequest`;
//! - the `BookingResponse`s: the host's `Accepted`/`Declined`, the guest's `Withdrawn`, and a
//!   guest's or host's `Cancelled`;
//! - the host's `PaymentTerms` and the signed `BookingEvent`s, folded by
//!   [`crate::payment::derive_state`] (the escrow state machine, which this module reuses rather
//!   than re-implements);
//! - whether the booking was reviewed;
//! - the evaluation time.
//!
//! [`derive_lifecycle`] is pure: the same records and the same `now` always give the same
//! result. Booking status and money status stay separate. `status` says where the *stay* is,
//! and `payment_status` (the escrow's own [`PaymentStatus`]) says where the *money* is.
//!
//! See `docs/BOOKING_LIFECYCLE.md` for the state diagram and the mapping tables.

use hdk::prelude::*;
use rentals_integrity::*;

use crate::payment::{BookingPaymentView, BookingStatus, PaymentStatus};
use crate::pricing::PricingTerms;

/// For an acceptance written before acceptance tags existed (see [`AcceptMode::Unstated`]): how
/// long a reader keeps saying "synchronising" when it cannot see payment terms and cannot prove
/// there are none. After this, such an acceptance without visible terms is read as a booking
/// without escrow. A tagged acceptance never relies on it. See [`EscrowApplicability`].
pub const TERMS_SYNC_GRACE_MICROS: i64 = 10 * 60 * 1_000_000;

/// The payment mode an acceptance was made with, as the host's signed response link states it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AcceptMode {
    /// Accepted without escrow.
    NoEscrow,
    /// Accepted with escrow (or the host's links disagree, which is treated the same).
    Escrow,
    /// Not stated: an acceptance from before acceptance tags, or none visible.
    Unstated,
}

/// What looking for payment terms in the acceptance's own commit on the host's chain found.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommitLookup {
    Terms,
    NoTerms,
    Unknown,
}

/// What a reader knows when deciding whether an accepted (or cancelled) booking uses escrow.
#[derive(Debug, Clone, Copy)]
pub struct ApplicabilityFacts {
    pub terms_visible: bool,
    pub viewer_is_host: bool,
    /// The reader recorded escrow events for it (paid or signalled): terms exist.
    pub viewer_recorded_events: bool,
    pub mode: AcceptMode,
    /// Time since the deciding response, if one is visible.
    pub decided_age_micros: Option<i64>,
    /// Whether this read may spend a network lookup on the host's chain.
    pub may_look_up: bool,
}

/// Decides [`EscrowApplicability`] from what the reader holds, looking at the host's chain only
/// when that can change the answer. Invariants:
/// - visible terms always mean escrow;
/// - an acceptance tagged as escrow is never read as "no escrow", however long its terms take;
/// - only an explicit "no escrow" tag, a positive find on the host's chain, or (for untagged,
///   older acceptances only) the grace period, give "no escrow".
pub fn escrow_applicability(
    f: &ApplicabilityFacts,
    look_up: impl FnOnce() -> CommitLookup,
) -> EscrowApplicability {
    use EscrowApplicability::*;
    if f.terms_visible {
        return Escrow;
    }
    if f.viewer_is_host {
        // The host's own chain holds every term it wrote.
        return NotApplicable;
    }
    if f.viewer_recorded_events {
        return Unknown;
    }
    match f.mode {
        // Terms the host adds later with `set_payment_terms` take over once visible.
        AcceptMode::NoEscrow => NotApplicable,
        AcceptMode::Escrow => match f.may_look_up.then(look_up) {
            Some(CommitLookup::Terms) => Escrow,
            _ => Unknown,
        },
        AcceptMode::Unstated => match f.decided_age_micros {
            Some(age) if age >= TERMS_SYNC_GRACE_MICROS => NotApplicable,
            Some(_) if f.may_look_up => match look_up() {
                CommitLookup::Terms => Escrow,
                CommitLookup::NoTerms => NotApplicable,
                CommitLookup::Unknown => Unknown,
            },
            _ => Unknown,
        },
    }
}

/// When an executor step has been awaited this long, the UI says the executor may be offline.
pub const EXECUTOR_DELAY_MICROS: i64 = 2 * 60 * 1_000_000;

/// Where the stay is. Money is reported separately in [`BookingLifecycle::payment_status`].
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum LifecycleStatus {
    /// The guest asked; the host has not answered.
    Requested,
    /// The guest withdrew the request before the host answered.
    Withdrawn,
    /// The host declined.
    Declined,
    /// The host accepted a booking without escrow. Payment is arranged outside HomesDemo.
    AcceptedNoEscrow,
    /// The host accepted, but this reader cannot yet tell whether payment terms apply.
    Synchronising,
    /// The host accepted with escrow and the guest's payment is not locked yet.
    AwaitingPayment,
    /// The guest's payment is locked in escrow.
    Confirmed,
    /// The guest or the host recorded check-in.
    CheckedIn,
    /// The host recorded checkout. Money settles once the guest checks out or the grace period
    /// after check-out ends.
    CheckedOut,
    /// Checkout is signalled and settlement is due from the executor.
    SettlementPending,
    /// The stay finished (escrow: settled or dispute resolved; without escrow: check-out passed).
    Completed,
    /// A party cancelled while money was held in escrow. The refund waits on the executor.
    CancellationPending,
    /// Cancelled. Any escrow outcome is final.
    Cancelled,
    /// The escrow reservation was not paid in time, or the executor returned a late payment.
    Expired,
    /// A dispute is open and the funds are held until the executor resolves it.
    Disputed,
    /// v2: the payment window closed; a payment in flight is still locked until `lock_deadline`.
    PaymentReconciling,
    /// v2: the accommodation is settled; the deposit is held until `inspection_ends`.
    InspectionPending,
    /// v2: the host claimed from the deposit; the guest may accept or dispute.
    DepositClaimed,
    /// v2: the guest disputed a deposit claim; the executor decides, at most the claim.
    DepositDisputed,
}

/// Whether the booking's money runs through escrow.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum EscrowApplicability {
    /// The booking is not accepted, or it was accepted without payment terms.
    NotApplicable,
    /// Payment terms exist for the booking.
    Escrow,
    /// The booking was accepted moments ago, and this reader cannot yet see whether terms were
    /// written with it. It never counts as "no escrow".
    Unknown,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum Party {
    Guest,
    Host,
}

/// Who is asking. Actions are derived for this agent.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViewerRole {
    Guest,
    Host,
    Executor,
    Other,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct LifecycleDeadlines {
    pub check_in: Timestamp,
    pub check_out: Timestamp,
    /// Escrow: the reservation expires unpaid after this.
    pub payment_deadline: Option<Timestamp>,
    /// Escrow: a guest cancellation up to this time is refunded in full.
    pub free_cancellation_until: Option<Timestamp>,
    /// Escrow: after this a host checkout alone settles the booking.
    pub host_settle_after: Option<Timestamp>,
    /// When a review becomes possible, if the stay can ever be reviewed.
    pub review_opens_at: Option<Timestamp>,
    /// v2: the exact arrival and departure instants (property time zone).
    #[serde(default)]
    pub check_in_at: Option<Timestamp>,
    #[serde(default)]
    pub check_out_at: Option<Timestamp>,
    /// v2: a payment in flight is locked until this; the booking expires after it.
    #[serde(default)]
    pub lock_deadline: Option<Timestamp>,
    #[serde(default)]
    pub inspection_ends: Option<Timestamp>,
    #[serde(default)]
    pub claim_response_until: Option<Timestamp>,
}

/// What the viewer may do now. At most one route to cancel is ever offered.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct LifecycleActions {
    pub can_withdraw: bool,
    pub can_respond: bool,
    /// Ordinary `cancel_booking`: no money is held in escrow.
    pub can_cancel: bool,
    /// Through the escrow agreement, then `record_escrow_cancellation`.
    pub can_escrow_cancel: bool,
    pub can_pay: bool,
    pub can_check_in: bool,
    pub can_check_out: bool,
    pub can_dispute: bool,
    pub can_review: bool,
    /// v2, host, inspection: return the deposit now.
    #[serde(default)]
    pub can_release_deposit: bool,
    /// v2, host, inspection: claim up to the deposit.
    #[serde(default)]
    pub can_claim_deposit: bool,
    /// v2, guest, after a claim.
    #[serde(default)]
    pub can_accept_claim: bool,
    #[serde(default)]
    pub can_dispute_claim: bool,
    /// v2, guest: sign changed terms the host proposed.
    #[serde(default)]
    pub can_reconfirm: bool,
}

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq)]
pub enum CancellationRoute {
    /// `cancel_booking`; no escrowed money moves.
    Ordinary,
    /// A signed cancel signal on the Unyt agreement; the executor pays out by the policy.
    Escrow,
}

/// The expected financial result of the viewer cancelling now. It is an estimate: the escrow
/// applies the policy at the time the executor runs, and only an `EscrowExecuted` event makes it
/// final.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct CancellationEstimate {
    pub route: CancellationRoute,
    pub cancelled_by: Party,
    /// The escrow currency, e.g. HHT-GBP. `None` without escrow.
    pub currency: Option<String>,
    /// What the escrow holds for this booking, when the amount is known.
    pub held: Option<String>,
    pub guest_refund: Option<String>,
    pub host_amount: Option<String>,
    pub fee_amount: Option<String>,
    /// A guest cancellation after the free-cancellation deadline: the policy share applies.
    pub late: bool,
    pub requires_executor: bool,
    /// Whether any escrowed money moves at all.
    pub money_moves: bool,
    /// The escrow outcome this cancellation is expected to produce.
    #[serde(default)]
    pub expected_outcome: Option<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct ReviewEligibility {
    pub eligible: bool,
    /// Why not, in words the guest can act on. `None` when eligible.
    pub reason: Option<String>,
    pub already_reviewed: bool,
}

/// The canonical, derived state of one booking, as seen by one agent at one time.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct BookingLifecycle {
    pub status: LifecycleStatus,
    /// The escrow's money state. `None` without escrow, or while that is still unknown.
    pub payment_status: Option<PaymentStatus>,
    pub escrow: EscrowApplicability,
    /// The latest executor outcome recorded on HomesDemo, e.g. `settled`.
    pub last_outcome: Option<String>,
    pub viewer: ViewerRole,
    pub cancelled_by: Option<Party>,
    /// The host's `Accepted` response, which reviews and cancellations must cite.
    pub accepted_response_hash: Option<ActionHash>,
    /// The booking occupies its dates on the listing's calendar.
    pub holds_dates: bool,
    /// The guest still has to pay for the booking to be confirmed.
    pub payment_required: bool,
    /// The stay is confirmed (and not being cancelled).
    pub stay_confirmed: bool,
    /// The stay took place and its booking is closed.
    pub stay_completed: bool,
    /// Some records this reader needs are not visible yet. The status is the safest reading of
    /// what is visible.
    pub synchronising: bool,
    /// The next step belongs to the escrow executor.
    pub awaiting_executor: bool,
    pub awaiting_executor_since: Option<Timestamp>,
    /// The executor step has been awaited longer than [`EXECUTOR_DELAY_MICROS`].
    pub executor_delayed: bool,
    pub deadlines: LifecycleDeadlines,
    pub actions: LifecycleActions,
    pub review: ReviewEligibility,
    /// What cancelling now would mean for the viewer, when the viewer may cancel.
    pub cancellation: Option<CancellationEstimate>,
    pub evaluated_at: Timestamp,
}

/// The booking decision as the response records stand.
#[derive(Debug, Clone, PartialEq)]
pub enum DecisionInput {
    None,
    Withdrawn,
    Declined,
    Accepted {
        response_hash: ActionHash,
        at: Timestamp,
    },
    Cancelled {
        accepted_response_hash: Option<ActionHash>,
        by: AgentPubKey,
        at: Timestamp,
    },
}

/// Everything [`derive_lifecycle`] reads. The coordinator fills it from DHT records; tests fill
/// it directly.
#[derive(Debug, Clone)]
pub struct LifecycleInput<'a> {
    pub request: &'a BookingRequest,
    pub guest: &'a AgentPubKey,
    /// The listing's host, when known from the records at hand.
    pub host: Option<&'a AgentPubKey>,
    pub viewer: &'a AgentPubKey,
    pub decision: DecisionInput,
    pub escrow: EscrowApplicability,
    /// The escrow view, present exactly when `escrow` is [`EscrowApplicability::Escrow`].
    pub payment: Option<&'a BookingPaymentView>,
    pub reviewed: bool,
}

fn is_cancellation_outcome(outcome: Option<&str>) -> bool {
    matches!(
        outcome,
        Some(
            "host_cancelled_full_refund"
                | "guest_cancelled_full_refund"
                | "guest_cancelled_late"
                | "cancelled_before_confirmation"
        )
    )
}

/// The canonical lifecycle for `input` at `now`. Pure and deterministic.
pub fn derive_lifecycle(input: &LifecycleInput, now: Timestamp) -> BookingLifecycle {
    let request = input.request;
    let viewer = if input.viewer == input.guest {
        ViewerRole::Guest
    } else if Some(input.viewer) == input.host {
        ViewerRole::Host
    } else if input
        .payment
        .is_some_and(|p| &p.terms.executor == input.viewer)
    {
        ViewerRole::Executor
    } else {
        ViewerRole::Other
    };
    let party = match viewer {
        ViewerRole::Guest => Some(Party::Guest),
        ViewerRole::Host => Some(Party::Host),
        _ => None,
    };
    let terms = input.payment.map(|p| &p.terms);

    let mut lc = BookingLifecycle {
        status: LifecycleStatus::Requested,
        payment_status: None,
        escrow: input.escrow,
        last_outcome: None,
        viewer,
        cancelled_by: None,
        accepted_response_hash: None,
        holds_dates: false,
        payment_required: false,
        stay_confirmed: false,
        stay_completed: false,
        synchronising: false,
        awaiting_executor: false,
        awaiting_executor_since: None,
        executor_delayed: false,
        deadlines: LifecycleDeadlines {
            check_in: request.check_in,
            check_out: request.check_out,
            payment_deadline: terms.map(|t| t.payment_deadline),
            free_cancellation_until: terms.map(|t| t.cancel_deadline),
            host_settle_after: terms.map(|t| t.host_settle_after),
            review_opens_at: None,
            check_in_at: request.v2.as_ref().map(|v| v.check_in_at),
            check_out_at: request.v2.as_ref().map(|v| v.check_out_at),
            lock_deadline: terms.and_then(|t| t.v2.as_ref()).map(|v| v.lock_deadline),
            inspection_ends: terms.and_then(|t| t.v2.as_ref()).map(|v| v.inspection_ends),
            claim_response_until: None,
        },
        actions: LifecycleActions::default(),
        review: ReviewEligibility {
            eligible: false,
            reason: None,
            already_reviewed: input.reviewed,
        },
        cancellation: None,
        evaluated_at: now,
    };

    let (accepted, cancelled) = match &input.decision {
        DecisionInput::None => {
            lc.status = LifecycleStatus::Requested;
            lc.actions.can_withdraw = viewer == ViewerRole::Guest;
            lc.actions.can_respond = viewer == ViewerRole::Host;
            lc.review = review_eligibility(&lc, input, now);
            return lc;
        }
        DecisionInput::Withdrawn => {
            lc.status = LifecycleStatus::Withdrawn;
            lc.review = review_eligibility(&lc, input, now);
            return lc;
        }
        DecisionInput::Declined => {
            lc.status = LifecycleStatus::Declined;
            lc.review = review_eligibility(&lc, input, now);
            return lc;
        }
        DecisionInput::Accepted { response_hash, .. } => (Some(response_hash.clone()), None),
        DecisionInput::Cancelled {
            accepted_response_hash,
            by,
            at,
        } => {
            let who = if by == input.guest {
                Party::Guest
            } else {
                Party::Host
            };
            lc.cancelled_by = Some(who);
            (accepted_response_hash.clone(), Some((who, *at)))
        }
    };
    lc.accepted_response_hash = accepted;

    match (input.escrow, input.payment) {
        (EscrowApplicability::Escrow, Some(view)) => {
            escrow_lifecycle(&mut lc, input, view, cancelled, now)
        }
        (EscrowApplicability::Unknown, _) | (EscrowApplicability::Escrow, None) => {
            lc.escrow = EscrowApplicability::Unknown;
            lc.synchronising = true;
            if cancelled.is_some() {
                // Cancelled either way; whether escrowed money is involved is not visible yet.
                lc.status = LifecycleStatus::Cancelled;
            } else {
                // Accepted, payment requirement unknown: hold the dates, offer nothing that
                // could bypass an escrow.
                lc.status = LifecycleStatus::Synchronising;
                lc.holds_dates = true;
            }
        }
        (EscrowApplicability::NotApplicable, _) => {
            if cancelled.is_some() {
                lc.status = LifecycleStatus::Cancelled;
            } else if now >= request.check_out {
                lc.status = LifecycleStatus::Completed;
                lc.holds_dates = true;
                lc.stay_confirmed = true;
                lc.stay_completed = true;
            } else {
                lc.status = LifecycleStatus::AcceptedNoEscrow;
                lc.holds_dates = true;
                lc.stay_confirmed = true;
                if party.is_some() {
                    lc.actions.can_cancel = true;
                    lc.cancellation = party.map(|p| CancellationEstimate {
                        route: CancellationRoute::Ordinary,
                        cancelled_by: p,
                        currency: None,
                        held: None,
                        guest_refund: None,
                        host_amount: None,
                        fee_amount: None,
                        late: false,
                        requires_executor: false,
                        money_moves: false,
                        expected_outcome: None,
                    });
                }
            }
            // v2: no ordinary cancellation once the stay has begun.
            if let Some(at) = lc.deadlines.check_in_at {
                if now >= at && lc.actions.can_cancel {
                    lc.actions.can_cancel = false;
                    lc.cancellation = None;
                }
            }
            if lc.stay_confirmed {
                lc.deadlines.review_opens_at = Some(request.check_out);
            }
        }
    }

    // Executor waits that have lasted long enough to mention.
    if let Some(since) = lc.awaiting_executor_since {
        lc.executor_delayed =
            lc.awaiting_executor && now.as_micros() - since.as_micros() > EXECUTOR_DELAY_MICROS;
    }
    lc.review = review_eligibility(&lc, input, now);
    lc.actions.can_review = lc.review.eligible;
    lc
}

fn escrow_lifecycle(
    lc: &mut BookingLifecycle,
    input: &LifecycleInput,
    view: &BookingPaymentView,
    cancelled: Option<(Party, Timestamp)>,
    now: Timestamp,
) {
    let s = &view.state;
    let t = &view.terms;
    let request = input.request;
    let party = match lc.viewer {
        ViewerRole::Guest => Some(Party::Guest),
        ViewerRole::Host => Some(Party::Host),
        _ => None,
    };
    let v2 = t.v2.as_ref();
    // v2: cancelling ends at arrival; v1 at the check-out date.
    let before_check_out = match v2 {
        Some(v) => now < v.check_in_at,
        None => now < request.check_out,
    };
    let deadline_passed = now > t.payment_deadline;
    // v2: payable while at least the start margin remains, so a payment is never started that
    // cannot lock in time.
    let payable = match v2 {
        Some(_) => {
            now.as_micros() + crate::bookings_v2::PAYMENT_START_MARGIN_MICROS
                <= t.payment_deadline.as_micros()
        }
        None => !deadline_passed,
    };
    let latest = |pred: &dyn Fn(&BookingEventKind) -> bool| {
        view.events
            .iter()
            .filter(|e| pred(&e.event.kind))
            .map(|e| e.timestamp)
            .max()
    };

    lc.payment_status = Some(s.payment_status);
    lc.last_outcome = s.last_outcome.clone();

    use LifecycleStatus as L;
    let status = match s.booking_status {
        BookingStatus::AwaitingPayment => match (s.payment_status, cancelled) {
            (PaymentStatus::Unpaid, Some(_)) => L::Cancelled,
            (PaymentStatus::AuthorisationPending | PaymentStatus::PaymentFailed, Some(_)) => {
                L::CancellationPending
            }
            _ if v2.is_some() && deadline_passed => L::PaymentReconciling,
            _ => L::AwaitingPayment,
        },
        BookingStatus::Expired => {
            if s.payment_status == PaymentStatus::Unpaid && cancelled.is_some() {
                L::Cancelled
            } else {
                L::Expired
            }
        }
        BookingStatus::Confirmed if cancelled.is_some() => L::CancellationPending,
        BookingStatus::CheckedIn if cancelled.is_some() => L::CancellationPending,
        BookingStatus::SettlementPending if cancelled.is_some() => L::CancellationPending,
        BookingStatus::Confirmed => L::Confirmed,
        BookingStatus::CheckedIn => L::CheckedIn,
        BookingStatus::CheckedOut => L::CheckedOut,
        BookingStatus::SettlementPending => {
            // A host checkout alone settles only after the grace period (the escrow's rule).
            if !s.guest_checked_out && now < t.host_settle_after {
                L::CheckedOut
            } else {
                L::SettlementPending
            }
        }
        BookingStatus::Completed => L::Completed,
        BookingStatus::Cancelled => L::Cancelled,
        BookingStatus::Disputed => L::Disputed,
        BookingStatus::Inspection => L::InspectionPending,
        BookingStatus::DepositClaimed => L::DepositClaimed,
        BookingStatus::DepositDisputed => L::DepositDisputed,
    };
    lc.status = status;
    if let (Some(v), Some(_)) = (v2, &s.deposit_claim) {
        lc.deadlines.claim_response_until = Some(v.claim_response_until);
    }

    // Dates: held from acceptance until the escrow path ends without a stay. A pending
    // financial step never releases them early.
    lc.holds_dates = !matches!(status, L::Cancelled | L::Expired);

    let checked_in_evidence = view.events.iter().any(|e| {
        matches!(
            e.event.kind,
            BookingEventKind::CheckedIn | BookingEventKind::CheckedOut
        )
    });
    let dispute_at = view
        .events
        .iter()
        .filter_map(|e| match &e.event.kind {
            BookingEventKind::DisputeOpened { .. } => Some(e.timestamp),
            BookingEventKind::EscrowExecuted { outcome, .. } if outcome == "disputed" => {
                Some(e.timestamp)
            }
            _ => None,
        })
        .min();

    lc.stay_confirmed = matches!(
        status,
        L::Confirmed
            | L::CheckedIn
            | L::CheckedOut
            | L::SettlementPending
            | L::Completed
            | L::Disputed
            | L::InspectionPending
            | L::DepositClaimed
            | L::DepositDisputed
    );
    lc.stay_completed = match status {
        // v2: the accommodation settled at checkout; only the deposit is still open.
        L::InspectionPending | L::DepositClaimed | L::DepositDisputed => true,
        L::Completed if s.last_outcome.as_deref() == Some("dispute_resolved") => {
            // An award does not say whether anyone stayed. The evidence does: a recorded
            // check-in/out, or a dispute that was only opened once the stay had begun.
            checked_in_evidence || dispute_at.is_some_and(|at| at >= request.check_in)
        }
        L::Completed => true,
        // A cancellation part-way through a stay that was checked into still had a stay.
        L::Cancelled => is_cancellation_outcome(s.last_outcome.as_deref()) && checked_in_evidence,
        _ => false,
    };
    lc.payment_required = status == L::AwaitingPayment
        && matches!(
            s.payment_status,
            PaymentStatus::Unpaid | PaymentStatus::PaymentFailed
        )
        && payable;
    if lc.stay_confirmed || lc.stay_completed {
        lc.deadlines.review_opens_at = Some(request.check_out);
    }

    // The executor's turn, and since when.
    let (awaiting, since) = match status {
        L::AwaitingPayment => match s.payment_status {
            PaymentStatus::AuthorisationPending => (
                true,
                latest(&|k| matches!(k, BookingEventKind::PaymentAuthorised { .. })),
            ),
            // After the deadline the executor returns what was parked.
            PaymentStatus::PaymentFailed if deadline_passed => (true, Some(t.payment_deadline)),
            _ => (false, None),
        },
        L::SettlementPending => {
            let checkout = latest(&|k| matches!(k, BookingEventKind::CheckedOut));
            let since = if s.guest_checked_out {
                checkout
            } else {
                checkout.map(|c| {
                    if c > t.host_settle_after {
                        c
                    } else {
                        t.host_settle_after
                    }
                })
            };
            (true, since)
        }
        L::CancellationPending => (true, cancelled.map(|(_, at)| at)),
        L::Disputed => (true, dispute_at),
        // v2: a payment parked before the window closed is locked by the executor.
        L::PaymentReconciling => (
            s.payment_status != PaymentStatus::Unpaid,
            Some(t.payment_deadline),
        ),
        L::InspectionPending => match v2 {
            Some(v) if now > v.inspection_ends || s.deposit_release_requested => {
                (true, Some(v.inspection_ends.min(now)))
            }
            Some(_) if s.deposit_claim.is_some() => (true, s.deposit_claim.as_ref().map(|c| c.2)),
            _ => (false, None),
        },
        L::DepositClaimed => match v2 {
            Some(v) if now > v.claim_response_until || s.claim_accepted => {
                (true, Some(v.claim_response_until.min(now)))
            }
            _ => (false, None),
        },
        L::DepositDisputed => (true, dispute_at),
        _ => (false, None),
    };
    lc.awaiting_executor = awaiting;
    lc.awaiting_executor_since = since;

    // Actions, for the guest and the host only.
    let Some(me) = party else { return };
    let my_checked_in = if me == Party::Guest {
        s.guest_checked_in
    } else {
        s.host_checked_in
    };
    let my_checked_out = if me == Party::Guest {
        s.guest_checked_out
    } else {
        s.host_checked_out
    };
    let has_agreement = s.unyt_agreement.is_some();
    let a = &mut lc.actions;
    // Pay only against terms whose pricing rules are known and consistent: itemised terms that
    // agree with their quote, or legacy terms. Unknown waits for the quote to synchronise;
    // inconsistent terms are never paid.
    a.can_pay = me == Party::Guest
        && lc.payment_required
        && matches!(view.pricing, PricingTerms::Itemised | PricingTerms::Legacy);
    a.can_cancel = status == L::AwaitingPayment
        && s.payment_status == PaymentStatus::Unpaid
        && !deadline_passed
        && before_check_out;
    let any_checked_in = s.guest_checked_in || s.host_checked_in;
    a.can_escrow_cancel = has_agreement
        && match status {
            // v2: no cancellation once the stay has started (arrival time or a check-in).
            L::CheckedIn if v2.is_some() => false,
            L::Confirmed if v2.is_some() && any_checked_in => false,
            L::Confirmed | L::CheckedIn => {
                s.payment_status == PaymentStatus::FundsLocked && before_check_out
            }
            L::AwaitingPayment => {
                matches!(
                    s.payment_status,
                    PaymentStatus::AuthorisationPending | PaymentStatus::PaymentFailed
                ) && !deadline_passed
                    && before_check_out
            }
            // Re-send the escrow signal, e.g. after an interrupted cancellation. Only the party
            // who cancelled re-sends, so the policy that applies does not change.
            L::CancellationPending => lc.cancelled_by == Some(me),
            _ => false,
        };
    let open = matches!(
        s.payment_status,
        PaymentStatus::FundsLocked | PaymentStatus::SettlementPending
    );
    let stay_window_open = v2.is_none_or(|v| {
        now.as_micros() >= v.check_in_at.as_micros() - EARLY_CHECK_IN_MICROS
            && now <= v.check_out_at
    });
    a.can_check_in = s.payment_status == PaymentStatus::FundsLocked
        && matches!(status, L::Confirmed | L::CheckedIn)
        && !my_checked_in
        && stay_window_open;
    a.can_check_out = open && matches!(
            status,
            L::Confirmed | L::CheckedIn | L::CheckedOut | L::SettlementPending
        ) && !my_checked_out
            // v2: check in first (either party's check-in counts).
            && (v2.is_none() || any_checked_in);
    a.can_dispute = open && !matches!(status, L::CancellationPending | L::Disputed);
    if let Some(v) = v2 {
        let in_inspection = status == L::InspectionPending && now <= v.inspection_ends;
        let no_claim = s.deposit_claim.is_none() && !s.deposit_release_requested;
        a.can_release_deposit = me == Party::Host && in_inspection && no_claim;
        a.can_claim_deposit = me == Party::Host && in_inspection && no_claim;
        let answering =
            status == L::DepositClaimed && now <= v.claim_response_until && !s.claim_accepted;
        a.can_accept_claim = me == Party::Guest && answering;
        a.can_dispute_claim = me == Party::Guest && answering;
    }

    if a.can_cancel {
        lc.cancellation = Some(CancellationEstimate {
            route: CancellationRoute::Ordinary,
            cancelled_by: me,
            currency: Some(t.currency.clone()),
            held: Some("0".into()),
            guest_refund: Some("0".into()),
            host_amount: Some("0".into()),
            fee_amount: Some("0".into()),
            late: false,
            requires_executor: false,
            money_moves: false,
            expected_outcome: None,
        });
    } else if a.can_escrow_cancel {
        lc.cancellation = Some(escrow_cancellation_estimate(view, me, lc.cancelled_by, now));
    }
}

/// The policy outcome of a cancellation by `me` at `now`, following the escrow script.
fn escrow_cancellation_estimate(
    view: &BookingPaymentView,
    me: Party,
    already_cancelled_by: Option<Party>,
    now: Timestamp,
) -> CancellationEstimate {
    let t = &view.terms;
    let by = already_cancelled_by.unwrap_or(me);
    let locked = matches!(
        view.state.payment_status,
        PaymentStatus::FundsLocked | PaymentStatus::SettlementPending
    );
    if !locked {
        // Parked but never locked: the escrow returns everything parked, whatever the amount.
        return CancellationEstimate {
            route: CancellationRoute::Escrow,
            cancelled_by: by,
            currency: Some(t.currency.clone()),
            held: None,
            guest_refund: None,
            host_amount: Some("0".into()),
            fee_amount: Some("0".into()),
            late: false,
            requires_executor: true,
            money_moves: true,
            expected_outcome: Some("cancelled_before_confirmation".into()),
        };
    }
    let amount = |s: &str| parse_amount(s).unwrap_or(0);
    if t.v2.is_some() {
        // v2: the fee comes out of what the host earns, never from a refund.
        let total = amount(&t.total);
        let late = by == Party::Guest && now > t.cancel_deadline;
        let gross = if late {
            amount(
                view.late_cancel_host_payout
                    .as_deref()
                    .unwrap_or(&t.late_cancel_host_amount),
            )
        } else {
            0
        };
        let fee = gross.min(amount(&t.service_fee));
        return CancellationEstimate {
            route: CancellationRoute::Escrow,
            cancelled_by: by,
            currency: Some(t.currency.clone()),
            held: Some(t.total.clone()),
            guest_refund: Some(format_amount(total - gross)),
            host_amount: Some(format_amount(gross - fee)),
            fee_amount: Some(format_amount(fee)),
            late,
            requires_executor: true,
            money_moves: true,
            expected_outcome: Some(
                match (by, late) {
                    (Party::Host, _) => "host_cancelled_full_refund",
                    (Party::Guest, false) => "guest_cancelled_full_refund",
                    (Party::Guest, true) => "guest_cancelled_late",
                }
                .into(),
            ),
        };
    }
    let total = amount(&t.total);
    let late = by == Party::Guest && now > t.cancel_deadline;
    // The escrow pays the host the agreed late-cancellation payout (never the cleaning fee);
    // the signed amount is its upper bound when the payout is not known.
    let late_host = view
        .late_cancel_host_payout
        .as_deref()
        .unwrap_or(&t.late_cancel_host_amount);
    let (host, fee) = if late {
        (amount(late_host), amount(&t.service_fee))
    } else {
        (0, 0)
    };
    CancellationEstimate {
        route: CancellationRoute::Escrow,
        cancelled_by: by,
        currency: Some(t.currency.clone()),
        held: Some(t.total.clone()),
        guest_refund: Some(format_amount(total - host - fee)),
        host_amount: Some(format_amount(host)),
        fee_amount: Some(format_amount(fee)),
        late,
        requires_executor: true,
        money_moves: true,
        expected_outcome: Some(
            match (by, late) {
                (Party::Host, _) => "host_cancelled_full_refund",
                (Party::Guest, false) => "guest_cancelled_full_refund",
                (Party::Guest, true) => "guest_cancelled_late",
            }
            .into(),
        ),
    }
}

fn review_eligibility(
    lc: &BookingLifecycle,
    input: &LifecycleInput,
    now: Timestamp,
) -> ReviewEligibility {
    let no = |reason: &str| ReviewEligibility {
        eligible: false,
        reason: Some(reason.to_string()),
        already_reviewed: input.reviewed,
    };
    if lc.viewer != ViewerRole::Guest {
        return no("You can only review your own bookings");
    }
    use LifecycleStatus as L;
    match lc.status {
        L::Requested => return no("The host has not responded to this booking yet"),
        L::Withdrawn | L::Declined => return no("Only accepted bookings can be reviewed"),
        _ => {}
    }
    if input.reviewed {
        return no("You have already reviewed this booking");
    }
    match lc.status {
        L::Synchronising => {
            no("This booking's payment details are still synchronising; try again shortly")
        }
        L::Expired => {
            no("This reservation expired before it was confirmed, so there is no stay to review")
        }
        L::AwaitingPayment => {
            if now < input.request.check_out {
                no("You can only leave a review after your stay has checked out.")
            } else {
                no("This booking was never confirmed, so there is no stay to review")
            }
        }
        L::Cancelled if !lc.stay_completed => {
            no("This booking was cancelled before a stay took place")
        }
        L::CancellationPending => no("This booking is being cancelled"),
        L::Disputed => no("Reviews open once the dispute on this booking is resolved"),
        L::PaymentReconciling => {
            no("This booking was never confirmed, so there is no stay to review")
        }
        _ if now < input.request.check_out => {
            no("You can only leave a review after your stay has checked out.")
        }
        L::Confirmed | L::CheckedIn => {
            no("Check out first: reviews open once the stay is completed")
        }
        L::CheckedOut | L::SettlementPending => {
            no("Reviews open once the escrow settles this stay")
        }
        L::Completed if !lc.stay_completed => {
            // A resolved dispute with no evidence the stay began.
            no("This booking's dispute was resolved without a stay taking place")
        }
        // v2: the stay settled at checkout; the deposit inspection does not hold reviews back.
        L::Completed
        | L::Cancelled
        | L::AcceptedNoEscrow
        | L::InspectionPending
        | L::DepositClaimed
        | L::DepositDisputed => ReviewEligibility {
            eligible: true,
            reason: None,
            already_reviewed: false,
        },
        L::Requested | L::Withdrawn | L::Declined => unreachable!("handled above"),
    }
}

#[cfg(test)]
mod applicability_tests {
    use super::*;
    use EscrowApplicability::*;

    const MIN: i64 = 60 * 1_000_000;

    fn facts(mode: AcceptMode, age_min: i64) -> ApplicabilityFacts {
        ApplicabilityFacts {
            terms_visible: false,
            viewer_is_host: false,
            viewer_recorded_events: false,
            mode,
            decided_age_micros: Some(age_min * MIN),
            may_look_up: true,
        }
    }
    fn never() -> CommitLookup {
        panic!("the host's chain must not be consulted here")
    }

    #[test]
    fn a_no_escrow_tag_is_read_at_once_without_a_lookup() {
        assert_eq!(
            escrow_applicability(&facts(AcceptMode::NoEscrow, 0), never),
            NotApplicable
        );
    }

    #[test]
    fn an_escrow_tag_without_visible_terms_stays_unknown_forever() {
        for age in [0, 9, 10, 11, 60 * 24 * 30] {
            for found in [CommitLookup::NoTerms, CommitLookup::Unknown] {
                assert_eq!(
                    escrow_applicability(&facts(AcceptMode::Escrow, age), || found),
                    Unknown,
                    "age {age} min, lookup {found:?}"
                );
            }
        }
        let no_lookup = ApplicabilityFacts {
            may_look_up: false,
            ..facts(AcceptMode::Escrow, 30)
        };
        assert_eq!(escrow_applicability(&no_lookup, never), Unknown);
    }

    #[test]
    fn an_escrow_tag_resolves_when_its_terms_are_found_on_the_hosts_chain() {
        assert_eq!(
            escrow_applicability(&facts(AcceptMode::Escrow, 0), || CommitLookup::Terms),
            Escrow
        );
    }

    #[test]
    fn visible_terms_win_over_any_tag() {
        for mode in [
            AcceptMode::NoEscrow,
            AcceptMode::Escrow,
            AcceptMode::Unstated,
        ] {
            let f = ApplicabilityFacts {
                terms_visible: true,
                ..facts(mode, 0)
            };
            assert_eq!(escrow_applicability(&f, never), Escrow);
        }
    }

    #[test]
    fn the_host_and_a_guest_who_paid_are_never_asked_to_wait_or_guess() {
        let host = ApplicabilityFacts {
            viewer_is_host: true,
            ..facts(AcceptMode::Unstated, 0)
        };
        assert_eq!(escrow_applicability(&host, never), NotApplicable);
        let paid = ApplicabilityFacts {
            viewer_recorded_events: true,
            ..facts(AcceptMode::NoEscrow, 0)
        };
        assert_eq!(escrow_applicability(&paid, never), Unknown);
    }

    #[test]
    fn legacy_untagged_acceptances_keep_the_old_rules() {
        let f = facts(AcceptMode::Unstated, 1);
        assert_eq!(escrow_applicability(&f, || CommitLookup::Terms), Escrow);
        assert_eq!(
            escrow_applicability(&f, || CommitLookup::NoTerms),
            NotApplicable
        );
        assert_eq!(escrow_applicability(&f, || CommitLookup::Unknown), Unknown);
        assert_eq!(
            escrow_applicability(&facts(AcceptMode::Unstated, 10), never),
            NotApplicable
        );
        let calendar = ApplicabilityFacts {
            may_look_up: false,
            ..f
        };
        assert_eq!(escrow_applicability(&calendar, never), Unknown);
        let unseen = ApplicabilityFacts {
            decided_age_micros: None,
            ..f
        };
        assert_eq!(escrow_applicability(&unseen, never), Unknown);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::payment::{derive_state_from, BookingEventView, EventFact};

    const DAY: i64 = MICROS_PER_DAY;
    const T0: i64 = 1_900_000_000_000_000; // a fixed "now" for every test

    fn agent(n: u8) -> AgentPubKey {
        AgentPubKey::from_raw_36(vec![n; 36])
    }
    fn hash(n: u8) -> ActionHash {
        ActionHash::from_raw_36(vec![n; 36])
    }
    fn at(offset_days: f64) -> Timestamp {
        Timestamp::from_micros(T0 + (offset_days * DAY as f64) as i64)
    }

    fn guest() -> AgentPubKey {
        agent(1)
    }
    fn host() -> AgentPubKey {
        agent(2)
    }
    fn executor() -> AgentPubKey {
        agent(3)
    }
    fn stranger() -> AgentPubKey {
        agent(4)
    }

    /// A 3-night stay starting `check_in_days` from T0.
    fn request(check_in_days: f64) -> BookingRequest {
        BookingRequest {
            listing_hash: hash(10),
            check_in: at(check_in_days),
            check_out: at(check_in_days + 3.0),
            guests: 2,
            message: String::new(),
            v2: None,
        }
    }

    /// flexible_v1 terms for `req`, accepted at `accepted_days`: 150 + 50 deposit + 5 fee.
    fn terms(req: &BookingRequest, accepted_days: f64, currency: &str, unit: u8) -> PaymentTerms {
        let accommodation = parse_amount("150").unwrap();
        let d = derive_terms(
            ESCROW_POLICIES[0],
            req.check_in,
            req.check_out,
            at(accepted_days),
            accommodation,
        );
        PaymentTerms {
            request_hash: hash(11),
            accepted_response_hash: hash(12),
            escrow_service_hash: hash(13),
            executor: executor(),
            fee_receiver: executor(),
            currency: currency.into(),
            unit_index: unit,
            accommodation: "150".into(),
            deposit: "50".into(),
            service_fee: "5".into(),
            total: "205".into(),
            policy: "flexible_v1".into(),
            late_cancel_host_amount: format_amount(d.late_cancel_host_amount),
            payment_deadline: d.payment_deadline,
            cancel_deadline: d.cancel_deadline,
            host_settle_after: d.host_settle_after,
            price_reference: None,
            v2: None,
        }
    }

    struct Ev(AgentPubKey, f64, BookingEventKind);

    fn executed(outcome: &str) -> BookingEventKind {
        BookingEventKind::EscrowExecuted {
            unyt_rave: "r".into(),
            outcome: outcome.into(),
            paid_host: "0".into(),
            paid_guest: "0".into(),
            paid_fee: "0".into(),
            locked: "0".into(),
        }
    }
    fn authorised() -> BookingEventKind {
        BookingEventKind::PaymentAuthorised {
            unyt_agreement: "a".into(),
            unyt_spend: "s".into(),
        }
    }

    fn payment_view(
        req: &BookingRequest,
        terms: PaymentTerms,
        events: &[Ev],
        now: Timestamp,
        cancelled: bool,
    ) -> BookingPaymentView {
        let events: Vec<BookingEventView> = events
            .iter()
            .enumerate()
            .map(|(i, Ev(author, day, kind))| BookingEventView {
                event_hash: hash(100 + i as u8),
                author: author.clone(),
                timestamp: at(*day),
                event: BookingEvent {
                    request_hash: hash(11),
                    terms_hash: hash(14),
                    kind: kind.clone(),
                    note: String::new(),
                },
            })
            .collect();
        let mut state = derive_state_from(
            &terms,
            &host(),
            events.iter().map(|e| EventFact {
                author: &e.author,
                kind: &e.event.kind,
                at: e.timestamp,
            }),
            now,
        );
        if state.payment_status == PaymentStatus::Unpaid && cancelled {
            state.booking_status = BookingStatus::Cancelled;
            state.releases_dates = true;
        }
        BookingPaymentView {
            request_hash: hash(11),
            guest: guest(),
            host: host(),
            check_in: req.check_in,
            check_out: req.check_out,
            terms_hash: hash(14),
            late_cancel_host_payout: Some(terms.late_cancel_host_amount.clone()),
            terms,
            events,
            state,
            pricing: PricingTerms::Legacy,
            agreed_quote: None,
            quote_problems: Vec::new(),
        }
    }

    struct Case {
        req: BookingRequest,
        decision: DecisionInput,
        escrow: EscrowApplicability,
        payment: Option<BookingPaymentView>,
        reviewed: bool,
    }

    fn accepted() -> DecisionInput {
        DecisionInput::Accepted {
            response_hash: hash(12),
            at: at(-30.0),
        }
    }
    fn cancelled_by(who: AgentPubKey, day: f64) -> DecisionInput {
        DecisionInput::Cancelled {
            accepted_response_hash: Some(hash(12)),
            by: who,
            at: at(day),
        }
    }

    impl Case {
        fn non_escrow(req: BookingRequest, decision: DecisionInput) -> Self {
            Case {
                req,
                decision,
                escrow: EscrowApplicability::NotApplicable,
                payment: None,
                reviewed: false,
            }
        }
        fn escrow(
            req: BookingRequest,
            accepted_days: f64,
            events: &[Ev],
            decision: DecisionInput,
        ) -> Self {
            let t = terms(&req, accepted_days, "HHT-GBP", 0);
            let cancelled = matches!(decision, DecisionInput::Cancelled { .. });
            let payment = payment_view(&req, t, events, at(0.0), cancelled);
            Case {
                req,
                decision,
                escrow: EscrowApplicability::Escrow,
                payment: Some(payment),
                reviewed: false,
            }
        }
        fn as_(&self, viewer: &AgentPubKey) -> BookingLifecycle {
            let (g, h) = (guest(), host());
            derive_lifecycle(
                &LifecycleInput {
                    request: &self.req,
                    guest: &g,
                    host: Some(&h),
                    viewer,
                    decision: self.decision.clone(),
                    escrow: self.escrow,
                    payment: self.payment.as_ref(),
                    reviewed: self.reviewed,
                },
                at(0.0),
            )
        }
    }

    /// The number of offered cancellation routes is never more than one.
    fn one_route(lc: &BookingLifecycle) {
        assert!(
            !(lc.actions.can_cancel && lc.actions.can_escrow_cancel),
            "two cancel routes offered: {lc:?}"
        );
    }

    #[test]
    fn requested_withdrawn_declined() {
        let c = Case::non_escrow(request(10.0), DecisionInput::None);
        let g = c.as_(&guest());
        assert_eq!(g.status, LifecycleStatus::Requested);
        assert!(g.actions.can_withdraw && !g.actions.can_respond && !g.holds_dates);
        let h = c.as_(&host());
        assert!(h.actions.can_respond && !h.actions.can_withdraw);
        assert_eq!(
            Case::non_escrow(request(10.0), DecisionInput::Declined)
                .as_(&guest())
                .status,
            LifecycleStatus::Declined
        );
        let w = Case::non_escrow(request(10.0), DecisionInput::Withdrawn).as_(&guest());
        assert_eq!(w.status, LifecycleStatus::Withdrawn);
        assert!(!w.review.eligible);
    }

    #[test]
    fn non_escrow_accept_cancel_and_review() {
        let upcoming = Case::non_escrow(request(10.0), accepted()).as_(&guest());
        assert_eq!(upcoming.status, LifecycleStatus::AcceptedNoEscrow);
        assert!(upcoming.holds_dates && upcoming.stay_confirmed && upcoming.actions.can_cancel);
        assert!(!upcoming.actions.can_escrow_cancel && !upcoming.review.eligible);
        assert!(upcoming
            .review
            .reason
            .as_deref()
            .unwrap()
            .contains("checked out"));
        assert_eq!(upcoming.payment_status, None);
        one_route(&upcoming);

        let past = Case::non_escrow(request(-5.0), accepted()).as_(&guest());
        assert_eq!(past.status, LifecycleStatus::Completed);
        assert!(past.review.eligible && past.actions.can_review && past.stay_completed);
        assert!(!past.actions.can_cancel, "no cancelling after check-out");

        let cancelled = Case::non_escrow(request(10.0), cancelled_by(guest(), -1.0)).as_(&host());
        assert_eq!(cancelled.status, LifecycleStatus::Cancelled);
        assert_eq!(cancelled.cancelled_by, Some(Party::Guest));
        assert!(!cancelled.holds_dates);
        let cancelled_past =
            Case::non_escrow(request(-5.0), cancelled_by(host(), -6.0)).as_(&guest());
        assert!(
            !cancelled_past.review.eligible,
            "a cancelled stay cannot be reviewed"
        );

        let mut reviewed = Case::non_escrow(request(-5.0), accepted());
        reviewed.reviewed = true;
        let r = reviewed.as_(&guest());
        assert!(!r.review.eligible && r.review.already_reviewed);
        assert!(r.review.reason.unwrap().contains("already reviewed"));
        assert!(
            !Case::non_escrow(request(-5.0), accepted())
                .as_(&stranger())
                .review
                .eligible
        );
    }

    #[test]
    fn escrow_awaiting_payment_is_not_confirmed() {
        let c = Case::escrow(request(10.0), -0.5, &[], accepted());
        let g = c.as_(&guest());
        assert_eq!(g.status, LifecycleStatus::AwaitingPayment);
        assert_eq!(g.payment_status, Some(PaymentStatus::Unpaid));
        assert!(g.payment_required && g.actions.can_pay && g.holds_dates);
        assert!(
            !g.stay_confirmed,
            "an unpaid escrow booking is not a confirmed stay"
        );
        assert!(
            g.actions.can_cancel && !g.actions.can_escrow_cancel,
            "unpaid: ordinary cancellation"
        );
        let est = g.cancellation.clone().unwrap();
        assert!(!est.money_moves && est.route == CancellationRoute::Ordinary);
        one_route(&g);
        let h = c.as_(&host());
        assert!(!h.actions.can_pay && h.payment_required);
    }

    #[test]
    fn unpaid_reservation_expires_and_releases_dates() {
        // Accepted 3 days ago, so the 48 h payment window has closed.
        let c = Case::escrow(request(10.0), -3.0, &[], accepted());
        let g = c.as_(&guest());
        assert_eq!(g.status, LifecycleStatus::Expired);
        assert!(!g.holds_dates && !g.stay_confirmed && !g.payment_required);
        assert!(!g.actions.can_pay && !g.actions.can_cancel && !g.actions.can_escrow_cancel);
        // Even once the dates have passed, it cannot be reviewed.
        let past = Case::escrow(request(-5.0), -9.0, &[], accepted()).as_(&guest());
        assert_eq!(past.status, LifecycleStatus::Expired);
        assert!(!past.review.eligible);
        assert!(past.review.reason.unwrap().contains("expired"));
    }

    /// v2 terms for `req`, payment deadline and lock deadline `minutes` from T0.
    fn terms_v2(req: &BookingRequest, payment_min: f64, lock_min: f64) -> PaymentTerms {
        let mut t = terms(req, -1.0, "HHT-EUR", 1);
        let m = |x: f64| Timestamp::from_micros(T0 + (x * 60_000_000.0) as i64);
        t.total = "200".into();
        t.payment_deadline = m(payment_min);
        t.v2 = Some(rentals_integrity::TermsV2 {
            policy_revision: hash(15),
            reconfirmation: None,
            check_in_at: req.check_in,
            check_out_at: req.check_out,
            lock_deadline: m(lock_min),
            inspection_ends: Timestamp::from_micros(req.check_out.as_micros() + 24 * 3_600_000_000),
            claim_response_until: Timestamp::from_micros(
                req.check_out.as_micros() + 96 * 3_600_000_000,
            ),
            host_payout: "145".into(),
        });
        t
    }
    fn case_with(req: BookingRequest, terms: PaymentTerms, events: &[Ev]) -> Case {
        let payment = payment_view(&req, terms, events, at(0.0), false);
        Case {
            req,
            decision: accepted(),
            escrow: EscrowApplicability::Escrow,
            payment: Some(payment),
            reviewed: false,
        }
    }

    #[test]
    fn v2_payment_reconciles_until_the_lock_deadline() {
        // Payment window closed 5 minutes ago, lock grace runs 5 more: a payment may be in
        // flight, so the dates stay held and nothing is offered that could race it.
        let c = case_with(request(2.0), terms_v2(&request(2.0), -5.0, 5.0), &[]);
        for who in [guest(), host()] {
            let lc = c.as_(&who);
            assert_eq!(lc.status, LifecycleStatus::PaymentReconciling, "{lc:?}");
            assert!(
                lc.holds_dates && !lc.stay_confirmed && !lc.actions.can_pay,
                "{lc:?}"
            );
        }
        // Too little time left to start a payment (under the 2 minute margin): not payable,
        // but not reconciling either until the deadline itself passes.
        let tight = case_with(request(2.0), terms_v2(&request(2.0), 1.0, 11.0), &[]).as_(&guest());
        assert_eq!(tight.status, LifecycleStatus::AwaitingPayment);
        assert!(
            !tight.actions.can_pay,
            "a payment is never started that cannot lock in time"
        );
        let open = case_with(request(2.0), terms_v2(&request(2.0), 30.0, 40.0), &[]).as_(&guest());
        assert!(open.actions.can_pay);
        // The lock lands in the grace: confirmed.
        let locked = BookingEventKind::EscrowExecuted {
            unyt_rave: "r".into(),
            outcome: "locked".into(),
            paid_host: "0".into(),
            paid_guest: "0".into(),
            paid_fee: "0".into(),
            locked: "200".into(),
        };
        let c = case_with(
            request(2.0),
            terms_v2(&request(2.0), -5.0, 5.0),
            &[
                Ev(guest(), -0.004, authorised()),
                Ev(executor(), -0.001, locked),
            ],
        );
        let g = c.as_(&guest());
        assert_eq!(g.status, LifecycleStatus::Confirmed, "{g:?}");
        assert!(g.stay_confirmed && g.holds_dates);
        // Nothing locked by the lock deadline: expired, dates released.
        let gone = case_with(request(2.0), terms_v2(&request(2.0), -15.0, -5.0), &[]).as_(&host());
        assert_eq!(gone.status, LifecycleStatus::Expired);
        assert!(!gone.holds_dates && !gone.actions.can_pay);
    }

    #[test]
    fn payment_sent_but_not_locked_is_never_confirmed() {
        let c = Case::escrow(
            request(10.0),
            -0.5,
            &[Ev(guest(), -0.2, authorised())],
            accepted(),
        );
        let g = c.as_(&guest());
        assert_eq!(g.status, LifecycleStatus::AwaitingPayment);
        assert_eq!(g.payment_status, Some(PaymentStatus::AuthorisationPending));
        assert!(g.awaiting_executor && !g.stay_confirmed && !g.actions.can_pay);
        assert!(g.executor_delayed, "awaited for ~5 h");
        assert!(
            g.actions.can_escrow_cancel && !g.actions.can_cancel,
            "parked money: escrow route only"
        );
        let est = g.cancellation.unwrap();
        assert!(est.requires_executor && est.money_moves && est.guest_refund.is_none());

        // Parked, deadline passed, executor offline: still held, never "expired" or "refunded".
        let late = Case::escrow(
            request(10.0),
            -3.0,
            &[Ev(guest(), -2.5, authorised())],
            accepted(),
        )
        .as_(&host());
        assert_eq!(late.status, LifecycleStatus::AwaitingPayment);
        assert!(late.holds_dates && late.awaiting_executor);
        assert!(!late.actions.can_escrow_cancel && !late.actions.can_cancel);
    }

    #[test]
    fn locked_settled_completed_and_reviewable() {
        let ev = |extra: &[Ev]| {
            let mut v = vec![
                Ev(guest(), -20.0, authorised()),
                Ev(executor(), -19.9, executed("locked")),
            ];
            v.extend(extra.iter().map(|Ev(a, d, k)| Ev(a.clone(), *d, k.clone())));
            v
        };
        let confirmed = Case::escrow(request(10.0), -20.5, &ev(&[]), accepted()).as_(&guest());
        assert_eq!(confirmed.status, LifecycleStatus::Confirmed);
        assert!(confirmed.stay_confirmed && confirmed.holds_dates && !confirmed.awaiting_executor);
        assert!(
            confirmed.actions.can_check_in
                && confirmed.actions.can_check_out
                && confirmed.actions.can_dispute
        );
        assert!(
            confirmed.actions.can_escrow_cancel && !confirmed.actions.can_cancel,
            "locked: escrow route only"
        );
        one_route(&confirmed);

        let checked_in = Case::escrow(
            request(-1.0),
            -20.5,
            &ev(&[Ev(guest(), -1.0, BookingEventKind::CheckedIn)]),
            accepted(),
        );
        let g = checked_in.as_(&guest());
        assert_eq!(g.status, LifecycleStatus::CheckedIn);
        assert!(!g.actions.can_check_in && g.actions.can_check_out);
        assert!(
            checked_in.as_(&host()).actions.can_check_in,
            "the host has not checked in yet"
        );

        // Guest checked out; the executor has not settled: settlement pending, not settled.
        let pending = Case::escrow(
            request(-4.0),
            -20.5,
            &ev(&[Ev(guest(), -0.5, BookingEventKind::CheckedOut)]),
            accepted(),
        )
        .as_(&guest());
        assert_eq!(pending.status, LifecycleStatus::SettlementPending);
        assert_eq!(
            pending.payment_status,
            Some(PaymentStatus::SettlementPending)
        );
        assert!(pending.awaiting_executor && !pending.stay_completed);
        assert!(
            !pending.review.eligible,
            "settlement pending is not a completed stay"
        );

        let settled = Case::escrow(
            request(-4.0),
            -20.5,
            &ev(&[
                Ev(guest(), -0.5, BookingEventKind::CheckedOut),
                Ev(executor(), -0.4, executed("settled")),
            ]),
            accepted(),
        );
        let g = settled.as_(&guest());
        assert_eq!(g.status, LifecycleStatus::Completed);
        assert_eq!(g.payment_status, Some(PaymentStatus::Settled));
        assert!(g.stay_completed && g.review.eligible && g.holds_dates);
        assert!(!g.actions.can_check_out && !g.actions.can_dispute && !g.actions.can_escrow_cancel);
        assert!(
            !settled.as_(&host()).review.eligible,
            "hosts do not review their own listing"
        );
        assert_eq!(settled.as_(&executor()).viewer, ViewerRole::Executor);
    }

    #[test]
    fn host_checkout_waits_for_the_grace_period() {
        let events = [
            Ev(guest(), -20.0, authorised()),
            Ev(executor(), -19.9, executed("locked")),
            Ev(host(), -0.1, BookingEventKind::CheckedOut),
        ];
        // Check-out was 0.5 days ago: the 24 h grace has not passed.
        let c = Case::escrow(request(-3.5), -20.5, &events, accepted()).as_(&guest());
        assert_eq!(c.status, LifecycleStatus::CheckedOut);
        assert!(
            !c.awaiting_executor && c.actions.can_check_out,
            "the guest can still check out"
        );
        // Two days after check-out the host checkout alone settles.
        let c = Case::escrow(request(-5.0), -20.5, &events, accepted()).as_(&guest());
        assert_eq!(c.status, LifecycleStatus::SettlementPending);
        assert!(c.awaiting_executor);
    }

    #[test]
    fn escrow_cancellation_pending_then_refunded() {
        let locked = [
            Ev(guest(), -20.0, authorised()),
            Ev(executor(), -19.9, executed("locked")),
        ];
        // The guest cancelled early (check-in in 10 days, flexible deadline 9 days away).
        let pending = Case::escrow(request(10.0), -20.5, &locked, cancelled_by(guest(), -0.01));
        let g = pending.as_(&guest());
        assert_eq!(g.status, LifecycleStatus::CancellationPending);
        assert_eq!(
            g.payment_status,
            Some(PaymentStatus::FundsLocked),
            "no refund claimed before the executor runs"
        );
        assert!(
            g.holds_dates,
            "a pending refund does not release the dates early"
        );
        assert!(g.awaiting_executor && !g.stay_confirmed && !g.review.eligible);
        assert!(
            g.actions.can_escrow_cancel && !g.actions.can_cancel,
            "the canceller may re-send the signal"
        );
        assert!(!g.actions.can_check_out && !g.actions.can_dispute);
        assert!(
            !pending.as_(&host()).actions.can_escrow_cancel,
            "the other party does not re-send"
        );

        let mut events = locked
            .iter()
            .map(|Ev(a, d, k)| Ev(a.clone(), *d, k.clone()))
            .collect::<Vec<_>>();
        events.push(Ev(executor(), 0.0, executed("guest_cancelled_full_refund")));
        let done =
            Case::escrow(request(10.0), -20.5, &events, cancelled_by(guest(), -0.01)).as_(&host());
        assert_eq!(done.status, LifecycleStatus::Cancelled);
        assert_eq!(done.payment_status, Some(PaymentStatus::Refunded));
        assert!(!done.holds_dates && !done.awaiting_executor);
    }

    #[test]
    fn cancellation_estimates_follow_the_policy() {
        let locked = [
            Ev(guest(), -20.0, authorised()),
            Ev(executor(), -19.9, executed("locked")),
        ];
        // Early guest cancellation: full refund.
        let early = Case::escrow(request(10.0), -20.5, &locked, accepted())
            .as_(&guest())
            .cancellation
            .unwrap();
        assert_eq!(
            (
                early.guest_refund.as_deref(),
                early.host_amount.as_deref(),
                early.late
            ),
            (Some("205"), Some("0"), false)
        );
        // Late guest cancellation (check-in in 12 h, flexible deadline passed): 75 host, 5 fee, 125 back.
        let late = Case::escrow(request(0.5), -20.5, &locked, accepted())
            .as_(&guest())
            .cancellation
            .unwrap();
        assert_eq!(late.guest_refund.as_deref(), Some("125"));
        assert_eq!(late.host_amount.as_deref(), Some("75"));
        assert_eq!(late.fee_amount.as_deref(), Some("5"));
        assert!(late.late && late.requires_executor && late.route == CancellationRoute::Escrow);
        assert_eq!(late.currency.as_deref(), Some("HHT-GBP"));
        // The host cancelling refunds the guest in full, whenever it happens.
        let host_cancel = Case::escrow(request(0.5), -20.5, &locked, accepted())
            .as_(&host())
            .cancellation
            .unwrap();
        assert_eq!(host_cancel.guest_refund.as_deref(), Some("205"));
        assert!(!host_cancel.late);
    }

    #[test]
    fn disputes_stay_visible_and_resolved_disputes_review_by_evidence() {
        let base = || {
            vec![
                Ev(guest(), -20.0, authorised()),
                Ev(executor(), -19.9, executed("locked")),
            ]
        };
        let mut open = base();
        open.push(Ev(
            host(),
            -1.0,
            BookingEventKind::DisputeOpened {
                reason: "damage".into(),
            },
        ));
        let d = Case::escrow(request(-4.0), -20.5, &open, accepted()).as_(&guest());
        assert_eq!(d.status, LifecycleStatus::Disputed);
        assert_eq!(d.payment_status, Some(PaymentStatus::Disputed));
        assert!(d.holds_dates && d.awaiting_executor && !d.review.eligible);
        assert!(!d.actions.can_check_out && !d.actions.can_dispute && !d.actions.can_escrow_cancel);
        assert!(d.review.reason.unwrap().contains("dispute"));

        // Opened during the stay, then resolved: the stay happened.
        let mut resolved = open;
        resolved.push(Ev(executor(), -0.5, executed("dispute_resolved")));
        let r = Case::escrow(request(-4.0), -20.5, &resolved, accepted()).as_(&guest());
        assert_eq!(r.status, LifecycleStatus::Completed);
        assert!(r.stay_completed && r.review.eligible);

        // Opened before check-in, resolved, no check-in recorded: no stay to review.
        let mut before = base();
        before.push(Ev(
            guest(),
            -6.0,
            BookingEventKind::DisputeOpened {
                reason: "no keys".into(),
            },
        ));
        before.push(Ev(executor(), -5.5, executed("dispute_resolved")));
        let r = Case::escrow(request(-4.0), -20.5, &before, accepted()).as_(&guest());
        assert_eq!(r.status, LifecycleStatus::Completed);
        assert!(!r.stay_completed && !r.review.eligible);
    }

    #[test]
    fn refunds_are_distinguished_by_evidence_of_a_stay() {
        // Guest checked in, then cancelled late mid-stay: a partial stay, reviewable afterwards.
        let events = [
            Ev(guest(), -20.0, authorised()),
            Ev(executor(), -19.9, executed("locked")),
            Ev(guest(), -4.0, BookingEventKind::CheckedIn),
            Ev(executor(), -3.0, executed("guest_cancelled_late")),
        ];
        let c =
            Case::escrow(request(-4.0), -20.5, &events, cancelled_by(guest(), -3.1)).as_(&guest());
        assert_eq!(c.status, LifecycleStatus::Cancelled);
        assert_eq!(c.payment_status, Some(PaymentStatus::PartiallyRefunded));
        assert!(c.stay_completed && c.review.eligible);
        // Cancelled before check-in, then the dates pass: nothing to review.
        let events = [
            Ev(guest(), -20.0, authorised()),
            Ev(executor(), -19.9, executed("locked")),
            Ev(executor(), -10.0, executed("guest_cancelled_full_refund")),
        ];
        let c =
            Case::escrow(request(-4.0), -20.5, &events, cancelled_by(guest(), -10.1)).as_(&guest());
        assert!(!c.stay_completed && !c.review.eligible);
    }

    #[test]
    fn cancelled_before_payment_claims_no_refund() {
        let c = Case::escrow(request(10.0), -0.5, &[], cancelled_by(guest(), -0.1)).as_(&host());
        assert_eq!(c.status, LifecycleStatus::Cancelled);
        assert_eq!(c.payment_status, Some(PaymentStatus::Unpaid));
        assert!(!c.holds_dates && !c.awaiting_executor);
        // Still cancelled (not expired) once the payment deadline has gone by.
        let c = Case::escrow(request(10.0), -3.0, &[], cancelled_by(guest(), -2.9)).as_(&guest());
        assert_eq!(c.status, LifecycleStatus::Cancelled);
    }

    #[test]
    fn unknown_escrow_is_synchronising_and_offers_nothing_unsafe() {
        let mut c = Case::non_escrow(request(10.0), accepted());
        c.escrow = EscrowApplicability::Unknown;
        let g = c.as_(&guest());
        assert_eq!(g.status, LifecycleStatus::Synchronising);
        assert!(g.synchronising && g.holds_dates && !g.stay_confirmed);
        assert!(!g.actions.can_cancel && !g.actions.can_escrow_cancel && !g.actions.can_pay);
        assert_eq!(
            g.payment_status, None,
            "missing payment data is never read as paid or as no escrow"
        );
        let mut past = Case::non_escrow(request(-5.0), accepted());
        past.escrow = EscrowApplicability::Unknown;
        assert!(!past.as_(&guest()).review.eligible);
    }

    #[test]
    fn currencies_keep_their_unit_and_exact_amounts() {
        for (currency, unit) in [("HHT-GBP", 0u8), ("HHT-EUR", 1), ("HHT-USD", 2)] {
            let req = request(0.5);
            let t = terms(&req, -20.5, currency, unit);
            let view = payment_view(
                &req,
                t,
                &[
                    Ev(guest(), -20.0, authorised()),
                    Ev(executor(), -19.9, executed("locked")),
                ],
                at(0.0),
                false,
            );
            let c = Case {
                req,
                decision: accepted(),
                escrow: EscrowApplicability::Escrow,
                payment: Some(view),
                reviewed: false,
            };
            let est = c.as_(&guest()).cancellation.unwrap();
            assert_eq!(est.currency.as_deref(), Some(currency));
            assert_eq!(est.guest_refund.as_deref(), Some("125"));
        }
    }

    #[test]
    fn same_records_and_time_give_the_same_lifecycle() {
        let c = Case::escrow(
            request(10.0),
            -0.5,
            &[Ev(guest(), -0.2, authorised())],
            accepted(),
        );
        assert_eq!(c.as_(&guest()), c.as_(&guest()));
    }

    #[test]
    fn late_payment_authorisation_only_names_the_agreement() {
        // The guest parked, their client stopped, and the executor locked and recorded first.
        let req = request(10.0);
        let t = terms(&req, 0.0, "HHT-GBP", 0);
        let events = [
            Ev(executor(), 0.2, executed("locked")),
            Ev(guest(), 0.3, authorised()),
        ];
        let facts: Vec<(AgentPubKey, Timestamp, BookingEventKind)> = events
            .iter()
            .map(|Ev(a, d, k)| (a.clone(), at(*d), k.clone()))
            .collect();
        let s = derive_state_from(
            &t,
            &host(),
            facts.iter().map(|(a, t, k)| EventFact {
                author: a,
                kind: k,
                at: *t,
            }),
            at(0.4),
        );
        assert_eq!(
            s.payment_status,
            crate::payment::PaymentStatus::FundsLocked,
            "money state comes from the executor only"
        );
        assert_eq!(s.booking_status, crate::payment::BookingStatus::Confirmed);
        assert_eq!(
            s.unyt_agreement.as_deref(),
            Some("a"),
            "the late event names the agreement"
        );
    }

    #[test]
    fn a_second_authorisation_never_replaces_the_agreement() {
        let req = request(10.0);
        let t = terms(&req, 0.0, "HHT-GBP", 0);
        let other = BookingEventKind::PaymentAuthorised {
            unyt_agreement: "b".into(),
            unyt_spend: "s2".into(),
        };
        let facts = [
            (guest(), authorised()),
            (executor(), executed("locked")),
            (guest(), other),
        ];
        let s = derive_state_from(
            &t,
            &host(),
            facts.iter().map(|(a, k)| EventFact {
                author: a,
                kind: k,
                at: at(0.1),
            }),
            at(0.4),
        );
        assert_eq!(s.unyt_agreement.as_deref(), Some("a"));
        assert_eq!(s.payment_status, crate::payment::PaymentStatus::FundsLocked);
    }
    // ── The shared financial fixture (unyt/test/fixtures/financial-scenarios.json) ──────────
    // The TypeScript accounting and verification tests read the same file, so the coordinator's
    // quote, policy derivation and cancellation estimate cannot drift from what clients check.

    #[derive(Deserialize)]
    struct Fixture {
        amount_vectors: Vec<(String, String)>,
        scenarios: Vec<FxScenario>,
    }
    #[derive(Deserialize)]
    struct FxQuote {
        accommodation: String,
        deposit: String,
        service_fee: String,
        total: String,
        late_cancel_host_amount: String,
    }
    #[derive(Deserialize)]
    struct FxSplit {
        host: String,
        guest: String,
        fee: String,
    }
    #[derive(Deserialize)]
    struct FxScenario {
        name: String,
        listing_currency: String,
        currency: String,
        unit_index: u8,
        nightly: String,
        nightly_f64: f64,
        nights: u32,
        deposit_nights: u32,
        service_fee: String,
        policy: String,
        quote: FxQuote,
        outcomes: std::collections::BTreeMap<String, FxSplit>,
    }

    fn fixture() -> Fixture {
        serde_json::from_str(include_str!(
            "../../../../../../unyt/test/fixtures/financial-scenarios.json"
        ))
        .expect("financial-scenarios.json parses")
    }

    /// The scenario's stay, checking in 10 days after T0, and its terms accepted at day -20.5.
    fn fixture_booking(s: &FxScenario) -> (BookingRequest, PaymentTerms) {
        let req = BookingRequest {
            listing_hash: hash(10),
            check_in: at(10.0),
            check_out: at(10.0 + s.nights as f64),
            guests: 2,
            message: String::new(),
            v2: None,
        };
        let accommodation = parse_amount(&s.quote.accommodation).unwrap();
        let d = derive_terms(
            escrow_policy(&s.policy).unwrap(),
            req.check_in,
            req.check_out,
            at(-20.5),
            accommodation,
        );
        let terms = PaymentTerms {
            request_hash: hash(11),
            accepted_response_hash: hash(12),
            escrow_service_hash: hash(13),
            executor: executor(),
            fee_receiver: executor(),
            currency: s.currency.clone(),
            unit_index: s.unit_index,
            accommodation: s.quote.accommodation.clone(),
            deposit: s.quote.deposit.clone(),
            service_fee: s.quote.service_fee.clone(),
            total: s.quote.total.clone(),
            policy: s.policy.clone(),
            late_cancel_host_amount: format_amount(d.late_cancel_host_amount),
            payment_deadline: d.payment_deadline,
            cancel_deadline: d.cancel_deadline,
            host_settle_after: d.host_settle_after,
            price_reference: None,
            v2: None,
        };
        (req, terms)
    }

    #[test]
    fn amounts_match_the_shared_fixture() {
        for (text, micros) in fixture().amount_vectors {
            let micros: i128 = micros.parse().unwrap();
            assert_eq!(parse_amount(&text), Ok(micros), "{text}");
            assert_eq!(format_amount(micros), text);
        }
    }

    #[test]
    fn quotes_and_policies_match_the_shared_fixture() {
        for s in fixture().scenarios {
            assert_eq!(
                escrow_currency_for(&s.listing_currency),
                Some(s.currency.as_str()),
                "{}",
                s.name
            );
            let nightly = parse_amount(&s.nightly).unwrap();
            assert_eq!(
                crate::payment::nightly_micros(s.nightly_f64),
                Some(nightly),
                "{}: the float nightly price rounds to the exact amount",
                s.name
            );
            // The same arithmetic as quote_for.
            let accommodation = nightly * s.nights as i128;
            let deposit = nightly * s.deposit_nights as i128;
            let fee = parse_amount(&s.service_fee).unwrap();
            let (_, terms) = fixture_booking(&s);
            assert_eq!(
                format_amount(accommodation),
                s.quote.accommodation,
                "{}",
                s.name
            );
            assert_eq!(format_amount(deposit), s.quote.deposit, "{}", s.name);
            assert_eq!(format_amount(fee), s.quote.service_fee, "{}", s.name);
            assert_eq!(
                format_amount(accommodation + deposit + fee),
                s.quote.total,
                "{}",
                s.name
            );
            assert_eq!(
                terms.late_cancel_host_amount, s.quote.late_cancel_host_amount,
                "{}: late share",
                s.name
            );
        }
    }

    #[test]
    fn cancellation_estimates_match_the_shared_fixture() {
        let locked = [
            Ev(guest(), -20.0, authorised()),
            Ev(executor(), -19.9, executed("locked")),
        ];
        for s in fixture().scenarios {
            let (req, terms) = fixture_booking(&s);
            let view = payment_view(&req, terms, &locked, at(0.0), false);
            let check = |est: CancellationEstimate, outcome: &str| {
                let want = &s.outcomes[outcome];
                assert_eq!(
                    (
                        est.guest_refund.as_deref(),
                        est.host_amount.as_deref(),
                        est.fee_amount.as_deref(),
                        est.currency.as_deref(),
                    ),
                    (
                        Some(want.guest.as_str()),
                        Some(want.host.as_str()),
                        Some(want.fee.as_str()),
                        Some(s.currency.as_str()),
                    ),
                    "{}: {outcome}",
                    s.name
                );
                assert_eq!(est.held.as_deref(), Some(s.quote.total.as_str()));
            };
            // Ten days before check-in every policy still refunds in full; 0.1 days before, none does.
            check(
                escrow_cancellation_estimate(&view, Party::Guest, None, at(0.0)),
                "guest_cancelled_full_refund",
            );
            check(
                escrow_cancellation_estimate(&view, Party::Guest, None, at(9.9)),
                "guest_cancelled_late",
            );
            check(
                escrow_cancellation_estimate(&view, Party::Host, None, at(9.9)),
                "host_cancelled_full_refund",
            );
        }
    }
}

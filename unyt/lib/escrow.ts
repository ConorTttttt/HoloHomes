/**
 * HomesDemo ↔ Unyt booking escrow: the one place that turns HomesDemo payment terms into a
 * Unyt Smart Agreement, verifies agreements and RAVEs against those terms, and drives the guest,
 * host and executor steps. Browser- and Node-safe; used by the UI, the executor service and the
 * live tests alike.
 *
 * Trust model (see docs/UNYT_INTEGRATION.md): the Unyt DNA enforces the money (parked spends,
 * the lock, conservation, the executor rule); the agreement's Fixed `terms` bind who is paid how
 * much; HomesDemo validation binds who may write terms and events. Each participant re-checks
 * the agreement and every RAVE here before trusting a status.
 */
import { encodeHashToBase64, type ActionHash, type AgentPubKey, type AppClient } from '@holochain/client';
import {
  addAmounts,
  amountEq,
  b64,
  fromMicros,
  raw,
  toMicros,
  unitAmount,
  type B64,
  type RaveOutput,
  type SmartAgreementExt,
  type SmartAgreementInput,
  type UnytClient,
  type UnytTransaction,
} from './transactor.ts';
import { latestPriceSheet, priceInputFor } from './price-oracle.ts';
import type { PriceBreakdown } from './pricing.ts';
export type { PriceBreakdown } from './pricing.ts';
import { classifyError, RetryTracker, type ErrorClass } from './retry.ts';
import { PAYMENT_START_MARGIN_MICROS, payoutV2, toMicros as micros, type TermsAmountsV2 } from './agreementsV2.ts';
import { HOMESDEMO_BACKGROUND_WRITES, HOMESDEMO_WRITES, laneCall, type WriteLanes } from './writeLane.ts';

export const ESCROW_TEMPLATE_TITLE = 'holohomes_booking_escrow';
/** Booking agreements v2 (docs/BOOKING_AGREEMENTS_V2.md): the template for terms with `v2`. */
export const ESCROW_TEMPLATE_V2_TITLE = 'holohomes_booking_escrow_v2';
/** The template a service's `escrow_version` names (0 or 1: v1; 2: v2). */
export const escrowTemplateTitle = (escrowVersion: number | undefined) => (escrowVersion === 2 ? ESCROW_TEMPLATE_V2_TITLE : ESCROW_TEMPLATE_TITLE);
export const HH_ROLE = 'rentals';
export const HH_ZOME = 'rentals';

// ── HomesDemo zome types (mirrors dnas/rentals/.../payment.rs) ─────────────────────────────

export interface EscrowService {
  name: string;
  unyt_dna_hash: string;
  code_template: string;
  global_definition: string;
  /** HHT-GBP, HHT-EUR or HHT-USD: the service escrows listings priced in that fiat currency. */
  currency: string;
  /** The Unyt unit index of `currency`. */
  unit_index: number;
  fee_receiver: AgentPubKey;
  service_fee: string;
  deposit_nights: number;
  test_network: boolean;
  /** 0/absent or 1: `code_template` is the v1 escrow; 2: the v2 escrow. Validation pairs v2 terms with a v2 service. */
  escrow_version?: number;
}

export interface EscrowServiceView {
  service_hash: ActionHash;
  executor: AgentPubKey;
  service: EscrowService;
}

export interface PaymentTerms {
  request_hash: ActionHash;
  accepted_response_hash: ActionHash;
  escrow_service_hash: ActionHash;
  executor: AgentPubKey;
  fee_receiver: AgentPubKey;
  currency: string;
  unit_index: number;
  accommodation: string;
  deposit: string;
  service_fee: string;
  total: string;
  policy: string;
  late_cancel_host_amount: string;
  payment_deadline: number;
  cancel_deadline: number;
  host_settle_after: number;
  /** DEMO pricing, fixed at acceptance; see lib/price-oracle.ts. TODO(release): actual HoloFuel pricing. */
  price_reference?: PriceReference | null;
  /** Booking agreements v2: present on every term written by the v2 coordinator. */
  v2?: PaymentTermsV2 | null;
}

/** Mirrors `TermsV2` in the rentals integrity zome (agreement_v2.rs). Times are UTC microseconds. */
export interface PaymentTermsV2 {
  policy_revision: ActionHash;
  reconfirmation: ActionHash | null;
  check_in_at: number;
  check_out_at: number;
  /** payment_deadline + 10 min: a payment parked by then still locks. */
  lock_deadline: number;
  inspection_ends: number;
  claim_response_until: number;
  /** accommodation − service_fee. */
  host_payout: string;
}

export const isV2Terms = (t: PaymentTerms): t is PaymentTerms & { v2: PaymentTermsV2 } => !!t.v2;

/** Mirrors `PriceReference` in the rentals integrity zome. */
export interface PriceReference {
  conversion_sheet: string;
  source: string;
  asset: string;
  display_currency: string;
  unit_price: string;
  total_equivalent: string;
  priced_at: number;
}

export type PriceInput = Omit<PriceReference, 'total_equivalent'>;

export type BookingEventKind =
  | { PaymentAuthorised: { unyt_agreement: string; unyt_spend: string } }
  | 'CheckedIn'
  | 'CheckedOut'
  | { CheckedOutV2: { checked_in: ActionHash } }
  | 'DepositReleased'
  | { DepositClaimed: { amount: string; category: string } }
  | 'DepositClaimAccepted'
  | { DisputeOpened: { reason: string } }
  | {
      EscrowExecuted: {
        unyt_rave: string;
        outcome: EscrowOutcome;
        paid_host: string;
        paid_guest: string;
        paid_fee: string;
        locked: string;
      };
    }
  | { ExecutionFailed: { reason: string } };

/**
 * The outcomes the escrow script (templates/holohomes_booking_escrow/execution_code.rhai) reports.
 * A contract test checks this list against the script and the coordinator.
 */
export const ESCROW_OUTCOMES = [
  'locked',
  'expired',
  'cancelled_before_confirmation',
  'settled',
  'host_cancelled_full_refund',
  'guest_cancelled_full_refund',
  'guest_cancelled_late',
  'disputed',
  'dispute_resolved',
  'held',
  'late_payment_returned',
  // v2 template only (templates/holohomes_booking_escrow_v2):
  'accommodation_settled',
  'deposit_released',
  'deposit_claimed',
  'deposit_claim_settled',
  'deposit_disputed',
  'deposit_dispute_resolved',
] as const;
export type EscrowOutcome = (typeof ESCROW_OUTCOMES)[number];

/** Mirrors `BookingStatus` in the rentals coordinator (payment.rs); checked by a contract test. */
export const BOOKING_STATUSES = [
  'AwaitingPayment',
  'Confirmed',
  'CheckedIn',
  'CheckedOut',
  'SettlementPending',
  'Completed',
  'Cancelled',
  'Expired',
  'Disputed',
  'Inspection',
  'DepositClaimed',
  'DepositDisputed',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

/**
 * The escrow's money state. Mirrors `PaymentStatus` in the rentals coordinator (payment.rs);
 * checked by a contract test. The UI re-exports this type rather than defining its own.
 */
export const PAYMENT_STATUSES = [
  'Unpaid',
  'AuthorisationPending',
  'FundsLocked',
  'PaymentFailed',
  'SettlementPending',
  'DepositHeld',
  'Settled',
  'PartiallyRefunded',
  'Refunded',
  'Disputed',
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export interface BookingEventView {
  event_hash: ActionHash;
  author: AgentPubKey;
  timestamp: number;
  event: { request_hash: ActionHash; terms_hash: ActionHash; kind: BookingEventKind; note: string };
}

export interface BookingPaymentView {
  request_hash: ActionHash;
  guest: AgentPubKey;
  host: AgentPubKey;
  check_in: number;
  check_out: number;
  terms_hash: ActionHash;
  terms: PaymentTerms;
  events: BookingEventView[];
  /**
   * How the signed terms were priced, for this reader: `Itemised` (an hh-pricing-v2 quote that
   * agrees with them), `Legacy` (written before hh-pricing-v2: nightly price only), `Unknown`
   * (the quote has not synchronised yet) or `Inconsistent` (never paid against). Absent from
   * coordinators older than hh-pricing-v2, which only ever write legacy terms.
   */
  pricing?: PricingTerms;
  /** The itemised quote the host's terms were written from, when visible. */
  agreed_quote?: AgreedQuote | null;
  quote_problems?: string[];
  /** What the escrow pays the host on a late guest cancellation (see `escrowLateCancelHostAmount`). */
  late_cancel_host_payout?: string | null;
  state: {
    booking_status: BookingStatus;
    payment_status: PaymentStatus;
    last_outcome: EscrowOutcome | null;
    unyt_agreement: string | null;
    guest_checked_in: boolean;
    host_checked_in: boolean;
    guest_checked_out: boolean;
    host_checked_out: boolean;
    releases_dates: boolean;
  };
}

export type PricingTerms = 'Itemised' | 'Legacy' | 'Unknown' | 'Inconsistent';

/** The quote recorded with the host's signed terms (the coordinator's `AgreedQuote`). */
export interface AgreedQuote {
  listing_hash: ActionHash;
  listing_revision: ActionHash;
  breakdown: PriceBreakdown;
}

export interface QuoteVerification {
  pricing: PricingTerms;
  problems: string[];
  recomputed: PriceBreakdown | null;
}

export interface PaymentQuote {
  currency: string;
  unit_index: number;
  display_currency: string;
  nights: number;
  nightly: string;
  accommodation: string;
  deposit: string;
  service_fee: string;
  total: string;
  policy: string;
  late_cancel_host_amount: string;
  cancel_deadline: number;
  host_settle_after: number;
  test_network: boolean;
  /** The itemised hh-pricing-v2 price. `accommodation` above is its `host_accommodation`. */
  breakdown: PriceBreakdown;
  /** The listing revision the price was read from. */
  listing_revision: ActionHash;
}

/** Calls into the HomesDemo `rentals` zome. */
/**
 * Runs a HomesDemo zome call in the write lane of the caller's HomesDemo chain (reads at once).
 * Shared by `HomesDemoClient` and the UI's own API wrapper so both use the same lane per agent.
 */
export function homesDemoLaneCall<T>(lanes: WriteLanes | null | undefined, agent: AgentPubKey, fn: string, payload: unknown, call: () => Promise<T>): Promise<T> {
  // A read marker is per conversation: coalesce only identical requests.
  const coalesce = fn === 'mark_conversation_read' ? `${fn}:${JSON.stringify(payload, (_k, v) => (v instanceof Uint8Array ? b64(v) : v))}` : fn;
  return laneCall(lanes, `${HH_ROLE}:${b64(agent)}`, fn, { writes: HOMESDEMO_WRITES, background: HOMESDEMO_BACKGROUND_WRITES }, call, coalesce);
}

export class HomesDemoClient {
  readonly client: AppClient;
  /** When set (the UI sets it), this client's writes go through its chain's write lane (writeLane.ts). */
  writeLanes: WriteLanes | null = null;
  constructor(client: AppClient) {
    this.client = client;
  }
  /**
   * A zome call; one refused for a reason that wrote nothing and may pass shortly (a moved chain
   * head, a dependency still propagating) is retried, see `homesDemoRetryPolicy`.
   * With write lanes, a write waits for this client's other writes to the same chain first.
   */
  async call<T>(fn_name: string, payload: unknown = null): Promise<T> {
    return homesDemoLaneCall(this.writeLanes, this.client.myPubKey, fn_name, payload, async () => {
      const { value } = await retryTransientCommit(
        () => this.client.callZome({ role_name: HH_ROLE, zome_name: HH_ZOME, fn_name, payload }) as Promise<T>,
        homesDemoRetryPolicy(fn_name),
      );
      return value;
    });
  }
  get myPubKey(): AgentPubKey {
    return this.client.myPubKey;
  }
  getEscrowServices = () => this.call<EscrowServiceView[]>('get_escrow_services');
  publishEscrowService = (service: EscrowService) => this.call<unknown>('publish_escrow_service', service);
  quote = (input: { listing_hash: ActionHash; check_in: number; check_out: number; escrow_service_hash: ActionHash }) =>
    this.call<PaymentQuote>('quote_booking_payment', input);
  /**
   * A host who accepts as soon as a request arrives can be refused with `DepMissingFromDht`: the
   * request is readable but not yet validated on the host's conductor. Such a call wrote nothing,
   * so `call` retries it for up to 30 s (`homesDemoRetryPolicy`).
   */
  acceptWithEscrow = (input: { request_hash: ActionHash; escrow_service_hash: ActionHash; note?: string; price?: PriceInput | null }) =>
    this.call<{ response_hash: ActionHash; terms_hash: ActionHash; terms: PaymentTerms }>('accept_booking_with_escrow', {
      note: '',
      ...input,
    });
  /** The listing currency a booking is priced in (GBP, EUR, USD or HF). */
  getBookingCurrency = (request_hash: ActionHash) => this.call<string>('get_booking_currency', request_hash);
  getBookingPayment = (request_hash: ActionHash) => this.call<BookingPaymentView | null>('get_booking_payment', request_hash);
  getEscrowWork = () => this.call<BookingPaymentView[]>('get_escrow_work');
  /** Recomputes the booking's agreed quote from the listing revision it names. */
  verifyBookingQuote = (request_hash: ActionHash) => this.call<QuoteVerification>('verify_booking_quote', request_hash);
  recordEvent = (request_hash: ActionHash, kind: BookingEventKind, note = '') =>
    this.call<unknown>('record_booking_event', { request_hash, kind, note });
  /** One booking with its coordinator-derived lifecycle (see docs/BOOKING_LIFECYCLE.md). */
  getBooking = (request_hash: ActionHash) => this.call<BookingViewWithLifecycle | null>('get_booking', request_hash);
  /**
   * Records on HomesDemo that a paid booking was cancelled through its escrow, so the booking
   * shows "cancellation pending" until the executor's outcome lands. Idempotent.
   */
  recordEscrowCancellation = (booking_request_hash: ActionHash, reason: string | null = null) =>
    this.call<unknown>('record_escrow_cancellation', { booking_request_hash, reason });
}

/**
 * The parts of the coordinator's booking lifecycle these helpers and tests read. The full shape
 * lives in ui/src/lib/bookingLifecycle.ts.
 */
export interface BookingLifecycleSummary {
  status: string;
  payment_status: string | null;
  escrow: 'NotApplicable' | 'Escrow' | 'Unknown';
  last_outcome: string | null;
  holds_dates: boolean;
  stay_confirmed: boolean;
  stay_completed: boolean;
  synchronising: boolean;
  awaiting_executor: boolean;
  executor_delayed: boolean;
  cancelled_by: 'Guest' | 'Host' | null;
  actions: Record<string, boolean>;
  review: { eligible: boolean; reason: string | null; already_reviewed: boolean };
}

export interface BookingViewWithLifecycle {
  request_hash: ActionHash;
  /** `message` is always empty on this DNA: the guest's note is sealed into the private conversation. */
  request: { listing_hash: ActionHash; check_in: number; check_out: number; guests: number; message: string };
  /** `note` is always empty on this DNA (see `request`). */
  response: { decision: string; note: string } | null;
  lifecycle: BookingLifecycleSummary | null;
  payment: BookingPaymentView | null;
}

/**
 * The escrow service that settles a booking in its listing's currency, from `executor` (any
 * executor if null). Throws with a readable reason when there is none, e.g. a listing priced in HF.
 */
export async function escrowServiceForBooking(hh: HomesDemoClient, request_hash: ActionHash, executor: AgentPubKey | B64 | null = null) {
  const currency = await hh.getBookingCurrency(request_hash);
  const view = escrowServiceFor(await hh.getEscrowServices(), currency, executor);
  if (!view) {
    throw new Error(
      escrowCurrencyFor(currency)
        ? `No escrow service settles in ${escrowCurrencyFor(currency)} yet`
        : `Escrow payments are not available for listings priced in ${currency}`,
    );
  }
  return view;
}

/**
 * Host: accept with escrow, attaching the pricing oracle's newest price when there is one
 * (DEMO: HOT as a stand-in for HoloFuel; TODO(release): actual HoloFuel pricing). Without a
 * Unyt connection or a price sheet, the terms simply carry no price reference.
 */
export async function acceptWithEscrowPriced(
  hh: HomesDemoClient,
  unyt: UnytClient | null,
  input: { request_hash: ActionHash; escrow_service_hash: ActionHash; note?: string },
) {
  let price: PriceInput | null = null;
  if (unyt) {
    const sheet = await latestPriceSheet(unyt);
    const booking = sheet ? await hh.call<{ request: { listing_hash: ActionHash; check_in: number; check_out: number } } | null>('get_booking', input.request_hash) : null;
    if (sheet && booking) {
      const quote = await hh.quote({
        listing_hash: booking.request.listing_hash,
        check_in: booking.request.check_in,
        check_out: booking.request.check_out,
        escrow_service_hash: input.escrow_service_hash,
      });
      price = priceInputFor(sheet, quote.display_currency);
    }
  }
  return hh.acceptWithEscrow({ ...input, price });
}

// ── Terms → agreement ───────────────────────────────────────────────────────────────────────

/** "YYYY-MM-DDTHH:MM:SS" (UTC): the fixed-width prefix the escrow script compares. */
export const utc19 = (micros: number): string => new Date(Math.floor(micros / 1000)).toISOString().slice(0, 19);

export interface EscrowTermsInput {
  booking_ref: string;
  terms_hash: string;
  host: string;
  guest: string;
  fee_receiver: string;
  accommodation: string;
  deposit: string;
  service_fee: string;
  total: string;
  /** What the script pays the host on a late guest cancellation (see `escrowLateCancelHostAmount`). */
  late_cancel_host_amount: string;
  payment_deadline: string;
  cancel_deadline: string;
  host_settle_after: string;
  policy: string;
  /** The Unyt unit index the escrow pays and locks in, as a unit-map key. */
  unit: string;
  /** DEMO pricing reference, carried into the agreement when the terms have one. */
  price_reference?: PriceReference;
  /**
   * hh-pricing-v2 agreements only: the pricing rules, the cleaning fee inside `accommodation`, and
   * the host-signed late-cancellation amount the payout above never exceeds. The script does not
   * read them; they make the agreement state which rules it follows.
   */
  pricing_version?: string;
  cleaning_fee?: string;
  signed_late_cancel_host_amount?: string;
  /** v2 terms only (the v2 template reads all of these). */
  terms_version?: '2';
  host_payout?: string;
  lock_deadline?: string;
  check_in_at?: string;
  check_out_at?: string;
  inspection_ends?: string;
  claim_response_until?: string;
}

/** The pricing rules of a view's terms; coordinators older than hh-pricing-v2 only write legacy terms. */
export const pricingOf = (view: BookingPaymentView): PricingTerms => view.pricing ?? 'Legacy';

/**
 * What the escrow pays the host if the guest cancels after the free-cancellation deadline. For
 * itemised (hh-pricing-v2) terms it is the policy's share of the discounted nights, so a cleaning
 * fee is always refunded before the stay begins; it never exceeds the signed
 * `late_cancel_host_amount`. For legacy terms (nightly price only) it is the signed amount, as before.
 */
export function escrowLateCancelHostAmount(view: BookingPaymentView): string {
  const pricing = pricingOf(view);
  if (pricing === 'Legacy') return view.terms.late_cancel_host_amount;
  if (pricing === 'Itemised' && view.late_cancel_host_payout) {
    if (toMicros(view.late_cancel_host_payout) > toMicros(view.terms.late_cancel_host_amount)) {
      throw new Error('The agreed late-cancellation payout exceeds the signed amount');
    }
    return view.late_cancel_host_payout;
  }
  throw new Error(
    pricing === 'Unknown'
      ? "This booking's price breakdown has not synchronised yet; try again in a moment"
      : `This booking's price breakdown contradicts its signed terms: ${(view.quote_problems ?? []).join('; ')}`,
  );
}

/**
 * The agreement's Fixed terms for a booking. Legacy terms produce exactly the terms every
 * agreement before hh-pricing-v2 was created with, so existing agreements still verify and are
 * never reinterpreted. Throws when the pricing rules are not known (see `escrowLateCancelHostAmount`).
 */
export function escrowTerms(view: BookingPaymentView): EscrowTermsInput {
  const t = view.terms;
  if (isV2Terms(t)) {
    // v2: the signed late amount is exact (the policy's share of the discounted nights, checked by
    // the coordinator and capped by validation), so the agreement uses it as signed.
    return {
      booking_ref: b64(view.request_hash),
      terms_hash: b64(view.terms_hash),
      terms_version: '2',
      host: b64(view.host),
      guest: b64(view.guest),
      fee_receiver: b64(t.fee_receiver),
      accommodation: t.accommodation,
      deposit: t.deposit,
      service_fee: t.service_fee,
      total: t.total,
      host_payout: t.v2.host_payout,
      late_cancel_host_amount: t.late_cancel_host_amount,
      payment_deadline: utc19(t.payment_deadline),
      lock_deadline: utc19(t.v2.lock_deadline),
      cancel_deadline: utc19(t.cancel_deadline),
      check_in_at: utc19(t.v2.check_in_at),
      check_out_at: utc19(t.v2.check_out_at),
      host_settle_after: utc19(t.host_settle_after),
      inspection_ends: utc19(t.v2.inspection_ends),
      claim_response_until: utc19(t.v2.claim_response_until),
      policy: t.policy,
      unit: String(t.unit_index),
    };
  }
  const late = escrowLateCancelHostAmount(view);
  const itemised = pricingOf(view) === 'Itemised' && view.agreed_quote;
  return {
    ...(t.price_reference ? { price_reference: { ...t.price_reference, priced_at: Number(t.price_reference.priced_at) } } : {}),
    ...(itemised
      ? {
          pricing_version: view.agreed_quote!.breakdown.pricing_version,
          cleaning_fee: view.agreed_quote!.breakdown.cleaning_fee,
          signed_late_cancel_host_amount: t.late_cancel_host_amount,
        }
      : {}),
    booking_ref: b64(view.request_hash),
    terms_hash: b64(view.terms_hash),
    host: b64(view.host),
    guest: b64(view.guest),
    fee_receiver: b64(t.fee_receiver),
    accommodation: t.accommodation,
    deposit: t.deposit,
    service_fee: t.service_fee,
    total: t.total,
    late_cancel_host_amount: late,
    payment_deadline: utc19(t.payment_deadline),
    cancel_deadline: utc19(t.cancel_deadline),
    host_settle_after: utc19(t.host_settle_after),
    policy: t.policy,
    unit: String(t.unit_index),
  };
}

/** The escrow currency for a listing currency: HHT-GBP for GBP, and so on. */
export const escrowCurrencyFor = (listingCurrency: string) =>
  ['GBP', 'EUR', 'USD'].includes(listingCurrency) ? `HHT-${listingCurrency}` : null;

/**
 * The escrow service of `executor` (any executor if null) that settles in the listing's currency,
 * newest first, or null when there is none (e.g. a listing priced in HF).
 */
export function escrowServiceFor(services: EscrowServiceView[], listingCurrency: string, executor: AgentPubKey | B64 | null = null) {
  const currency = escrowCurrencyFor(listingCurrency);
  return services.find(s => s.service.currency === currency && (!executor || b64(s.executor) === b64(executor))) ?? null;
}

// Former product name, kept: payment recovery finds existing agreements by this exact title.
export const escrowAgreementTitle = (view: BookingPaymentView) => `HoloHomes booking ${b64(view.request_hash)}`;

/** The per-booking Smart Agreement, exactly as the guest creates it on Unyt. */
export function buildEscrowAgreement(view: BookingPaymentView, codeTemplate: B64): SmartAgreementInput {
  const guest = b64(view.guest);
  const host = b64(view.host);
  const v2 = isV2Terms(view.terms);
  return {
    title: escrowAgreementTitle(view),
    code_template_id: codeTemplate,
    executor_rules: { AuthorizedExecutor: b64(view.terms.executor) },
    roles: [
      { ct_role_id: 'guest_spender', display_name: 'Guest payment', description: 'Commits the booking total.', qualification: { Authorized: [guest] } },
      { ct_role_id: 'guest_signal', display_name: 'Guest instructions', description: v2 ? 'Checkout, cancel, dispute or accept a deposit claim.' : 'Checkout, cancel or dispute.', qualification: { Authorized: [guest] } },
      { ct_role_id: 'host_signal', display_name: 'Host instructions', description: v2 ? 'Checkout, cancel, dispute, release or claim the deposit.' : 'Checkout, cancel or dispute.', qualification: { Authorized: [host] } },
    ],
    input_rules: [
      { name: 'guest_spender_allocations', instruction: { ProvidedBy: 'guest_spender' } },
      { name: 'guest_instruction', instruction: { ProvidedBy: 'guest_signal' } },
      { name: 'host_instruction', instruction: { ProvidedBy: 'host_signal' } },
      { name: 'previous_execution', instruction: { Custom: 'GetPreviousExecution' } },
      { name: 'terms', instruction: { Fixed: escrowTerms(view) } },
      { name: 'resolution_host_amount', instruction: 'ExecutorProvided' },
    ],
    tags: [{ Public: 'holohomes' }],
    permissions: { Default: null },
  };
}

/** JSON with object keys sorted, so equality does not depend on key order. */
const stable = (v: unknown): unknown =>
  v instanceof Uint8Array
    ? Array.from(v)
    : Array.isArray(v)
      ? v.map(stable)
      : v && typeof v === 'object'
        ? Object.fromEntries(Object.keys(v as object).sort().map(k => [k, stable((v as Record<string, unknown>)[k])]))
        : v;
const sameJson = (a: unknown, b: unknown) => JSON.stringify(stable(a)) === JSON.stringify(stable(b));
/** Serde writes unit variants as a bare string; accept the `{ Variant: null }` spelling too. */
const canonical = (instruction: unknown): unknown => {
  if (instruction && typeof instruction === 'object' && !Array.isArray(instruction)) {
    const entries = Object.entries(instruction);
    if (entries.length === 1 && entries[0][1] === null) return entries[0][0];
  }
  return instruction;
};
const asB64 = (x: unknown): string => (x instanceof Uint8Array ? encodeHashToBase64(x) : String(x));

/**
 * Everything wrong with a Unyt agreement as the escrow for this booking, or [] if it is the
 * agreement these terms describe: our template, our executor, our roles, our Fixed terms.
 */
export function verifyEscrowAgreement(view: BookingPaymentView, sa: SmartAgreementExt, codeTemplate: B64): string[] {
  let expected: SmartAgreementInput;
  try {
    expected = buildEscrowAgreement(view, codeTemplate);
  } catch (e) {
    return [`cannot check the agreement: ${e instanceof Error ? e.message : String(e)}`];
  }
  const problems: string[] = [];
  if (asB64(sa.code_template_id) !== codeTemplate) problems.push('agreement does not use the HomesDemo escrow template');
  const exec = sa.executor_rules as { AuthorizedExecutor?: unknown };
  if (asB64(exec?.AuthorizedExecutor) !== b64(view.terms.executor)) problems.push('agreement names another executor');
  for (const role of expected.roles) {
    const actual = sa.roles.find(r => r.ct_role_id === role.ct_role_id);
    const actualAuth = (actual?.qualification as { Authorized?: unknown[] })?.Authorized?.map(asB64);
    if (!sameJson(actualAuth, (role.qualification as { Authorized: string[] }).Authorized)) {
      problems.push(`role ${role.ct_role_id} is not limited to the right participant`);
    }
  }
  for (const rule of expected.input_rules) {
    const actual = sa.input_rules.find(r => r.name === rule.name);
    if (!actual || !sameJson(canonical(actual.instruction), canonical(rule.instruction))) problems.push(`input rule ${rule.name} differs from the terms`);
  }
  if (sa.input_rules.length !== expected.input_rules.length) problems.push('agreement has extra input rules');
  return problems;
}

// ── RAVEs ───────────────────────────────────────────────────────────────────────────────────

export interface EscrowExecution {
  rave: B64;
  timestamp: number;
  outcome: EscrowOutcome;
  phase: string;
  paid_host: string;
  paid_guest: string;
  paid_fee: string;
  locked: string;
  output: RaveOutput;
}

export function readEscrowExecution(tx: UnytTransaction): EscrowExecution | null {
  const details = (tx.details as { RAVE?: { output: RaveOutput } } | undefined)?.RAVE;
  if (!details) return null;
  const cv = (details.output.computed_values ?? {}) as Record<string, string>;
  return {
    rave: asB64(tx.id),
    timestamp: Number(tx.timestamp ?? 0),
    outcome: cv.outcome as EscrowOutcome,
    phase: cv.phase,
    paid_host: cv.paid_host ?? '0',
    paid_guest: cv.paid_guest ?? '0',
    paid_fee: cv.paid_fee ?? '0',
    locked: cv.locked ?? '0',
    output: details.output,
  };
}

/** Sum of the amounts in `unit` that a RAVE allocates to `receiver`. */
export function paidTo(output: RaveOutput, receiver: AgentPubKey | B64, unit: string | number): string {
  const who = b64(receiver);
  let total = 0n;
  for (const a of output.unyt_allocation ?? []) {
    if (asB64(a.receiver) === who) total += toMicros(unitAmount(a.amounts, unit));
  }
  return fromMicros(total);
}

/** Checks that a RAVE's allocations agree with the outcome it reports and the booking terms. */
/** The outcomes on which the escrow script pays the HomesDemo service fee (once). */
export const FEE_OUTCOMES: ReadonlySet<EscrowOutcome> = new Set<EscrowOutcome>(['settled', 'guest_cancelled_late', 'dispute_resolved']);
/**
 * v2: the outcomes that pay the fee receiver. The fee comes out of the host's earnings: the full
 * fee at checkout, `min(fee, host gross)` on a late cancellation or a stay award. Deposit
 * outcomes never pay a fee.
 */
export const FEE_OUTCOMES_V2: ReadonlySet<EscrowOutcome> = new Set<EscrowOutcome>(['accommodation_settled', 'settled', 'guest_cancelled_late', 'dispute_resolved']);

const amountsV2 = (t: PaymentTerms): TermsAmountsV2 => ({
  accommodation: micros(t.accommodation),
  deposit: micros(t.deposit),
  service_fee: micros(t.service_fee),
  late_host_gross: micros(t.late_cancel_host_amount),
});

/**
 * What the escrow script pays the guest *out of the lock* for an outcome, per the terms. A run
 * also returns any payment it consumed (a duplicate, or the excess over the total when locking),
 * so the guest's whole allocation is this plus the run's consumed payments. `locked` is the
 * exception: the lock keeps the total, so the guest gets the consumed payments minus the total.
 * Null for outcomes that do not spend the lock in a fixed way.
 */
export function guestShareOfLock(
  terms: PaymentTerms,
  outcome: EscrowOutcome,
  paidHost: string,
  lateCancelHostAmount: string = terms.late_cancel_host_amount,
  /** v2 only: the fee the run paid, to recover a stay award from the host's net share. */
  paidFee?: string,
): string | null {
  if (isV2Terms(terms)) return guestShareOfLockV2(terms, outcome, paidHost, paidFee);
  switch (outcome) {
    case 'settled':
      return terms.deposit;
    case 'guest_cancelled_late':
      return fromMicros(toMicros(terms.total) - toMicros(lateCancelHostAmount) - toMicros(terms.service_fee));
    case 'guest_cancelled_full_refund':
    case 'host_cancelled_full_refund':
      return terms.total;
    case 'dispute_resolved':
      return fromMicros(toMicros(terms.accommodation) + toMicros(terms.deposit) - toMicros(paidHost));
    case 'disputed':
    case 'held':
    case 'expired':
    case 'cancelled_before_confirmation':
    case 'late_payment_returned':
      return '0';
    case 'locked':
      return fromMicros(-toMicros(terms.total));
    default:
      return null;
  }
}

/** `guestShareOfLock` for v2 terms (templates/holohomes_booking_escrow_v2). */
function guestShareOfLockV2(terms: PaymentTerms, outcome: EscrowOutcome, paidHost: string, paidFee?: string): string | null {
  const t = amountsV2(terms);
  const fmt = (x: bigint) => fromMicros(x);
  switch (outcome) {
    case 'guest_cancelled_full_refund':
    case 'host_cancelled_full_refund':
    case 'guest_cancelled_late':
    case 'deposit_released':
      return fmt(payoutV2(t, outcome).guest);
    case 'accommodation_settled':
    case 'settled':
    case 'disputed':
    case 'held':
    case 'deposit_claimed':
    case 'deposit_disputed':
    case 'expired':
    case 'cancelled_before_confirmation':
    case 'late_payment_returned':
      return '0';
    case 'deposit_claim_settled':
    case 'deposit_dispute_resolved':
      return fmt(t.deposit - micros(paidHost));
    case 'dispute_resolved': {
      const fee = paidFee !== undefined ? micros(paidFee) : t.service_fee;
      return fmt(t.accommodation + t.deposit - micros(paidHost) - fee);
    }
    case 'locked':
      return fmt(-(t.accommodation + t.deposit));
    default:
      return null;
  }
}

/** `escrowLateCancelHostAmount`, or null when the booking's pricing rules are not known. */
export const lateHostOrNull = (view: BookingPaymentView): string | null => {
  try {
    return escrowLateCancelHostAmount(view);
  } catch {
    return null;
  }
};

export function verifyExecution(view: BookingPaymentView, ex: EscrowExecution): string[] {
  if (isV2Terms(view.terms)) return verifyExecutionV2(view, ex);
  const problems: string[] = [];
  const t = view.terms;
  const unit = String(t.unit_index);
  for (const a of ex.output.unyt_allocation ?? []) {
    const other = Object.keys(a.amounts ?? {}).filter(k => k !== unit);
    if (other.length) problems.push(`RAVE pays in unit ${other.join(', ')}, terms are in unit ${unit} (${t.currency})`);
  }
  const host = paidTo(ex.output, view.host, unit);
  const fee = paidTo(ex.output, t.fee_receiver, unit);
  if (!amountEq(host, ex.paid_host)) problems.push(`RAVE pays the host ${host}, reports ${ex.paid_host}`);
  if (!amountEq(fee, ex.paid_fee)) problems.push(`RAVE pays the fee receiver ${fee}, reports ${ex.paid_fee}`);
  const expectHost: Partial<Record<EscrowOutcome, string>> = {
    settled: t.accommodation,
    guest_cancelled_late: lateHostOrNull(view) ?? undefined,
    guest_cancelled_full_refund: '0',
    host_cancelled_full_refund: '0',
    expired: '0',
    cancelled_before_confirmation: '0',
    locked: '0',
  };
  const want = expectHost[ex.outcome];
  if (ex.outcome === 'guest_cancelled_late' && want === undefined) {
    problems.push("cannot check a late cancellation: this booking's price breakdown is not known");
  }
  if (want !== undefined && !amountEq(host, want)) problems.push(`outcome ${ex.outcome} should pay the host ${want}, not ${host}`);
  // The service fee is taken exactly once, and only by the outcomes the script charges it on.
  const wantFee = FEE_OUTCOMES.has(ex.outcome) ? t.service_fee : '0';
  if (!amountEq(fee, wantFee)) problems.push(`outcome ${ex.outcome} should pay the fee receiver ${wantFee}, not ${fee}`);
  if (ex.outcome === 'dispute_resolved' && toMicros(host) > toMicros(addAmounts(t.accommodation, t.deposit))) {
    problems.push(`dispute award ${host} exceeds accommodation + deposit (${addAmounts(t.accommodation, t.deposit)})`);
  }
  if (ex.outcome === 'locked' && !amountEq(unitAmount(ex.output.locked, unit), t.total)) {
    problems.push(`lock holds ${unitAmount(ex.output.locked, unit)} ${t.currency}, terms say ${t.total}`);
  }
  return problems;
}

/**
 * `verifyExecution` for v2 terms: every payout the script can make is fixed by the terms, except a
 * deposit claim (bounded by the deposit, and the one in the escrow's own carried state) and an
 * executor award (bounded by the template). The checks mirror `payoutV2`.
 */
export function verifyExecutionV2(view: BookingPaymentView, ex: EscrowExecution): string[] {
  const problems: string[] = [];
  const t = view.terms;
  const unit = String(t.unit_index);
  const a = amountsV2(t);
  for (const al of ex.output.unyt_allocation ?? []) {
    const other = Object.keys(al.amounts ?? {}).filter(k => k !== unit);
    if (other.length) problems.push(`RAVE pays in unit ${other.join(', ')}, terms are in unit ${unit} (${t.currency})`);
  }
  const cv = (ex.output.computed_values ?? {}) as Record<string, string>;
  if (cv.terms_version !== '2') problems.push('RAVE was not produced by the v2 escrow template');
  const host = micros(paidTo(ex.output, view.host, unit));
  const fee = micros(paidTo(ex.output, t.fee_receiver, unit));
  if (host !== micros(ex.paid_host)) problems.push(`RAVE pays the host ${fromMicros(host)}, reports ${ex.paid_host}`);
  if (fee !== micros(ex.paid_fee)) problems.push(`RAVE pays the fee receiver ${fromMicros(fee)}, reports ${ex.paid_fee}`);
  const locked = micros(unitAmount(ex.output.locked, unit));
  const want = (h: bigint, f: bigint, l: bigint) => {
    if (host !== h) problems.push(`outcome ${ex.outcome} should pay the host ${fromMicros(h)}, not ${fromMicros(host)}`);
    if (fee !== f) problems.push(`outcome ${ex.outcome} should pay the fee receiver ${fromMicros(f)}, not ${fromMicros(fee)}`);
    if (locked !== l) problems.push(`outcome ${ex.outcome} should leave ${fromMicros(l)} locked, not ${fromMicros(locked)}`);
  };
  const total = a.accommodation + a.deposit;
  switch (ex.outcome) {
    case 'locked':
      want(0n, 0n, total);
      break;
    case 'expired':
    case 'cancelled_before_confirmation':
    case 'late_payment_returned':
    case 'host_cancelled_full_refund':
    case 'guest_cancelled_full_refund':
    case 'deposit_released':
      want(0n, 0n, 0n);
      break;
    case 'guest_cancelled_late': {
      const p = payoutV2(a, 'guest_cancelled_late');
      want(p.host, p.fee, 0n);
      break;
    }
    case 'accommodation_settled':
    case 'settled': {
      const p = payoutV2(a, 'accommodation_settled');
      if ((ex.outcome === 'settled') !== (a.deposit === 0n)) problems.push(`outcome ${ex.outcome} does not match a deposit of ${t.deposit}`);
      want(p.host, p.fee, p.locked);
      break;
    }
    case 'disputed':
      want(0n, 0n, total);
      break;
    case 'deposit_claimed':
    case 'deposit_disputed':
      want(0n, 0n, a.deposit);
      break;
    case 'deposit_claim_settled':
    case 'deposit_dispute_resolved': {
      const claim = micros(String((ex.output.carryover as Record<string, unknown> | undefined)?.claim ?? '0'));
      if (host > a.deposit) problems.push(`a deposit payout of ${fromMicros(host)} exceeds the deposit ${t.deposit}`);
      if (ex.outcome === 'deposit_claim_settled' && host !== claim) problems.push(`a settled claim pays the host the claim ${fromMicros(claim)}, not ${fromMicros(host)}`);
      if (ex.outcome === 'deposit_dispute_resolved' && host > claim) problems.push(`a deposit award of ${fromMicros(host)} exceeds the claim ${fromMicros(claim)}`);
      want(host, 0n, 0n);
      break;
    }
    case 'dispute_resolved': {
      const award = host + fee;
      if (award > total) problems.push(`dispute award ${fromMicros(award)} exceeds accommodation + deposit (${fromMicros(total)})`);
      else {
        const p = payoutV2(a, 'dispute_resolved', award);
        want(p.host, p.fee, 0n);
      }
      break;
    }
    case 'held': {
      // Nothing leaves the lock; anything paid back is a payment consumed by this run.
      if (host !== 0n || fee !== 0n) problems.push('a held run must not pay the host or the fee receiver');
      break;
    }
    default:
      problems.push(`unknown v2 outcome ${ex.outcome}`);
  }
  return problems;
}

// ── Participant flows ───────────────────────────────────────────────────────────────────────

export interface EscrowContext {
  hh: HomesDemoClient;
  unyt: UnytClient;
}

const errorText = (e: unknown) => String((e as { message?: string })?.message ?? e);

// ── Guest-side discovery (crash recovery) ───────────────────────────────────────────────────

/** The caller's own escrow agreement for a booking, by its title (only the guest creates one). */
export async function findOwnAgreement(ctx: Pick<EscrowContext, 'unyt'>, view: BookingPaymentView): Promise<B64 | null> {
  const mine = await ctx.unyt.call<{ id: B64; title: string }[][]>('get_all_my_smart_agreements', null);
  const title = `HoloHomes booking ${b64(view.request_hash)}`;
  for (const versions of mine) {
    // The first version is the one payments are parked on; an update makes a new agreement hash.
    const first = versions[0];
    if (first?.title === title) return b64(first.id as B64 | Uint8Array);
  }
  return null;
}

/** The caller's parked spends on `agreement` that are still visible to it (parked or consumed). */
export async function ownParkedSpends(ctx: Pick<EscrowContext, 'unyt'>, agreement: B64): Promise<UnytTransaction[]> {
  const all = await ctx.unyt.call<UnytTransaction[]>('get_parked_spend', null);
  return all.filter(tx => {
    const ea = (tx.details as { ParkedSpend?: { ea_id?: unknown } } | undefined)?.ParkedSpend?.ea_id;
    return ea !== undefined && b64(ea as B64 | Uint8Array) === agreement;
  });
}

export type SpendStanding = 'Parked' | 'Unparked' | 'NotHeld' | 'NotAParkedLink';

/** Whether a parked spend is still waiting (Parked) or was taken by a run (Unparked). */
export async function spendStanding(ctx: Pick<EscrowContext, 'unyt'>, spend: B64): Promise<SpendStanding> {
  const s = await ctx.unyt.call<unknown>('get_parked_link_standing', raw(spend));
  if (typeof s === 'string') return s as SpendStanding;
  if (s && typeof s === 'object' && 'Parked' in s) return 'Parked';
  return 'NotHeld';
}

/**
 * Guest: a payment parked on this booking's agreement that HomesDemo has no `PaymentAuthorised`
 * event for, because the client stopped between parking and recording. Found on Unyt, so a
 * fresh device finds it too.
 */
export async function findOrphanPayment(ctx: Pick<EscrowContext, 'unyt'>, view: BookingPaymentView): Promise<{ agreement: B64; spend: B64 } | null> {
  if (view.state.unyt_agreement) return null;
  const agreement = await findOwnAgreement(ctx, view);
  if (!agreement) return null;
  const spends = await ownParkedSpends(ctx, agreement);
  if (spends.length) return { agreement, spend: b64(spends[0].id) };
  // A consumed spend may no longer be listed; the RAVE that consumed it still names it.
  const txs = await ctx.unyt.call<UnytTransaction[]>('get_raves_for_smart_agreement', raw(agreement));
  for (const tx of txs) {
    const inputs = (tx.details as { RAVE?: { required_inputs?: { consumed_inputs?: { guest_spender_allocations?: unknown } } } })?.RAVE?.required_inputs
      ?.consumed_inputs?.guest_spender_allocations;
    const first = (Array.isArray(inputs) ? inputs[0] : inputs) as { link_hash?: unknown } | undefined;
    if (first?.link_hash) return { agreement, spend: b64(first.link_hash as B64 | Uint8Array) };
  }
  return null;
}

/**
 * True for a commit Holochain refused only because its validation needs a record this conductor
 * cannot fetch as valid yet ("DepMissingFromDht"; Holochain says it "may be retried"). Typically
 * the record was published seconds ago, for instance by a host who has just come back online. The
 * same commit succeeds once the record has propagated (suite 14, INT 2).
 */
export function isTransientCommitError(e: unknown): boolean {
  return /DepMissingFromDht|could not be completed but may be retried/i.test(e instanceof Error ? e.message : String(e));
}

/**
 * True for a commit refused because another write landed on the same source chain first ("the
 * source chain head has moved"). Nothing was written. On a Unyt cell this happens when a receipt
 * is being collected for one booking while the guest checks out of another.
 */
export function isHeadMovedError(e: unknown): boolean {
  return /source chain head has moved|HeadMoved/i.test(e instanceof Error ? e.message : String(e));
}

/** Retries a Unyt write refused only by a transient missing dependency or a moved chain head. */
export const isRetryableUnytWrite = (e: unknown) => isTransientCommitError(e) || isHeadMovedError(e);

/**
 * A HomesDemo zome call refused for the same reasons: nothing was committed. Since private
 * messaging, an agent's own conductor writes to its HomesDemo chain in the background (delivery
 * receipts and read markers while syncing conversations), so any write by the person can find
 * the head moved and is retried.
 */
export const isRetryableHomesDemoWrite = isRetryableUnytWrite;

/**
 * True for a HomesDemo write the coordinator refused because a record it builds on has not
 * reached this conductor yet: the listing a guest just found ("Listing not found"), a booking
 * request or the host's acceptance still propagating. The coordinator returns these before it
 * writes anything, and a zome call that returns an error commits nothing, so repeating the call
 * cannot write twice. A transport timeout is never matched: its outcome is unknown.
 *
 * "Listing not found" is also what a listing that does not exist gives; the retry is bounded
 * (`homesDemoRetryPolicy`) and the original error is returned when it runs out.
 */
export function isMissingDependencyError(e: unknown): boolean {
  const m = e instanceof Error ? e.message : String(e);
  if (/timed? ?out|timeout/i.test(m)) return false;
  return /not found \(it may not have reached this node yet\)|Listing not found|not visible yet; try again shortly|still synchronising; try again shortly/i.test(m);
}

/**
 * How a HomesDemo zome call is retried (UI and Node clients alike). Every policy only repeats a
 * call that committed nothing:
 *   - a background write (syncing, scheduled deliveries): a moved chain head or a missing
 *     validation dependency, for 5 s; the next poll tries again anyway;
 *   - a write the person made: the same, or a record it needs that has not arrived yet
 *     (`isMissingDependencyError`), for 30 s;
 *   - a read: a moved head or missing validation dependency only, for 30 s, so that a page's
 *     poll never waits on a record that is simply not there.
 */
export function homesDemoRetryPolicy(fn: string): { timeoutMs: number; isTransient: (e: unknown) => boolean } {
  if (HOMESDEMO_BACKGROUND_WRITES.has(fn)) return { timeoutMs: 5_000, isTransient: isRetryableHomesDemoWrite };
  if (HOMESDEMO_WRITES.has(fn)) return { timeoutMs: 30_000, isTransient: e => isRetryableHomesDemoWrite(e) || isMissingDependencyError(e) };
  return { timeoutMs: 30_000, isTransient: isRetryableHomesDemoWrite };
}

/**
 * Runs a commit, retrying it while it fails with a transient missing dependency, for up to
 * `timeoutMs` (backing off from 0.5 s to 5 s). Any other error is thrown at once. `isTransient`
 * widens what is retried; it must only accept errors for which nothing was committed.
 */
export async function retryTransientCommit<T>(
  commit: () => Promise<T>,
  opts: { timeoutMs?: number; sleep?: (ms: number) => Promise<void>; now?: () => number; isTransient?: (e: unknown) => boolean } = {},
): Promise<{ value: T; attempts: number }> {
  const { timeoutMs = 60_000, sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms)), now = Date.now, isTransient = isTransientCommitError } = opts;
  const t0 = now();
  for (let attempts = 1, delay = 500; ; attempts++, delay = Math.min(delay * 2, 5_000)) {
    try {
      return { value: await commit(), attempts };
    } catch (e) {
      if (!isTransient(e) || now() - t0 + delay > timeoutMs) throw e;
      await sleep(delay);
    }
  }
}

/**
 * The guest's payment is parked on Unyt, but HomesDemo could not record `PaymentAuthorised`. The
 * money is safe: the executor finds the parked payment by its agreement and locks it, and
 * `resumeAuthorisation` records it later. Never pay again in response to this error.
 */
export class PaymentNotRecordedError extends Error {
  readonly agreement: B64;
  readonly spend: B64;
  readonly reason: unknown;
  constructor(agreement: B64, spend: B64, reason: unknown) {
    super(
      'Your payment is in escrow, but this booking could not record it yet ' +
        `(${reason instanceof Error ? reason.message : String(reason)}). Do not pay again: the escrow service will still lock it, ` +
        'and "Resume payment" records it on the booking.',
    );
    this.name = 'PaymentNotRecordedError';
    this.agreement = agreement;
    this.spend = spend;
    this.reason = reason;
  }
}

/**
 * Guest: creates the booking's escrow agreement on Unyt (from the host-signed terms), parks the
 * total on it, and records `PaymentAuthorised` on HomesDemo. Safe to retry after an interruption
 * at any step: an existing agreement is reused, and a payment already parked on it is recorded
 * instead of being made a second time. (A deliberate top-up after `PaymentFailed` parks again.)
 */
export async function authorisePayment(
  ctx: EscrowContext,
  view: BookingPaymentView,
  service: EscrowService,
  /**
   * The terms the guest reviewed (by default, `view`'s). Payment is refused if the booking's
   * current signed terms are not exactly these: a stale screen never authorises other terms.
   */
  reviewed: { terms_hash: ActionHash | B64; total: string } = { terms_hash: view.terms_hash, total: view.terms.total },
) {
  if (b64(ctx.hh.myPubKey) !== b64(view.guest)) throw new Error('Only the guest can pay for this booking');
  const current = await ctx.hh.getBookingPayment(view.request_hash);
  if (!current) throw new Error("This booking's payment terms are not visible yet");
  if (b64(current.terms_hash) !== b64(reviewed.terms_hash) || !amountEq(current.terms.total, reviewed.total) || b64(current.terms_hash) !== b64(view.terms_hash)) {
    throw new Error('The signed terms differ from the ones you reviewed. Review the current terms before paying.');
  }
  const pricing = pricingOf(current);
  if (pricing !== 'Itemised' && pricing !== 'Legacy') {
    throw new Error(
      pricing === 'Unknown'
        ? "This booking's price breakdown has not synchronised yet; try again in a moment"
        : `Refusing to pay: the price breakdown contradicts the signed terms (${(current.quote_problems ?? []).join('; ')})`,
    );
  }
  if (pricing === 'Itemised') {
    // The quote must be what the listing revision it names actually prices (a later listing
    // change does not matter: the revision is immutable).
    const check = await ctx.hh.verifyBookingQuote(view.request_hash);
    if (check.problems.length) throw new Error(`Refusing to pay: ${check.problems.join('; ')}`);
  }
  view = current;
  if (view.state.payment_status !== 'Unpaid' && view.state.payment_status !== 'PaymentFailed') {
    throw new Error(`This booking's payment is already ${view.state.payment_status}`);
  }
  if (isV2Terms(view.terms) !== (service.escrow_version === 2)) {
    throw new Error('Refusing to pay: this escrow service runs a different escrow template than these terms');
  }
  // v2: a payment must start at least 2 minutes before the deadline, so it can lock before
  // lock_deadline (the 10-minute grace absorbs propagation, not a late start).
  const startBy = view.terms.payment_deadline - (isV2Terms(view.terms) ? PAYMENT_START_MARGIN_MICROS : 0);
  if (Date.now() * 1000 > startBy) throw new Error('[PAYMENT_TOO_LATE_TO_START] The payment deadline has passed; this reservation expired');
  let agreement = await findOwnAgreement(ctx, view);
  if (!agreement) agreement = await ctx.unyt.createSmartAgreement(buildEscrowAgreement(view, service.code_template));
  const sa = await ctx.unyt.getSmartAgreement(agreement);
  const problems = verifyEscrowAgreement(view, sa, service.code_template);
  if (problems.length) throw new Error(`Refusing to pay into a mismatched agreement: ${problems.join('; ')}`);
  if (view.state.payment_status === 'Unpaid') {
    const orphan = await findOrphanPayment(ctx, view);
    if (orphan && orphan.agreement === agreement) {
      const { attempts } = await retryTransientCommit(() => ctx.hh.recordEvent(view.request_hash, { PaymentAuthorised: { unyt_agreement: agreement, unyt_spend: orphan.spend } }));
      return { agreement, spend: orphan.spend, resumed: true, recordAttempts: attempts };
    }
  }
  // A refused commit wrote nothing, so retrying it cannot park the payment twice.
  const { value: spend } = await retryTransientCommit(
    () =>
      ctx.unyt.createParkedSpend({
        ea_id: agreement,
        ct_role_id: 'guest_spender',
        amount: { [String(view.terms.unit_index)]: view.terms.total },
        executor: view.terms.executor,
        spender_payload: { booking_ref: b64(view.request_hash) },
      }),
    { timeoutMs: 30_000, isTransient: isRetryableUnytWrite },
  );
  // The money is parked from here on: a failure to record it must say so, never invite a second payment.
  try {
    const { attempts } = await retryTransientCommit(() => ctx.hh.recordEvent(view.request_hash, { PaymentAuthorised: { unyt_agreement: agreement, unyt_spend: b64(spend) } }));
    return { agreement, spend: b64(spend), resumed: false, recordAttempts: attempts };
  } catch (e) {
    throw new PaymentNotRecordedError(agreement, b64(spend), e);
  }
}

export type SignalKind = 'checkout' | 'cancel' | 'dispute';
/** v2 template only: deposit inspection (docs/BOOKING_AGREEMENTS_V2.md §6). */
export type SignalKindV2 = SignalKind | 'release_deposit' | 'claim_deposit' | 'accept_claim';
/** Mirrors `DEPOSIT_CLAIM_CATEGORIES` in agreement_v2.rs. */
export const DEPOSIT_CLAIM_CATEGORIES = ['damage', 'missing_items', 'extra_cleaning', 'rule_breach', 'other'] as const;
export type DepositClaimCategory = (typeof DEPOSIT_CLAIM_CATEGORIES)[number];

/**
 * Guest or host: parks a signed instruction on the escrow agreement for the executor to act on,
 * and records the matching HomesDemo event where there is one.
 */
/**
 * `reason` is free text for the other participant. It goes only into the booking's private
 * conversation (sealed by the HomesDemo coordinator); the executor and the Unyt network never
 * see it. For a dispute, `category` (one of DISPUTE_CATEGORIES) is the only public part; without
 * one the public record says "other".
 */
export async function sendEscrowSignal(
  ctx: EscrowContext,
  view: BookingPaymentView,
  kind: SignalKindV2,
  reason = '',
  category?: string,
  /** claim_deposit only: the amount claimed, at most the deposit. */
  claimAmount?: string,
) {
  const me = b64(ctx.hh.myPubKey);
  const role = me === b64(view.guest) ? 'guest' : me === b64(view.host) ? 'host' : null;
  if (!role) throw new Error('Only the guest or the host can instruct this escrow');
  const v2Kinds: SignalKindV2[] = ['release_deposit', 'claim_deposit', 'accept_claim'];
  if (v2Kinds.includes(kind)) {
    if (!isV2Terms(view.terms)) throw new Error('This booking has no deposit inspection (v1 terms)');
    const hostOnly = kind !== 'accept_claim';
    if ((role === 'host') !== hostOnly) throw new Error(hostOnly ? 'Only the host can release or claim the deposit' : 'Only the guest can accept a deposit claim');
  }
  let claim: { amount: string; category: DepositClaimCategory } | null = null;
  if (kind === 'claim_deposit') {
    const c = (category ?? 'other') as DepositClaimCategory;
    if (!DEPOSIT_CLAIM_CATEGORIES.includes(c)) throw new Error(`Unknown deposit claim category ${category}`);
    if (!claimAmount || toMicros(claimAmount) <= 0n || toMicros(claimAmount) > toMicros(view.terms.deposit)) {
      throw new Error(`[CLAIM_TOO_LARGE] A deposit claim must be more than 0 and at most the deposit (${view.terms.deposit})`);
    }
    if (Date.now() * 1000 > view.terms.v2!.inspection_ends) throw new Error('[INSPECTION_OVER] The inspection window has ended; the deposit is returned to the guest');
    claim = { amount: fromMicros(toMicros(claimAmount)), category: c };
  }
  const agreement = view.state.unyt_agreement;
  if (!agreement) throw new Error('This booking has no escrow agreement yet');
  await retryTransientCommit(
    () =>
      ctx.unyt.createParkedData({
        ea_id: agreement,
        ct_role_id: `${role}_signal`,
        executor: view.terms.executor,
        // Unyt reads a ProvidedBy data input from the payload key named like the input. The free
        // text reason is never put here: parked data and the agreement's state are public on the
        // Unyt network. HomesDemo seals it into the booking's private conversation below.
        data: { [`${role}_instruction`]: { kind, booking_ref: b64(view.request_hash), ...(claim ?? {}) } },
      }),
    { timeoutMs: 30_000, isTransient: isRetryableUnytWrite },
  );
  // The parked signal is the instruction the escrow acts on. The HomesDemo record only mirrors it
  // for the booking timeline (a cancellation shows as pending until the executor's outcome), and
  // is refused while this agent's view still lags the escrow. A failed mirror can be re-sent:
  // record_escrow_cancellation is idempotent and stays open to the cancelling party.
  let mirrored = true;
  try {
    const opts = { timeoutMs: 30_000 };
    if (kind === 'checkout') await retryTransientCommit(() => ctx.hh.recordEvent(view.request_hash, 'CheckedOut'), opts);
    if (kind === 'dispute') {
      const disputed = category
        ? { DisputeOpened: { reason: category } }
        : { DisputeOpened: { reason } };
      await retryTransientCommit(() => ctx.hh.recordEvent(view.request_hash, disputed, category ? reason : ''), opts);
    }
    if (kind === 'cancel') await retryTransientCommit(() => ctx.hh.recordEscrowCancellation(view.request_hash, reason || null), opts);
    if (kind === 'release_deposit') await retryTransientCommit(() => ctx.hh.recordEvent(view.request_hash, 'DepositReleased'), opts);
    if (kind === 'claim_deposit') await retryTransientCommit(() => ctx.hh.recordEvent(view.request_hash, { DepositClaimed: claim! }, reason), opts);
    if (kind === 'accept_claim') await retryTransientCommit(() => ctx.hh.recordEvent(view.request_hash, 'DepositClaimAccepted'), opts);
  } catch {
    mirrored = false;
  }
  return { mirrored };
}

/** What one receipt-collection pass did, RAVE by RAVE. */
export interface CollectionResult {
  /** RAVEs this pass wrote the receipt for. */
  collected: UnytTransaction[];
  /** RAVEs asked for that were already collected (by another pass, tab or device) when this pass ran. */
  already: B64[];
  /** RAVEs whose receipt failed and are still waiting to be collected. */
  failed: { tx: UnytTransaction; error: string }[];
}

// One collection per RAVE at a time for each Unyt client: a second pass in the same app (the
// booking's escrow panel and the wallet's collect button, say) waits for the first instead of
// writing a second receipt. Across clients, Unyt's own check applies (docs/WALLET_UI.md).
const collecting = new WeakMap<object, Map<B64, Promise<'collected' | 'already'>>>();

/**
 * Collects (writes the receipt for) incoming escrow payouts addressed to this agent: every one,
 * or those `select` picks. The only code path that writes HomesDemo receipts. Idempotent: a RAVE
 * is offered for collection only while Unyt still lists it as incoming, and a failed receipt is
 * counted as already collected only if a fresh read shows it is no longer incoming; nothing is
 * inferred from error wording.
 */
export async function collectIncoming(
  unyt: UnytClient,
  opts: {
    select?: (tx: UnytTransaction) => boolean;
    ids?: Iterable<B64>;
    note?: string;
    onProgress?: (done: number, total: number, id: B64) => void;
  } = {},
): Promise<CollectionResult> {
  const note = opts.note ?? 'HomesDemo booking payout';
  const wanted = opts.ids ? new Set(opts.ids) : null;
  const incoming = await unyt.getIncomingRaves();
  const byId = new Map<B64, UnytTransaction>();
  for (const tx of incoming) {
    const id = asB64(tx.id);
    if ((!opts.select || opts.select(tx)) && (!wanted || wanted.has(id))) byId.set(id, tx);
  }
  const result: CollectionResult = { collected: [], already: wanted ? [...wanted].filter(id => !byId.has(id)) : [], failed: [] };
  let inFlight = collecting.get(unyt);
  if (!inFlight) collecting.set(unyt, (inFlight = new Map()));
  let n = 0;
  for (const [id, tx] of byId) {
    opts.onProgress?.(++n, byId.size, id);
    let run = inFlight.get(id);
    if (run) {
      // Another pass in this app is collecting it: its outcome is this RAVE's outcome.
      try {
        await run;
        result.already.push(id);
      } catch (e) {
        result.failed.push({ tx, error: errorText(e) });
      }
      continue;
    }
    run = (async () => {
      try {
        await unyt.createReceiptFromRave(tx.id, note);
        return 'collected' as const;
      } catch (e) {
        const still = (await unyt.getIncomingRaves().catch(() => null))?.some(t => asB64(t.id) === id);
        if (still === false) return 'already' as const;
        throw e;
      }
    })();
    inFlight.set(id, run);
    try {
      if ((await run) === 'collected') result.collected.push(tx);
      else result.already.push(id);
    } catch (e) {
      result.failed.push({ tx, error: errorText(e) });
    } finally {
      inFlight.delete(id);
    }
  }
  return result;
}

/** Collects every escrow payout addressed to this agent into its Unyt ledger; throws if one fails. */
export async function collectPayouts(unyt: UnytClient): Promise<B64[]> {
  const r = await collectIncoming(unyt);
  if (r.failed.length) throw new Error(r.failed[0].error);
  return r.collected.map(tx => asB64(tx.id));
}

/**
 * Reads the authoritative escrow history for a booking from Unyt (every RAVE of its agreement,
 * oldest first), verified against the terms. Anyone on the network can run this.
 */
export async function escrowHistory(
  unyt: UnytClient,
  view: BookingPaymentView,
  agreement: B64 | null = view.state.unyt_agreement,
): Promise<(EscrowExecution & { problems: string[] })[]> {
  if (!agreement) return [];
  const txs = await unyt.call<UnytTransaction[]>('get_raves_for_smart_agreement', raw(agreement));
  const executor = b64(view.terms.executor);
  return txs
    .map(tx => {
      const ex = readEscrowExecution(tx);
      if (!ex) return null;
      const problems = verifyExecution(view, ex);
      // Unyt only accepts RAVEs by the agreement's executor; checking it here also catches a RAVE
      // of some other agreement being passed off as this booking's.
      const author = tx.creator ? b64(tx.creator as B64 | Uint8Array) : null;
      if (author && author !== executor) problems.push(`RAVE was authored by ${author.slice(0, 12)}…, not the booking's executor`);
      return { ...ex, problems };
    })
    .filter((x): x is EscrowExecution & { problems: string[] } => !!x)
    .sort((a, b) => a.timestamp - b.timestamp);
}

// ── Executor ────────────────────────────────────────────────────────────────────────────────

export interface ExecutorContext extends EscrowContext {
  service: EscrowService;
  /**
   * Every service this executor runs, by base64 service hash (e.g. its v1 and v2 services). A
   * booking is checked against the service its terms name; `service` is the fallback.
   */
  services?: Map<B64, EscrowService>;
  log?: (msg: string) => void;
}

const failureRecorded = (view: BookingPaymentView, reason: string) =>
  view.events.some(e => typeof e.event.kind === 'object' && 'ExecutionFailed' in e.event.kind && e.event.kind.ExecutionFailed.reason === reason);

/** Outcomes after which the escrow holds nothing; only a late payment can still arrive. */
export const CLOSED_OUTCOMES: ReadonlySet<string> = new Set([
  'settled',
  'dispute_resolved',
  'host_cancelled_full_refund',
  'guest_cancelled_full_refund',
  'guest_cancelled_late',
  'expired',
  'cancelled_before_confirmation',
  'late_payment_returned',
  'deposit_released',
  'deposit_claim_settled',
  'deposit_dispute_resolved',
]);

/** What one executor pass did for one booking. `outcome` is set for each RAVE it recorded. */
export interface ExecutorResult {
  booking: B64;
  agreement?: B64 | null;
  action:
    | 'recorded'
    | 'executed'
    | 'idle'
    | 'refused'
    | 'retry_scheduled'
    | 'skipped_backoff'
    | 'skipped_closed'
    | 'verification_failed'
    | 'discovered_orphan_payment'
    | 'error';
  outcome?: string;
  rave?: B64;
  error?: string;
  error_class?: ErrorClass;
  attempts?: number;
  next_retry_at?: number;
  /** Retries used up: shown as needing a person. The work is still re-derived on every pass. */
  exhausted?: boolean;
}

export interface ExecutorPassOptions {
  /** Dispute awards to apply, by booking (base64 request hash) → host amount. */
  resolutions?: Map<string, string>;
  /** Bounded retries with backoff, per booking. Without one, every pass tries everything. */
  retries?: RetryTracker;
}

/**
 * Executor: bookings that name this executor but have no `PaymentAuthorised` event, matched to an
 * agreement on Unyt with payments parked to this executor. Their guest's client stopped between
 * parking and recording; the parked money is real and only this executor can act on it.
 */
async function discoverOrphanAgreements(ctx: ExecutorContext, views: BookingPaymentView[]): Promise<Map<B64, B64>> {
  const found = new Map<B64, B64>();
  const unknown = new Set(views.filter(v => !v.state.unyt_agreement).map(v => b64(v.request_hash)));
  if (!unknown.size) return found;
  const grouped = await ctx.unyt.call<UnytTransaction[]>('get_requests_to_execute_agreements', { input: [] });
  for (const g of grouped) {
    const agreement = b64(g.id);
    const sa = await ctx.unyt.getSmartAgreement(agreement).catch(() => null);
    const ref = sa ? /^HoloHomes booking (\S+)$/.exec(sa.title)?.[1] : undefined;
    if (ref && unknown.has(ref)) found.set(ref, agreement);
  }
  return found;
}

/**
 * One pass of the HomesDemo escrow executor over every booking that names it. Safe to run at any
 * time, any number of times, and after any crash. For each booking with an escrow agreement:
 *
 *  1. re-read the agreement from Unyt and refuse a mismatched one;
 *  2. **reconcile first**: record every RAVE Unyt already holds that HomesDemo lacks, so work that
 *     already ran is never mistaken for work still to do;
 *  3. run the agreement unless it is closed with nothing parked — the script decides what is due,
 *     and Unyt refuses a run that reuses a consumed payment or signal;
 *  4. reconcile again, recording the new RAVE.
 *
 * It keeps no state of its own beyond an optional retry schedule.
 */
export async function runExecutorPass(ctx: ExecutorContext, opts: ExecutorPassOptions = {}): Promise<ExecutorResult[]> {
  const log = ctx.log ?? (() => {});
  const results: ExecutorResult[] = [];
  const views = await ctx.hh.getEscrowWork();
  let orphans = new Map<B64, B64>();
  try {
    orphans = await discoverOrphanAgreements(ctx, views);
  } catch (e) {
    log(`orphan discovery failed, will retry: ${errorText(e)}`);
  }
  for (const view of views) {
    const booking = b64(view.request_hash);
    const agreement = view.state.unyt_agreement ?? orphans.get(booking) ?? null;
    if (!agreement) continue;
    if (!view.state.unyt_agreement) results.push({ booking, agreement, action: 'discovered_orphan_payment' });
    if (opts.retries && !opts.retries.due(booking)) {
      const r = opts.retries.get(booking);
      results.push({ booking, agreement, action: 'skipped_backoff', attempts: r?.attempts, next_retry_at: r?.nextAt, error: r?.lastError });
      continue;
    }
    const known = new Set(
      view.events.flatMap(e => (typeof e.event.kind === 'object' && 'EscrowExecuted' in e.event.kind ? [e.event.kind.EscrowExecuted.unyt_rave] : [])),
    );
    try {
      const sa = await ctx.unyt.getSmartAgreement(agreement);
      const service = ctx.services?.get(b64(view.terms.escrow_service_hash)) ?? ctx.service;
      const problems = verifyEscrowAgreement(view, sa, service.code_template);
      if (problems.length) {
        if (!failureRecorded(view, problems.join('; '))) await ctx.hh.recordEvent(view.request_hash, { ExecutionFailed: { reason: problems.join('; ') } });
        results.push({ booking, agreement, action: 'verification_failed', error: problems.join('; '), error_class: 'terminal' });
        continue;
      }
      // 2. What already happened is recorded before anything is run again.
      const before = await reconcile(ctx, view, results, { agreement, known });
      const latest = before.at(-1)?.outcome ?? view.state.last_outcome;
      // 3. Run, unless the escrow is closed and nothing new is parked for it.
      const parked = await ctx.unyt.call<UnytTransaction[]>('get_parked_links_by_ea', raw(agreement));
      const award = opts.resolutions?.get(booking);
      if (latest && CLOSED_OUTCOMES.has(latest) && parked.length === 0) {
        results.push({ booking, agreement, action: 'skipped_closed', outcome: latest });
      } else {
        try {
          const [rave, hash] = await ctx.unyt.executeRave({
            ea_id: agreement,
            global_definition: service.global_definition,
            executor_inputs: award !== undefined ? { resolution_host_amount: award } : {},
          });
          const cv = (rave.output.computed_values ?? {}) as Record<string, string>;
          log(`${booking}: executed ${cv.outcome} (${b64(hash)})`);
          results.push({ booking, agreement, action: 'executed', rave: b64(hash) });
        } catch (e) {
          const text = errorText(e);
          const cls = classifyError(e);
          if (cls === 'idle') {
            results.push({ booking, agreement, action: 'idle' });
          } else if (cls === 'script_refusal') {
            // A refusal by the escrow script itself is a fact about this booking worth showing to
            // guest and host (e.g. an under-payment), recorded once.
            log(`${booking}: execution refused: ${text}`);
            const reason = /escrow: [^"\\]*/.exec(text)?.[0];
            if (reason && !failureRecorded(view, reason)) await ctx.hh.recordEvent(view.request_hash, { ExecutionFailed: { reason } });
            results.push({ booking, agreement, action: 'refused', error: reason ?? text, error_class: cls });
          } else {
            throw e;
          }
        }
      }
      // 4. Record the run just made (or one a concurrent run made).
      await reconcile(ctx, view, results, { agreement, known });
      opts.retries?.succeeded(booking);
    } catch (e) {
      const text = errorText(e);
      const cls = classifyError(e);
      if (opts.retries && cls !== 'terminal') {
        const r = opts.retries.failed(booking, e);
        log(`${booking}: ${cls} failure (attempt ${r.attempts}${r.exhausted ? ', retries exhausted' : ''}): ${text}`);
        results.push({ booking, agreement, action: 'retry_scheduled', error: text, error_class: cls, attempts: r.attempts, next_retry_at: r.nextAt, exhausted: r.exhausted });
      } else {
        log(`${booking}: ${text}`);
        results.push({ booking, agreement, action: 'error', error: text, error_class: cls });
      }
    }
  }
  return results;
}

/**
 * Records on HomesDemo every escrow RAVE that Unyt holds and HomesDemo does not. Idempotent: one
 * event per RAVE (the coordinator also returns the existing event for a RAVE recorded before), and
 * a RAVE that does not match the terms is never recorded. Moves no money. Returns the verified
 * history it read.
 */
export async function reconcile(
  ctx: EscrowContext,
  view: BookingPaymentView,
  results: { booking: B64; outcome?: string; action?: string; rave?: B64 }[] = [],
  opts: { agreement?: B64 | null; known?: Set<string> } = {},
) {
  const known =
    opts.known ??
    new Set(view.events.flatMap(e => (typeof e.event.kind === 'object' && 'EscrowExecuted' in e.event.kind ? [e.event.kind.EscrowExecuted.unyt_rave] : [])));
  const history = await escrowHistory(ctx.unyt, view, opts.agreement ?? view.state.unyt_agreement);
  for (const ex of history) {
    if (known.has(ex.rave)) continue;
    if (ex.problems.length) throw new Error(`RAVE ${ex.rave} does not match the terms: ${ex.problems.join('; ')}`);
    await ctx.hh.recordEvent(view.request_hash, {
      EscrowExecuted: {
        unyt_rave: ex.rave,
        outcome: ex.outcome,
        paid_host: ex.paid_host,
        paid_guest: ex.paid_guest,
        paid_fee: ex.paid_fee,
        locked: ex.locked,
      },
    });
    known.add(ex.rave);
    results.push({ booking: b64(view.request_hash), outcome: ex.outcome, action: 'recorded', rave: ex.rave });
  }
  return history;
}

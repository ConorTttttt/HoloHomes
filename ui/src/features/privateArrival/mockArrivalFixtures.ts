/**
 * Deterministic mock-only arrival fixtures for development previews and Playwright mock tests.
 * Never used in live Holochain sessions (`isHolochainLauncherEnv()`).
 */
import type { ActionHash, AgentPubKey, BookingView, HcRecord } from '../../adapters/HoloHomesAdapter';
import type { MockHolochainAdapter } from '../../adapters/MockHolochainAdapter';
import { EMPTY_PRIVATE_DETAILS } from '../../adapters/privateLocation';
import { HOST_AGENTS, MY_AGENT_PUBKEY, type PersistedMockState } from '../../adapters/seedData';
import type { BookingLifecycle, LifecycleStatus } from '../../lib/bookingLifecycle';

export type MockArrivalScenarioId =
  | 'guest-all-states'
  | 'guest-correction'
  | 'guest-offline-host'
  | 'host-sharing-states';

const HOUR_US = 3_600_000_000;
const DAY_US = 24 * HOUR_US;

function makeReqRecord<T>(hash: ActionHash, author: AgentPubKey, tsUs: number, entry: T): HcRecord<T> {
  return {
    signed_action: { hashed: { hash, content: { author, timestamp: tsUs } } },
    entry: { Present: entry },
  };
}

function makeLifecycle(
  status: LifecycleStatus,
  checkIn: number,
  checkOut: number,
  opts?: {
    escrow?: BookingLifecycle['escrow'];
    paymentStatus?: BookingLifecycle['payment_status'];
    canCancel?: boolean;
    canReview?: boolean;
  },
): BookingLifecycle {
  const now = Date.now() * 1000;
  return {
    status,
    payment_status: opts?.paymentStatus ?? null,
    escrow: opts?.escrow ?? 'NotApplicable',
    last_outcome: status === 'Confirmed' || status === 'CheckedIn' ? 'locked' : null,
    viewer: 'Guest',
    cancelled_by: status === 'Cancelled' ? 'Guest' : null,
    accepted_response_hash:
      status === 'Requested' || status === 'Withdrawn' || status === 'Declined' ? null : 'uhCkkFixtureAcc01',
    holds_dates: status === 'Confirmed' || status === 'CheckedIn' || status === 'AcceptedNoEscrow',
    payment_required: status === 'AwaitingPayment',
    stay_confirmed:
      status === 'Confirmed' ||
      status === 'CheckedIn' ||
      status === 'AcceptedNoEscrow' ||
      status === 'Completed',
    stay_completed: status === 'Completed',
    synchronising: status === 'Synchronising',
    awaiting_executor: false,
    awaiting_executor_since: null,
    executor_delayed: false,
    deadlines: {
      check_in: checkIn,
      check_out: checkOut,
      payment_deadline: now + 2 * DAY_US,
      free_cancellation_until: checkIn - DAY_US,
      host_settle_after: checkOut + DAY_US,
      review_opens_at: checkOut,
    },
    actions: {
      can_withdraw: status === 'Requested',
      can_respond: false,
      can_cancel: Boolean(opts?.canCancel),
      can_escrow_cancel: false,
      can_pay: status === 'AwaitingPayment',
      can_check_in: false,
      can_check_out: false,
      can_dispute: false,
      can_review: Boolean(opts?.canReview),
    },
    review: {
      eligible: Boolean(opts?.canReview),
      reason: opts?.canReview ? null : 'Reviews open after check-out.',
      already_reviewed: false,
    },
    cancellation: null,
    evaluated_at: now,
  };
}

function addBooking(
  state: PersistedMockState,
  opts: {
    hash: ActionHash;
    guest: AgentPubKey;
    listingHash: ActionHash;
    checkIn: number;
    checkOut: number;
    decision: 'Accepted' | 'Declined' | 'Cancelled' | null;
    note?: string;
    message: string;
    lifecycle?: BookingLifecycle;
  },
) {
  const now = Date.now() * 1000;
  const req = {
    listing_hash: opts.listingHash,
    check_in: opts.checkIn,
    check_out: opts.checkOut,
    guests: 2,
    message: opts.message,
  };
  const view: BookingView = {
    request_hash: opts.hash,
    request_record: makeReqRecord(opts.hash, opts.guest, now - 3 * DAY_US, req),
    request: req,
    response_hash: opts.decision ? `res-${opts.hash}` : null,
    response: opts.decision
      ? { request_hash: opts.hash, decision: opts.decision, note: opts.note ?? '' }
      : null,
  };
  state.bookings = state.bookings.filter((b) => b.request_hash !== opts.hash);
  state.bookings.unshift(view);
  if (opts.lifecycle) {
    (state.mockLifecycleOverrides ??= {})[opts.hash] = opts.lifecycle;
  }
}

export function applyMockArrivalScenario(
  adapter: MockHolochainAdapter,
  scenario: MockArrivalScenarioId,
): void {
  const now = Date.now() * 1000;

  adapter.applyMockStateMutator((state) => {
    const principeReal = 'uhCkkLisbonPrincipeTerrace0000000000000000002';
    const chiado = 'uhCkkLisbonChiadoStudio0000000000000000000003';
    const estrela = 'uhCkkLisbonEstrelaGarden000000000000000000004';
    const selfLoft = 'uhCkkLisbonAlfamaLoft000000000000000000000001';

    // Ensure Chiado and Estrela have fictional demo private details for multi-booking scenarios
    const ensureProp = (
      hash: ActionHash,
      host: AgentPubKey,
      street: string,
      num: string,
      postcode: string,
      code: string,
      addressRelease: 'OnConfirmation' | { HoursBeforeCheckIn: number } = 'OnConfirmation',
      accessHours = 48,
    ) => {
      const listing = state.listings.find((l) => l.listing_hash === hash);
      if (!listing) return;
      const existing = state.privateProperties?.[hash];
      (state.privateProperties ??= {})[hash] = {
        host,
        public_cell: listing.listing.h3_cell,
        exact_location: existing?.exact_location ?? listing.listing.location,
        details: {
          ...EMPTY_PRIVATE_DETAILS,
          street_address: street,
          property_number: num,
          unit: 'Floor 2',
          postcode,
          locality: 'Lisbon',
          country: 'Portugal',
          parking_instructions: 'Demo garage at Largo Fictício, level -1.',
          directions: 'Walk 4 minutes east from the fictional tram stop.',
          arrival_instructions: 'Check-in from 15:00 · Check-out by 11:00.',
          address_release: addressRelease,
        },
        version: existing?.version ?? 1,
        materialVersion: existing?.materialVersion ?? 1,
        changes: existing?.changes ?? [],
        updated_at: now - DAY_US,
        access: {
          access_instructions: `Key collection: Side lockbox\nDoor code: ${code}\nKey safe code: DEMO-8821\nAdditional access instructions: Turn key twice to the right.`,
          release_hours_before_check_in: accessHours,
          updated_at: now - DAY_US,
        },
      };
    };

    ensureProp(chiado, HOST_AGENTS.mateo, 'Rua Fictícia do Chiado (Demo)', '42', '1200-000', 'DEMO-3190#');
    ensureProp(estrela, HOST_AGENTS.inês, 'Avenida Exemplo da Estrela (Demo)', '7', '1200-001', 'DEMO-6044*');

    if (scenario === 'guest-all-states') {
      // 1. Confirmed active stay (within 48h): both address AND access codes delivered
      addBooking(state, {
        hash: 'uhCkkMockActiveStay00000000000000000000001',
        guest: MY_AGENT_PUBKEY,
        listingHash: principeReal,
        checkIn: now + 12 * HOUR_US,
        checkOut: now + 4 * DAY_US,
        decision: 'Accepted',
        note: 'Escrow locked and arrival details ready.',
        message: 'Arriving this afternoon!',
        lifecycle: makeLifecycle('Confirmed', now + 12 * HOUR_US, now + 4 * DAY_US, {
          escrow: 'Escrow',
          paymentStatus: 'FundsLocked',
          canCancel: true,
        }),
      });
      // 2. Confirmed upcoming stay (10 days ahead): address delivered, access scheduled for 48h before check-in
      addBooking(state, {
        hash: 'uhCkkMockUpcomingStay000000000000000000002',
        guest: MY_AGENT_PUBKEY,
        listingHash: chiado,
        checkIn: now + 10 * DAY_US,
        checkOut: now + 14 * DAY_US,
        decision: 'Accepted',
        note: 'Confirmed via escrow.',
        message: 'Looking forward to next week.',
        lifecycle: makeLifecycle('Confirmed', now + 10 * DAY_US, now + 14 * DAY_US, {
          escrow: 'Escrow',
          paymentStatus: 'FundsLocked',
          canCancel: true,
        }),
      });
      // 3. Accepted but unpaid escrow booking (AwaitingPayment): nothing shared
      addBooking(state, {
        hash: 'uhCkkMockAwaitingPay0000000000000000000003',
        guest: MY_AGENT_PUBKEY,
        listingHash: estrela,
        checkIn: now + 16 * DAY_US,
        checkOut: now + 19 * DAY_US,
        decision: 'Accepted',
        note: 'Please lock escrow within 48 hours.',
        message: 'Ready to pay.',
        lifecycle: makeLifecycle('AwaitingPayment', now + 16 * DAY_US, now + 19 * DAY_US, {
          escrow: 'Escrow',
          paymentStatus: 'Unpaid',
        }),
      });
      // 4. Delayed delivery / Synchronising
      addBooking(state, {
        hash: 'uhCkkMockSyncStay0000000000000000000000004',
        guest: MY_AGENT_PUBKEY,
        listingHash: chiado,
        checkIn: now + 20 * DAY_US,
        checkOut: now + 22 * DAY_US,
        decision: 'Accepted',
        message: 'Syncing records.',
        lifecycle: makeLifecycle('Synchronising', now + 20 * DAY_US, now + 22 * DAY_US, {
          escrow: 'Unknown',
        }),
      });
      // 5. Cancelled after confirmation
      addBooking(state, {
        hash: 'uhCkkMockCancelled000000000000000000000005',
        guest: MY_AGENT_PUBKEY,
        listingHash: principeReal,
        checkIn: now + 24 * DAY_US,
        checkOut: now + 27 * DAY_US,
        decision: 'Cancelled',
        note: 'Cancelled by guest.',
        message: 'Need to reschedule.',
        lifecycle: makeLifecycle('Cancelled', now + 24 * DAY_US, now + 27 * DAY_US),
      });
      // 6. Expired booking
      addBooking(state, {
        hash: 'uhCkkMockExpired00000000000000000000000006',
        guest: MY_AGENT_PUBKEY,
        listingHash: estrela,
        checkIn: now + 28 * DAY_US,
        checkOut: now + 30 * DAY_US,
        decision: 'Accepted',
        message: 'Escrow window elapsed.',
        lifecycle: makeLifecycle('Expired', now + 28 * DAY_US, now + 30 * DAY_US, {
          escrow: 'Escrow',
        }),
      });
      // 7. Completed past stay (outside 24h grace)
      addBooking(state, {
        hash: 'uhCkkMockCompleted000000000000000000000007',
        guest: MY_AGENT_PUBKEY,
        listingHash: chiado,
        checkIn: now - 10 * DAY_US,
        checkOut: now - 6 * DAY_US,
        decision: 'Accepted',
        message: 'Great stay!',
        lifecycle: makeLifecycle('Completed', now - 10 * DAY_US, now - 6 * DAY_US, {
          escrow: 'Escrow',
          paymentStatus: 'Settled',
          canReview: true,
        }),
      });
      // 8. Accepted non-escrow booking
      addBooking(state, {
        hash: 'uhCkkMockNonEscrow000000000000000000000008',
        guest: MY_AGENT_PUBKEY,
        listingHash: estrela,
        checkIn: now + 6 * HOUR_US,
        checkOut: now + 2 * DAY_US,
        decision: 'Accepted',
        note: 'Accepted directly without escrow.',
        message: 'Direct host agreement.',
        lifecycle: makeLifecycle('AcceptedNoEscrow', now + 6 * HOUR_US, now + 2 * DAY_US, {
          escrow: 'NotApplicable',
          canCancel: true,
        }),
      });
    } else if (scenario === 'guest-correction') {
      // Confirmed stay with a material address correction awaiting guest acknowledgement
      const hash = 'uhCkkMockCorrection00000000000000000000001';
      addBooking(state, {
        hash,
        guest: MY_AGENT_PUBKEY,
        listingHash: principeReal,
        checkIn: now + 12 * HOUR_US,
        checkOut: now + 3 * DAY_US,
        decision: 'Accepted',
        note: 'Confirmed stay.',
        message: 'Looking forward to arriving.',
        lifecycle: makeLifecycle('Confirmed', now + 12 * HOUR_US, now + 3 * DAY_US, {
          escrow: 'Escrow',
          paymentStatus: 'FundsLocked',
          canCancel: true,
        }),
      });
      const prop = state.privateProperties?.[principeReal];
      if (prop) {
        prop.details = {
          ...prop.details,
          street_address: 'Travessa Fictícia do Jardim — Courtyard Gate B (Demo)',
          property_number: '28B',
        };
        prop.version = 2;
        prop.materialVersion = 2;
        prop.changes = ['Street address updated', 'Property number updated'];
        prop.updated_at = now - HOUR_US;
      }
    } else if (scenario === 'guest-offline-host') {
      state.mockHostOffline = true;
      // Confirmed stay where address is still scheduled/pending so "Ask host" triggers HostUnreachable
      ensureProp(chiado, HOST_AGENTS.mateo, 'Rua Fictícia do Chiado (Demo)', '42', '1200-000', 'DEMO-3190#', {
        HoursBeforeCheckIn: 24,
      });
      addBooking(state, {
        hash: 'uhCkkMockOffline00000000000000000000000001',
        guest: MY_AGENT_PUBKEY,
        listingHash: chiado,
        checkIn: now + 5 * DAY_US,
        checkOut: now + 8 * DAY_US,
        decision: 'Accepted',
        message: 'Checking arrival info while host is offline.',
        lifecycle: makeLifecycle('Confirmed', now + 5 * DAY_US, now + 8 * DAY_US, {
          escrow: 'Escrow',
          paymentStatus: 'FundsLocked',
          canCancel: true,
        }),
      });
    } else if (scenario === 'host-sharing-states') {
      // Seed incoming bookings on selfLoft in multiple sharing states for host dashboard testing
      const guestA = 'uhCAkGuestElena00000000000000000000000000001';
      const guestB = 'uhCAkGuestTomas00000000000000000000000000002';
      // Confirmed active (both address & access delivered)
      addBooking(state, {
        hash: 'uhCkkHostSharingActive00000000000000000001',
        guest: guestA,
        listingHash: selfLoft,
        checkIn: now + 18 * HOUR_US,
        checkOut: now + 4 * DAY_US,
        decision: 'Accepted',
        note: 'Confirmed!',
        message: 'Arriving soon.',
        lifecycle: makeLifecycle('Confirmed', now + 18 * HOUR_US, now + 4 * DAY_US, {
          escrow: 'Escrow',
          paymentStatus: 'FundsLocked',
          canCancel: true,
        }),
      });
      // Confirmed upcoming (address delivered, access scheduled for 48h before check-in)
      addBooking(state, {
        hash: 'uhCkkHostSharingUpcoming000000000000000002',
        guest: guestB,
        listingHash: selfLoft,
        checkIn: now + 9 * DAY_US,
        checkOut: now + 12 * DAY_US,
        decision: 'Accepted',
        note: 'Confirmed!',
        message: 'Next week.',
        lifecycle: makeLifecycle('Confirmed', now + 9 * DAY_US, now + 12 * DAY_US, {
          escrow: 'Escrow',
          paymentStatus: 'FundsLocked',
          canCancel: true,
        }),
      });
      // Awaiting payment
      addBooking(state, {
        hash: 'uhCkkHostSharingUnpaid00000000000000000003',
        guest: guestA,
        listingHash: selfLoft,
        checkIn: now + 15 * DAY_US,
        checkOut: now + 18 * DAY_US,
        decision: 'Accepted',
        note: 'Awaiting escrow lock.',
        message: 'Paying soon.',
        lifecycle: makeLifecycle('AwaitingPayment', now + 15 * DAY_US, now + 18 * DAY_US, {
          escrow: 'Escrow',
          paymentStatus: 'Unpaid',
        }),
      });
      // Cancelled
      addBooking(state, {
        hash: 'uhCkkHostSharingCancelled00000000000000004',
        guest: guestB,
        listingHash: selfLoft,
        checkIn: now + 22 * DAY_US,
        checkOut: now + 25 * DAY_US,
        decision: 'Cancelled',
        note: 'Guest cancelled.',
        message: 'Sorry, plans changed.',
        lifecycle: makeLifecycle('Cancelled', now + 22 * DAY_US, now + 25 * DAY_US),
      });
    }
  });
}

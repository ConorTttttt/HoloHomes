import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCurrencyBalances,
  classifyEscrowItem,
  deduplicateTransactions,
  extractBalanceForUnit,
  extractIncomingPayouts,
  mapBookingEventToTransaction,
  mapEscrowExecutionToTransaction,
  mapNetworkCurrencies,
  mapUnytHistoryToTransactions,
  sanitizeWalletError,
  sumIncomingRavesByUnit,
} from './walletMath';
import type { BookingView } from '../../adapters/HoloHomesAdapter';
import type { BookingPaymentView, EscrowServiceView } from '../../../../unyt/lib/escrow.ts';
import type { WalletTransaction } from './walletTypes';

const fakeHash = new Uint8Array(39).fill(1);
const guestKey = 'uhCAkGuestTestKey00000000000000000000000000000';
const hostKey = 'uhCAkHostTestKey000000000000000000000000000000';

function makeBooking(overrides?: Partial<BookingView>): BookingView {
  const payment: BookingPaymentView = {
    request_hash: fakeHash,
    guest: fakeHash,
    host: new Uint8Array(39).fill(2),
    check_in: 1_780_000_000_000_000,
    check_out: 1_780_259_200_000_000,
    terms_hash: fakeHash,
    terms: {
      request_hash: fakeHash,
      accepted_response_hash: fakeHash,
      escrow_service_hash: fakeHash,
      executor: fakeHash,
      fee_receiver: fakeHash,
      currency: 'HHT-EUR',
      unit_index: 7,
      accommodation: '180',
      deposit: '60',
      service_fee: '5',
      total: '245',
      policy: 'Flexible',
      late_cancel_host_amount: '90',
      payment_deadline: 1_779_900_000_000_000,
      cancel_deadline: 1_779_950_000_000_000,
      host_settle_after: 1_780_345_600_000_000,
      price_reference: null,
    },
    events: [],
    state: {
      booking_status: 'Confirmed',
      payment_status: 'FundsLocked',
      last_outcome: 'locked',
      unyt_agreement: 'uhCkkAgreement01',
      guest_checked_in: false,
      host_checked_in: false,
      guest_checked_out: false,
      host_checked_out: false,
      releases_dates: false,
    },
  };

  return {
    request_hash: 'uhCkkReq01',
    request_record: {
      signed_action: { hashed: { hash: 'uhCkkReq01', content: { author: guestKey, timestamp: 1 } } },
      entry: {
        Present: {
          listing_hash: 'uhCkkListing01',
          check_in: 1_780_000_000_000_000,
          check_out: 1_780_259_200_000_000,
          guests: 2,
          message: 'Hello',
        },
      },
    },
    request: {
      listing_hash: 'uhCkkListing01',
      check_in: 1_780_000_000_000_000,
      check_out: 1_780_259_200_000_000,
      guests: 2,
      message: 'Hello',
    },
    response_hash: 'uhCkkResp01',
    response: { request_hash: 'uhCkkReq01', decision: 'Accepted', note: '' },
    payment,
    ...overrides,
  };
}

test('mapNetworkCurrencies discovers currencies dynamically without hardcoded indices', () => {
  const fromDevnet = mapNetworkCurrencies([
    { symbol: 'HHT-USD', fiat: 'USD', index: '4', name: 'Test USD', testOnly: true },
    { symbol: 'HHT-EUR', fiat: 'EUR', index: '7', name: 'Test EUR', testOnly: true },
  ]);
  assert.deepEqual(
    fromDevnet.map(c => ({ symbol: c.symbol, index: c.index })),
    [
      { symbol: 'HHT-USD', index: '4' },
      { symbol: 'HHT-EUR', index: '7' },
    ],
  );

  const fromServices = mapNetworkCurrencies(null, [
    {
      service_hash: fakeHash,
      executor: fakeHash,
      service: {
        name: 'Custom GBP',
        unyt_dna_hash: 'dna',
        code_template: 'tpl',
        global_definition: 'gd',
        currency: 'HHT-GBP',
        unit_index: 9,
        fee_receiver: fakeHash,
        service_fee: '5',
        deposit_nights: 1,
        test_network: true,
      },
    } satisfies EscrowServiceView,
  ]);
  assert.equal(fromServices[0].index, '9');
  assert.equal(fromServices[0].symbol, 'HHT-GBP');
});

test('extractBalanceForUnit distinguishes zero from missing and unavailable data', () => {
  assert.deepEqual(extractBalanceForUnit({ '0': '0', '7': '150.5' }, '0'), {
    value: '0',
    status: 'available',
  });
  assert.deepEqual(extractBalanceForUnit({ '0': '0' }, '7'), {
    value: null,
    status: 'missing',
  });
  assert.deepEqual(extractBalanceForUnit(null, '0'), {
    value: null,
    status: 'unavailable',
  });
  assert.deepEqual(extractBalanceForUnit({ '0': 'corrupt' }, '0'), {
    value: null,
    status: 'unavailable',
  });
});

test('buildCurrencyBalances keeps currencies separate and never double-counts held vs refund vs ledger', () => {
  const currencies = mapNetworkCurrencies([
    { symbol: 'HHT-EUR', fiat: 'EUR', index: '7', name: 'EUR', testOnly: true },
    { symbol: 'HHT-GBP', fiat: 'GBP', index: '0', name: 'GBP', testOnly: true },
  ]);

  const lockedGuestBooking = makeBooking();
  const refundGuestBooking = makeBooking({
    request_hash: 'uhCkkReqRefund02',
    lifecycle: {
      status: 'CancellationPending',
      payment_status: 'FundsLocked',
      escrow: 'Escrow',
      last_outcome: 'locked',
      viewer: 'Guest',
      cancelled_by: 'Guest',
      accepted_response_hash: 'uhCkkResp01',
      holds_dates: false,
      payment_required: false,
      stay_confirmed: false,
      stay_completed: false,
      synchronising: false,
      awaiting_executor: true,
      awaiting_executor_since: 1_779_900_000_000_000,
      executor_delayed: false,
      deadlines: {
        check_in: 1_780_000_000_000_000,
        check_out: 1_780_259_200_000_000,
        payment_deadline: null,
        free_cancellation_until: null,
        host_settle_after: null,
        review_opens_at: null,
      },
      actions: {
        can_withdraw: false,
        can_respond: false,
        can_cancel: false,
        can_escrow_cancel: false,
        can_pay: false,
        can_check_in: false,
        can_check_out: false,
        can_dispute: false,
        can_review: false,
      },
      review: { eligible: false, reason: null, already_reviewed: false },
      cancellation: {
        route: 'Escrow',
        cancelled_by: 'Guest',
        currency: 'HHT-EUR',
        held: '245',
        guest_refund: '245',
        host_amount: '0',
        fee_amount: '0',
        late: false,
        requires_executor: true,
        money_moves: true,
      },
      evaluated_at: 1_779_910_000_000_000,
    },
  });

  const item1 = classifyEscrowItem({
    booking: lockedGuestBooking,
    agentKey: guestKey,
    listingTitle: 'Locked Stay',
    roleHint: 'guest',
  })!;
  const item2 = classifyEscrowItem({
    booking: refundGuestBooking,
    agentKey: guestKey,
    listingTitle: 'Refund Stay',
    roleHint: 'guest',
  })!;

  const balances = buildCurrencyBalances({
    currencies,
    ledgerBalanceMap: { '7': '500' }, // GBP index '0' omitted from both ledger and creditLimit
    creditLimitMap: { '7': '1000' },
    escrowItems: [item1, item2],
    incomingRaves: [],
    agentKey: guestKey,
  });

  assert.equal(balances['HHT-EUR'].ledgerBalance, '500');
  assert.equal(balances['HHT-EUR'].heldInEscrow, '245');
  assert.equal(balances['HHT-EUR'].pendingRefunds, '245');
  assert.equal(balances['HHT-EUR'].pendingHostPayouts, '0');

  // Missing from both ledger and creditLimit must remain null/missing — NEVER "0"
  assert.equal(balances['HHT-GBP'].ledgerBalance, null);
  assert.equal(balances['HHT-GBP'].balanceStatus, 'missing');

  // Live Unyt fresh account: ledgerBalanceMap is {} while creditLimitMap lists active units
  const freshBalances = buildCurrencyBalances({
    currencies,
    ledgerBalanceMap: {},
    creditLimitMap: { '7': '1000', '0': '1000' },
    escrowItems: [],
    incomingRaves: [],
    agentKey: guestKey,
  });
  assert.equal(freshBalances['HHT-GBP'].ledgerBalance, '0');
  assert.equal(freshBalances['HHT-GBP'].availableSpendingPower, '1000');
  assert.equal(freshBalances['HHT-GBP'].balanceStatus, 'available');
});

test('extractIncomingPayouts and mapUnytHistoryToTransactions parse real Unyt shapes', () => {
  const currencies = mapNetworkCurrencies([
    { symbol: 'HHT-GBP', fiat: 'GBP', index: '0', name: 'GBP', testOnly: true },
    { symbol: 'HHT-EUR', fiat: 'EUR', index: '1', name: 'EUR', testOnly: true },
  ]);

  const incomingRaves = [
    {
      id: 'uhCkkRaveIncoming01',
      tx_type: 'RAVE',
      amount: { '0': '150' },
      timestamp: 1_797_258_117_960_533,
      details: {
        RAVE: {
          smart_agreement: 'uhCkkAgreement01',
          output: {
            unyt_allocation: [
              { receiver: hostKey, amounts: { '0': '150' }, sources: [] },
              { receiver: guestKey, amounts: { '0': '50' }, sources: [] },
            ],
          },
        },
      },
    },
  ];

  const payouts = extractIncomingPayouts({
    incomingRaves: incomingRaves as never,
    currencies,
    agentKey: hostKey,
    bookingsByAgreement: new Map([
      ['uhCkkAgreement01', { bookingHash: 'uhCkkReq01', role: 'host', listingTitle: 'Oxford Cottage' }],
    ]),
  });
  assert.equal(payouts.length, 1);
  assert.equal(payouts[0].amount, '150');
  assert.equal(payouts[0].currency, 'HHT-GBP');
  assert.equal(payouts[0].bookingHash, 'uhCkkReq01');
  assert.equal(payouts[0].listingTitle, 'Oxford Cottage');
  assert.equal(sumIncomingRavesByUnit(incomingRaves as never, guestKey, '0'), '50');

  const parsedHistory = mapUnytHistoryToTransactions(
    {
      items: [
        {
          id: 'uhCkkReceipt01',
          tx_type: 'Receipt',
          amount: { '0': '150' },
          timestamp: 1_797_258_118_255_284,
          details: { Receipt: { source: { ExecutionInstance: 'uhCkkRaveIncoming01' } } },
        },
        {
          id: 'uhCkkSpend01',
          tx_type: 'ParkedSpend',
          amount: { '0': '205' },
          timestamp: 1_797_258_117_354_760,
        },
        {
          id: 'uhCkkCredit01',
          tx_type: 'RAVE',
          amount: {},
          timestamp: 1_797_258_043_973_949,
          details: {
            RAVE: {
              smart_agreement_title: 'HoloHomes Test: credit check',
              output: { credit_limit: { '0': '1000', '1': '1000' } },
            },
          },
        },
      ],
      low_boundary: 13,
      end_of_chain: true,
    },
    currencies,
  );
  assert.equal(parsedHistory.supported, true);
  assert.equal(parsedHistory.items.length, 3);
  assert.equal(parsedHistory.items[0].dedupKey, 'rave:uhCkkRaveIncoming01');
  assert.equal(parsedHistory.items[1].dedupKey, 'spend:uhCkkSpend01');
  assert.equal(parsedHistory.items[2].type, 'credit_allocation');
  assert.equal(parsedHistory.items[2].category, 'informational');
});

test('deduplicateTransactions merges duplicate RAVE records and keeps informational events distinct', () => {
  const booking = makeBooking();
  const raveHash = 'uhCkkRaveShared01';

  const fromEvent = mapBookingEventToTransaction({
    eventView: {
      event_hash: fakeHash,
      author: fakeHash,
      timestamp: 1_779_920_000_000_000,
      event: {
        request_hash: fakeHash,
        terms_hash: fakeHash,
        kind: {
          EscrowExecuted: {
            unyt_rave: raveHash,
            outcome: 'locked',
            paid_host: '0',
            paid_guest: '0',
            paid_fee: '0',
            locked: '245',
          },
        },
        note: '',
      },
    },
    booking,
    listingTitle: 'Lisbon Flat',
    agentKey: guestKey,
    roleHint: 'guest',
  })!;

  const fromRave = mapEscrowExecutionToTransaction({
    execution: {
      rave: raveHash,
      timestamp: 1_779_920_000_000_000,
      phase: 'locked',
      outcome: 'locked',
      paid_host: '0',
      paid_guest: '0',
      paid_fee: '0',
      locked: '245',
      output: {},
      problems: [],
    },
    booking,
    listingTitle: 'Lisbon Flat',
    agentKey: guestKey,
    roleHint: 'guest',
  });

  const infoEvent = mapBookingEventToTransaction({
    eventView: {
      event_hash: new Uint8Array(39).fill(3),
      author: fakeHash,
      timestamp: 1_779_930_000_000_000,
      event: {
        request_hash: fakeHash,
        terms_hash: fakeHash,
        kind: 'CheckedIn',
        note: '',
      },
    },
    booking,
    listingTitle: 'Lisbon Flat',
    agentKey: guestKey,
    roleHint: 'guest',
  })!;

  const historyStub: WalletTransaction = {
    id: `unyt:${raveHash}`,
    dedupKey: `rave:${raveHash}`,
    type: 'other',
    category: 'financial',
    title: 'Ledger transaction',
    description: 'Raw history entry',
    amount: '245',
    currency: 'HHT-EUR',
    direction: 'neutral',
    status: 'completed',
    timestampMs: null,
    referenceId: raveHash,
    source: 'unyt_history',
  };

  const deduped = deduplicateTransactions([historyStub, fromEvent, fromRave, infoEvent]);
  assert.equal(deduped.length, 2);

  const financial = deduped.find(t => t.category === 'financial')!;
  assert.equal(financial.source, 'unyt_rave');
  assert.equal(financial.verified, true);
  assert.equal(financial.listingTitle, 'Lisbon Flat');

  const milestone = deduped.find(t => t.category === 'informational')!;
  assert.equal(milestone.type, 'booking_event');
  assert.equal(milestone.amount, null);
});

test('sanitizeWalletError removes sensitive tokens and internal details', () => {
  const sanitized = sanitizeWalletError(
    new Error('WebSocket rejected capSecret=[1,2,3] token=secret123'),
  );
  assert.equal(sanitized.includes('secret123'), false);
  assert.equal(sanitized.includes('capSecret'), false);
});

test('an escrow Unyt has paid out but HoloHomes has not recorded yet is not held or pending (no double count)', () => {
  const currencies = mapNetworkCurrencies([{ symbol: 'HHT-EUR', fiat: 'EUR', index: '7', name: 'EUR', testOnly: true }]);
  // HoloHomes still says SettlementPending; the verified Unyt record shows the settlement ran.
  const booking = makeBooking();
  booking.payment!.state.payment_status = 'SettlementPending';
  const synchronising = { executed: true, stillLocked: '0' };
  const guestItem = classifyEscrowItem({ booking, agentKey: guestKey, listingTitle: 'Villa', roleHint: 'guest', record: synchronising })!;
  const hostItem = classifyEscrowItem({ booking, agentKey: hostKey, listingTitle: 'Villa', roleHint: 'host', record: synchronising })!;
  assert.equal(guestItem.bucket, 'settled_or_closed');
  assert.equal(hostItem.bucket, 'settled_or_closed');
  assert.equal(guestItem.lockedAmount, '0');

  // The host's 180 payout is still an uncollected RAVE: it counts once, as unclaimed incoming.
  const settlementRave = {
    id: 'uhCkkRaveSettle',
    details: { RAVE: { smart_agreement: 'uhCkkAgreement01', output: { unyt_allocation: [{ receiver: hostKey, amounts: { '7': '180' } }] } } },
  } as never;
  const host = buildCurrencyBalances({
    currencies,
    ledgerBalanceMap: { '7': '0' },
    creditLimitMap: { '7': '1000' },
    escrowItems: [hostItem],
    incomingRaves: [settlementRave],
    agentKey: hostKey,
  })['HHT-EUR'];
  assert.equal(host.pendingHostPayouts, '0', 'not also a pending payout');
  assert.equal(host.unclaimedIncoming, '180');
  assert.equal(host.ledgerBalance, '0', 'not in the ledger until collected');
  assert.equal(host.availableSpendingPower, '1000', 'spending capacity is ledger + credit, never incoming or escrow');

  const guest = buildCurrencyBalances({
    currencies,
    ledgerBalanceMap: { '7': '-185' },
    creditLimitMap: { '7': '1000' },
    escrowItems: [guestItem],
    incomingRaves: [],
    agentKey: guestKey,
  })['HHT-EUR'];
  assert.equal(guest.heldInEscrow, '0', 'the deposit is no longer held once Unyt released it');
});

test('held in escrow is what Unyt still has locked, not the terms total, once a lock exists', () => {
  const booking = makeBooking();
  booking.payment!.state.payment_status = 'Disputed';
  // A partial run left 60 locked (e.g. a dispute holding only the deposit).
  const item = classifyEscrowItem({ booking, agentKey: guestKey, listingTitle: 'Villa', roleHint: 'guest', record: { executed: true, stillLocked: '60' } })!;
  assert.equal(item.bucket, 'held_in_escrow');
  assert.equal(item.lockedAmount, '60');
  // Before any RAVE (payment parked, lock pending) the terms total is what was paid in.
  const parked = makeBooking();
  parked.payment!.state.payment_status = 'AuthorisationPending';
  assert.equal(classifyEscrowItem({ booking: parked, agentKey: guestKey, listingTitle: 'Villa', roleHint: 'guest' })!.lockedAmount, '245');
});

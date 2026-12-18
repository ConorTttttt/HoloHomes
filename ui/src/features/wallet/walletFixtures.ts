import type { BookingLifecycle } from '../../lib/bookingLifecycle';
import type {
  CurrencyBalance,
  EscrowSummaryItem,
  IncomingPayoutItem,
  WalletCurrencyDefinition,
  WalletFixtureId,
  WalletSnapshot,
  WalletTransaction,
} from './walletTypes';

export const WALLET_FIXTURE_LIST: { id: WalletFixtureId; label: string; description: string }[] = [
  { id: 'new-guest', label: 'New guest', description: 'Zero balances, no bookings yet' },
  { id: 'guest-with-funds', label: 'Guest with funds', description: 'Available HHT-GBP balance & credit' },
  { id: 'guest-locked-escrow', label: 'Locked escrow', description: 'Upcoming stay with funds in escrow' },
  { id: 'guest-awaiting-refund', label: 'Awaiting refund', description: 'Cancelled stay pending refund' },
  { id: 'host-awaiting-payout', label: 'Host payout pending', description: 'Active stay awaiting host release' },
  { id: 'host-completed-stays', label: 'Host completed', description: 'Settled stays with payout history' },
  { id: 'multi-currency', label: 'Multi-currency', description: 'Balances in GBP, EUR, and USD' },
  { id: 'disputed-booking', label: 'Disputed stay', description: 'Funds held while dispute resolves' },
  { id: 'disconnected-wallet', label: 'Disconnected', description: 'No Unyt wallet connected' },
];

const FIXTURE_CURRENCIES: WalletCurrencyDefinition[] = [
  { symbol: 'HHT-GBP', fiat: 'GBP', index: '0', name: 'HoloHomes Test Credits (GBP)', testOnly: true },
  { symbol: 'HHT-EUR', fiat: 'EUR', index: '1', name: 'HoloHomes Test Credits (EUR)', testOnly: true },
  { symbol: 'HHT-USD', fiat: 'USD', index: '2', name: 'HoloHomes Test Credits (USD)', testOnly: true },
];

function makeLifecycle(
  status: BookingLifecycle['status'],
  payment_status: BookingLifecycle['payment_status'],
  viewer: BookingLifecycle['viewer'],
  overrides?: Partial<BookingLifecycle>,
): BookingLifecycle {
  const now = Date.now() * 1000;
  return {
    status,
    payment_status,
    escrow: 'Escrow',
    last_outcome: null,
    viewer,
    cancelled_by: null,
    accepted_response_hash: 'uhCkkDemoAccepted01',
    holds_dates: status === 'Confirmed' || status === 'CheckedIn' || status === 'Disputed',
    payment_required: status === 'AwaitingPayment',
    stay_confirmed: status === 'Confirmed' || status === 'CheckedIn' || status === 'Completed',
    stay_completed: status === 'Completed',
    synchronising: false,
    awaiting_executor: status === 'CancellationPending' || status === 'SettlementPending',
    awaiting_executor_since: null,
    executor_delayed: false,
    deadlines: {
      check_in: now + 7 * 86_400_000_000,
      check_out: now + 10 * 86_400_000_000,
      payment_deadline: now + 2 * 86_400_000_000,
      free_cancellation_until: now + 6 * 86_400_000_000,
      host_settle_after: now + 11 * 86_400_000_000,
      review_opens_at: now + 10 * 86_400_000_000,
    },
    actions: {
      can_withdraw: false,
      can_respond: false,
      can_cancel: false,
      can_escrow_cancel: status === 'Confirmed',
      can_pay: status === 'AwaitingPayment',
      can_check_in: status === 'Confirmed',
      can_check_out: status === 'CheckedIn',
      can_dispute: status === 'CheckedIn' || status === 'CheckedOut',
      can_review: status === 'Completed',
    },
    review: { eligible: status === 'Completed', reason: null, already_reviewed: false },
    cancellation: null,
    evaluated_at: now,
    ...overrides,
  };
}

function emptyBalanceMap(ledgerVal: string | null = '0'): Record<string, CurrencyBalance> {
  return Object.fromEntries(
    FIXTURE_CURRENCIES.map(currency => [
      currency.symbol,
      {
        currency,
        ledgerBalance: ledgerVal,
        creditLimit: ledgerVal === null ? null : '1000',
        availableSpendingPower: ledgerVal === null ? null : String(Number(ledgerVal) + 1000),
        heldInEscrow: ledgerVal === null ? null : '0',
        pendingRefunds: ledgerVal === null ? null : '0',
        pendingHostPayouts: ledgerVal === null ? null : '0',
        unclaimedIncoming: ledgerVal === null ? null : '0',
        releasedNotArrived: ledgerVal === null ? null : '0',
        balanceStatus: ledgerVal === null ? 'unavailable' : 'available',
      } satisfies CurrencyBalance,
    ]),
  );
}

/**
 * Generates an explicitly marked mock WalletSnapshot for visual/automated testing.
 * Never used as a silent fallback when real wallet calls fail.
 */
export function buildWalletFixture(
  scenarioId: WalletFixtureId,
  agentKey = 'uhCAkMockAgent000000000000000000000000000000',
  nowMs = Date.now(),
): WalletSnapshot {
  const dayMs = 86_400_000;
  const nowUs = nowMs * 1000;
  const dayUs = dayMs * 1000;

  if (scenarioId === 'disconnected-wallet') {
    return {
      agentKey,
      status: 'no_wallet',
      isMockPreview: true,
      mockScenarioId: scenarioId,
      networkName: null,
      isTestNetwork: true,
      currencies: [],
      balancesByCurrency: {},
      escrowItems: [],
      incomingPayouts: [],
      transactions: [],
      historyScopeLabel: 'No Unyt wallet connected in this scenario.',
      historyAvailable: false,
      lastRefreshedAt: null,
      errorMessage: null,
    };
  }

  const balances = emptyBalanceMap('0');
  const escrowItems: EscrowSummaryItem[] = [];
  const incomingPayouts: IncomingPayoutItem[] = [];
  const transactions: WalletTransaction[] = [];

  switch (scenarioId) {
    case 'new-guest':
      // Zero balances, empty history
      break;

    case 'guest-with-funds':
      balances['HHT-GBP'] = {
        ...balances['HHT-GBP'],
        ledgerBalance: '450',
        availableSpendingPower: '1450',
      };
      transactions.push({
        id: 'mock-tx-credit-1',
        dedupKey: 'tx:mock-tx-credit-1',
        type: 'credit_allocation',
        category: 'financial',
        title: 'Test credit allocation',
        description: 'Initial HoloHomes Test network mutual-credit allocation.',
        amount: '450',
        currency: 'HHT-GBP',
        direction: 'in',
        status: 'completed',
        timestampMs: nowMs - 2 * dayMs,
        referenceId: 'uhCkkMockCredit01',
        source: 'unyt_history',
      });
      break;

    case 'guest-locked-escrow':
      balances['HHT-GBP'] = {
        ...balances['HHT-GBP'],
        ledgerBalance: '195',
        availableSpendingPower: '1195',
        heldInEscrow: '385',
      };
      escrowItems.push({
        bookingHash: 'uhCkkMockBookingLocked01',
        role: 'guest',
        listingHash: 'uhCkkMockListing01',
        listingTitle: 'Alfama Sunlit Terrace Loft',
        checkInUs: nowUs + 5 * dayUs,
        checkOutUs: nowUs + 8 * dayUs,
        currency: 'HHT-GBP',
        accommodation: '300',
        deposit: '80',
        serviceFee: '5',
        total: '385',
        lockedAmount: '385',
        lifecycle: makeLifecycle('Confirmed', 'FundsLocked', 'Guest'),
        paymentStatus: 'FundsLocked',
        plainExplanation:
          'Your payment is held in escrow until the booking’s settlement conditions are met.',
        expectedNextAction: 'Check in when your stay begins',
        isOutstanding: true,
        bucket: 'held_in_escrow',
      });
      transactions.push(
        {
          id: 'rave:uhCkkMockRaveLock01',
          dedupKey: 'rave:uhCkkMockRaveLock01',
          type: 'escrow_lock',
          category: 'financial',
          title: 'Escrow payment locked',
          description: 'Stay payment and refundable deposit locked in escrow.',
          amount: '385',
          currency: 'HHT-GBP',
          direction: 'locked',
          status: 'locked',
          timestampMs: nowMs - dayMs,
          bookingHash: 'uhCkkMockBookingLocked01',
          bookingRole: 'guest',
          listingHash: 'uhCkkMockListing01',
          listingTitle: 'Alfama Sunlit Terrace Loft',
          referenceId: 'uhCkkMockRaveLock01',
          source: 'unyt_rave',
          verified: true,
          breakdown: { locked: '385', host: '0', guest: '0', fee: '0' },
        },
        {
          id: 'spend:uhCkkMockSpend01',
          dedupKey: 'spend:uhCkkMockSpend01',
          type: 'booking_payment',
          category: 'financial',
          title: 'Payment authorised',
          description: 'You authorised payment into the stay escrow agreement.',
          amount: '385',
          currency: 'HHT-GBP',
          direction: 'out',
          status: 'completed',
          timestampMs: nowMs - dayMs - 30_000,
          bookingHash: 'uhCkkMockBookingLocked01',
          bookingRole: 'guest',
          listingHash: 'uhCkkMockListing01',
          listingTitle: 'Alfama Sunlit Terrace Loft',
          referenceId: 'uhCkkMockSpend01',
          source: 'holohomes_escrow',
        },
      );
      break;

    case 'guest-awaiting-refund':
      balances['HHT-GBP'] = {
        ...balances['HHT-GBP'],
        ledgerBalance: '120',
        availableSpendingPower: '1120',
        pendingRefunds: '255',
      };
      escrowItems.push({
        bookingHash: 'uhCkkMockBookingRefund01',
        role: 'guest',
        listingHash: 'uhCkkMockListing02',
        listingTitle: 'Cornwall Coastal Stone Cottage',
        checkInUs: nowUs + 12 * dayUs,
        checkOutUs: nowUs + 15 * dayUs,
        currency: 'HHT-GBP',
        accommodation: '180',
        deposit: '70',
        serviceFee: '5',
        total: '255',
        lockedAmount: '255',
        lifecycle: makeLifecycle('CancellationPending', 'FundsLocked', 'Guest', {
          cancelled_by: 'Guest',
          cancellation: {
            route: 'Escrow',
            cancelled_by: 'Guest',
            currency: 'HHT-GBP',
            held: '255',
            guest_refund: '255',
            host_amount: '0',
            fee_amount: '0',
            late: false,
            requires_executor: true,
            money_moves: true,
          },
        }),
        paymentStatus: 'FundsLocked',
        plainExplanation: 'Your refund is being processed by the escrow service.',
        expectedNextAction: 'Waiting for the escrow service to settle the refund',
        isOutstanding: true,
        bucket: 'pending_refund',
      });
      transactions.push({
        id: 'rave:uhCkkMockRaveLock02',
        dedupKey: 'rave:uhCkkMockRaveLock02',
        type: 'escrow_lock',
        category: 'financial',
        title: 'Escrow payment locked',
        description: 'Stay payment locked prior to cancellation.',
        amount: '255',
        currency: 'HHT-GBP',
        direction: 'locked',
        status: 'pending',
        timestampMs: nowMs - 3 * dayMs,
        bookingHash: 'uhCkkMockBookingRefund01',
        bookingRole: 'guest',
        listingHash: 'uhCkkMockListing02',
        listingTitle: 'Cornwall Coastal Stone Cottage',
        referenceId: 'uhCkkMockRaveLock02',
        source: 'unyt_rave',
        verified: true,
        breakdown: { locked: '255' },
      });
      break;

    case 'host-awaiting-payout':
      balances['HHT-GBP'] = {
        ...balances['HHT-GBP'],
        ledgerBalance: '640',
        availableSpendingPower: '1640',
        pendingHostPayouts: '420',
      };
      escrowItems.push({
        bookingHash: 'uhCkkMockHostStay01',
        role: 'host',
        listingHash: 'uhCkkMockHostListing01',
        listingTitle: 'Edinburgh Georgian Townhouse',
        checkInUs: nowUs - 1 * dayUs,
        checkOutUs: nowUs + 2 * dayUs,
        currency: 'HHT-GBP',
        accommodation: '420',
        deposit: '140',
        serviceFee: '5',
        total: '565',
        lockedAmount: '565',
        lifecycle: makeLifecycle('CheckedIn', 'FundsLocked', 'Host'),
        paymentStatus: 'FundsLocked',
        plainExplanation:
          'The guest’s payment is locked in escrow and will settle after check-out.',
        expectedNextAction: 'Check out at the end of the stay to start payout settlement',
        isOutstanding: true,
        bucket: 'pending_payout',
      });
      transactions.push({
        id: 'rave:uhCkkMockHostLock01',
        dedupKey: 'rave:uhCkkMockHostLock01',
        type: 'escrow_lock',
        category: 'financial',
        title: 'Guest escrow locked',
        description: 'Guest payment confirmed and locked for upcoming stay.',
        amount: '565',
        currency: 'HHT-GBP',
        direction: 'neutral',
        status: 'locked',
        timestampMs: nowMs - 2 * dayMs,
        bookingHash: 'uhCkkMockHostStay01',
        bookingRole: 'host',
        listingHash: 'uhCkkMockHostListing01',
        listingTitle: 'Edinburgh Georgian Townhouse',
        referenceId: 'uhCkkMockHostLock01',
        source: 'unyt_rave',
        verified: true,
        breakdown: { locked: '565' },
      });
      break;

    case 'host-completed-stays':
      balances['HHT-GBP'] = {
        ...balances['HHT-GBP'],
        ledgerBalance: '1180',
        availableSpendingPower: '2180',
      };
      transactions.push(
        {
          id: 'rave:uhCkkMockSettledHost01',
          dedupKey: 'rave:uhCkkMockSettledHost01',
          type: 'accommodation_payout',
          category: 'financial',
          title: 'Accommodation payout released',
          description: 'Host accommodation payout settled from escrow.',
          amount: '540',
          currency: 'HHT-GBP',
          direction: 'in',
          status: 'completed',
          timestampMs: nowMs - 4 * dayMs,
          bookingHash: 'uhCkkMockHostDone01',
          bookingRole: 'host',
          listingHash: 'uhCkkMockHostListing01',
          listingTitle: 'Edinburgh Georgian Townhouse',
          referenceId: 'uhCkkMockSettledHost01',
          source: 'unyt_rave',
          verified: true,
          breakdown: { host: '540', guest: '135', fee: '5', locked: '0' },
        },
        {
          id: 'rave:uhCkkMockSettledHost02',
          dedupKey: 'rave:uhCkkMockSettledHost02',
          type: 'accommodation_payout',
          category: 'financial',
          title: 'Accommodation payout released',
          description: 'Host accommodation payout settled from escrow.',
          amount: '320',
          currency: 'HHT-GBP',
          direction: 'in',
          status: 'completed',
          timestampMs: nowMs - 14 * dayMs,
          bookingHash: 'uhCkkMockHostDone02',
          bookingRole: 'host',
          listingHash: 'uhCkkMockHostListing01',
          listingTitle: 'Edinburgh Georgian Townhouse',
          referenceId: 'uhCkkMockSettledHost02',
          source: 'unyt_rave',
          verified: true,
          breakdown: { host: '320', guest: '80', fee: '5', locked: '0' },
        },
      );
      break;

    case 'multi-currency':
      balances['HHT-GBP'] = {
        ...balances['HHT-GBP'],
        ledgerBalance: '520.5',
        availableSpendingPower: '1520.5',
        heldInEscrow: '205',
      };
      balances['HHT-EUR'] = {
        ...balances['HHT-EUR'],
        ledgerBalance: '340',
        availableSpendingPower: '1340',
        pendingHostPayouts: '240',
      };
      balances['HHT-USD'] = {
        ...balances['HHT-USD'],
        ledgerBalance: '185.25',
        availableSpendingPower: '1185.25',
      };
      escrowItems.push(
        {
          bookingHash: 'uhCkkMockMultiGbp01',
          role: 'guest',
          listingHash: 'uhCkkMockListing01',
          listingTitle: 'Oxford Canal Cottage',
          checkInUs: nowUs + 4 * dayUs,
          checkOutUs: nowUs + 7 * dayUs,
          currency: 'HHT-GBP',
          accommodation: '150',
          deposit: '50',
          serviceFee: '5',
          total: '205',
          lockedAmount: '205',
          lifecycle: makeLifecycle('Confirmed', 'FundsLocked', 'Guest'),
          paymentStatus: 'FundsLocked',
          plainExplanation:
            'Your payment is held in escrow until the booking’s settlement conditions are met.',
          expectedNextAction: 'Check in when your stay begins',
          isOutstanding: true,
          bucket: 'held_in_escrow',
        },
        {
          bookingHash: 'uhCkkMockMultiEur01',
          role: 'host',
          listingHash: 'uhCkkMockListingEur01',
          listingTitle: 'Canal-View Amsterdam Loft',
          checkInUs: nowUs + 1 * dayUs,
          checkOutUs: nowUs + 5 * dayUs,
          currency: 'HHT-EUR',
          accommodation: '240',
          deposit: '60',
          serviceFee: '5',
          total: '305',
          lockedAmount: '305',
          lifecycle: makeLifecycle('Confirmed', 'FundsLocked', 'Host'),
          paymentStatus: 'FundsLocked',
          plainExplanation:
            'The guest’s payment is locked in escrow and will settle after check-out.',
          expectedNextAction: 'Wait for check-out settlement',
          isOutstanding: true,
          bucket: 'pending_payout',
        },
      );
      transactions.push(
        {
          id: 'rave:uhCkkMockMultiRave1',
          dedupKey: 'rave:uhCkkMockMultiRave1',
          type: 'escrow_lock',
          category: 'financial',
          title: 'Escrow payment locked',
          description: 'GBP stay payment locked in escrow.',
          amount: '205',
          currency: 'HHT-GBP',
          direction: 'locked',
          status: 'locked',
          timestampMs: nowMs - dayMs,
          bookingHash: 'uhCkkMockMultiGbp01',
          bookingRole: 'guest',
          listingHash: 'uhCkkMockListing01',
          listingTitle: 'Oxford Canal Cottage',
          referenceId: 'uhCkkMockMultiRave1',
          source: 'unyt_rave',
          verified: true,
          breakdown: { locked: '205' },
        },
        {
          id: 'rave:uhCkkMockMultiRave2',
          dedupKey: 'rave:uhCkkMockMultiRave2',
          type: 'accommodation_payout',
          category: 'financial',
          title: 'Accommodation payout released',
          description: 'EUR stay payout settled to your ledger.',
          amount: '310',
          currency: 'HHT-EUR',
          direction: 'in',
          status: 'completed',
          timestampMs: nowMs - 6 * dayMs,
          bookingHash: 'uhCkkMockMultiEurPast',
          bookingRole: 'host',
          listingHash: 'uhCkkMockListingEur01',
          listingTitle: 'Canal-View Amsterdam Loft',
          referenceId: 'uhCkkMockMultiRave2',
          source: 'unyt_rave',
          verified: true,
          breakdown: { host: '310', guest: '70', fee: '5', locked: '0' },
        },
        {
          id: 'tx:uhCkkMockUsdCredit01',
          dedupKey: 'tx:uhCkkMockUsdCredit01',
          type: 'credit_allocation',
          category: 'financial',
          title: 'USD test balance receipt',
          description: 'Test credit allocation in HHT-USD.',
          amount: '185.25',
          currency: 'HHT-USD',
          direction: 'in',
          status: 'completed',
          timestampMs: nowMs - 9 * dayMs,
          referenceId: 'uhCkkMockUsdCredit01',
          source: 'unyt_history',
        },
      );
      break;

    case 'disputed-booking':
      balances['HHT-GBP'] = {
        ...balances['HHT-GBP'],
        ledgerBalance: '80',
        availableSpendingPower: '1080',
        heldInEscrow: '295',
      };
      escrowItems.push({
        bookingHash: 'uhCkkMockDispute01',
        role: 'guest',
        listingHash: 'uhCkkMockListing03',
        listingTitle: 'Lisbon Eco Studio & Workspace',
        checkInUs: nowUs - 4 * dayUs,
        checkOutUs: nowUs - 1 * dayUs,
        currency: 'HHT-GBP',
        accommodation: '220',
        deposit: '70',
        serviceFee: '5',
        total: '295',
        lockedAmount: '295',
        lifecycle: makeLifecycle('Disputed', 'Disputed', 'Guest'),
        paymentStatus: 'Disputed',
        plainExplanation:
          'A dispute is open. Funds remain safely locked in escrow until the dispute is resolved.',
        expectedNextAction: 'Awaiting dispute resolution from the escrow executor',
        isOutstanding: true,
        bucket: 'held_in_escrow',
      });
      transactions.push(
        {
          id: 'event:uhCkkMockDisputeEvt01',
          dedupKey: 'event:uhCkkMockDisputeEvt01',
          type: 'booking_event',
          category: 'informational',
          title: 'Dispute opened',
          description: 'Security deposit review requested by guest after check-out.',
          amount: null,
          currency: 'HHT-GBP',
          direction: 'neutral',
          status: 'disputed',
          timestampMs: nowMs - 12 * 3_600_000,
          bookingHash: 'uhCkkMockDispute01',
          bookingRole: 'guest',
          listingHash: 'uhCkkMockListing03',
          listingTitle: 'Lisbon Eco Studio & Workspace',
          referenceId: 'uhCkkMockDisputeEvt01',
          source: 'holohomes_escrow',
        },
        {
          id: 'rave:uhCkkMockDisputeRave01',
          dedupKey: 'rave:uhCkkMockDisputeRave01',
          type: 'escrow_lock',
          category: 'financial',
          title: 'Funds held for dispute',
          description: 'Escrow funds held pending dispute resolution.',
          amount: '295',
          currency: 'HHT-GBP',
          direction: 'locked',
          status: 'disputed',
          timestampMs: nowMs - 12 * 3_600_000,
          bookingHash: 'uhCkkMockDispute01',
          bookingRole: 'guest',
          listingHash: 'uhCkkMockListing03',
          listingTitle: 'Lisbon Eco Studio & Workspace',
          referenceId: 'uhCkkMockDisputeRave01',
          source: 'unyt_rave',
          verified: true,
          breakdown: { locked: '295' },
        },
      );
      break;
  }

  return {
    agentKey,
    status: 'connected',
    isMockPreview: true,
    mockScenarioId: scenarioId,
    networkName: 'HoloHomes Test (Mock Preview)',
    isTestNetwork: true,
    currencies: FIXTURE_CURRENCIES,
    balancesByCurrency: balances,
    escrowItems,
    incomingPayouts,
    transactions,
    historyScopeLabel: 'Showing simulated scenario data (mock preview only).',
    historyAvailable: true,
    lastRefreshedAt: nowMs,
    errorMessage: null,
  };
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { collectIncomingPayouts, loadWalletSnapshot } from './walletService';
import type { EscrowSession } from '../../unyt/session';

function makeMockSession(overrides?: {
  me?: string;
  ledger?: () => Promise<{ balance: Record<string, string> }>;
  currencies?: Array<{ symbol: string; fiat: string; index: string; name: string; testOnly: boolean }>;
  history?: () => Promise<unknown>;
  incomingRaves?: () => Promise<unknown[]>;
  createReceiptFromRave?: (hash: string, note?: string) => Promise<string>;
}): EscrowSession {
  return {
    agentName: 'guest',
    me: overrides?.me ?? 'uhCAkAgentA',
    hh: {
      getBookingPayment: async () => null,
    } as never,
    unyt: {
      getLedger: overrides?.ledger ?? (async () => ({ balance: { '0': '310', '1': '90' } })),
      getMyCurrentAppliedCreditLimit: async () => ({ '0': '1000', '1': '1000' }),
      getIncomingRaves: overrides?.incomingRaves ?? (async () => []),
      getHistory: overrides?.history ?? (async () => ({ items: [] })),
      createReceiptFromRave: overrides?.createReceiptFromRave ?? (async () => 'uhCkkReceipt01'),
    } as never,
    service: {} as never,
    services: [],
    devnet: {
      appPort: 47202,
      network: {
        name: 'HoloHomes Test',
        currencies:
          overrides?.currencies ?? [
            { symbol: 'HHT-GBP', fiat: 'GBP', index: '0', name: 'GBP Test', testOnly: true },
            { symbol: 'HHT-EUR', fiat: 'EUR', index: '1', name: 'EUR Test', testOnly: true },
          ],
        unytDnaHash: 'dna',
        globalDefinition: 'gd',
        codeTemplate: 'ct',
        escrowServices: {},
        executor: 'exec',
        exampleListing: 'list',
      },
      agents: {},
    },
  };
}

test('loadWalletSnapshot returns honest no_wallet state and never falls back to mock data', async () => {
  const snap = await loadWalletSnapshot({
    agentKey: 'uhCAkAgentA',
    guestBookings: [],
    hostBookings: [],
    listingsByHash: {},
    photosByHash: {},
    mockScenarioId: 'guest-with-funds',
    allowMock: false, // Even if scenarioId is set, mock is disallowed!
    deps: {
      getSession: async () => null,
    },
  });

  assert.equal(snap.status, 'no_wallet');
  assert.equal(snap.isMockPreview, false);
  assert.equal(snap.currencies.length, 0);
});

test('loadWalletSnapshot returns error state with unavailable balances when ledger fails (no mock fallback)', async () => {
  const snap = await loadWalletSnapshot({
    agentKey: 'uhCAkAgentA',
    guestBookings: [],
    hostBookings: [],
    listingsByHash: {},
    photosByHash: {},
    deps: {
      getSession: async () =>
        makeMockSession({
          ledger: async () => {
            throw new Error('ECONNREFUSED ws://localhost:47202');
          },
        }),
    },
  });

  assert.equal(snap.status, 'error');
  assert.equal(snap.isMockPreview, false);
  assert.equal(snap.balancesByCurrency['HHT-GBP'].ledgerBalance, null);
  assert.equal(snap.balancesByCurrency['HHT-GBP'].balanceStatus, 'unavailable');
  assert.ok(snap.errorMessage && snap.errorMessage.length > 0);
});

test('loadWalletSnapshot handles unsupported network without currencies', async () => {
  const snap = await loadWalletSnapshot({
    agentKey: 'uhCAkAgentA',
    guestBookings: [],
    hostBookings: [],
    listingsByHash: {},
    photosByHash: {},
    deps: {
      getSession: async () =>
        makeMockSession({
          currencies: [],
        }),
    },
  });

  assert.equal(snap.status, 'unsupported_network');
});

test('loadWalletSnapshot reads real balances, handles empty history, and isolates agentKey per session', async () => {
  const snapA = await loadWalletSnapshot({
    agentKey: 'uhCAkAgentA',
    guestBookings: [],
    hostBookings: [],
    listingsByHash: {},
    photosByHash: {},
    deps: {
      getSession: async () => makeMockSession(),
    },
  });

  assert.equal(snapA.status, 'connected');
  assert.equal(snapA.agentKey, 'uhCAkAgentA');
  assert.equal(snapA.balancesByCurrency['HHT-GBP'].ledgerBalance, '310');
  assert.equal(snapA.balancesByCurrency['HHT-EUR'].ledgerBalance, '90');
  assert.equal(snapA.transactions.length, 0);

  const snapB = await loadWalletSnapshot({
    agentKey: 'uhCAkAgentB',
    guestBookings: [],
    hostBookings: [],
    listingsByHash: {},
    photosByHash: {},
    deps: {
      getSession: async () => null,
    },
  });

  assert.equal(snapB.agentKey, 'uhCAkAgentB');
  assert.equal(snapB.status, 'no_wallet');
  assert.deepEqual(snapB.balancesByCurrency, {});
});

test('loadWalletSnapshot returns mock fixture only when allowMock is true', async () => {
  const mockSnap = await loadWalletSnapshot({
    agentKey: 'uhCAkMock',
    guestBookings: [],
    hostBookings: [],
    listingsByHash: {},
    photosByHash: {},
    mockScenarioId: 'multi-currency',
    allowMock: true,
  });

  assert.equal(mockSnap.isMockPreview, true);
  assert.equal(mockSnap.mockScenarioId, 'multi-currency');
  assert.equal(mockSnap.balancesByCurrency['HHT-USD'].ledgerBalance, '185.25');
});

test('collectIncomingPayouts collects eligible payouts idempotently and handles partial failures', async () => {
  const receiptCalls: string[] = [];
  const remaining = [
    {
      id: 'uhCkkRave1',
      details: {
        RAVE: {
          smart_agreement: 'uhCkkAg1',
          output: { unyt_allocation: [{ receiver: 'uhCAkAgentA', amounts: { '0': '150' } }] },
        },
      },
    },
    {
      id: 'uhCkkRave2',
      details: {
        RAVE: {
          smart_agreement: 'uhCkkAg2',
          output: { unyt_allocation: [{ receiver: 'uhCAkAgentA', amounts: { '1': '60' } }] },
        },
      },
    },
    {
      id: 'uhCkkRaveOtherAgent',
      details: {
        RAVE: {
          smart_agreement: 'uhCkkAg3',
          output: { unyt_allocation: [{ receiver: 'uhCAkAgentOther', amounts: { '0': '999' } }] },
        },
      },
    },
  ];

  const session = makeMockSession({
    incomingRaves: async () => remaining,
    createReceiptFromRave: async hash => {
      receiptCalls.push(hash);
      if (hash === 'uhCkkRave2') throw new Error('timeout contacting conductor');
      return 'uhCkkReceipt';
    },
  });

  const res = await collectIncomingPayouts({
    agentKey: 'uhCAkAgentA',
    deps: { getSession: async () => session },
  });

  assert.deepEqual(receiptCalls, ['uhCkkRave1', 'uhCkkRave2']);
  assert.equal(res.collected.length, 1);
  assert.equal(res.collected[0].amount, '150');
  assert.equal(res.collected[0].currency, 'HHT-GBP');
  assert.equal(res.failed.length, 1);
  assert.equal(res.failed[0].raveHash, 'uhCkkRave2');
});

test('a settlement payout still waiting to be collected is listed as pending, never as completed', async () => {
  const me = 'uhCAkAgentA';
  const settlement = {
    rave: 'uhCkkRaveSettle',
    outcome: 'settled',
    paid_host: '150',
    paid_guest: '50',
    paid_fee: '5',
    locked: '0',
    timestamp: 1_780_300_000_000_000,
    problems: [],
  };
  const booking = {
    request_hash: 'uhCkkReq01',
    request: { listing_hash: 'uhCkkListing01', check_in: 1_780_000_000_000_000, check_out: 1_780_259_200_000_000, guests: 1, message: '' },
    payment: {
      host: me,
      guest: 'uhCAkGuest',
      terms: { currency: 'HHT-GBP', unit_index: 0, accommodation: '150', deposit: '50', service_fee: '5', total: '205' },
      events: [],
      state: { booking_status: 'Completed', payment_status: 'Settled', last_outcome: 'settled', unyt_agreement: 'uhCkkAg1' },
    },
  } as never;
  const session = makeMockSession({
    me,
    incomingRaves: async () => [
      {
        id: 'uhCkkRaveSettle',
        details: { RAVE: { smart_agreement: 'uhCkkAg1', output: { unyt_allocation: [{ receiver: me, amounts: { '0': '150' } }] } } },
      },
    ],
  });
  const snap = await loadWalletSnapshot({
    agentKey: me,
    guestBookings: [],
    hostBookings: [booking],
    listingsByHash: {},
    photosByHash: {},
    deps: { getSession: async () => session, getEscrowHistory: async () => [settlement as never] },
  });
  const tx = snap.transactions.filter(t => t.referenceId === 'uhCkkRaveSettle');
  assert.equal(tx.length, 1, 'one entry for the RAVE');
  assert.equal(tx[0].status, 'pending');
  assert.equal(snap.incomingPayouts.length, 1);
  assert.equal(snap.balancesByCurrency['HHT-GBP'].ledgerBalance, '310', 'the ledger is not credited by an uncollected payout');
});

test('a verified payout whose RAVE has not reached this conductor is shown as released and arriving, and as received once the receipt is on my chain', async () => {
  const me = 'uhCAkGuestMe';
  const settlement = {
    rave: 'uhCkkRaveEur',
    outcome: 'settled',
    paid_host: '120',
    paid_guest: '60',
    paid_fee: '5',
    locked: '0',
    timestamp: 1_780_300_000_000_000,
    problems: [],
    output: { unyt_allocation: [{ receiver: 'uhCAkHost', amounts: { '1': '120' } }, { receiver: me, amounts: { '1': '60' } }] },
  };
  const booking = {
    request_hash: 'uhCkkReqEur',
    request: { listing_hash: 'uhCkkListingEur', check_in: 1_780_000_000_000_000, check_out: 1_780_172_800_000_000, guests: 2, message: '' },
    payment: {
      host: 'uhCAkHost',
      guest: me,
      terms: { currency: 'HHT-EUR', unit_index: 1, accommodation: '120', deposit: '60', service_fee: '5', total: '185' },
      events: [],
      state: { booking_status: 'Completed', payment_status: 'Settled', last_outcome: 'settled', unyt_agreement: 'uhCkkAgEur' },
    },
  } as never;
  const load = (history: unknown) =>
    loadWalletSnapshot({
      agentKey: me,
      guestBookings: [booking],
      hostBookings: [],
      listingsByHash: {},
      photosByHash: {},
      deps: { getSession: async () => makeMockSession({ me, history: async () => history }), getEscrowHistory: async () => [settlement as never] },
    });

  // Settled on HoloHomes, verified on Unyt, but not listed as incoming and no receipt yet.
  const arriving = await load({ items: [], low_boundary: 0, end_of_chain: true });
  const eur = arriving.balancesByCurrency['HHT-EUR'];
  assert.equal(eur.releasedNotArrived, '60', 'the deposit is owed, not lost');
  assert.equal(eur.unclaimedIncoming, '0', 'and not offered for collection before it is collectable');
  assert.equal(arriving.balancesByCurrency['HHT-GBP'].releasedNotArrived, '0', 'other currencies are unaffected');
  assert.ok(arriving.transactions.filter(t => t.referenceId === 'uhCkkRaveEur' && t.direction === 'in').every(t => t.status === 'pending'));

  // My own chain holds the receipt: received.
  const receipt = { id: 'uhCkkReceipt9', tx_type: 'Receipt', timestamp: 1_780_300_100_000_000, amount: { '1': '60' }, details: { Receipt: { source: { ExecutionInstance: 'uhCkkRaveEur' } } } };
  const received = await load({ items: [receipt], low_boundary: 0, end_of_chain: true });
  assert.equal(received.balancesByCurrency['HHT-EUR'].releasedNotArrived, '0');
});

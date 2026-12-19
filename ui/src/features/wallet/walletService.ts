import type {
  ActionHash,
  BookingView,
  Listing,
  ListingPhoto,
} from '../../adapters/HoloHomesAdapter';
import {
  currentDevnet,
  currentStandaloneSession,
  getEscrowSession,
  getSessionNetworkMeta,
  resetEscrowSession,
  type EscrowSession,
} from '../../unyt/session';
import { collectedRaves, verifiedHistory } from '../../../../unyt/lib/recovery.ts';
import {
  collectIncoming,
  paidTo,
  type BookingPaymentView,
  type EscrowExecution,
} from '../../../../unyt/lib/escrow.ts';
import { addAmounts, b64, raw, toMicros, type UnytClient } from '../../../../unyt/lib/transactor.ts';
import { buildWalletFixture } from './walletFixtures';
import {
  buildCurrencyBalances,
  classifyEscrowItem,
  deduplicateTransactions,
  extractIncomingPayouts,
  mapBookingEventToTransaction,
  mapEscrowExecutionToTransaction,
  mapNetworkCurrencies,
  mapUnytHistoryToTransactions,
  sanitizeWalletError,
  type BookingAgreementContext,
} from './walletMath';
import type {
  EscrowSummaryItem,
  IncomingPayoutItem,
  PayoutCollectionProgress,
  PayoutCollectionResult,
  WalletFixtureId,
  WalletSnapshot,
  WalletTransaction,
} from './walletTypes';

export interface WalletServiceDeps {
  getSession?: () => Promise<EscrowSession | null>;
  getEscrowHistory?: (
    unyt: UnytClient,
    view: BookingPaymentView,
  ) => Promise<(EscrowExecution & { problems: string[] })[]>;
}

export interface LoadWalletSnapshotParams {
  agentKey: string;
  guestBookings: BookingView[];
  hostBookings: BookingView[];
  listingsByHash: Record<ActionHash, Listing>;
  photosByHash: Record<ActionHash, ListingPhoto[]>;
  mockScenarioId?: WalletFixtureId | null;
  allowMock?: boolean;
  deps?: WalletServiceDeps;
  nowMs?: number;
}

function resolveListingInfo(
  listingHash: string,
  listingsByHash: Record<ActionHash, Listing>,
  photosByHash: Record<ActionHash, ListingPhoto[]>,
): { title: string; photoUrl: string | null } {
  const listing = listingsByHash[listingHash];
  const photos = photosByHash[listingHash] ?? [];
  const cover = photos.find(p => p.is_cover) ?? photos[0];
  return {
    title: listing?.title || 'Accommodation stay',
    photoUrl: cover?.storage_url ?? null,
  };
}

function mapIncomingPayoutsToTransactions(
  payouts: IncomingPayoutItem[],
): WalletTransaction[] {
  return payouts.map(p => ({
    id: `rave:${p.raveHash}`,
    dedupKey: `rave:${p.raveHash}`,
    type: p.bookingRole === 'guest' ? 'refund' : 'accommodation_payout',
    category: 'financial',
    title: 'Incoming escrow payout',
    description: p.listingTitle
      ? `Ready to collect for ${p.listingTitle}.`
      : 'Allocated to your account and awaiting ledger collection.',
    amount: p.amount,
    currency: p.currency,
    direction: 'in',
    status: 'pending',
    timestampMs: p.timestampMs,
    bookingHash: p.bookingHash,
    bookingRole: p.bookingRole,
    listingTitle: p.listingTitle,
    referenceId: p.raveHash,
    source: 'unyt_incoming',
  }));
}

/**
 * Loads an authoritative WalletSnapshot from the connected Unyt session, or returns
 * an honest no-wallet / error state. Mock fixtures are returned ONLY when explicitly
 * requested with `allowMock: true` and `mockScenarioId`.
 */
export async function loadWalletSnapshot(
  params: LoadWalletSnapshotParams,
): Promise<WalletSnapshot> {
  const {
    agentKey,
    guestBookings,
    hostBookings,
    listingsByHash,
    photosByHash,
    mockScenarioId = null,
    allowMock = false,
    deps,
    nowMs = Date.now(),
  } = params;

  if (allowMock && mockScenarioId) {
    return buildWalletFixture(mockScenarioId, agentKey, nowMs);
  }

  const getSession = deps?.getSession ?? getEscrowSession;
  const fetchEscrowHistory = deps?.getEscrowHistory ?? ((unyt: UnytClient, view: BookingPaymentView) => verifiedHistory({ unyt }, view));

  let session: EscrowSession | null = null;
  try {
    session = await getSession();
  } catch (err) {
    return {
      agentKey,
      status: 'error',
      isMockPreview: false,
      mockScenarioId: null,
      networkName: null,
      isTestNetwork: false,
      currencies: [],
      balancesByCurrency: {},
      escrowItems: [],
      incomingPayouts: [],
      transactions: [],
      historyScopeLabel: 'Wallet session failed to connect.',
      historyAvailable: false,
      lastRefreshedAt: null,
      errorMessage: sanitizeWalletError(err),
    };
  }

  if (!session) {
    const devnetConfigured =
      !deps?.getSession && (Boolean(currentDevnet()) || Boolean(currentStandaloneSession()));
    const networkMeta = !deps?.getSession ? getSessionNetworkMeta() : null;
    return {
      agentKey,
      status: devnetConfigured ? 'disconnected' : 'no_wallet',
      isMockPreview: false,
      mockScenarioId: null,
      networkName: devnetConfigured ? networkMeta?.networkName ?? null : null,
      isTestNetwork: devnetConfigured ? Boolean(networkMeta?.testNetwork) : false,
      currencies: [],
      balancesByCurrency: {},
      escrowItems: [],
      incomingPayouts: [],
      transactions: [],
      historyScopeLabel: devnetConfigured
        ? 'Could not reach your Unyt wallet node. Ensure it is running and retry.'
        : 'Connect to a HoloHomes network with Unyt enabled to view ledger balances and escrow history.',
      historyAvailable: false,
      lastRefreshedAt: null,
      errorMessage: devnetConfigured
        ? 'Your Unyt wallet connection is offline. Reconnect or click Retry to restore your session.'
        : null,
    };
  }

  if (session.me && agentKey && session.me !== agentKey) {
    if (!deps?.getSession) resetEscrowSession();
    return {
      agentKey,
      status: 'error',
      isMockPreview: false,
      mockScenarioId: null,
      networkName: null,
      isTestNetwork: false,
      currencies: [],
      balancesByCurrency: {},
      escrowItems: [],
      incomingPayouts: [],
      transactions: [],
      historyScopeLabel: 'Active session identity changed.',
      historyAvailable: false,
      lastRefreshedAt: null,
      errorMessage: 'Active wallet session did not match this agent identity. Retry to reconnect.',
    };
  }

  const currencies = mapNetworkCurrencies(
    session.devnet?.network?.currencies,
    session.services,
  );
  const networkName = session.devnet?.network?.name ?? 'Unyt Network';
  const isTestNetwork =
    currencies.some(c => c.testOnly) ||
    session.services.some(s => s.service?.test_network);

  if (currencies.length === 0) {
    return {
      agentKey,
      status: 'unsupported_network',
      isMockPreview: false,
      mockScenarioId: null,
      networkName,
      isTestNetwork,
      currencies: [],
      balancesByCurrency: {},
      escrowItems: [],
      incomingPayouts: [],
      transactions: [],
      historyScopeLabel: 'No supported currencies are configured on this network.',
      historyAvailable: false,
      lastRefreshedAt: null,
      errorMessage: 'This network does not advertise any supported HoloHomes currencies.',
    };
  }

  // Fetch authoritative Unyt ledger, credit limit, incoming RAVEs, and history concurrently
  const [ledgerRes, creditRes, incomingRes, historyRes] = await Promise.allSettled([
    session.unyt.getLedger(),
    session.unyt.getMyCurrentAppliedCreditLimit(),
    session.unyt.getIncomingRaves(),
    session.unyt.getHistory(),
  ]);

  const ledgerFailed = ledgerRes.status === 'rejected';
  const ledgerBalanceMap =
    ledgerRes.status === 'fulfilled' && ledgerRes.value?.balance
      ? ledgerRes.value.balance
      : null;
  const creditLimitMap =
    creditRes.status === 'fulfilled' && creditRes.value ? creditRes.value : null;
  const incomingRaves =
    incomingRes.status === 'fulfilled' && Array.isArray(incomingRes.value)
      ? incomingRes.value
      : [];

  const historyParsed =
    historyRes.status === 'fulfilled'
      ? mapUnytHistoryToTransactions(historyRes.value, currencies)
      : { items: [], supported: false };

  // Gather bookings (deduplicated by request_hash, preserving role context)
  const allBookings: { booking: BookingView; role: 'guest' | 'host' }[] = [];
  const seenBookings = new Set<string>();
  for (const b of guestBookings) {
    if (seenBookings.has(b.request_hash)) continue;
    seenBookings.add(b.request_hash);
    allBookings.push({ booking: b, role: 'guest' });
  }
  for (const b of hostBookings) {
    if (seenBookings.has(b.request_hash)) continue;
    seenBookings.add(b.request_hash);
    allBookings.push({ booking: b, role: 'host' });
  }

  // Refresh BookingPaymentView for bookings missing embedded payment or in a non-terminal escrow state
  const resolvedBookings = await Promise.all(
    allBookings.map(async ({ booking, role }) => {
      const existing = booking.payment;
      const isTerminal =
        existing === null ||
        (existing !== undefined &&
          (existing.state.payment_status === 'Settled' ||
            existing.state.payment_status === 'Refunded' ||
            existing.state.payment_status === 'PartiallyRefunded' ||
            existing.state.booking_status === 'Expired' ||
            existing.state.booking_status === 'Cancelled'));
      if (isTerminal) {
        return { booking, role, payment: existing };
      }
      try {
        const fetched = await session.hh.getBookingPayment(raw(booking.request_hash));
        return {
          booking: { ...booking, payment: fetched },
          role,
          payment: fetched,
        };
      } catch {
        return { booking, role, payment: existing ?? null };
      }
    }),
  );

  const escrowItems: EscrowSummaryItem[] = [];
  const bookingsByAgreement = new Map<string, BookingAgreementContext>();
  const rawTransactions: WalletTransaction[] = [...historyParsed.items];
  /** Every verified run of every booking, with its unit: what each released to this agent. */
  const verifiedRuns: { unit: string; execution: EscrowExecution & { problems: string[] } }[] = [];

  // Collect escrow summaries, HoloHomes booking events, and verified Unyt RAVEs per agreement
  await Promise.all(
    resolvedBookings.map(async ({ booking, role, payment }) => {
      const { title, photoUrl } = resolveListingInfo(
        booking.request.listing_hash,
        listingsByHash,
        photosByHash,
      );

      if (!payment) return;

      if (payment.state.unyt_agreement) {
        bookingsByAgreement.set(payment.state.unyt_agreement, {
          bookingHash: booking.request_hash,
          role,
          listingTitle: title,
        });
      }

      // The verified Unyt record first: what actually ran and what is still locked decides
      // how this booking counts in the balances (see describeEscrowState).
      let executions: (EscrowExecution & { problems: string[] })[] = [];
      if (payment.state.unyt_agreement) {
        try {
          executions = await fetchEscrowHistory(session.unyt, payment);
        } catch {
          // Agreement RAVE history unavailable for this booking; HoloHomes events remain intact
        }
      }
      const latest = executions.length ? [...executions].sort((a, b) => a.timestamp - b.timestamp)[executions.length - 1] : null;
      for (const execution of executions) verifiedRuns.push({ unit: String(payment.terms.unit_index), execution });

      const summary = classifyEscrowItem({
        booking,
        agentKey: session.me || agentKey,
        listingTitle: title,
        listingPhotoUrl: photoUrl,
        roleHint: role,
        record: latest ? { executed: true, stillLocked: latest.locked || '0' } : null,
      });
      if (summary) escrowItems.push(summary);

      for (const evt of payment.events ?? []) {
        const mapped = mapBookingEventToTransaction({
          eventView: evt,
          booking,
          listingTitle: title,
          agentKey: session.me || agentKey,
          roleHint: role,
        });
        if (mapped) rawTransactions.push(mapped);
      }

      for (const ex of executions) {
        rawTransactions.push(
          mapEscrowExecutionToTransaction({
            execution: ex,
            booking,
            listingTitle: title,
            agentKey: session.me || agentKey,
            roleHint: role,
          }),
        );
      }
    }),
  );

  const incomingPayouts = extractIncomingPayouts({
    incomingRaves,
    currencies,
    agentKey: session.me || agentKey,
    bookingsByAgreement,
  });
  rawTransactions.push(...mapIncomingPayoutsToTransactions(incomingPayouts));

  // A verified run that released money to this agent is received only when this agent's own
  // chain holds the receipt. If its RAVE is not even listed as incoming yet it is still owed:
  // shown as released and arriving, never as received and never as nothing.
  const me = session.me || agentKey;
  const releasedToMe = verifiedRuns.filter(r => !r.execution.problems.length && !!r.execution.output && toMicros(paidTo(r.execution.output, me, r.unit)) > 0n);
  const incomingIds = new Set(incomingRaves.map(tx => b64(tx.id as string)));
  const notArrived = new Set<string>();
  const releasedNotArrivedByUnit: Record<string, string> = {};
  if (releasedToMe.length && !ledgerFailed) {
    const receipts = await collectedRaves(session, { sinceMicros: Math.min(...releasedToMe.map(r => r.execution.timestamp)) }).catch(() => null);
    // Without a complete receipt scan nothing can be called "not arrived": leave those as they were.
    if (receipts?.complete) {
      for (const r of releasedToMe) {
        if (receipts.raves.has(r.execution.rave) || incomingIds.has(r.execution.rave)) continue;
        notArrived.add(r.execution.rave);
        releasedNotArrivedByUnit[r.unit] = addAmounts(releasedNotArrivedByUnit[r.unit] ?? '0', paidTo(r.execution.output, me, r.unit));
      }
    }
  }

  const balancesByCurrency = buildCurrencyBalances({
    currencies,
    ledgerBalanceMap,
    creditLimitMap,
    escrowItems,
    incomingRaves,
    agentKey: session.me || agentKey,
    ledgerFailed,
    releasedNotArrivedByUnit,
  });

  // A payout still listed as incoming has not been collected: whatever else says it was paid
  // out (the agreement's RAVE), for this agent it is pending until the receipt is written.
  const uncollected = new Set(incomingPayouts.map(p => p.raveHash));
  const transactions = deduplicateTransactions(rawTransactions).map(tx =>
    tx.referenceId && uncollected.has(tx.referenceId) && tx.direction === 'in'
      ? {
          ...tx,
          status: 'pending' as const,
          description: `${tx.description} Not in your balance yet: collect it to complete the receipt.`,
        }
      : tx.referenceId && notArrived.has(tx.referenceId) && tx.direction === 'in'
        ? {
            ...tx,
            status: 'pending' as const,
            description: `${tx.description} Released to you and still arriving at your account: not in your balance yet.`,
          }
        : tx,
  );

  const historyScopeLabel = historyParsed.supported
    ? 'Showing Unyt ledger history and booking escrow activity.'
    : 'Showing booking escrow payments and Unyt agreement settlements.';

  return {
    agentKey,
    status: ledgerFailed ? 'error' : 'connected',
    isMockPreview: false,
    mockScenarioId: null,
    networkName,
    isTestNetwork,
    currencies,
    balancesByCurrency,
    escrowItems: escrowItems.sort((a, b) => b.checkInUs - a.checkInUs),
    incomingPayouts,
    transactions,
    historyScopeLabel,
    historyAvailable: true,
    lastRefreshedAt: ledgerFailed ? null : nowMs,
    errorMessage: ledgerFailed ? sanitizeWalletError(ledgerRes.reason) : null,
  };
}

/**
 * Safely collects incoming RAVE allocations addressed to the active recipient into their
 * Unyt ledger. Re-reads `getIncomingRaves()` before writing receipts so previously collected
 * claims are never collected twice, and handles partial failures per RAVE independently.
 */
export async function collectIncomingPayouts(params: {
  agentKey: string;
  targets?: IncomingPayoutItem[];
  onProgress?: (progress: PayoutCollectionProgress) => void;
  deps?: WalletServiceDeps;
}): Promise<PayoutCollectionResult> {
  const { agentKey, targets, onProgress, deps } = params;
  const getSession = deps?.getSession ?? getEscrowSession;
  const session = await getSession();
  if (!session) {
    throw new Error('No live Unyt wallet session is connected.');
  }
  const activeKey = session.me || agentKey;
  if (session.me && agentKey && session.me !== agentKey) {
    throw new Error('Active wallet session does not match the current agent.');
  }

  const currencies = mapNetworkCurrencies(
    session.devnet?.network?.currencies,
    session.services,
  );
  const incomingRaves = await session.unyt.getIncomingRaves();
  const eligible = extractIncomingPayouts({
    incomingRaves: Array.isArray(incomingRaves) ? incomingRaves : [],
    currencies,
    agentKey: activeKey,
  });
  const eligibleHashes = new Set(eligible.map(e => e.raveHash));
  const targetMetaByRave = new Map((targets ?? []).map(t => [t.raveHash, t]));
  const itemsByRave = new Map<string, IncomingPayoutItem[]>();
  for (const item of eligible) itemsByRave.set(item.raveHash, [...(itemsByRave.get(item.raveHash) ?? []), item]);

  // The one receipt-writing path (unyt/lib/escrow.ts): shared with the booking's escrow panel
  // and recovery, so a payout collected there is never collected again here, and vice versa.
  const ids = targets?.length ? Array.from(new Set(targets.map(t => t.raveHash))) : Array.from(eligibleHashes);
  const outcome = await collectIncoming(session.unyt, {
    ids,
    select: tx => eligibleHashes.has(b64(tx.id)),
    note: 'HoloHomes booking payout',
    onProgress: (current, total, raveHash) => onProgress?.({ current, total, raveHash }),
  });

  const result: PayoutCollectionResult = {
    attempted: ids.length,
    collected: [],
    skippedAlreadyCollected: outcome.already,
    failed: [],
  };
  for (const tx of outcome.collected) {
    const raveHash = b64(tx.id);
    const meta = targetMetaByRave.get(raveHash);
    for (const item of itemsByRave.get(raveHash) ?? []) {
      result.collected.push({
        raveHash,
        amount: item.amount,
        currency: item.currency,
        bookingHash: meta?.bookingHash ?? item.bookingHash,
        listingTitle: meta?.listingTitle ?? item.listingTitle,
      });
    }
  }
  for (const { tx, error } of outcome.failed) {
    const raveHash = b64(tx.id);
    for (const item of itemsByRave.get(raveHash) ?? []) {
      result.failed.push({ raveHash, amount: item.amount, currency: item.currency, reason: sanitizeWalletError(new Error(error)) });
    }
  }

  return result;
}

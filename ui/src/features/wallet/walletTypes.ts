import type { BookingLifecycle, PaymentStatus } from '../../lib/bookingLifecycle';
import type { PriceReference } from '../../../../unyt/lib/escrow.ts';

export interface WalletCurrencyDefinition {
  symbol: string;
  fiat: string;
  /** Unyt unit-map key (discovered from network config / EscrowService, never hardcoded). */
  index: string;
  name: string;
  testOnly: boolean;
}

export type WalletConnectionStatusType =
  | 'connecting'
  | 'connected'
  | 'no_wallet'
  | 'disconnected'
  | 'unsupported_network'
  | 'error';

export type BalanceAvailability = 'available' | 'missing' | 'unavailable';

export interface CurrencyBalance {
  currency: WalletCurrencyDefinition;
  /** Authoritative balance from Unyt getLedger().balance[index], or null if missing/unavailable. */
  ledgerBalance: string | null;
  /** Authoritative credit limit from getMyCurrentAppliedCreditLimit()[index], or null. */
  creditLimit: string | null;
  /** ledgerBalance + creditLimit when both exist, else ledgerBalance (or null if ledgerBalance missing). */
  availableSpendingPower: string | null;
  /** Guest funds currently locked in active/disputed escrow agreements (excludes pending refunds). */
  heldInEscrow: string | null;
  /** Guest funds awaiting refund (CancellationPending escrow bookings). */
  pendingRefunds: string | null;
  /** Host expected accommodation payouts for active confirmed/checked-out/pending-settlement stays. */
  pendingHostPayouts: string | null;
  /** Uncollected incoming RAVE allocations addressed to this agent (claims not yet receipted). */
  unclaimedIncoming: string | null;
  /**
   * Payouts a verified escrow run released to this agent that its conductor does not list as
   * incoming yet (still propagating), so they can neither be collected nor counted as received.
   * Owed, not lost: docs/FINANCIAL_RECONCILIATION.md.
   */
  releasedNotArrived: string | null;
  balanceStatus: BalanceAvailability;
}

export type WalletTransactionType =
  | 'booking_payment'
  | 'escrow_lock'
  | 'accommodation_payout'
  | 'deposit_return'
  | 'refund'
  | 'service_fee'
  | 'dispute_settlement'
  | 'credit_allocation'
  | 'booking_event'
  | 'other';

export type WalletTransactionCategory = 'financial' | 'informational';

export type WalletTransactionStatus =
  | 'completed'
  | 'pending'
  | 'locked'
  | 'failed'
  | 'disputed';

export type WalletTransactionDirection = 'in' | 'out' | 'locked' | 'neutral';

export type WalletTransactionSource =
  | 'unyt_rave'
  | 'unyt_history'
  | 'unyt_incoming'
  | 'holohomes_escrow';

export interface WalletTransaction {
  id: string;
  /** Canonical deduplication key across Unyt RAVEs, ledger history, and HoloHomes events. */
  dedupKey: string;
  type: WalletTransactionType;
  category: WalletTransactionCategory;
  title: string;
  description: string;
  /** Exact decimal string or null for informational / unknown-amount items. */
  amount: string | null;
  currency: string;
  direction: WalletTransactionDirection;
  status: WalletTransactionStatus;
  /** Unix milliseconds, or null if unavailable. */
  timestampMs: number | null;
  bookingHash?: string | null;
  bookingRole?: 'guest' | 'host' | null;
  listingHash?: string | null;
  listingTitle?: string | null;
  referenceId: string;
  source: WalletTransactionSource;
  verified?: boolean;
  verificationProblems?: string[];
  breakdown?: {
    host?: string;
    guest?: string;
    fee?: string;
    locked?: string;
  };
}

export type EscrowBucket =
  | 'held_in_escrow'
  | 'pending_refund'
  | 'pending_payout'
  | 'awaiting_payment'
  | 'settled_or_closed';

export interface EscrowSummaryItem {
  bookingHash: string;
  role: 'guest' | 'host';
  listingHash: string;
  listingTitle: string;
  listingPhotoUrl?: string | null;
  checkInUs: number;
  checkOutUs: number;
  currency: string;
  accommodation: string;
  deposit: string;
  serviceFee: string;
  total: string;
  lockedAmount: string | null;
  lifecycle: BookingLifecycle;
  paymentStatus: PaymentStatus | null;
  plainExplanation: string;
  expectedNextAction: string;
  isOutstanding: boolean;
  bucket: EscrowBucket;
  priceReference?: PriceReference | null;
}

export type WalletFixtureId =
  | 'new-guest'
  | 'guest-with-funds'
  | 'guest-locked-escrow'
  | 'guest-awaiting-refund'
  | 'host-awaiting-payout'
  | 'host-completed-stays'
  | 'multi-currency'
  | 'disputed-booking'
  | 'disconnected-wallet';

export interface IncomingPayoutItem {
  raveHash: string;
  agreementHash: string | null;
  amount: string;
  currency: string;
  unitIndex: string;
  bookingHash: string | null;
  bookingRole: 'guest' | 'host' | null;
  listingTitle: string | null;
  timestampMs: number | null;
}

export interface PayoutCollectionProgress {
  current: number;
  total: number;
  raveHash: string;
}

export interface PayoutCollectionResult {
  attempted: number;
  collected: Array<{
    raveHash: string;
    amount: string;
    currency: string;
    bookingHash: string | null;
    listingTitle: string | null;
  }>;
  skippedAlreadyCollected: string[];
  failed: Array<{
    raveHash: string;
    amount: string;
    currency: string;
    reason: string;
  }>;
}

export interface WalletSnapshot {
  agentKey: string;
  status: WalletConnectionStatusType;
  isMockPreview: boolean;
  mockScenarioId: WalletFixtureId | null;
  networkName: string | null;
  isTestNetwork: boolean;
  currencies: WalletCurrencyDefinition[];
  balancesByCurrency: Record<string, CurrencyBalance>;
  escrowItems: EscrowSummaryItem[];
  incomingPayouts: IncomingPayoutItem[];
  transactions: WalletTransaction[];
  historyScopeLabel: string;
  historyAvailable: boolean;
  lastRefreshedAt: number | null;
  errorMessage: string | null;
}

export interface WalletTransactionFilters {
  currency: string;
  type: 'all' | WalletTransactionType;
  dateRange: 'all' | '7d' | '30d' | '90d';
  status: 'all' | WalletTransactionStatus;
  includeInformational: boolean;
}

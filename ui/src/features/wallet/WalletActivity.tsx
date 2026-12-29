import { useMemo } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Clock,
  FileText,
  Filter,
  Lock,
  Receipt,
  ShieldAlert,
} from 'lucide-react';
import { formatExactAmount } from '../payment/paymentMath';
import type {
  WalletCurrencyDefinition,
  WalletTransaction,
  WalletTransactionFilters,
  WalletTransactionStatus,
  WalletTransactionType,
} from './walletTypes';

export interface WalletActivityProps {
  transactions: WalletTransaction[];
  currencies: WalletCurrencyDefinition[];
  filters: WalletTransactionFilters;
  scopeLabel: string;
  isLoading: boolean;
  onChangeFilters: (next: WalletTransactionFilters) => void;
  onSelectTransaction: (tx: WalletTransaction) => void;
}

const TYPE_LABELS: Record<'all' | WalletTransactionType, string> = {
  all: 'All types',
  booking_payment: 'Booking payments',
  escrow_lock: 'Escrow locks',
  accommodation_payout: 'Accommodation payouts',
  deposit_return: 'Deposit returns',
  refund: 'Refunds',
  service_fee: 'Service fees',
  dispute_settlement: 'Dispute settlements',
  credit_allocation: 'Test credit allocations',
  booking_event: 'Booking milestones',
  other: 'Other ledger entries',
};

const STATUS_LABELS: Record<'all' | WalletTransactionStatus, string> = {
  all: 'All statuses',
  completed: 'Completed',
  locked: 'Locked',
  pending: 'Pending',
  disputed: 'Disputed',
  failed: 'Failed',
};

const STATUS_BADGE: Record<WalletTransactionStatus, string> = {
  completed: 'border-[#C5E5D4] bg-[#E7F4ED] text-[#1F6E4A]',
  locked: 'border-[#E8E2D9] bg-[#FBF8F4] text-[#9A5718]',
  pending: 'border-[#B86B21]/40 bg-[#FFF8EF] text-[#9A5718]',
  disputed: 'border-[#C83E37]/30 bg-[#FDF2F1] text-[#C83E37]',
  failed: 'border-[#C83E37]/30 bg-[#FDF2F1] text-[#C83E37]',
};

function DirectionIcon({ tx }: { tx: WalletTransaction }) {
  if (tx.category === 'informational') {
    return (
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FAF9F6] text-[#6B625C]">
        <FileText className="h-4 w-4" aria-hidden="true" />
      </span>
    );
  }
  if (tx.status === 'disputed') {
    return (
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FDF2F1] text-[#C83E37]">
        <ShieldAlert className="h-4 w-4" aria-hidden="true" />
      </span>
    );
  }
  if (tx.direction === 'in') {
    return (
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#E7F4ED] text-[#1F6E4A]">
        <ArrowDownLeft className="h-4 w-4" aria-hidden="true" />
      </span>
    );
  }
  if (tx.direction === 'out') {
    return (
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F4EDE4] text-[#2B2320]">
        <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
      </span>
    );
  }
  if (tx.direction === 'locked') {
    return (
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FFF8EF] text-[#B86B21]">
        <Lock className="h-4 w-4" aria-hidden="true" />
      </span>
    );
  }
  return (
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#FAF9F6] text-[#6B625C]">
      <Clock className="h-4 w-4" aria-hidden="true" />
    </span>
  );
}

export function WalletActivity({
  transactions,
  currencies,
  filters,
  scopeLabel,
  isLoading,
  onChangeFilters,
  onSelectTransaction,
}: WalletActivityProps) {
  const filtered = useMemo(() => {
    const now = Date.now();
    const cutoffMs =
      filters.dateRange === '7d'
        ? now - 7 * 86_400_000
        : filters.dateRange === '30d'
          ? now - 30 * 86_400_000
          : filters.dateRange === '90d'
            ? now - 90 * 86_400_000
            : 0;

    return transactions.filter(tx => {
      if (!filters.includeInformational && tx.category === 'informational') return false;
      if (filters.currency !== 'all' && tx.currency !== filters.currency) return false;
      if (filters.type !== 'all' && tx.type !== filters.type) return false;
      if (filters.status !== 'all' && tx.status !== filters.status) return false;
      if (cutoffMs > 0 && tx.timestampMs !== null && tx.timestampMs < cutoffMs) return false;
      return true;
    });
  }, [transactions, filters]);

  const informationalCount = useMemo(
    () => transactions.filter(t => t.category === 'informational').length,
    [transactions],
  );

  return (
    <section aria-labelledby="wallet-activity-heading" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2
            id="wallet-activity-heading"
            className="font-editorial text-xl font-semibold text-[#231D1A]"
          >
            Activity & history
          </h2>
          <p className="mt-0.5 text-xs text-[#6B625C]">{scopeLabel}</p>
        </div>

        {informationalCount > 0 && (
          <label className="inline-flex min-h-9 items-center gap-2 rounded-full border border-[#E8E2D9] bg-white px-3 py-1.5 text-xs font-medium text-[#231D1A] cursor-pointer">
            <input
              type="checkbox"
              checked={filters.includeInformational}
              onChange={e =>
                onChangeFilters({ ...filters, includeInformational: e.target.checked })
              }
              className="h-3.5 w-3.5 rounded accent-[#2B2320]"
            />
            <span>Include booking milestones ({informationalCount})</span>
          </label>
        )}
      </div>

      {/* Filter bar */}
      <div className="grid grid-cols-1 gap-2.5 rounded-2xl border border-[#E8E2D9] bg-white p-3.5 sm:grid-cols-2 lg:grid-cols-4">
        <label className="flex flex-col gap-1 text-[11px] font-semibold uppercase tracking-wider text-[#6B625C]">
          <span className="inline-flex items-center gap-1">
            <Filter className="h-3 w-3" aria-hidden="true" />
            Currency
          </span>
          <select
            aria-label="Filter by currency"
            value={filters.currency}
            onChange={e => onChangeFilters({ ...filters, currency: e.target.value })}
            className="min-h-10 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 text-xs font-medium text-[#231D1A]"
          >
            <option value="all">All currencies</option>
            {currencies.map(c => (
              <option key={c.symbol} value={c.symbol}>
                {c.symbol}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-[11px] font-semibold uppercase tracking-wider text-[#6B625C]">
          <span>Type</span>
          <select
            aria-label="Filter by transaction type"
            value={filters.type}
            onChange={e =>
              onChangeFilters({
                ...filters,
                type: e.target.value as WalletTransactionFilters['type'],
              })
            }
            className="min-h-10 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 text-xs font-medium text-[#231D1A]"
          >
            {(Object.keys(TYPE_LABELS) as Array<'all' | WalletTransactionType>).map(key => (
              <option key={key} value={key}>
                {TYPE_LABELS[key]}
              </option>
            ))}
          </select>
        </label>

        <label className="flex flex-col gap-1 text-[11px] font-semibold uppercase tracking-wider text-[#6B625C]">
          <span>Date range</span>
          <select
            aria-label="Filter by date range"
            value={filters.dateRange}
            onChange={e =>
              onChangeFilters({
                ...filters,
                dateRange: e.target.value as WalletTransactionFilters['dateRange'],
              })
            }
            className="min-h-10 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 text-xs font-medium text-[#231D1A]"
          >
            <option value="all">All dates</option>
            <option value="7d">Last 7 days</option>
            <option value="30d">Last 30 days</option>
            <option value="90d">Last 90 days</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-[11px] font-semibold uppercase tracking-wider text-[#6B625C]">
          <span>Status</span>
          <select
            aria-label="Filter by status"
            value={filters.status}
            onChange={e =>
              onChangeFilters({
                ...filters,
                status: e.target.value as WalletTransactionFilters['status'],
              })
            }
            className="min-h-10 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 text-xs font-medium text-[#231D1A]"
          >
            {(Object.keys(STATUS_LABELS) as Array<'all' | WalletTransactionStatus>).map(key => (
              <option key={key} value={key}>
                {STATUS_LABELS[key]}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Activity list */}
      {isLoading && transactions.length === 0 ? (
        <div className="space-y-2.5">
          {[1, 2, 3].map(n => (
            <div
              key={n}
              className="h-20 animate-pulse rounded-2xl border border-[#E8E2D9] bg-white"
            />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-[#E8E2D9] bg-white p-6 text-center space-y-2">
          <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full bg-[#F4EDE4] text-[#6B625C]">
            <Receipt className="h-5 w-5" aria-hidden="true" />
          </div>
          <p className="text-sm font-semibold text-[#231D1A]">
            {transactions.length === 0
              ? 'No transactions recorded yet'
              : 'No activity matches these filters'}
          </p>
          <p className="mx-auto max-w-md text-xs text-[#6B625C]">
            {transactions.length === 0
              ? 'Booking payments, escrow locks, refunds, and payouts appear here once they occur on your connected Unyt account.'
              : 'Try broadening the currency, type, date range, or status filters.'}
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-[#E8E2D9] overflow-hidden rounded-2xl border border-[#E8E2D9] bg-white">
          {filtered.map(tx => {
            const amountText =
              tx.amount !== null
                ? `${tx.direction === 'in' ? '+' : tx.direction === 'out' ? '−' : ''}${formatExactAmount(tx.amount, tx.currency)}`
                : tx.category === 'informational'
                  ? 'Milestone'
                  : 'Amount unavailable';

            return (
              <li key={tx.id}>
                <button
                  type="button"
                  onClick={() => onSelectTransaction(tx)}
                  className="flex w-full items-start justify-between gap-3 px-4 py-3.5 text-left transition-colors hover:bg-[#FAF9F6] focus-visible:bg-[#FAF9F6] focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-[#B86B21] cursor-pointer"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <DirectionIcon tx={tx} />
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-[#231D1A]">{tx.title}</span>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${STATUS_BADGE[tx.status]}`}
                        >
                          {STATUS_LABELS[tx.status]}
                        </span>
                        {tx.category === 'informational' && (
                          <span className="rounded-full border border-[#E8E2D9] bg-[#FAF9F6] px-2 py-0.5 text-[10px] font-medium text-[#6B625C]">
                            Event
                          </span>
                        )}
                      </div>
                      <p className="text-xs text-[#6B625C] line-clamp-1">{tx.description}</p>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-[#6B625C]">
                        {tx.listingTitle && (
                          <span className="font-medium text-[#231D1A] truncate max-w-[220px]">
                            {tx.listingTitle}
                          </span>
                        )}
                        <span>
                          {tx.timestampMs
                            ? new Date(tx.timestampMs).toLocaleString([], {
                                dateStyle: 'medium',
                                timeStyle: 'short',
                              })
                            : 'Timestamp unavailable'}
                        </span>
                        <span className="font-mono text-[10px]">
                          Ref {tx.referenceId.slice(0, 10)}…
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="shrink-0 text-right">
                    <div
                      className={`text-sm font-bold tabular-nums ${
                        tx.direction === 'in'
                          ? 'text-[#1F6E4A]'
                          : tx.direction === 'locked'
                            ? 'text-[#9A5718]'
                            : 'text-[#231D1A]'
                      }`}
                    >
                      {amountText}
                    </div>
                    <div className="mt-0.5 text-[10px] font-medium text-[#6B625C]">
                      View details
                    </div>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

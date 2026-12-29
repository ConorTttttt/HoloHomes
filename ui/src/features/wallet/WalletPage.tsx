import { useState } from 'react';
import { FlaskConical, Wallet } from 'lucide-react';
import { ConnectionDiagnosticsPanel } from './ConnectionDiagnosticsPanel';
import { EscrowSummary } from './EscrowSummary';
import { PendingPayoutsCard } from './PendingPayoutsCard';
import { TestCreditOnboardingCard } from './TestCreditOnboardingCard';
import { TransactionDetails } from './TransactionDetails';
import { WalletActivity } from './WalletActivity';
import { WalletConnectionStatus } from './WalletConnectionStatus';
import { WALLET_FIXTURE_LIST } from './walletFixtures';
import { WalletOverview } from './WalletOverview';
import type {
  ConnectionDiagnosticsSnapshot,
  CreditCheckOutcome,
  WalletConnectionStatusSnapshot,
} from './walletConnectionTypes';
import type {
  PayoutCollectionProgress,
  PayoutCollectionResult,
  WalletFixtureId,
  WalletSnapshot,
  WalletTransaction,
  WalletTransactionFilters,
} from './walletTypes';

export interface WalletPageProps {
  snapshot: WalletSnapshot | null;
  isLoading: boolean;
  isRefreshing: boolean;
  isStale: boolean;
  canUseMockScenarios: boolean;
  mockScenarioId: WalletFixtureId | null;
  isCollectingPayouts?: boolean;
  collectionProgress?: PayoutCollectionProgress | null;
  lastCollectionResult?: PayoutCollectionResult | null;
  connectionStatus?: WalletConnectionStatusSnapshot;
  diagnostics?: ConnectionDiagnosticsSnapshot;
  connectionBusy?: boolean;
  onReconnect?: () => void;
  onRetrySetup?: () => void;
  onResumeOnboarding?: () => void;
  onRequestTestCredits?: () => Promise<CreditCheckOutcome>;
  onCollectPayouts?: () => void;
  onSelectMockScenario: (scenario: WalletFixtureId | null) => void;
  onRefresh: () => void;
  onOpenBooking: (role: 'guest' | 'host', bookingHash: string) => void;
}

const DEFAULT_FILTERS: WalletTransactionFilters = {
  currency: 'all',
  type: 'all',
  dateRange: 'all',
  status: 'all',
  includeInformational: true,
};

export function WalletPage({
  snapshot,
  isLoading,
  isRefreshing,
  isStale,
  canUseMockScenarios,
  mockScenarioId,
  isCollectingPayouts = false,
  collectionProgress = null,
  lastCollectionResult = null,
  connectionStatus,
  diagnostics,
  connectionBusy = false,
  onReconnect,
  onRetrySetup,
  onResumeOnboarding,
  onRequestTestCredits,
  onCollectPayouts,
  onSelectMockScenario,
  onRefresh,
  onOpenBooking,
}: WalletPageProps) {
  const [filters, setFilters] = useState<WalletTransactionFilters>(DEFAULT_FILTERS);
  const [selectedTx, setSelectedTx] = useState<WalletTransaction | null>(null);

  const handleSelectCurrency = (currencySymbol: string) => {
    setFilters(prev => ({ ...prev, currency: currencySymbol }));
  };

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 pb-6 pt-2 sm:px-6 md:gap-6 md:py-8 lg:px-8">
      {/* Page Header */}
      <div className="sr-only md:not-sr-only">
        <div className="flex items-start gap-3">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#F4EDE4] text-[#B86B21]">
            <Wallet className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h1 className="font-editorial text-2xl sm:text-3xl font-semibold text-[#231D1A]">
              Travel Wallet
            </h1>
            <p className="mt-1 text-xs sm:text-sm text-[#6B625C]">
              Your test credits, payments held for stays, and payment history.
            </p>
          </div>
        </div>
      </div>

      {/* Mock Preview Scenario Bar — ONLY in explicit mock/browser preview mode */}
      {canUseMockScenarios && (
        <div className="order-last rounded-2xl border border-dashed border-[#B86B21]/50 bg-[#FFF8EF]/70 p-3.5 text-xs space-y-2 md:order-none">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#9A5718]">
              <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {mockScenarioId
                  ? 'Preview mode: viewing simulated wallet scenario (mock data)'
                  : 'Browser preview mode: live session has no Unyt wallet · test scenarios optional'}
              </span>
            </span>
            {mockScenarioId && (
              <button
                type="button"
                onClick={() => onSelectMockScenario(null)}
                className="rounded-lg border border-[#B86B21]/40 bg-white px-2.5 py-1 text-[11px] font-semibold text-[#9A5718] hover:bg-[#FFF8EF] cursor-pointer"
              >
                Exit preview (show real state)
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[11px] font-medium text-[#6B625C]">Scenario:</span>
            {WALLET_FIXTURE_LIST.map(sc => {
              const active = mockScenarioId === sc.id;
              return (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => onSelectMockScenario(active ? null : sc.id)}
                  title={sc.description}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'border-[#2B2320] bg-[#2B2320] text-white'
                      : 'border-[#E8E2D9] bg-white text-[#231D1A] hover:border-[#B86B21]'
                  }`}
                >
                  {sc.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Connection Status */}
      <WalletConnectionStatus
        snapshot={snapshot}
        isLoading={isLoading}
        isRefreshing={isRefreshing}
        isStale={isStale}
        canSetupWallet={Boolean(connectionStatus?.bridgeAvailable)}
        onSetupWallet={onResumeOnboarding}
        onRetry={onRefresh}
      />

      {diagnostics && (
        <div className="order-1 md:order-none">
        <ConnectionDiagnosticsPanel
          diagnostics={diagnostics}
          isBusy={connectionBusy || isRefreshing}
          onRefreshWallet={onRefresh}
          onReconnect={onReconnect}
          onRetrySetup={onRetrySetup}
          onResumeOnboarding={onResumeOnboarding}
        />
        </div>
      )}

      {/* Balances, Payout Collection, Escrow Summary, and Activity when connected or errored with partial currencies */}
      {snapshot && (snapshot.status === 'connected' || snapshot.currencies.length > 0) && (
        <>
          <WalletOverview
            snapshot={snapshot}
            selectedCurrency={filters.currency}
            onSelectCurrency={handleSelectCurrency}
          />

          {connectionStatus && !snapshot.isMockPreview && (
            <TestCreditOnboardingCard
              walletSnapshot={snapshot}
              creditStatus={connectionStatus.creditStatus}
              appliedCreditLimits={connectionStatus.appliedCreditLimits}
              onRequestTestCredits={onRequestTestCredits}
            />
          )}

          {onCollectPayouts && (
            <PendingPayoutsCard
              payouts={snapshot.incomingPayouts}
              isCollecting={isCollectingPayouts}
              progress={collectionProgress}
              lastResult={lastCollectionResult}
              onCollect={onCollectPayouts}
              onOpenBooking={onOpenBooking}
            />
          )}

          <EscrowSummary
            items={snapshot.escrowItems}
            balancesByCurrency={snapshot.balancesByCurrency}
            onOpenBooking={onOpenBooking}
          />

          <WalletActivity
            transactions={snapshot.transactions}
            currencies={snapshot.currencies}
            filters={filters}
            scopeLabel={snapshot.historyScopeLabel}
            isLoading={isLoading || isRefreshing}
            onChangeFilters={setFilters}
            onSelectTransaction={setSelectedTx}
          />
        </>
      )}

      <TransactionDetails
        transaction={selectedTx}
        onClose={() => setSelectedTx(null)}
        onOpenBooking={onOpenBooking}
      />
    </div>
  );
}

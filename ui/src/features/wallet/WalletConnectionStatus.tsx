import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  WifiOff,
} from 'lucide-react';
import type { WalletSnapshot } from './walletTypes';

export interface WalletConnectionStatusProps {
  snapshot: WalletSnapshot | null;
  isLoading: boolean;
  isRefreshing: boolean;
  isStale: boolean;
  canSetupWallet?: boolean;
  onSetupWallet?: () => void;
  onRetry: () => void;
}

export function WalletConnectionStatus({
  snapshot,
  isLoading,
  isRefreshing,
  isStale,
  canSetupWallet = false,
  onSetupWallet,
  onRetry,
}: WalletConnectionStatusProps) {
  if (isLoading && !snapshot) {
    return (
      <div
        role="status"
        className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#E8E2D9] bg-white px-4 py-3 text-xs text-[#6B625C]"
      >
        <span className="inline-flex items-center gap-2 font-medium text-[#231D1A]">
          <Loader2 className="h-4 w-4 animate-spin text-[#B86B21]" aria-hidden="true" />
          Connecting to your travel payment account…
        </span>
      </div>
    );
  }

  if (!snapshot) return null;

  if (snapshot.status === 'no_wallet' || snapshot.status === 'disconnected') {
    const isDisconnectedDevnet = snapshot.status === 'disconnected';
    return (
      <div
        role="status"
        className="rounded-2xl border border-[#E8E2D9] bg-white p-5 space-y-3"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#F4EDE4] text-[#6B625C]">
              <WifiOff className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-[#231D1A]">
                {isDisconnectedDevnet
                  ? 'Wallet connection offline'
                  : 'No Unyt wallet connected in this session'}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#6B625C]">
                {isDisconnectedDevnet && snapshot.errorMessage
                  ? snapshot.errorMessage
                  : canSetupWallet
                    ? 'Join an authorised HoloHomes test community to create your Travel Wallet and access HHT test credits.'
                    : 'Ordinary browser sessions and standard Holochain launcher previews do not yet include a live Unyt payment cell. Balances and escrow settlements appear here automatically when you sign in on a Unyt-enabled network such as the HoloHomes Standalone Launcher or HoloHomes Test devnet.'}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {!isDisconnectedDevnet && canSetupWallet && onSetupWallet && (
              <button
                type="button"
                onClick={onSetupWallet}
                data-testid="wallet-setup-btn"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
              >
                <span>Set up wallet</span>
              </button>
            )}
            <button
              type="button"
              onClick={onRetry}
              disabled={isRefreshing}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>{isDisconnectedDevnet ? 'Retry' : 'Check connection'}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (snapshot.status === 'unsupported_network' || snapshot.status === 'error') {
    return (
      <div
        role="alert"
        className="rounded-2xl border border-[#C83E37]/30 bg-[#FDF2F1] p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-[#C83E37]" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-[#231D1A]">
                {snapshot.status === 'unsupported_network'
                  ? 'Unsupported payment network'
                  : 'Could not refresh wallet balances'}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[#6B625C]">
                {snapshot.errorMessage ||
                  'Unable to retrieve authoritative ledger data right now. Your funds are unaffected.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onRetry}
            disabled={isRefreshing}
            className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>Retry</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#E8E2D9] bg-white px-4 py-2.5 text-xs">
      <div className="flex flex-wrap items-center gap-2.5 min-w-0">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-[#C5E5D4] bg-[#E7F4ED] px-2.5 py-0.5 font-semibold text-[#1F6E4A]">
          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>{snapshot.isMockPreview ? 'Preview active' : 'Wallet connected'}</span>
        </span>
        {snapshot.networkName && (
          <span className="text-[#6B625C] truncate">
            Network: <span className="font-semibold text-[#231D1A]">{snapshot.networkName}</span>
          </span>
        )}
        {isStale && (
          <span className="rounded-full border border-[#B86B21]/40 bg-[#FFF8EF] px-2 py-0.5 text-[11px] font-semibold text-[#9A5718]">
            May be out of date
          </span>
        )}
      </div>

      <div className="flex items-center gap-3">
        {snapshot.lastRefreshedAt && (
          <span className="text-[11px] text-[#6B625C] tabular-nums">
            Updated {new Date(snapshot.lastRefreshedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
          </span>
        )}
        <button
          type="button"
          onClick={onRetry}
          disabled={isRefreshing}
          aria-label="Refresh wallet balances and activity"
          className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-1.5 font-semibold text-[#231D1A] hover:border-[#D4CBC0] disabled:opacity-50 cursor-pointer"
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`}
            aria-hidden="true"
          />
          <span>{isRefreshing ? 'Refreshing…' : 'Refresh'}</span>
        </button>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Heart,
  ChevronUp,
  Compass,
  Copy,
  Home,
  KeyRound,
  Layers,
  Loader2,
  Luggage,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Unlink,
  User,
  Wallet,
  Wifi,
  Wrench,
} from 'lucide-react';
import type { AgentPubKey, IdentityLink, ListingView } from '../../adapters/HomesDemoAdapter';
import { CURRENCY_OPTIONS, type CurrencyCode } from '../../lib/currency';
import { vaultStatusText } from '../../identity';
import { formatExactAmount } from '../payment/paymentMath';
import type { ExperiencePreference, OnboardingPreferences } from '../onboarding/onboardingTypes';
import type { ConnectionDiagnosticsSnapshot } from '../wallet/walletConnectionTypes';
import type { WalletSnapshot } from '../wallet/walletTypes';
import type { DesktopBridge } from '../desktop/desktopBridge';
import { DesktopSettingsSection } from '../desktop/DesktopSettingsSection';

export interface AccountDashboardProps {
  myAgent: AgentPubKey;
  identityLinks: IdentityLink[];
  myListings: ListingView[];
  upcomingTripsCount: number;
  pendingHostCount: number;
  savedCount: number;
  currency: CurrencyCode;
  onboardingPreferences: OnboardingPreferences;
  walletSnapshot: WalletSnapshot | null;
  walletLoading: boolean;
  diagnostics?: ConnectionDiagnosticsSnapshot;
  isMockMode: boolean;
  latencyMs: number;
  drawIndexCells: boolean;
  onChangeCurrency: (currency: CurrencyCode) => void;
  onChangeExperience: (experience: ExperiencePreference) => void;
  onReopenOnboarding: () => void;
  onOpenWallet: () => void;
  onOpenTrips: () => void;
  onOpenSaved: () => void;
  onOpenHosting: () => void;
  onLinkIdentity: () => Promise<void>;
  onRevokeLink: (attestationHash: string) => Promise<void>;
  onToggleLatency: () => void;
  onToggleDrawIndexCells: () => void;
  onResetDemo: () => void;
  desktopBridge?: DesktopBridge | null;
  onOpenAbout?: () => void;
  onNotify?: (message: string, isError?: boolean) => void;
}

export function AccountDashboard({
  myAgent,
  identityLinks,
  myListings,
  upcomingTripsCount,
  pendingHostCount,
  savedCount,
  currency,
  onboardingPreferences,
  walletSnapshot,
  walletLoading,
  diagnostics,
  isMockMode,
  latencyMs,
  drawIndexCells,
  onChangeCurrency,
  onChangeExperience,
  onReopenOnboarding,
  onOpenWallet,
  onOpenTrips,
  onOpenSaved,
  onOpenHosting,
  onLinkIdentity,
  onRevokeLink,
  onToggleLatency,
  onToggleDrawIndexCells,
  onResetDemo,
  desktopBridge,
  onOpenAbout,
  onNotify,
}: AccountDashboardProps) {
  const [vaultDisplayName, setVaultDisplayName] = useState<string | null>(null);
  const [vaultStatus, setVaultStatus] = useState<string>('Checking Flowsta Vault…');
  const [busyIdentity, setBusyIdentity] = useState(false);
  const [identityError, setIdentityError] = useState<string | null>(null);
  const [techDetailsOpen, setTechDetailsOpen] = useState(false);
  const [devToolsOpen, setDevToolsOpen] = useState(false);
  const [copiedAgent, setCopiedAgent] = useState(false);

  useEffect(() => {
    let active = true;
    vaultStatusText()
      .then(txt => {
        if (!active) return;
        setVaultStatus(txt);
        const match = /unlocked as (.+)$/.exec(txt);
        setVaultDisplayName(match ? match[1] : null);
      })
      .catch(() => {
        if (active) setVaultStatus('Flowsta Vault: not reachable');
      });
    return () => {
      active = false;
    };
  }, [identityLinks.length]);

  const isVerified = identityLinks.length > 0;
  const hostNameFromListing =
    myListings.find(
      l => l.listing.extras?.host_name && l.listing.extras.host_name.toLowerCase() !== 'you',
    )?.listing.extras?.host_name ?? null;
  const primaryDisplayName =
    vaultDisplayName ||
    hostNameFromListing ||
    (myListings.length > 0 ? 'Host and traveller' : 'Traveller');

  const handleCopyAgent = async () => {
    if (!myAgent) return;
    try {
      await navigator.clipboard.writeText(myAgent);
      setCopiedAgent(true);
      setTimeout(() => setCopiedAgent(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleLink = async () => {
    setBusyIdentity(true);
    setIdentityError(null);
    try {
      await onLinkIdentity();
    } catch (e) {
      setIdentityError(e instanceof Error ? e.message : 'Unable to link identity right now.');
    } finally {
      setBusyIdentity(false);
    }
  };

  const handleRevoke = async (hash: string) => {
    setBusyIdentity(true);
    setIdentityError(null);
    try {
      await onRevokeLink(hash);
    } catch (e) {
      setIdentityError(e instanceof Error ? e.message : 'Unable to unlink identity right now.');
    } finally {
      setBusyIdentity(false);
    }
  };

  const walletConnected = walletSnapshot?.status === 'connected';

  return (
    <div className="mx-auto w-full max-w-5xl space-y-5 px-4 pb-6 pt-2 sm:px-6 md:space-y-6 md:py-8 lg:px-8">
      {/* Header / Personal Profile Summary */}
      <section
        aria-labelledby="account-profile-heading"
        className="rounded-2xl border border-[#E8E2D9] bg-white p-4 sm:p-6 md:rounded-3xl"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-4 min-w-0">
            <div
              className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-full ${
                isVerified ? 'bg-[#E7F4ED] text-[#1F6E4A]' : 'bg-[#F4EDE4] text-[#2B2320]'
              }`}
            >
              {isVerified ? (
                <ShieldCheck className="h-7 w-7" aria-hidden="true" />
              ) : (
                <User className="h-7 w-7" aria-hidden="true" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h1
                  id="account-profile-heading"
                  className="font-editorial text-xl font-semibold text-[#231D1A] break-words md:text-2xl"
                >
                  {primaryDisplayName}
                </h1>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                    isVerified
                      ? 'border-[#C5E5D4] bg-[#E7F4ED] text-[#1F6E4A]'
                      : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#6B625C]'
                  }`}
                >
                  {isVerified ? 'Verified identity' : 'Not verified yet'}
                </span>
              </div>
              <p className="mt-1 text-xs text-[#6B625C]">
                {upcomingTripsCount} active{' '}
                {upcomingTripsCount === 1 ? 'trip' : 'trips'} · {myListings.length} hosted{' '}
                {myListings.length === 1 ? 'listing' : 'listings'} · {savedCount} saved
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onReopenOnboarding}
            className="hidden min-h-10 items-center md:inline-flex gap-1.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
          >
            <Sparkles className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
            <span>{diagnostics?.canResumeOnboarding ? 'Resume setup wizard' : 'Reopen welcome guide'}</span>
          </button>
        </div>
      </section>

      {/* Phone menu: one tap to everything that has no tab of its own */}
      <nav aria-label="Account" className="divide-y divide-[#F0EAE1] rounded-2xl border border-[#E8E2D9] bg-white px-4 md:hidden">
        {[
          {
            label: 'Wallet',
            detail: walletLoading ? 'Checking…' : walletConnected ? 'Connected' : 'Not connected',
            Icon: Wallet,
            onClick: onOpenWallet,
          },
          { label: 'Saved stays', detail: String(savedCount), Icon: Heart, onClick: onOpenSaved },
          {
            label: 'Trips',
            detail: upcomingTripsCount > 0 ? `${upcomingTripsCount} active` : '',
            Icon: Luggage,
            onClick: onOpenTrips,
          },
          {
            label: 'Hosting',
            detail:
              pendingHostCount > 0
                ? `${pendingHostCount} to answer`
                : myListings.length > 0
                  ? `${myListings.length} ${myListings.length === 1 ? 'home' : 'homes'}`
                  : 'List your home',
            Icon: Home,
            onClick: onOpenHosting,
          },
          {
            label: diagnostics?.canResumeOnboarding ? 'Resume setup wizard' : 'Reopen welcome guide',
            detail: '',
            Icon: Sparkles,
            onClick: onReopenOnboarding,
          },
        ].map(({ label, detail, Icon, onClick }) => (
          <button
            key={label}
            type="button"
            onClick={onClick}
            className="flex min-h-14 w-full items-center gap-3.5 text-left cursor-pointer"
          >
            <Icon className="h-5 w-5 shrink-0 text-[#231D1A]" strokeWidth={1.8} aria-hidden="true" />
            <span className="flex-1 text-sm font-medium text-[#231D1A]">{label}</span>
            <span className="text-xs text-[#6B625C] tabular-nums">{detail}</span>
            <ChevronRight className="h-4 w-4 shrink-0 text-[#B8AFA6]" aria-hidden="true" />
          </button>
        ))}
      </nav>

      {/* Main Grid: Wallet, Trips, Hosting */}
      <div className="hidden gap-4 md:grid md:grid-cols-3">
        {/* Wallet Entry Point */}
        <article className="flex flex-col justify-between rounded-2xl border border-[#E8E2D9] bg-white p-5 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-[#231D1A]">
                <Wallet className="h-4 w-4 text-[#B86B21]" aria-hidden="true" />
                <span>Travel Wallet</span>
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                  walletConnected
                    ? 'border-[#C5E5D4] bg-[#E7F4ED] text-[#1F6E4A]'
                    : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#6B625C]'
                }`}
              >
                {walletLoading
                  ? 'Checking…'
                  : walletConnected
                    ? walletSnapshot.isMockPreview
                      ? 'Preview'
                      : 'Connected'
                    : 'Disconnected'}
              </span>
            </div>

            {walletLoading && !walletSnapshot ? (
              <p className="text-xs text-[#6B625C]">Checking wallet status…</p>
            ) : walletConnected ? (
              <ul className="space-y-1 text-xs tabular-nums">
                {walletSnapshot.currencies.map(c => {
                  const bal = walletSnapshot.balancesByCurrency[c.symbol];
                  return (
                    <li key={c.symbol} className="flex items-center justify-between gap-2">
                      <span className="text-[#6B625C]">{c.symbol}</span>
                      <span className="font-semibold text-[#231D1A]">
                        {bal?.balanceStatus === 'available'
                          ? formatExactAmount(bal.ledgerBalance, c.symbol)
                          : 'Unavailable'}
                      </span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-xs leading-relaxed text-[#6B625C]">
                No Unyt wallet is connected in this session. Open Wallet for details or preview
                scenarios.
              </p>
            )}
          </div>

          <button
            type="button"
            onClick={onOpenWallet}
            className="inline-flex min-h-10 w-full items-center justify-between rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
          >
            <span>Open Wallet</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </article>

        {/* Trips Entry Point */}
        <article className="flex flex-col justify-between rounded-2xl border border-[#E8E2D9] bg-white p-5 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-[#231D1A]">
                <Luggage className="h-4 w-4 text-[#B86B21]" aria-hidden="true" />
                <span>Trips</span>
              </span>
              <span className="rounded-full border border-[#E8E2D9] bg-[#FAF9F6] px-2 py-0.5 text-[10px] font-semibold text-[#231D1A] tabular-nums">
                {upcomingTripsCount} active
              </span>
            </div>
            <p className="text-xs leading-relaxed text-[#6B625C]">
              {upcomingTripsCount > 0
                ? 'View confirmed stays, authorise escrow payments, message hosts, and leave reviews.'
                : 'No upcoming trips right now. Explore homes to plan your next stay.'}
            </p>
          </div>

          <button
            type="button"
            onClick={onOpenTrips}
            className="inline-flex min-h-10 w-full items-center justify-between rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-4 py-2 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
          >
            <span>Go to Trips</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </article>

        {/* Hosting Entry Point */}
        <article className="flex flex-col justify-between rounded-2xl border border-[#E8E2D9] bg-white p-5 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2 text-sm font-semibold text-[#231D1A]">
                <Home className="h-4 w-4 text-[#B86B21]" aria-hidden="true" />
                <span>Hosting</span>
              </span>
              <span className="rounded-full border border-[#E8E2D9] bg-[#FAF9F6] px-2 py-0.5 text-[10px] font-semibold text-[#231D1A] tabular-nums">
                {myListings.length} {myListings.length === 1 ? 'listing' : 'listings'}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-[#6B625C]">
              {pendingHostCount > 0
                ? `You have ${pendingHostCount} booking ${pendingHostCount === 1 ? 'request' : 'requests'} awaiting a decision.`
                : myListings.length > 0
                  ? 'Manage listing pricing, availability dates, and incoming guest requests.'
                  : 'List your place on HomesDemo and welcome guests directly.'}
            </p>
          </div>

          <button
            type="button"
            onClick={onOpenHosting}
            className="inline-flex min-h-10 w-full items-center justify-between rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-4 py-2 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
          >
            <span>Open Host Dashboard</span>
            <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </article>
      </div>

      {/* Identity & Verification + Preferences */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Identity & Verification */}
        <section
          id="account-identity-section"
          aria-labelledby="account-identity-heading"
          className="rounded-2xl border border-[#E8E2D9] bg-white p-5 space-y-4"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2
                id="account-identity-heading"
                className="font-editorial text-lg font-semibold text-[#231D1A]"
              >
                Identity & verification
              </h2>
              <p className="mt-0.5 text-xs text-[#6B625C]">{vaultStatus}</p>
            </div>
            <span
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                isVerified
                  ? 'border-[#C5E5D4] bg-[#E7F4ED] text-[#1F6E4A]'
                  : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#6B625C]'
              }`}
            >
              {isVerified ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Linked</span>
                </>
              ) : (
                <span>Not linked</span>
              )}
            </span>
          </div>

          <p className="text-xs leading-relaxed text-[#6B625C]">
            Your account lives on this device. Linking Flowsta is optional: it shows other people that your
            reviews and listings come from the same verified person.
          </p>

          {!isVerified ? (
            <div className="space-y-2.5">
              <button
                type="button"
                disabled={busyIdentity}
                onClick={() => {
                  if (isMockMode) {
                    setIdentityError(
                      'Flowsta desktop verification is not connected in browser preview. You can test verified reviews using the simulated link in Developer preview tools below.',
                    );
                    setDevToolsOpen(true);
                    return;
                  }
                  void handleLink();
                }}
                className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] disabled:opacity-50 cursor-pointer"
              >
                {busyIdentity ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>Verify identity with Flowsta</span>
              </button>
            </div>
          ) : (
            <ul className="space-y-2">
              {identityLinks.map(link => (
                <li
                  key={link.action_hash}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#C5E5D4] bg-[#F3FAF6] px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-semibold text-[#1F6E4A]">Flowsta identity linked</div>
                    <div className="truncate font-mono text-[11px] text-[#6B625C]">
                      {link.linked_agent}
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={busyIdentity}
                    onClick={() => handleRevoke(link.action_hash)}
                    className="inline-flex min-h-9 items-center gap-1 rounded-lg border border-[#E8E2D9] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#C83E37] hover:border-[#C83E37]/40 disabled:opacity-50 cursor-pointer"
                  >
                    <Unlink className="h-3 w-3" aria-hidden="true" />
                    <span>Unlink</span>
                  </button>
                </li>
              ))}
            </ul>
          )}

          {identityError && (
            <p role="alert" className="text-xs font-medium text-[#C83E37]">
              {identityError}
            </p>
          )}
        </section>

        {/* Functional Preferences */}
        <section
          aria-labelledby="account-preferences-heading"
          className="rounded-2xl border border-[#E8E2D9] bg-white p-5 space-y-4"
        >
          <div>
            <h2
              id="account-preferences-heading"
              className="font-editorial text-lg font-semibold text-[#231D1A]"
            >
              Preferences
            </h2>
            <p className="mt-0.5 text-xs text-[#6B625C]">
              Choose what you use HomesDemo for and how prices are shown.
            </p>
          </div>

          <div className="space-y-3">
            <div>
              <span className="block text-[11px] font-semibold uppercase tracking-wider text-[#6B625C]">
                I use HomesDemo for
              </span>
              <div className="mt-1.5 grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'guest', label: 'Travelling', icon: Compass },
                    { id: 'host', label: 'Hosting', icon: Home },
                    { id: 'both', label: 'Both', icon: Sparkles },
                  ] as const
                ).map(item => {
                  const Icon = item.icon;
                  const active = onboardingPreferences.experience === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onChangeExperience(item.id)}
                      className={`inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                        active
                          ? 'border-[#2B2320] bg-[#2B2320] text-white'
                          : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A] hover:border-[#D4CBC0]'
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="block">
              <span className="block text-[11px] font-semibold uppercase tracking-wider text-[#6B625C]">
                Display currency
              </span>
              <select
                aria-label="Preferred display currency"
                value={currency}
                onChange={e => onChangeCurrency(e.target.value as CurrencyCode)}
                className="mt-1.5 min-h-10 w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 text-xs font-medium text-[#231D1A]"
              >
                {CURRENCY_OPTIONS.map(opt => (
                  <option key={opt.code} value={opt.code}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </section>
      </div>

      {/* Connection and technical details */}
      <section aria-label="Connection details" className="space-y-4 rounded-2xl border border-[#E8E2D9] bg-white p-4 sm:p-5">
        {diagnostics && (
          <div className="grid grid-cols-1 gap-2 rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6]/70 p-3 text-xs sm:grid-cols-3">
            <div>
              <span className="text-[#6B625C]">Participant: </span>
              <span className="font-semibold text-[#231D1A]">{diagnostics.identityLabel}</span>
            </div>
            <div>
              <span className="text-[#6B625C]">Community: </span>
              <span className="font-semibold text-[#231D1A]">{diagnostics.communityLabel}</span>
            </div>
            <div>
              <span className="text-[#6B625C]">Wallet: </span>
              <span className="font-semibold text-[#231D1A]">{diagnostics.walletLabel}</span>
            </div>
          </div>
        )}

        {/* Optional technical details */}
        <div>
          <button
            type="button"
            onClick={() => setTechDetailsOpen(o => !o)}
            aria-expanded={techDetailsOpen}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#6B625C] hover:text-[#231D1A] cursor-pointer"
          >
            <span>Technical identifiers</span>
            {techDetailsOpen ? (
              <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>

          {techDetailsOpen && (
            <div className="mt-3 rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5 text-xs space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[#6B625C]">Holochain agent public key</span>
                <button
                  type="button"
                  onClick={handleCopyAgent}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#E8E2D9] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
                >
                  {copiedAgent ? (
                    <>
                      <Check className="h-3 w-3 text-[#1F6E4A]" aria-hidden="true" />
                      <span>Copied</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3 w-3" aria-hidden="true" />
                      <span>Copy key</span>
                    </>
                  )}
                </button>
              </div>
              <p className="break-all font-mono text-[11px] text-[#231D1A]">
                {myAgent || 'Unavailable'}
              </p>
              {identityLinks[0] && (
                <p className="break-all font-mono text-[11px] text-[#6B625C]">
                  Attestation: {identityLinks[0].action_hash}
                </p>
              )}
            </div>
          )}
        </div>
      </section>

      {desktopBridge && (
        <DesktopSettingsSection
          desktopBridge={desktopBridge}
          onOpenAbout={() => onOpenAbout?.()}
          onNotify={onNotify}
        />
      )}

      {/* Developer tools (mock/dev preview helpers carried over from IdentityDrawer) */}
      {isMockMode && (
        <section className="rounded-2xl border border-[#E8E2D9] bg-white p-4 sm:p-5">
          <button
            type="button"
            onClick={() => setDevToolsOpen(o => !o)}
            aria-expanded={devToolsOpen}
            className="flex w-full items-center justify-between text-xs font-semibold text-[#6B625C] hover:text-[#231D1A] cursor-pointer"
          >
            <span className="inline-flex items-center gap-2">
              <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Developer preview tools</span>
            </span>
            {devToolsOpen ? (
              <ChevronUp className="h-4 w-4" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-4 w-4" aria-hidden="true" />
            )}
          </button>

          {devToolsOpen && (
            <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
              {!isVerified && (
                <button
                  type="button"
                  disabled={busyIdentity}
                  onClick={handleLink}
                  className="flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-[#C5E5D4] bg-[#E7F4ED] px-3 py-2 text-xs font-semibold text-[#1F6E4A] hover:bg-[#DCF0E5] disabled:opacity-50 cursor-pointer"
                >
                  <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Simulate Flowsta link</span>
                </button>
              )}

              <button
                type="button"
                onClick={onToggleLatency}
                className="flex min-h-10 items-center justify-between rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-xs font-medium text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer tabular-nums"
              >
                <span className="inline-flex items-center gap-2">
                  <Wifi className="h-3.5 w-3.5 text-[#6B625C]" aria-hidden="true" />
                  <span>Gossip latency</span>
                </span>
                <span className="font-mono font-semibold">{latencyMs}ms</span>
              </button>

              <button
                type="button"
                onClick={onToggleDrawIndexCells}
                aria-pressed={drawIndexCells}
                className={`flex min-h-10 items-center justify-between rounded-xl border px-3 py-2 text-xs font-medium cursor-pointer ${
                  drawIndexCells
                    ? 'border-[#B86B21]/45 bg-[#F4EDE4] text-[#9A5718]'
                    : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#231D1A] hover:border-[#D4CBC0]'
                }`}
              >
                <span className="inline-flex items-center gap-2">
                  <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>DHT index cells</span>
                </span>
                <span className="font-semibold">{drawIndexCells ? 'ON' : 'OFF'}</span>
              </button>

              <button
                type="button"
                onClick={onResetDemo}
                className="flex min-h-10 items-center justify-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-xs font-medium text-[#6B625C] hover:border-[#D4CBC0] hover:text-[#231D1A] cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Reset demo data</span>
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

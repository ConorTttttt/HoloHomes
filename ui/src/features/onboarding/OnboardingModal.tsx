import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Compass,
  Home,
  Info,
  KeyRound,
  Loader2,
  ShieldCheck,
  Sparkles,
  Wallet,
  X,
} from 'lucide-react';
import type { IdentityLink } from '../../adapters/HoloHomesAdapter';
import { vaultStatusText } from '../../identity';
import type { WalletSnapshot } from '../wallet/walletTypes';
import type { ExperiencePreference, OnboardingPreferences } from './onboardingTypes';

export interface OnboardingModalProps {
  open: boolean;
  preferences: OnboardingPreferences;
  identityLinks: IdentityLink[];
  walletSnapshot: WalletSnapshot | null;
  isMockMode: boolean;
  onLinkIdentity: () => Promise<void>;
  onComplete: (experience: ExperiencePreference, nextAction: 'explore' | 'host' | 'wallet') => void;
  onSkip: () => void;
}

const TOTAL_STEPS = 5;

const EXPERIENCE_OPTIONS: {
  id: ExperiencePreference;
  title: string;
  description: string;
  icon: typeof Compass;
}[] = [
  {
    id: 'guest',
    title: 'Explore places to stay',
    description: 'Browse verified homes, compare currencies, and manage upcoming trips.',
    icon: Compass,
  },
  {
    id: 'host',
    title: 'Start hosting',
    description: 'Publish a property, manage your availability calendar, and accept escrow bookings.',
    icon: Home,
  },
  {
    id: 'both',
    title: 'Explore both',
    description: 'Keep both travel and hosting tools close at hand—switch freely anytime.',
    icon: Sparkles,
  },
];

export function OnboardingModal({
  open,
  preferences,
  identityLinks,
  walletSnapshot,
  isMockMode,
  onLinkIdentity,
  onComplete,
  onSkip,
}: OnboardingModalProps) {
  const [step, setStep] = useState(1);
  const [experience, setExperience] = useState<ExperiencePreference>(preferences.experience);
  const [vaultStatus, setVaultStatus] = useState<string>('Checking Flowsta Vault…');
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    setStep(1);
    setExperience(preferences.experience);
    setLinkError(null);
    closeBtnRef.current?.focus();
    let mounted = true;
    vaultStatusText()
      .then(txt => {
        if (mounted) setVaultStatus(txt);
      })
      .catch(() => {
        if (mounted) setVaultStatus('Flowsta Vault: not reachable');
      });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onSkip();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      mounted = false;
      document.removeEventListener('keydown', onKey);
    };
  }, [open, preferences.experience, onSkip]);

  if (!open) return null;

  const isVerified = identityLinks.length > 0;
  const walletConnected = walletSnapshot?.status === 'connected' && !walletSnapshot.isMockPreview;

  const handleVerifyIdentity = async () => {
    setLinking(true);
    setLinkError(null);
    try {
      await onLinkIdentity();
    } catch (e) {
      setLinkError(e instanceof Error ? e.message : 'Unable to link Flowsta identity right now.');
    } finally {
      setLinking(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
      className="fixed inset-0 z-[75] flex items-end justify-center bg-[#2B2320]/50 backdrop-blur-[2px] sm:items-center sm:p-4"
    >
      <div className="flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl border border-[#E8E2D9] bg-white shadow-2xl sm:rounded-3xl">
        {/* Top bar */}
        <div className="flex items-center justify-between border-b border-[#E8E2D9] px-5 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <span className="font-editorial text-lg font-semibold">
              <span className="text-[#2B2320]">Holo</span>
              <span className="text-[#B86B21]">Homes</span>
            </span>
            <span className="rounded-full bg-[#F4EDE4] px-2.5 py-0.5 text-[11px] font-semibold text-[#9A5718] tabular-nums">
              Step {step} of {TOTAL_STEPS}
            </span>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={onSkip}
            aria-label="Skip welcome guide"
            className="inline-flex min-h-9 items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
          >
            <span>Skip</span>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* Progress indicator */}
        <div className="grid grid-cols-5 gap-1.5 px-5 pt-3 sm:px-6" aria-hidden="true">
          {[1, 2, 3, 4, 5].map(idx => (
            <div
              key={idx}
              className={`h-1.5 rounded-full transition-colors ${
                idx <= step ? 'bg-[#B86B21]' : 'bg-[#E8E2D9]'
              }`}
            />
          ))}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-6 sm:py-6">
          {step === 1 && (
            <div className="space-y-4">
              <h2 id="onboarding-title" className="font-editorial text-2xl font-semibold text-[#231D1A]">
                Welcome to peer-to-peer stays
              </h2>
              <p className="text-sm leading-relaxed text-[#6B625C]">
                HoloHomes connects guests and hosts directly—without central booking fees or opaque
                intermediaries.
              </p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 pt-1">
                <div className="rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5 space-y-1">
                  <Compass className="h-4 w-4 text-[#B86B21]" aria-hidden="true" />
                  <div className="text-xs font-semibold text-[#231D1A]">Direct discovery</div>
                  <p className="text-[11px] leading-relaxed text-[#6B625C]">
                    Search real availability across neighbourhoods with transparent pricing.
                  </p>
                </div>
                <div className="rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5 space-y-1">
                  <ShieldCheck className="h-4 w-4 text-[#1F6E4A]" aria-hidden="true" />
                  <div className="text-xs font-semibold text-[#231D1A]">Verifiable trust</div>
                  <p className="text-[11px] leading-relaxed text-[#6B625C]">
                    Optional Flowsta Vault identity linking lets guests and hosts verify continuity.
                  </p>
                </div>
                <div className="rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5 space-y-1">
                  <Wallet className="h-4 w-4 text-[#B86B21]" aria-hidden="true" />
                  <div className="text-xs font-semibold text-[#231D1A]">Escrow protection</div>
                  <p className="text-[11px] leading-relaxed text-[#6B625C]">
                    Stay payments and refundable deposits lock cleanly until checkout settles.
                  </p>
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <h2 id="onboarding-title" className="font-editorial text-2xl font-semibold text-[#231D1A]">
                Identity & verification
              </h2>
              <p className="text-sm leading-relaxed text-[#6B625C]">
                Connect your Flowsta Vault to verify your reviews and hosting profile across devices.
                This step is optional and can be managed anytime in Account.
              </p>

              <div
                className={`rounded-2xl border p-4 space-y-3 ${
                  isVerified
                    ? 'border-[#C5E5D4] bg-[#E7F4ED]'
                    : 'border-[#E8E2D9] bg-[#FAF9F6]'
                }`}
              >
                <div className="flex items-start gap-3">
                  <span
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                      isVerified ? 'bg-[#1F6E4A] text-white' : 'bg-[#EDE7DE] text-[#231D1A]'
                    }`}
                  >
                    {isVerified ? (
                      <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                    ) : (
                      <KeyRound className="h-5 w-5" aria-hidden="true" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="text-sm font-semibold text-[#231D1A]">
                      {isVerified ? 'Flowsta identity connected' : 'Identity not yet linked'}
                    </div>
                    <p className="mt-0.5 text-xs text-[#6B625C]">{vaultStatus}</p>
                  </div>
                </div>

                {!isVerified && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={linking}
                      onClick={handleVerifyIdentity}
                      className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] disabled:opacity-50 cursor-pointer"
                    >
                      {linking && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                      <span>
                        {isMockMode
                          ? 'Link simulated Flowsta identity (demo)'
                          : 'Connect Flowsta identity'}
                      </span>
                    </button>
                    <span className="text-[11px] text-[#6B625C]">
                      Or skip this step and browse first.
                    </span>
                  </div>
                )}

                {linkError && (
                  <p role="alert" className="text-xs font-medium text-[#C83E37]">
                    {linkError}
                  </p>
                )}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              <h2 id="onboarding-title" className="font-editorial text-2xl font-semibold text-[#231D1A]">
                Your travel payment account
              </h2>
              <p className="text-sm leading-relaxed text-[#6B625C]">
                HoloHomes uses Unyt Smart Agreements to hold stay payments and refundable security
                deposits safely in escrow until booking conditions are met.
              </p>

              <div className="rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#231D1A]">Current wallet status</span>
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                      walletConnected
                        ? 'border-[#C5E5D4] bg-[#E7F4ED] text-[#1F6E4A]'
                        : 'border-[#E8E2D9] bg-white text-[#6B625C]'
                    }`}
                  >
                    {walletConnected ? 'Connected' : 'Not connected'}
                  </span>
                </div>

                {walletConnected ? (
                  <p className="text-xs leading-relaxed text-[#6B625C]">
                    Connected to <strong className="text-[#231D1A]">{walletSnapshot.networkName}</strong>.
                    Your account supports separate balances in{' '}
                    {walletSnapshot.currencies.map(c => c.symbol).join(', ')}.
                  </p>
                ) : (
                  <p className="text-xs leading-relaxed text-[#6B625C]">
                    Your current session does not have a provisioned Unyt wallet cell. Today, Unyt
                    escrow wallets are available on the local HoloHomes Test network; ordinary
                    browser sessions cannot create or fund a wallet automatically.
                  </p>
                )}

                <div className="grid grid-cols-3 gap-2 pt-1">
                  {['HHT-GBP', 'HHT-EUR', 'HHT-USD'].map(sym => (
                    <div
                      key={sym}
                      className="rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-center"
                    >
                      <div className="text-xs font-bold text-[#231D1A]">{sym}</div>
                      <div className="text-[10px] text-[#6B625C]">Test credit</div>
                    </div>
                  ))}
                </div>
              </div>

              <p className="flex items-start gap-2 text-[11px] leading-relaxed text-[#6B625C]">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />
                <span>
                  HHT test credits are used solely for testing HoloHomes stays and have no real
                  monetary value.
                </span>
              </p>
            </div>
          )}

          {step === 4 && (
            <div className="space-y-4">
              <h2 id="onboarding-title" className="font-editorial text-2xl font-semibold text-[#231D1A]">
                How do you plan to use HoloHomes?
              </h2>
              <p className="text-sm leading-relaxed text-[#6B625C]">
                Choose a starting focus for your navigation. You can switch freely between staying
                and hosting at any time.
              </p>

              <div className="space-y-2.5" role="radiogroup" aria-label="Preferred HoloHomes experience">
                {EXPERIENCE_OPTIONS.map(opt => {
                  const Icon = opt.icon;
                  const active = experience === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => setExperience(opt.id)}
                      className={`flex w-full items-start gap-3.5 rounded-2xl border p-4 text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-[#B86B21] bg-[#FFFDF9] ring-1 ring-[#B86B21]'
                          : 'border-[#E8E2D9] bg-white hover:border-[#D4CBC0]'
                      }`}
                    >
                      <span
                        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                          active ? 'bg-[#2B2320] text-white' : 'bg-[#F4EDE4] text-[#B86B21]'
                        }`}
                      >
                        <Icon className="h-5 w-5" aria-hidden="true" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold text-[#231D1A]">{opt.title}</div>
                        <p className="mt-0.5 text-xs leading-relaxed text-[#6B625C]">
                          {opt.description}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {step === 5 && (
            <div className="space-y-4">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#E7F4ED] text-[#1F6E4A]">
                <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
              </div>
              <h2 id="onboarding-title" className="font-editorial text-2xl font-semibold text-[#231D1A]">
                You’re ready to get started
              </h2>
              <p className="text-sm leading-relaxed text-[#6B625C]">
                Your preferences are saved on this device. You can revisit this guide, review your
                Flowsta verification, or open your Wallet anytime from Account.
              </p>

              <div className="rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 text-xs space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[#6B625C]">Starting focus</span>
                  <span className="font-semibold text-[#231D1A]">
                    {EXPERIENCE_OPTIONS.find(o => o.id === experience)?.title}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#6B625C]">Identity verification</span>
                  <span className="font-semibold text-[#231D1A]">
                    {isVerified ? 'Verified with Flowsta' : 'Optional · unlinked'}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[#6B625C]">Travel wallet</span>
                  <span className="font-semibold text-[#231D1A]">
                    {walletConnected ? 'Connected' : 'Not connected'}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer controls */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E8E2D9] px-5 py-4 sm:px-6">
          {step > 1 ? (
            <button
              type="button"
              onClick={() => setStep(s => Math.max(1, s - 1))}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-4 py-2 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Back</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={onSkip}
              className="min-h-10 rounded-xl px-3 py-2 text-xs font-semibold text-[#6B625C] hover:text-[#231D1A] cursor-pointer"
            >
              Skip for now
            </button>
          )}

          {step < TOTAL_STEPS ? (
            <button
              type="button"
              onClick={() => setStep(s => Math.min(TOTAL_STEPS, s + 1))}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#2B2320] px-5 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
            >
              <span>{step === 2 || step === 3 ? 'Continue' : 'Next'}</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              {walletConnected && (
                <button
                  type="button"
                  onClick={() => onComplete(experience, 'wallet')}
                  className="min-h-10 rounded-xl border border-[#E8E2D9] bg-white px-4 py-2 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
                >
                  Open Wallet
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  onComplete(experience, experience === 'host' ? 'host' : 'explore')
                }
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#2B2320] px-5 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] cursor-pointer"
              >
                <span>
                  {experience === 'host' ? 'Go to Hosting' : 'Start exploring stays'}
                </span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

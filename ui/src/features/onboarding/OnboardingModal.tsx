import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Compass,
  FileJson,
  Globe,
  Home,
  Info,
  KeyRound,
  Loader2,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Upload,
  Wallet,
  X,
} from 'lucide-react';
import type { IdentityLink } from '../../adapters/HoloHomesAdapter';
import { vaultStatusText } from '../../identity';
import { TestCreditOnboardingCard } from '../wallet/TestCreditOnboardingCard';
import { formatUserConnectionState } from '../runtime/readinessAndDiagnostics';
import { detectDesktopBridge } from '../desktop/desktopBridge';
import {
  decodeQrFromImageFile,
  validateParticipantHandleClient,
} from '../wallet/inviteParser';
import type {
  CreditCheckOutcome,
  InviteValidationReport,
  WalletConnectionStatusSnapshot,
} from '../wallet/walletConnectionTypes';
import type { WalletSnapshot } from '../wallet/walletTypes';
import type {
  ExperiencePreference,
  OnboardingPreferences,
  OnboardingStepNumber,
} from './onboardingTypes';

export interface OnboardingModalProps {
  open: boolean;
  initialStep?: OnboardingStepNumber;
  preferences: OnboardingPreferences;
  identityLinks: IdentityLink[];
  walletSnapshot: WalletSnapshot | null;
  connection: WalletConnectionStatusSnapshot;
  isMockMode: boolean;
  onLinkIdentity: () => Promise<void>;
  onSetIdentity: (handle: string, displayName?: string) => Promise<WalletConnectionStatusSnapshot>;
  onValidateInvite: (rawInvite: string) => Promise<InviteValidationReport>;
  onProvisionWallet: (input: {
    rawInvite: string;
    handle?: string;
    displayName?: string;
  }) => Promise<WalletConnectionStatusSnapshot>;
  onRequestTestCredits: () => Promise<CreditCheckOutcome>;
  onRefreshWallet: () => Promise<void>;
  onStepChange?: (step: OnboardingStepNumber) => void;
  onComplete: (experience: ExperiencePreference, nextAction: 'explore' | 'host' | 'wallet') => void;
  onSkip: (currentStep: OnboardingStepNumber) => void;
}

const TOTAL_STEPS = 6;

const STEP_LABELS: Record<OnboardingStepNumber, string> = {
  1: 'Welcome',
  2: 'Identity',
  3: 'Join community',
  4: 'Wallet setup',
  5: 'Verify ledger',
  6: 'Ready',
};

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

function shortKey(key: string): string {
  if (key.length <= 18) return key;
  return `${key.slice(0, 10)}…${key.slice(-6)}`;
}

export function OnboardingModal({
  open,
  initialStep = 1,
  preferences,
  identityLinks,
  walletSnapshot,
  connection,
  isMockMode,
  onLinkIdentity,
  onSetIdentity,
  onValidateInvite,
  onProvisionWallet,
  onRequestTestCredits,
  onRefreshWallet,
  onStepChange,
  onComplete,
  onSkip,
}: OnboardingModalProps) {
  const [step, setStep] = useState<OnboardingStepNumber>(initialStep);
  const [experience, setExperience] = useState<ExperiencePreference>(preferences.experience);
  const [vaultStatus, setVaultStatus] = useState<string>('Checking Flowsta Vault…');
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState<string | null>(null);

  // Step 2: Standalone participant identity fields
  const [handleInput, setHandleInput] = useState(connection.participantHandle ?? '');
  const [displayNameInput, setDisplayNameInput] = useState(connection.displayName ?? '');
  const [identitySaveError, setIdentitySaveError] = useState<string | null>(null);
  const [savingIdentity, setSavingIdentity] = useState(false);

  // Step 3: Community invitation state
  const [rawInvite, setRawInvite] = useState('');
  const [inviteReport, setInviteReport] = useState<InviteValidationReport | null>(null);
  const [validatingInvite, setValidatingInvite] = useState(false);
  const [qrMessage, setQrMessage] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);

  // Step 4 & 5: Wallet setup & verification feedback
  const [provisioningLocal, setProvisioningLocal] = useState(false);
  const [refreshingLedger, setRefreshingLedger] = useState(false);

  const prevOpenRef = useRef(false);
  /** Whether this opening of the wizard has already offered the launcher's preloaded invitation. */
  const preloadAppliedRef = useRef(false);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const stepRef = useRef<OnboardingStepNumber>(step);
  stepRef.current = step;
  const onSkipRef = useRef(onSkip);
  onSkipRef.current = onSkip;

  // Initialize wizard state ONLY on false -> true transition of `open`, so upgrading
  // the live Holochain adapter mid-wizard never resets the user's current step.
  useEffect(() => {
    const justOpened = open && !prevOpenRef.current;
    prevOpenRef.current = open;
    if (!open) return;

    if (justOpened) {
      setStep(initialStep);
      setExperience(preferences.experience);
      setLinkError(null);
      setIdentitySaveError(null);
      setQrMessage(null);
      if (connection.participantHandle) {
        setHandleInput(connection.participantHandle);
      }
      if (connection.displayName) {
        setDisplayNameInput(connection.displayName);
      }
      preloadAppliedRef.current = false;
      closeBtnRef.current?.focus();
    }
    // An invitation the launcher preloaded (desktop --invite) is offered once per opening, also when
    // the launcher's status arrives after the wizard opened (it did for the second demo window).
    if (connection.preloadedInvite && !preloadAppliedRef.current && !rawInvite) {
      preloadAppliedRef.current = true;
      setRawInvite(connection.preloadedInvite.rawJson);
      setInviteReport(connection.preloadedInvite.validation);
    }
  }, [
    open,
    initialStep,
    preferences.experience,
    connection.participantHandle,
    connection.displayName,
    connection.preloadedInvite,
    rawInvite,
  ]);

  useEffect(() => {
    if (!open) return;
    let mounted = true;
    vaultStatusText()
      .then(txt => {
        if (mounted) setVaultStatus(txt);
      })
      .catch(() => {
        if (mounted) setVaultStatus('Flowsta Vault: not reachable');
      });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onSkipRef.current(stepRef.current);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      mounted = false;
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!open) return null;

  const isFlowstaVerified = identityLinks.length > 0;
  const walletConnected =
    (walletSnapshot?.status === 'connected' && !walletSnapshot.isMockPreview) ||
    connection.state === 'Connected';
  const walletAlreadyDetected =
    walletConnected || connection.state === 'WalletAvailable' || connection.state === 'Synchronising';

  const goToStep = (next: OnboardingStepNumber) => {
    setStep(next);
    onStepChange?.(next);
  };

  const handleVerifyFlowsta = async () => {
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

  const runInviteValidation = async (text: string) => {
    setRawInvite(text);
    setQrMessage(null);
    if (!text.trim()) {
      setInviteReport(null);
      return;
    }
    setValidatingInvite(true);
    try {
      const report = await onValidateInvite(text);
      setInviteReport(report);
    } catch (err) {
      setInviteReport({
        valid: false,
        code: 'INVALID_FORMAT',
        message: err instanceof Error ? err.message : 'Could not validate invitation.',
        canonicalVerified: false,
      });
    } finally {
      setValidatingInvite(false);
    }
  };

  const handleInviteFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    await runInviteValidation(text);
    e.target.value = '';
  };

  const desktopBridge = detectDesktopBridge();

  const handleDesktopPickInvite = async () => {
    if (!desktopBridge) return;
    try {
      const picked = await desktopBridge.pickInviteFile();
      if (!picked.selected) return;
      await runInviteValidation(picked.rawContent);
    } catch (err) {
      setInviteReport({
        valid: false,
        code: 'INVALID_FORMAT',
        message: err instanceof Error ? err.message : 'Could not read invitation file.',
        canonicalVerified: false,
      });
    }
  };

  const handleInviteDrop = async (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragActive(false);
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    const text = await file.text();
    await runInviteValidation(text);
  };

  const handleQrImageUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const decoded = await decodeQrFromImageFile(file);
    if (!decoded.ok) {
      setQrMessage(decoded.message);
      return;
    }
    setQrMessage('QR invitation decoded.');
    await runInviteValidation(decoded.rawText);
  };

  const handleStep2Continue = async () => {
    setIdentitySaveError(null);
    if (connection.bridgeAvailable && !connection.agentPubKey) {
      const check = validateParticipantHandleClient(handleInput);
      if (!check.ok) {
        setIdentitySaveError(check.message);
        return;
      }
      setSavingIdentity(true);
      try {
        await onSetIdentity(check.handle, displayNameInput.trim() || check.handle);
      } catch (err) {
        setIdentitySaveError(
          err instanceof Error ? err.message : 'Unable to save participant identity.',
        );
        setSavingIdentity(false);
        return;
      }
      setSavingIdentity(false);
    }
    goToStep(3);
  };

  const handleProvision = async () => {
    setProvisioningLocal(true);
    try {
      const next = await onProvisionWallet({
        rawInvite,
        handle: handleInput.trim() || connection.participantHandle || undefined,
        displayName: displayNameInput.trim() || connection.displayName || undefined,
      });
      if (next.state === 'Connected' || next.state === 'Synchronising') {
        goToStep(5);
      }
    } finally {
      setProvisioningLocal(false);
    }
  };

  const handleRefreshLedger = async () => {
    setRefreshingLedger(true);
    try {
      await onRefreshWallet();
    } finally {
      setRefreshingLedger(false);
    }
  };

  const canProceedFromStep3 =
    walletAlreadyDetected || Boolean(inviteReport?.valid) || !connection.bridgeAvailable;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
      data-testid="onboarding-modal"
      className="fixed inset-0 z-[75] flex items-end justify-center bg-[#2B2320]/50 backdrop-blur-[2px] sm:items-center sm:p-4"
    >
      <div className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-3xl border border-[#E8E2D9] bg-white shadow-2xl sm:rounded-3xl">
        {/* Top bar */}
        <div className="flex items-center justify-between border-b border-[#E8E2D9] px-5 py-4 sm:px-6">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="font-editorial text-lg font-semibold">
              <span className="text-[#2B2320]">Holo</span>
              <span className="text-[#B86B21]">Homes</span>
            </span>
            <span
              data-testid="onboarding-step-badge"
              className="rounded-full bg-[#F4EDE4] px-2.5 py-0.5 text-[11px] font-semibold text-[#9A5718] tabular-nums"
            >
              Step {step} of {TOTAL_STEPS} · {STEP_LABELS[step]}
            </span>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={() => onSkip(step)}
            aria-label="Skip welcome guide"
            className="inline-flex min-h-9 items-center gap-1 rounded-xl px-2.5 py-1.5 text-xs font-semibold text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
          >
            <span>Skip</span>
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {/* 6-step Progress Indicator */}
        <div className="grid grid-cols-6 gap-1.5 px-5 pt-3 sm:px-6" aria-hidden="true">
          {([1, 2, 3, 4, 5, 6] as OnboardingStepNumber[]).map(idx => (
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
          {/* STEP 1 — WELCOME */}
          {step === 1 && (
            <div className="space-y-4">
              <h2 id="onboarding-title" className="font-editorial text-2xl font-semibold text-[#231D1A]">
                Welcome to peer-to-peer stays
              </h2>
              <p className="text-sm leading-relaxed text-[#6B625C]">
                HoloHomes connects travellers and hosts directly—without central booking platforms or
                custodial accounts. Set up your local identity, join a HoloHomes test community, and
                activate your Travel Wallet in a few guided steps.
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
                  <div className="text-xs font-semibold text-[#231D1A]">Your own identity</div>
                  <p className="text-[11px] leading-relaxed text-[#6B625C]">
                    Your participant key lives in your device’s keystore—never shared with servers.
                  </p>
                </div>
                <div className="rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5 space-y-1">
                  <Wallet className="h-4 w-4 text-[#B86B21]" aria-hidden="true" />
                  <div className="text-xs font-semibold text-[#231D1A]">Escrow protection</div>
                  <p className="text-[11px] leading-relaxed text-[#6B625C]">
                    Stay payments and refundable deposits lock cleanly in Unyt until checkout.
                  </p>
                </div>
              </div>
              <p className="text-xs text-[#6B625C]">
                You can skip optional setup steps at any time to browse listings first and resume
                later from Account or Travel Wallet.
              </p>
            </div>
          )}

          {/* STEP 2 — IDENTITY */}
          {step === 2 && (
            <div className="space-y-4">
              <h2 id="onboarding-title" className="font-editorial text-2xl font-semibold text-[#231D1A]">
                Your HoloHomes &amp; verification identity
              </h2>
              <p className="text-sm leading-relaxed text-[#6B625C]">
                HoloHomes pairs your accommodation account and Travel Wallet under one cryptographic
                participant key stored locally on your device.
              </p>

              {/* Part A: Application & Wallet Identity */}
              <div className="rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#231D1A]">
                    1. Application &amp; wallet identity
                  </span>
                  <span
                    className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                      connection.agentPubKey
                        ? 'border-[#C5E5D4] bg-[#E7F4ED] text-[#1F6E4A]'
                        : 'border-[#E8E2D9] bg-white text-[#6B625C]'
                    }`}
                  >
                    {connection.agentPubKey ? 'Persisted in keystore' : 'Ready to create'}
                  </span>
                </div>

                {connection.agentPubKey ? (
                  <div className="space-y-1.5 text-xs text-[#6B625C]">
                    <p>
                      Signed in as{' '}
                      <strong className="text-[#231D1A]">
                        {connection.displayName || connection.participantHandle || 'HoloHomes Member'}
                      </strong>
                    </p>
                    <p className="font-mono text-[11px] text-[#231D1A]">
                      Agent key: {shortKey(connection.agentPubKey)}
                    </p>
                  </div>
                ) : connection.bridgeAvailable ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <label className="block text-xs">
                      <span className="font-semibold text-[#231D1A]">
                        Participant handle <span className="text-[#C83E37]">*</span>
                      </span>
                      <input
                        type="text"
                        value={handleInput}
                        onChange={e => {
                          setHandleInput(e.target.value);
                          setIdentitySaveError(null);
                        }}
                        placeholder="e.g. maya-traveller"
                        data-testid="onboarding-handle-input"
                        className="mt-1 min-h-10 w-full rounded-xl border border-[#E8E2D9] bg-white px-3 text-xs text-[#231D1A]"
                      />
                      <span className="mt-1 block text-[11px] text-[#6B625C]">
                        Lowercase letters, numbers, and hyphens.
                      </span>
                    </label>
                    <label className="block text-xs">
                      <span className="font-semibold text-[#231D1A]">Display name (optional)</span>
                      <input
                        type="text"
                        value={displayNameInput}
                        onChange={e => setDisplayNameInput(e.target.value)}
                        placeholder="e.g. Maya"
                        data-testid="onboarding-displayname-input"
                        className="mt-1 min-h-10 w-full rounded-xl border border-[#E8E2D9] bg-white px-3 text-xs text-[#231D1A]"
                      />
                      <span className="mt-1 block text-[11px] text-[#6B625C]">
                        Shown on your local dashboard.
                      </span>
                    </label>
                  </div>
                ) : (
                  <p className="text-xs leading-relaxed text-[#6B625C]">
                    In browser preview, a temporary sample profile is used. Run HoloHomes through the
                    Standalone Launcher to create a persistent Holochain key in your local keystore.
                  </p>
                )}

                {identitySaveError && (
                  <p role="alert" className="text-xs font-medium text-[#C83E37]">
                    {identitySaveError}
                  </p>
                )}

                <p className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-[11px] leading-relaxed text-[#6B625C]">
                  Your account key is stored locally on this device. Automatic key backup and
                  cross-device account recovery are not yet available in this alpha release.
                </p>
              </div>

              {/* Part B: Optional Flowsta Vault verification */}
              <div
                className={`rounded-2xl border p-4 space-y-3 ${
                  isFlowstaVerified
                    ? 'border-[#C5E5D4] bg-[#E7F4ED]'
                    : 'border-[#E8E2D9] bg-white'
                }`}
              >
                <div className="flex items-start gap-3">
                  <span
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                      isFlowstaVerified ? 'bg-[#1F6E4A] text-white' : 'bg-[#F4EDE4] text-[#231D1A]'
                    }`}
                  >
                    {isFlowstaVerified ? (
                      <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                    ) : (
                      <KeyRound className="h-5 w-5" aria-hidden="true" />
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#231D1A]">
                      2. Flowsta Vault verification (optional &amp; separate)
                    </div>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-[#6B625C]">
                      Flowsta verification attaches cryptographic continuity to your reviews across
                      devices. It is separate from your HoloHomes wallet identity and is not
                      required to join a community or pay for stays.
                    </p>
                    <p className="mt-1 text-[11px] font-medium text-[#231D1A]">{vaultStatus}</p>
                  </div>
                </div>

                {!isFlowstaVerified && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={linking}
                      onClick={handleVerifyFlowsta}
                      className="inline-flex min-h-9 items-center gap-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-1.5 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] disabled:opacity-50 cursor-pointer"
                    >
                      {linking && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                      <span>
                        {isMockMode
                          ? 'Link simulated Flowsta identity (demo)'
                          : 'Connect Flowsta identity'}
                      </span>
                    </button>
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

          {/* STEP 3 — JOIN A COMMUNITY */}
          {step === 3 && (
            <div className="space-y-4">
              <h2 id="onboarding-title" className="font-editorial text-2xl font-semibold text-[#231D1A]">
                Join an authorised test community
              </h2>
              <p className="text-sm leading-relaxed text-[#6B625C]">
                Each HoloHomes Test community shares a verified application build and mutual-credit
                ledger. Review the network trust details below before joining.
              </p>

              {walletAlreadyDetected && connection.networkName ? (
                <div className="rounded-2xl border border-[#C5E5D4] bg-[#E7F4ED] p-4 space-y-2 text-xs">
                  <div className="flex items-center gap-2 font-semibold text-[#1F6E4A]">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>Already joined {connection.networkName}</span>
                  </div>
                  <p className="text-[#231D1A]">
                    Your node already belongs to this verified community. Continue to verify your
                    wallet and ledger balances.
                  </p>
                </div>
              ) : (
                <>
                  {/* File drop / upload / QR actions */}
                  <div
                    onDragOver={e => {
                      e.preventDefault();
                      setDragActive(true);
                    }}
                    onDragLeave={() => setDragActive(false)}
                    onDrop={handleInviteDrop}
                    className={`rounded-2xl border-2 border-dashed p-4 transition-colors space-y-3 ${
                      dragActive
                        ? 'border-[#B86B21] bg-[#FFF8EF]'
                        : 'border-[#E8E2D9] bg-[#FAF9F6]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[#231D1A]">
                        <FileJson className="h-4 w-4 text-[#B86B21]" aria-hidden="true" />
                        <span>Community invitation (network.json or QR invite)</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        {desktopBridge ? (
                          <button
                            type="button"
                            onClick={() => void handleDesktopPickInvite()}
                            data-testid="invite-native-picker-button"
                            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3 py-1.5 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
                          >
                            <Upload className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                            <span>Choose invitation file…</span>
                          </button>
                        ) : (
                          <label className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3 py-1.5 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer">
                            <Upload className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                            <span>Upload network.json</span>
                            <input
                              type="file"
                              accept=".json,application/json"
                              onChange={handleInviteFileChange}
                              data-testid="invite-file-input"
                              className="sr-only"
                            />
                          </label>
                        )}
                        <label className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3 py-1.5 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer">
                          <QrCode className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
                          <span>Scan QR image</span>
                          <input
                            type="file"
                            accept="image/*"
                            onChange={handleQrImageUpload}
                            data-testid="invite-qr-image-input"
                            className="sr-only"
                          />
                        </label>
                      </div>
                    </div>

                    <textarea
                      rows={3}
                      value={rawInvite}
                      onChange={e => setRawInvite(e.target.value)}
                      placeholder="Paste network.json contents or holohomes-invite:v1:... code here"
                      data-testid="invite-text-input"
                      className="w-full rounded-xl border border-[#E8E2D9] bg-white p-2.5 font-mono text-[11px] text-[#231D1A]"
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[11px] text-[#6B625C]">
                        Drag and drop network.json, upload a QR image, or paste an invite code.
                      </span>
                      <button
                        type="button"
                        disabled={validatingInvite || !rawInvite.trim()}
                        onClick={() => void runInviteValidation(rawInvite)}
                        data-testid="verify-invite-btn"
                        className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-[#2B2320] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1A1513] disabled:opacity-50 cursor-pointer"
                      >
                        {validatingInvite && (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        )}
                        <span>Verify invitation</span>
                      </button>
                    </div>

                    {qrMessage && (
                      <p className="text-[11px] font-medium text-[#6B625C]">{qrMessage}</p>
                    )}
                  </div>

                  {/* Validation Result & Trust Summary */}
                  {inviteReport && !inviteReport.valid && (
                    <div
                      role="alert"
                      data-testid="invite-incompatible-alert"
                      className="flex items-start gap-2.5 rounded-2xl border border-[#C83E37]/30 bg-[#FDF2F1] p-4 text-xs text-[#231D1A]"
                    >
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#C83E37]" aria-hidden="true" />
                      <div className="space-y-1">
                        <div className="font-semibold text-[#C83E37]">Incompatible or invalid invitation</div>
                        <p className="text-[#6B625C]">{inviteReport.message}</p>
                      </div>
                    </div>
                  )}

                  {inviteReport?.valid && inviteReport.descriptor && (
                    <div
                      data-testid="invite-trust-summary"
                      className="rounded-2xl border border-[#C5E5D4] bg-[#F3FAF6] p-4 text-xs space-y-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[#1F6E4A]">
                          <Globe className="h-4 w-4" aria-hidden="true" />
                          <span>{inviteReport.descriptor.name}</span>
                        </span>
                        <span className="rounded-full border border-[#C5E5D4] bg-white px-2.5 py-0.5 text-[11px] font-semibold text-[#1F6E4A]">
                          {connection.expectedDna.experimental
                            ? `Experimental DNA verified (${connection.expectedDna.dnaVersion})`
                            : 'Canonical DNA verified'}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 text-[11px]">
                        <div>
                          <span className="text-[#6B625C]">Supported credits: </span>
                          <span className="font-semibold text-[#231D1A]">
                            {inviteReport.descriptor.currencies.map(c => c.symbol).join(', ')}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#6B625C]">Mutual-credit limit: </span>
                          <span className="font-semibold text-[#231D1A]">
                            {inviteReport.descriptor.creditLimit} per currency
                          </span>
                        </div>
                        <div>
                          <span className="text-[#6B625C]">Escrow executor: </span>
                          <span className="font-mono text-[#231D1A]">
                            {shortKey(inviteReport.descriptor.executor)}
                          </span>
                        </div>
                        <div>
                          <span className="text-[#6B625C]">Network reachability: </span>
                          <span
                            className={`font-semibold ${
                              inviteReport.bootstrapReachable === false
                                ? 'text-[#9A5718]'
                                : 'text-[#1F6E4A]'
                            }`}
                          >
                            {inviteReport.bootstrapReachable === undefined
                              ? 'Verified format'
                              : inviteReport.bootstrapReachable
                                ? 'Bootstrap reachable'
                                : 'Bootstrap unreachable right now'}
                          </span>
                        </div>
                        {inviteReport.descriptor.services &&
                          Object.keys(inviteReport.descriptor.services).length > 0 && (
                            <div className="sm:col-span-2">
                              <span className="text-[#6B625C]">Optional services: </span>
                              <span className="font-semibold text-[#231D1A]">
                                {Object.entries(inviteReport.descriptor.services)
                                  .map(([id, svc]) => svc.displayName || id)
                                  .join(', ')}
                              </span>
                            </div>
                          )}
                      </div>

                      <p className="rounded-xl border border-[#E8E2D9] bg-white/80 px-3 py-2 text-[11px] text-[#6B625C]">
                        <strong className="text-[#231D1A]">Trust notice:</strong>{' '}
                        {inviteReport.descriptor.warning}
                      </p>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* STEP 4 — WALLET SETUP */}
          {step === 4 && (
            <div className="space-y-4">
              <h2 id="onboarding-title" className="font-editorial text-2xl font-semibold text-[#231D1A]">
                Set up your Travel Wallet
              </h2>
              <p className="text-sm leading-relaxed text-[#6B625C]">
                HoloHomes pairs a Unyt Smart Agreement wallet cell with your HoloHomes identity so
                stay payments and refundable security deposits lock safely in escrow.
              </p>

              {walletAlreadyDetected ? (
                <div
                  data-testid="wallet-detected-card"
                  className="rounded-2xl border border-[#C5E5D4] bg-[#E7F4ED] p-4 space-y-2 text-xs"
                >
                  <div className="flex items-center gap-2 font-semibold text-[#1F6E4A]">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    <span>Compatible Unyt wallet detected</span>
                  </div>
                  <p className="text-[#231D1A]">
                    Connected to <strong>{connection.networkName ?? walletSnapshot?.networkName ?? 'HoloHomes Test'}</strong>.
                    Your existing wallet installation is ready—no duplicate cell will be created.
                  </p>
                </div>
              ) : connection.bridgeAvailable ? (
                <div className="rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 space-y-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#231D1A]">Standalone wallet provisioning</span>
                    <span className="rounded-full border border-[#E8E2D9] bg-white px-2.5 py-0.5 text-[11px] font-semibold text-[#6B625C]">
                      {formatUserConnectionState(connection.state)}
                    </span>
                  </div>

                  {!inviteReport?.valid ? (
                    <p className="text-[#6B625C]">
                      Go back to Step 3 and verify a valid community invitation before setting up
                      your wallet, or skip to explore listings without escrow.
                    </p>
                  ) : (
                    <>
                      <p className="text-[#6B625C]">
                        Ready to join <strong>{inviteReport.descriptor?.name}</strong> as{' '}
                        <strong>{handleInput || connection.participantHandle}</strong>. This installs
                        HoloHomes and Unyt under your single persistent agent key and runs the
                        community credit check.
                      </p>

                      {(provisioningLocal || connection.state === 'Provisioning' || connection.state === 'Connecting') && (
                        <div
                          role="status"
                          data-testid="provisioning-progress-status"
                          className="flex items-center gap-2 rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2.5 font-medium text-[#231D1A]"
                        >
                          <Loader2 className="h-4 w-4 animate-spin text-[#B86B21]" aria-hidden="true" />
                          <span>
                            {connection.provisioningProgress?.message ||
                              'Provisioning your HoloHomes and Unyt cells (this takes ~15–30 seconds)…'}
                          </span>
                        </div>
                      )}

                      {(connection.state === 'SetupFailed' || connection.state === 'IncompatibleNetwork') && (
                        <div
                          role="alert"
                          data-testid="setup-failed-alert"
                          className="flex items-start gap-2 rounded-xl border border-[#C83E37]/30 bg-[#FDF2F1] px-3.5 py-2.5 text-[#231D1A]"
                        >
                          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#C83E37]" aria-hidden="true" />
                          <div>
                            <div className="font-semibold text-[#C83E37]">Setup did not complete</div>
                            <p className="text-[#6B625C]">
                              {connection.incompatibilityReason || connection.errorMessage}
                            </p>
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={provisioningLocal || connection.state === 'Provisioning'}
                          onClick={handleProvision}
                          data-testid={
                            connection.state === 'SetupFailed'
                              ? 'retry-provision-btn'
                              : 'provision-wallet-btn'
                          }
                          className="inline-flex min-h-10 items-center gap-2 rounded-xl bg-[#2B2320] px-4 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] disabled:opacity-50 cursor-pointer"
                        >
                          {(provisioningLocal || connection.state === 'Provisioning') && (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                          )}
                          <span>
                            {connection.state === 'SetupFailed'
                              ? 'Retry setup'
                              : 'Set up community & wallet'}
                          </span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <div className="rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 space-y-2 text-xs">
                  <div className="font-semibold text-[#231D1A]">
                    No launcher provisioning bridge in this browser session
                  </div>
                  <p className="leading-relaxed text-[#6B625C]">
                    An ordinary browser tab cannot install Holochain cells directly. Launch
                    HoloHomes through the Standalone Launcher (or a Unyt-enabled Holochain
                    Launcher) to provision your own test wallet, or continue now to browse listings.
                  </p>
                </div>
              )}

              <p className="flex items-start gap-2 text-[11px] leading-relaxed text-[#6B625C]">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />
                <span>
                  HHT-GBP, HHT-EUR, and HHT-USD are test credits used solely for HoloHomes Alpha
                  testing and have zero real monetary value.
                </span>
              </p>
            </div>
          )}

          {/* STEP 5 — WALLET VERIFICATION */}
          {step === 5 && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 id="onboarding-title" className="font-editorial text-2xl font-semibold text-[#231D1A]">
                    Verify your wallet &amp; test credits
                  </h2>
                  <p className="mt-1 text-sm leading-relaxed text-[#6B625C]">
                    Confirming your live Unyt ledger connection, available balances, and mutual-credit
                    spending capacity.
                  </p>
                </div>

                {walletConnected && (
                  <button
                    type="button"
                    disabled={refreshingLedger}
                    onClick={handleRefreshLedger}
                    data-testid="onboarding-refresh-ledger-btn"
                    className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-1.5 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] disabled:opacity-50 cursor-pointer"
                  >
                    <RefreshCw
                      className={`h-3.5 w-3.5 ${refreshingLedger ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>Refresh ledger</span>
                  </button>
                )}
              </div>

              <TestCreditOnboardingCard
                walletSnapshot={walletSnapshot}
                creditStatus={connection.creditStatus}
                appliedCreditLimits={connection.appliedCreditLimits}
                onRequestTestCredits={onRequestTestCredits}
                compact
              />
            </div>
          )}

          {/* STEP 6 — COMPLETION */}
          {step === 6 && (
            <div className="space-y-4">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#E7F4ED] text-[#1F6E4A]">
                <CheckCircle2 className="h-6 w-6" aria-hidden="true" />
              </div>
              <h2 id="onboarding-title" className="font-editorial text-2xl font-semibold text-[#231D1A]">
                You’re ready to explore HoloHomes
              </h2>
              <p className="text-sm leading-relaxed text-[#6B625C]">
                Choose where to start. Your identity and preferences stay saved on this device
                across restarts.
              </p>

              <div className="space-y-2" role="radiogroup" aria-label="Preferred HoloHomes experience">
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
                      className={`flex w-full items-start gap-3 rounded-2xl border p-3.5 text-left transition-colors cursor-pointer ${
                        active
                          ? 'border-[#B86B21] bg-[#FFFDF9] ring-1 ring-[#B86B21]'
                          : 'border-[#E8E2D9] bg-white hover:border-[#D4CBC0]'
                      }`}
                    >
                      <span
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                          active ? 'bg-[#2B2320] text-white' : 'bg-[#F4EDE4] text-[#B86B21]'
                        }`}
                      >
                        <Icon className="h-4.5 w-4.5" aria-hidden="true" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-[#231D1A]">{opt.title}</div>
                        <p className="mt-0.5 text-[11px] leading-relaxed text-[#6B625C]">
                          {opt.description}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 text-xs space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#6B625C]">HoloHomes identity</span>
                  <span className="font-semibold text-[#231D1A]">
                    {connection.participantHandle
                      ? connection.displayName && connection.displayName !== connection.participantHandle
                        ? `${connection.displayName} (@${connection.participantHandle})`
                        : connection.participantHandle
                      : 'Local preview'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#6B625C]">Flowsta verification</span>
                  <span className="font-semibold text-[#231D1A]">
                    {isFlowstaVerified ? 'Verified with Flowsta' : 'Optional · unlinked'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#6B625C]">Community &amp; Travel Wallet</span>
                  <span className="font-semibold text-[#231D1A]">
                    {walletConnected
                      ? `Connected (${connection.networkName ?? walletSnapshot?.networkName ?? 'Unyt'})`
                      : 'Not connected'}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[#6B625C]">Optional services</span>
                  <span className="font-semibold text-[#231D1A]">
                    {connection.services.length > 0
                      ? `${connection.services.length} configured (independent)`
                      : 'None configured (optional)'}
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
              onClick={() => goToStep((step - 1) as OnboardingStepNumber)}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-4 py-2 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Back</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onSkip(step)}
              className="min-h-10 rounded-xl px-3 py-2 text-xs font-semibold text-[#6B625C] hover:text-[#231D1A] cursor-pointer"
            >
              Skip for now
            </button>
          )}

          {step === 2 ? (
            <button
              type="button"
              disabled={savingIdentity}
              onClick={handleStep2Continue}
              data-testid="onboarding-next-btn"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#2B2320] px-5 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] disabled:opacity-50 cursor-pointer"
            >
              {savingIdentity && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              <span>Continue</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : step < TOTAL_STEPS ? (
            <div className="flex flex-wrap items-center gap-2">
              {(step === 3 || step === 4) && !walletAlreadyDetected && (
                <button
                  type="button"
                  onClick={() => goToStep(6)}
                  data-testid="onboarding-browse-without-wallet-btn"
                  className="min-h-10 rounded-xl px-3 py-2 text-xs font-semibold text-[#6B625C] hover:text-[#231D1A] cursor-pointer"
                >
                  Browse without wallet
                </button>
              )}
              <button
                type="button"
                disabled={step === 3 && !canProceedFromStep3}
                onClick={() => goToStep((step + 1) as OnboardingStepNumber)}
                data-testid="onboarding-next-btn"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-xl bg-[#2B2320] px-5 py-2 text-xs font-semibold text-white hover:bg-[#1A1513] disabled:opacity-50 cursor-pointer"
              >
                <span>{step === 4 && !walletAlreadyDetected ? 'Skip wallet setup' : 'Continue'}</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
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
                data-testid="onboarding-complete-btn"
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

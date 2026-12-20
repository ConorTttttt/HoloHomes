import { useState, type FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  MinusCircle,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
} from 'lucide-react';
import { formatBytes, type DesktopLifecycleSnapshot } from './desktopBridge';

export interface DesktopStartupScreenProps {
  lifecycle: DesktopLifecycleSnapshot;
  onRetry: () => Promise<void>;
  onUnlockManual: (passphrase: string) => Promise<void>;
  onRestartService: () => Promise<void>;
  onOpenDiagnostics?: () => void;
  onContinueDegraded?: () => void;
}

export function DesktopStartupScreen({
  lifecycle,
  onRetry,
  onUnlockManual,
  onRestartService,
  onOpenDiagnostics,
  onContinueDegraded,
}: DesktopStartupScreenProps) {
  const [passphrase, setPassphrase] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const progress = lifecycle.dependencyProgress;
  const hasDeterminateDownload =
    lifecycle.phase === 'downloading_dependencies' &&
    progress !== null &&
    progress.totalBytes !== null &&
    progress.totalBytes > 0;
  const downloadPct = hasDeterminateDownload
    ? Math.min(100, Math.round((progress!.downloadedBytes / progress!.totalBytes!) * 100))
    : null;

  const isKeyringPrompt = lifecycle.phase === 'keyring_action_required';
  const isError = lifecycle.phase === 'error' || lifecycle.phase === 'degraded';
  const activeStage = lifecycle.stages.find(st => st.status === 'active');
  const failedStage = lifecycle.stages.find(st => st.status === 'error');

  const handleRetry = async () => {
    setBusy(true);
    setFormError(null);
    try {
      await onRetry();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRestart = async () => {
    setBusy(true);
    setFormError(null);
    try {
      await onRestartService();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUnlockSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFormError(null);
    try {
      await onUnlockManual(passphrase);
      setPassphrase('');
    } catch (err) {
      setFormError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="desktop-startup-screen"
      className="flex min-h-screen w-full items-center justify-center bg-[#FAF9F6] px-4 py-10 text-[#231D1A]"
    >
      <div className="w-full max-w-lg rounded-3xl border border-[#E8E2D9] bg-white p-6 shadow-sm sm:p-8 space-y-6">
        <div className="flex items-start gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-[#231D1A] text-[#FAF9F6]">
            {isKeyringPrompt ? (
              <KeyRound className="h-6 w-6 text-[#D97352]" aria-hidden="true" />
            ) : isError ? (
              <AlertCircle className="h-6 w-6 text-[#D97352]" aria-hidden="true" />
            ) : lifecycle.phase === 'downloading_dependencies' ? (
              <Download className="h-6 w-6 text-[#D97352]" aria-hidden="true" />
            ) : (
              <Sparkles className="h-6 w-6 text-[#D97352]" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-[#9A5718]">
              HoloHomes Desktop
            </p>
            <h1 className="font-editorial text-2xl font-semibold text-[#231D1A]">
              {isKeyringPrompt
                ? 'Unlock your local account'
                : lifecycle.phase === 'error'
                  ? 'Could not start local services'
                  : lifecycle.phase === 'degraded'
                    ? 'Attention needed'
                    : lifecycle.phase === 'downloading_dependencies'
                      ? 'Preparing wallet component'
                      : lifecycle.phase === 'shutting_down'
                        ? 'Closing HoloHomes'
                        : `${activeStage?.label ?? 'Starting HoloHomes'}…`}
            </h1>
            <p className="mt-1 text-sm text-[#6B625C]" aria-live="polite" data-testid="desktop-startup-message">
              {failedStage?.detail ?? activeStage?.detail ?? lifecycle.message}
            </p>
          </div>
        </div>

        {/* Real determinate download progress when Content-Length is known */}
        {lifecycle.phase === 'downloading_dependencies' && progress && (
          <div className="rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 space-y-2">
            <div className="flex items-center justify-between text-xs font-medium text-[#231D1A]">
              <span>Unyt wallet component ({lifecycle.dependencyStatus?.tag ?? 'v1.0.0-dev.1'})</span>
              <span className="tabular-nums text-[#6B625C]">
                {hasDeterminateDownload
                  ? `${formatBytes(progress.downloadedBytes)} / ${formatBytes(progress.totalBytes!)} (${downloadPct}%)`
                  : formatBytes(progress.downloadedBytes)}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-[#E8E2D9]">
              {downloadPct !== null ? (
                <div
                  className="h-full rounded-full bg-[#B86B21] transition-all duration-150"
                  style={{ width: `${downloadPct}%` }}
                />
              ) : (
                <div className="h-full w-1/3 animate-pulse rounded-full bg-[#B86B21]" />
              )}
            </div>
            <p className="text-[11px] text-[#6B625C]">
              Downloaded separately for licence compliance and verified with SHA-256 before use.
            </p>
          </div>
        )}

        {/* Live stage list */}
        <ul className="space-y-2" aria-label="Startup progress" data-testid="desktop-startup-stages">
          {lifecycle.stages.map(stage => (
            <li
              key={stage.id}
              data-stage={stage.id}
              data-status={stage.status}
              className={`flex items-start gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${
                stage.status === 'active'
                  ? 'border-[#B86B21]/40 bg-[#FFF8EF]'
                  : stage.status === 'error'
                    ? 'border-[#C83E37]/30 bg-[#FDF2F1]'
                    : 'border-[#E8E2D9] bg-[#FAF9F6]/70'
              }`}
            >
              <span className="mt-0.5 shrink-0">
                {stage.status === 'done' && (
                  <CheckCircle2 className="h-4 w-4 text-[#1F6E4A]" aria-hidden="true" />
                )}
                {stage.status === 'active' && (
                  <Loader2 className="h-4 w-4 animate-spin text-[#B86B21]" aria-hidden="true" />
                )}
                {stage.status === 'error' && (
                  <AlertCircle className="h-4 w-4 text-[#C83E37]" aria-hidden="true" />
                )}
                {stage.status === 'degraded' && (
                  <ShieldAlert className="h-4 w-4 text-[#9A5718]" aria-hidden="true" />
                )}
                {stage.status === 'skipped' && (
                  <MinusCircle className="h-4 w-4 text-[#B5ABA1]" aria-hidden="true" />
                )}
                {stage.status === 'pending' && (
                  <span className="block h-3.5 w-3.5 rounded-full border-2 border-[#D4CBC0]" aria-hidden="true" />
                )}
              </span>
              <div className="min-w-0">
                <div className={`font-semibold ${stage.status === 'pending' || stage.status === 'skipped' ? 'text-[#8A8079]' : 'text-[#231D1A]'}`}>
                  {stage.label}
                  <span className="sr-only">
                    {' '}
                    ({stage.status === 'done' ? 'done' : stage.status === 'active' ? 'in progress' : stage.status === 'error' ? 'failed' : stage.status === 'degraded' ? 'continuing with limits' : stage.status === 'skipped' ? 'not needed yet' : 'waiting'})
                  </span>
                </div>
                {stage.detail && <div className="mt-0.5 text-[11px] text-[#6B625C]">{stage.detail}</div>}
              </div>
            </li>
          ))}
        </ul>

        <p className="text-[11px] leading-relaxed text-[#8A8079]" data-testid="desktop-startup-media">
          Shared photos (optional): {lifecycle.mediaStatusLabel}. Test network only: HHT test credits have no monetary value.
        </p>

        {/* Error banner */}
        {(lifecycle.error || formError) && (
          <div
            role="alert"
            className="rounded-xl border border-[#C83E37]/30 bg-[#FDF2F1] px-3.5 py-3 text-xs leading-relaxed text-[#C83E37]"
          >
            {formError || lifecycle.error}
          </div>
        )}

        {/* OS Keyring unavailable / locked explicit session passphrase form */}
        {isKeyringPrompt && (
          <form onSubmit={handleUnlockSubmit} className="space-y-3 rounded-2xl border border-[#E8E2D9] bg-[#FAF9F6] p-4">
            <div className="text-xs font-semibold text-[#231D1A]">
              {lifecycle.credentials.hasExistingKeystore
                ? 'Enter your existing keystore passphrase for this session'
                : 'Or unlock this session with a temporary passphrase'}
            </div>
            <p className="text-[11px] leading-relaxed text-[#6B625C]">
              HoloHomes never uses a hardcoded development passphrase and will not store a manual
              passphrase on disk. {lifecycle.credentials.recoveryNotice}
            </p>
            <input
              type="password"
              value={passphrase}
              onChange={e => setPassphrase(e.target.value)}
              placeholder={
                lifecycle.credentials.hasExistingKeystore
                  ? 'Existing passphrase'
                  : 'At least 8 characters'
              }
              autoComplete="current-password"
              data-testid="desktop-manual-passphrase-input"
              className="w-full rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-xs text-[#231D1A]"
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={busy || !passphrase}
                data-testid="desktop-unlock-submit"
                className="inline-flex min-h-9 items-center gap-2 rounded-xl bg-[#231D1A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3A302B] disabled:opacity-50 cursor-pointer"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                <span>Unlock &amp; continue</span>
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={handleRetry}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
              >
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Retry OS keyring</span>
              </button>
            </div>
          </form>
        )}

        {/* Recovery actions */}
        {(isError || (lifecycle.canRetry && !isKeyringPrompt)) && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={handleRetry}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-[#231D1A] px-4 py-2 text-xs font-semibold text-white hover:bg-[#3A302B] disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Retry startup</span>
            </button>
            {lifecycle.canRestartService && (
              <button
                type="button"
                disabled={busy}
                onClick={handleRestart}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
              >
                <span>Restart local service</span>
              </button>
            )}
            {onContinueDegraded && lifecycle.phase === 'degraded' && (
              <button
                type="button"
                onClick={onContinueDegraded}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
              >
                <span>Open HoloHomes anyway</span>
              </button>
            )}
            {onOpenDiagnostics && (
              <button
                type="button"
                onClick={onOpenDiagnostics}
                className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3.5 py-2 text-xs font-semibold text-[#6B625C] hover:text-[#231D1A] cursor-pointer"
              >
                <span>View diagnostics</span>
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

import { useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Compass,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  WifiOff,
} from 'lucide-react';
import type { ConnectionDiagnosticsSnapshot } from './walletConnectionTypes';
import { detectLauncherBridge } from './launcherBridge';
import { useLauncherNetworkHealth } from './useLauncherNetworkHealth';

export interface ConnectionDiagnosticsPanelProps {
  diagnostics: ConnectionDiagnosticsSnapshot;
  isBusy?: boolean;
  onRefreshWallet?: () => void;
  onReconnect?: () => void;
  onRetrySetup?: () => void;
  onResumeOnboarding?: () => void;
}

function StatusRow({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone: 'ok' | 'warn' | 'error' | 'neutral';
}) {
  const pillClass =
    tone === 'ok'
      ? 'border-[#C5E5D4] bg-[#E7F4ED] text-[#1F6E4A]'
      : tone === 'warn'
        ? 'border-[#B86B21]/35 bg-[#FFF8EF] text-[#9A5718]'
        : tone === 'error'
          ? 'border-[#C83E37]/30 bg-[#FDF2F1] text-[#C83E37]'
          : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#6B625C]';

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6]/70 px-3.5 py-2.5 text-xs">
      <span className="font-medium text-[#6B625C]">{label}</span>
      <span className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-semibold ${pillClass}`}>
        {tone === 'ok' && <CheckCircle2 className="h-3 w-3" aria-hidden="true" />}
        {tone === 'error' && <AlertCircle className="h-3 w-3" aria-hidden="true" />}
        {tone === 'warn' && <Activity className="h-3 w-3" aria-hidden="true" />}
        <span>{value}</span>
      </span>
    </div>
  );
}

export function ConnectionDiagnosticsPanel({
  diagnostics,
  isBusy = false,
  onRefreshWallet,
  onReconnect,
  onRetrySetup,
  onResumeOnboarding,
}: ConnectionDiagnosticsPanelProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  // The distributed network, as the launcher sees it: a connected local websocket is not enough.
  const bridge = useMemo(() => detectLauncherBridge(), []);
  const networkHealth = useLauncherNetworkHealth(bridge, diagnostics.holohomesStatus === 'connected');

  const walletTone: 'ok' | 'warn' | 'error' | 'neutral' =
    diagnostics.walletState === 'Connected'
      ? 'ok'
      : diagnostics.walletState === 'Synchronising' ||
          diagnostics.walletState === 'DetectingWallet' ||
          diagnostics.walletState === 'Connecting' ||
          diagnostics.walletState === 'Provisioning' ||
          diagnostics.walletState === 'WalletAvailable'
        ? 'warn'
        : diagnostics.walletState === 'Disconnected' ||
            diagnostics.walletState === 'IncompatibleNetwork' ||
            diagnostics.walletState === 'SetupFailed'
          ? 'error'
          : 'neutral';

  const lastRefreshText = diagnostics.lastRefreshedAt
    ? new Date(diagnostics.lastRefreshedAt).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : 'Not refreshed yet';

  return (
    <section
      aria-labelledby="connection-diagnostics-heading"
      data-testid="connection-diagnostics-panel"
      className="rounded-2xl border border-[#E8E2D9] bg-white p-4 sm:p-5 space-y-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            id="connection-diagnostics-heading"
            className="font-editorial text-lg font-semibold text-[#231D1A]"
          >
            Connection status
          </h2>
          <p className="mt-0.5 text-xs text-[#6B625C]">
            Separated health of your HoloHomes node, identity, test community, Travel Wallet, and optional services.
          </p>
        </div>

        <button
          type="button"
          onClick={() => setDetailsOpen(o => !o)}
          aria-expanded={detailsOpen}
          className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-1.5 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer"
        >
          <span>View connection details</span>
          {detailsOpen ? (
            <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          )}
        </button>
      </div>

      {/* Application Readiness Summary */}
      <div
        data-testid="application-readiness-summary"
        className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
          diagnostics.readiness.overall === 'ready'
            ? 'border-[#C5E5D4] bg-[#F3FAF6] text-[#1F6E4A]'
            : diagnostics.readiness.overall === 'blocked'
              ? 'border-[#C83E37]/30 bg-[#FDF2F1] text-[#C83E37]'
              : diagnostics.readiness.overall === 'ready_with_degraded_optional_services' ||
                  diagnostics.readiness.overall === 'synchronising'
                ? 'border-[#B86B21]/35 bg-[#FFF8EF] text-[#9A5718]'
                : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#6B625C]'
        }`}
      >
        <span className="font-semibold">
          Application readiness · {diagnostics.userStatusLabel}
        </span>
        <span>{diagnostics.readiness.summary}</span>
      </div>

      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
        <StatusRow
          label="HoloHomes connection"
          value={diagnostics.holohomesLabel}
          tone={
            diagnostics.holohomesStatus === 'connected'
              ? 'ok'
              : diagnostics.holohomesStatus === 'connecting'
                ? 'warn'
                : diagnostics.holohomesStatus === 'disconnected'
                  ? 'error'
                  : 'neutral'
          }
        />
        <StatusRow
          label="Participant identity"
          value={diagnostics.identityLabel}
          tone={
            diagnostics.identityStatus === 'persisted'
              ? 'ok'
              : diagnostics.identityStatus === 'pending'
                ? 'warn'
                : 'neutral'
          }
        />
        <StatusRow
          label="Test community membership"
          value={diagnostics.communityLabel}
          tone={
            diagnostics.communityStatus === 'joined'
              ? 'ok'
              : diagnostics.communityStatus === 'incompatible'
                ? 'error'
                : 'neutral'
          }
        />
        <StatusRow label="Wallet connection" value={diagnostics.walletLabel} tone={walletTone} />
        <div data-testid="diagnostics-media-service-row">
          <StatusRow
            label="Optional media service"
            value={diagnostics.mediaServiceLabel}
            tone={
              diagnostics.mediaServiceStatus === 'connected' ||
              diagnostics.mediaServiceStatus === 'available'
                ? 'ok'
                : diagnostics.mediaServiceStatus === 'degraded' ||
                    diagnostics.mediaServiceStatus === 'unavailable' ||
                    diagnostics.mediaServiceStatus === 'disconnected' ||
                    diagnostics.mediaServiceStatus === 'incompatible'
                  ? 'warn'
                  : 'neutral'
            }
          />
        </div>
        {networkHealth && (
          <div data-testid="network-health" data-network-phase={networkHealth.phase}>
            <StatusRow
              label="Distributed network"
              value={`${networkHealth.label}${networkHealth.peersKnown ? ` · ${networkHealth.peersKnown} other participant${networkHealth.peersKnown === 1 ? '' : 's'} known` : ''}${networkHealth.unresponsivePeers ? ` · ${networkHealth.unresponsivePeers} not reachable` : ''}`}
              tone={networkHealth.phase === 'operational' ? 'ok' : networkHealth.phase === 'offline' ? 'error' : 'warn'}
            />
          </div>
        )}
        <StatusRow
          label="Synchronisation state"
          value={`${diagnostics.syncLabel} · Last refresh: ${lastRefreshText}`}
          tone={
            diagnostics.syncStatus === 'synced'
              ? 'ok'
              : diagnostics.syncStatus === 'synchronising' || diagnostics.syncStatus === 'stale'
                ? 'warn'
                : 'neutral'
          }
        />
      </div>

      {diagnostics.recoveryHint && (
        <div
          role={walletTone === 'error' ? 'alert' : 'status'}
          className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs ${
            walletTone === 'error'
              ? 'border-[#C83E37]/30 bg-[#FDF2F1] text-[#231D1A]'
              : 'border-[#E8E2D9] bg-[#FAF9F6] text-[#6B625C]'
          }`}
        >
          {walletTone === 'error' ? (
            <WifiOff className="mt-0.5 h-4 w-4 shrink-0 text-[#C83E37]" aria-hidden="true" />
          ) : (
            <Compass className="mt-0.5 h-4 w-4 shrink-0 text-[#B86B21]" aria-hidden="true" />
          )}
          <p className="leading-relaxed">{diagnostics.recoveryHint}</p>
        </div>
      )}

      {/* Contextual Recovery Actions */}
      <div className="flex flex-wrap items-center gap-2">
        {diagnostics.canReconnect && onReconnect && (
          <button
            type="button"
            disabled={isBusy}
            onClick={onReconnect}
            data-testid="diagnostics-reconnect-btn"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-[#2B2320] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1A1513] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Reconnect</span>
          </button>
        )}

        {diagnostics.canRetrySetup && onRetrySetup && (
          <button
            type="button"
            disabled={isBusy}
            onClick={onRetrySetup}
            data-testid="diagnostics-retry-setup-btn"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl bg-[#2B2320] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#1A1513] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Retry setup</span>
          </button>
        )}

        {diagnostics.canResumeOnboarding && onResumeOnboarding && (
          <button
            type="button"
            disabled={isBusy}
            onClick={onResumeOnboarding}
            data-testid="diagnostics-resume-onboarding-btn"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#B86B21]/45 bg-[#FFF8EF] px-3.5 py-1.5 text-xs font-semibold text-[#9A5718] hover:bg-[#F4EDE4] disabled:opacity-50 cursor-pointer"
          >
            <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Resume onboarding</span>
          </button>
        )}

        {diagnostics.canRefreshWallet && onRefreshWallet && (
          <button
            type="button"
            disabled={isBusy}
            onClick={onRefreshWallet}
            data-testid="diagnostics-refresh-wallet-btn"
            className="inline-flex min-h-9 items-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-1.5 text-xs font-semibold text-[#231D1A] hover:border-[#D4CBC0] disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isBusy ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh wallet</span>
          </button>
        )}
      </div>

      {detailsOpen && (
        <div
          data-testid="connection-details-drawer"
          className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5 text-xs space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#6B625C]">Runtime environment</span>
            <span className="font-semibold text-[#231D1A]">{diagnostics.runtimeEnvironmentLabel}</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#6B625C]">Participant identity</span>
            <span className="font-mono text-[11px] text-[#231D1A]">{diagnostics.agentSummary}</span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#6B625C]">Community network</span>
            <span className="font-semibold text-[#231D1A]">
              {diagnostics.networkName ?? 'Not connected'}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#6B625C]">Application verification</span>
            <span className="inline-flex items-center gap-1 font-semibold text-[#1F6E4A]">
              <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{diagnostics.canonicalDnaLabel}</span>
            </span>
          </div>
          {diagnostics.expectedDna.dnaHash && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[#6B625C]">Expected DNA hash</span>
              <span className="font-mono text-[11px] text-[#231D1A] break-all">
                {diagnostics.expectedDna.dnaHash}
              </span>
            </div>
          )}
          {diagnostics.networkTuning && (
            <div className="border-t border-[#E8E2D9] pt-2 space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6B625C]">
                Test network reconnection settings
              </div>
              <p className="text-[#6B625C]">
                Bootstrap poll: every {Math.round(diagnostics.networkTuning.bootstrapPollMaxMs / 1000)}s
                {diagnostics.networkTuning.agentInfoRefreshMs
                  ? ` · Agent-info refresh: every ${Math.round(diagnostics.networkTuning.agentInfoRefreshMs / 1000)}s`
                  : ''}
                {diagnostics.networkTuning.minPublishIntervalMs
                  ? ` · Republish after: ${Math.round(diagnostics.networkTuning.minPublishIntervalMs / 1000)}s`
                  : ''}
                {` · Request timeout: ${diagnostics.networkTuning.requestTimeoutS ?? 60}s`}
              </p>
            </div>
          )}
          <div className="border-t border-[#E8E2D9] pt-2 space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6B625C]">
              Optional application services
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-[#6B625C]">
              <span>Media cell flags</span>
              <span className="font-mono text-[11px]">
                installed: {String(diagnostics.mediaInstalled)} · ready: {String(diagnostics.mediaReady)}
              </span>
            </div>
            {diagnostics.optionalServices.length === 0 ? (
              <p className="text-[#6B625C]">
                None configured — optional services connect independently without blocking stays or wallet settlement.
              </p>
            ) : (
              <ul className="space-y-1">
                {diagnostics.optionalServices.map(svc => (
                  <li key={svc.serviceId} className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-[#231D1A]">
                      {svc.displayName} <span className="text-[#6B625C]">({svc.capability} · {svc.transport.kind})</span>
                    </span>
                    <span className="font-mono text-[11px] text-[#6B625C]">{svc.state}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

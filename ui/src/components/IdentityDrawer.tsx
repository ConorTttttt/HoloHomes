import { useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  KeyRound,
  Layers,
  Loader2,
  RotateCcw,
  ShieldCheck,
  Unlink,
  Wifi,
  Wrench,
  X,
} from 'lucide-react';
import { shortKey } from './Header';
import type { AgentPubKey, IdentityLink } from '../adapters/HoloHomesAdapter';

type IdentityDrawerProps = {
  open: boolean;
  myAgent: AgentPubKey;
  identityLinks: IdentityLink[];
  latencyMs: number;
  drawIndexCells: boolean;
  onClose: () => void;
  onSimulateVaultLink: () => Promise<void>;
  onRevokeLink: (attestationHash: string) => Promise<void>;
  onToggleLatency: () => void;
  onToggleDrawIndexCells: () => void;
  onResetDemo: () => void;
};

export function IdentityDrawer({
  open,
  myAgent,
  identityLinks,
  latencyMs,
  drawIndexCells,
  onClose,
  onSimulateVaultLink,
  onRevokeLink,
  onToggleLatency,
  onToggleDrawIndexCells,
  onResetDemo,
}: IdentityDrawerProps) {
  const [busy, setBusy] = useState(false);
  const [realVaultNotice, setRealVaultNotice] = useState<string | null>(null);
  const [devInspectorOpen, setDevInspectorOpen] = useState(false);

  if (!open) return null;

  const isLinked = identityLinks.length > 0;

  const handleSimulate = async () => {
    setBusy(true);
    setRealVaultNotice(null);
    try {
      await onSimulateVaultLink();
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async (hash: string) => {
    setBusy(true);
    try {
      await onRevokeLink(hash);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="identity-drawer-title"
      className="fixed inset-0 z-[60] flex justify-end bg-[#2B2320]/40 backdrop-blur-[2px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-full w-full max-w-md flex-col border-l border-[#E8E2D9] bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-[#E8E2D9] px-6 py-4">
          <h2 id="identity-drawer-title" className="font-editorial text-xl font-semibold text-[#231D1A]">
            Account & Verification
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account drawer"
            className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-6 overflow-y-auto px-6 py-5">
          {/* Plain-Language Identity Verification Section */}
          <section className="space-y-4">
            <div
              className={`rounded-2xl border p-4 ${
                isLinked
                  ? 'border-[#C5E5D4] bg-[#E7F4ED]'
                  : 'border-[#E8E2D9] bg-[#FAF9F6]'
              }`}
            >
              <div className="flex items-start gap-3">
                <div
                  className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                    isLinked ? 'bg-white text-[#1F6E4A]' : 'bg-white text-[#6B625C]'
                  }`}
                >
                  {isLinked ? (
                    <CheckCircle2 className="h-5 w-5" aria-hidden="true" />
                  ) : (
                    <ShieldCheck className="h-5 w-5" aria-hidden="true" />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold text-[#231D1A]">
                      {isLinked ? 'Identity verified' : 'Identity verification'}
                    </h3>
                    <span
                      className={`text-xs font-semibold ${
                        isLinked ? 'text-[#1F6E4A]' : 'text-[#6B625C]'
                      }`}
                    >
                      {isLinked ? 'Verified' : 'Not verified'}
                    </span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-[#6B625C]">
                    {isLinked
                      ? 'Your account carries a trusted verified badge on your bookings, hosted listings, and guest reviews.'
                      : 'Verify your identity for a trusted badge on bookings and reviews.'}
                  </p>
                </div>
              </div>
            </div>

            {!isLinked ? (
              <div className="space-y-2.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    setRealVaultNotice(
                      'Flowsta desktop verification is not connected in browser preview. You can test verified reviews using Developer & Network Inspector below.',
                    )
                  }
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#2B2320] px-4 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#1A1513] active:bg-[#120E0D] cursor-pointer"
                >
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Verify with Flowsta</span>
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                {identityLinks.map((link) => (
                  <div
                    key={link.action_hash}
                    className="flex items-center justify-between gap-3 rounded-xl border border-[#E8E2D9] bg-white px-4 py-3"
                  >
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#1F6E4A]">
                      <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
                      <span>Verified via Flowsta</span>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleRevoke(link.action_hash)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#C83E37]/30 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-[#C83E37] hover:bg-[#FDF2F1] cursor-pointer"
                    >
                      <Unlink className="h-3 w-3" aria-hidden="true" />
                      <span>Disconnect</span>
                    </button>
                  </div>
                ))}
              </div>
            )}

            {realVaultNotice && (
              <p className="rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3 text-xs leading-relaxed text-[#6B625C]">
                {realVaultNotice}
              </p>
            )}
          </section>

          {/* How verification helps */}
          <section className="space-y-2.5 border-t border-[#E8E2D9] pt-5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#6B625C]">
              Why verify?
            </h3>
            <ul className="space-y-2 text-xs leading-relaxed text-[#6B625C]">
              <li className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#1F6E4A]" aria-hidden="true" />
                <span>Hosts can approve verified guests faster with confidence.</span>
              </li>
              <li className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#1F6E4A]" aria-hidden="true" />
                <span>Your stays and guest reviews stand out with a Verified badge.</span>
              </li>
              <li className="flex items-start gap-2">
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#1F6E4A]" aria-hidden="true" />
                <span>You stay in control — disconnect anytime without sharing personal documents with HoloHomes.</span>
              </li>
            </ul>
          </section>

          {/* Collapsed Developer & Network Inspector */}
          <section className="border-t border-[#E8E2D9] pt-5">
            <button
              type="button"
              onClick={() => setDevInspectorOpen((prev) => !prev)}
              aria-expanded={devInspectorOpen}
              className="flex w-full items-center justify-between gap-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2.5 text-left text-xs font-semibold text-[#6B625C] transition-colors hover:border-[#D4CBC0] hover:text-[#231D1A] cursor-pointer"
            >
              <span className="inline-flex items-center gap-2">
                <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Developer & Network Inspector</span>
              </span>
              {devInspectorOpen ? (
                <ChevronUp className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
            </button>

            {devInspectorOpen && (
              <div className="mt-3 space-y-3 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3.5">
                {/* Local AgentPubKey & Ed25519 / agent_linking technical details */}
                <div className="rounded-xl border border-[#E8E2D9] bg-white p-3">
                  <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#6B625C]">
                    <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Local Holochain AgentPubKey</span>
                  </div>
                  <p className="mt-1.5 break-all font-mono text-[11px] text-[#231D1A]">{myAgent}</p>
                  <p className="mt-2 text-[11px] leading-relaxed text-[#6B625C]">
                    Flowsta Vault signs a mutual Ed25519 attestation via the{' '}
                    <span className="font-mono text-[#231D1A]">agent_linking</span> zome.
                  </p>
                  {identityLinks.length > 0 && (
                    <div className="mt-2 space-y-1 border-t border-[#F0EAE1] pt-2 font-mono text-[10px] text-[#6B625C]">
                      {identityLinks.map((link) => (
                        <div key={`dev-${link.action_hash}`}>
                          Agent: {shortKey(link.linked_agent)} · Attestation: {shortKey(link.action_hash)}
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {!isLinked && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handleSimulate}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#1F6E4A] px-3 py-2 text-xs font-semibold text-white hover:bg-[#18583B] disabled:opacity-50 cursor-pointer"
                  >
                    {busy ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    ) : (
                      <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span>Simulate Vault (Dev)</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={onToggleLatency}
                  className="flex w-full items-center justify-between rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-xs font-medium text-[#231D1A] hover:border-[#D4CBC0] cursor-pointer tabular-nums"
                >
                  <span className="inline-flex items-center gap-2">
                    <Wifi className="h-3.5 w-3.5 text-[#6B625C]" aria-hidden="true" />
                    <span>P2P gossip latency</span>
                  </span>
                  <span className="font-mono text-[11px] font-semibold text-[#231D1A]">
                    {latencyMs}ms
                  </span>
                </button>

                <button
                  type="button"
                  onClick={onToggleDrawIndexCells}
                  aria-pressed={drawIndexCells}
                  className={`flex w-full items-center justify-between rounded-xl border px-3 py-2 text-xs font-medium cursor-pointer ${
                    drawIndexCells
                      ? 'border-[#B86B21]/45 bg-[#F4EDE4] text-[#9A5718]'
                      : 'border-[#E8E2D9] bg-white text-[#231D1A] hover:border-[#D4CBC0]'
                  }`}
                >
                  <span className="inline-flex items-center gap-2">
                    <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{drawIndexCells ? 'Hide DHT cells & dev indices' : 'Inspect DHT cells & dev indices'}</span>
                  </span>
                  <span className="text-[11px] font-semibold">
                    {drawIndexCells ? 'ON' : 'OFF'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={onResetDemo}
                  className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[#E8E2D9] bg-white px-3 py-2 text-xs font-medium text-[#6B625C] hover:border-[#D4CBC0] hover:text-[#231D1A] cursor-pointer"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Reset demo data</span>
                </button>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

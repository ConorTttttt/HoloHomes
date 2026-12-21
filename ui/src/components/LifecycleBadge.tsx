import { AlertTriangle, CheckCircle2, Clock, Loader2, XCircle } from 'lucide-react';
import { TONE_PILL, paymentLabel, statusBadge, type BookingLifecycle, type Tone, type Viewer } from '../lib/bookingLifecycle';

const ICON: Record<Tone, typeof Clock> = {
  good: CheckCircle2,
  wait: Clock,
  action: Clock,
  bad: AlertTriangle,
  muted: XCircle,
};

/** The booking's status, and its payment status beside it when escrow is involved. */
export function LifecycleBadge({ lifecycle, viewer, showPayment = true }: { lifecycle: BookingLifecycle; viewer: Viewer; showPayment?: boolean }) {
  const badge = statusBadge(lifecycle, viewer);
  const Icon = lifecycle.synchronising ? Loader2 : ICON[badge.tone];
  const pay = showPayment ? paymentLabel(lifecycle) : null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5" data-testid="lifecycle-badge" data-status={lifecycle.status}>
      <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${TONE_PILL[badge.tone]}`}>
        <Icon className={`h-3.5 w-3.5 ${lifecycle.synchronising ? 'animate-spin' : ''}`} aria-hidden="true" />
        {badge.label}
      </span>
      {pay && pay !== badge.label && lifecycle.status !== 'SettlementPending' && (
        <span
          className="rounded-full border border-[#E8E2D9] bg-white px-2 py-0.5 text-[10px] font-semibold text-[#6B625C]"
          data-testid="payment-badge"
        >
          {pay}
        </span>
      )}
    </span>
  );
}

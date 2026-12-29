import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  KeyRound,
  Lock,
  RefreshCw,
  Send,
  ShieldAlert,
} from 'lucide-react';
import type { ActionHash, HoloHomesAdapter } from '../../adapters/HoloHomesAdapter';
import type { HostSharingStatus } from '../../adapters/privateLocation';
import {
  describeHostItemStatus,
  sanitizePrivateError,
  type StatusTone,
} from './arrivalHelpers';

const TONE_PILL: Record<StatusTone, string> = {
  success: 'border-[#C5E5D4] bg-[#F3FAF6] text-[#1F6E4A]',
  warning: 'border-[#F59E0B]/40 bg-[#FFFBEB] text-[#92400E]',
  danger: 'border-[#C83E37]/30 bg-[#FDF2F1] text-[#C83E37]',
  info: 'border-[#C7D2FE] bg-[#EEF2FF] text-[#3730A3]',
  neutral: 'border-[#E8E2D9] bg-[#FAF9F6] text-[#6B625C]',
};

type HostBookingSharingPanelProps = {
  adapter: HoloHomesAdapter;
  requestHash: ActionHash;
  onConfigurePrivateDetails?: () => void;
  onToast: (message: string, isError?: boolean) => void;
};

export function HostBookingSharingPanel({
  adapter,
  requestHash,
  onConfigurePrivateDetails,
  onToast,
}: HostBookingSharingPanelProps) {
  const [status, setStatus] = useState<HostSharingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [delivering, setDelivering] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    if (!adapter.getArrivalSharingStatus) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await adapter.getArrivalSharingStatus(requestHash);
      setStatus(res);
    } catch (err) {
      setStatus(null);
      setError(sanitizePrivateError(err));
    } finally {
      setLoading(false);
    }
  }, [adapter, requestHash]);

  useEffect(() => {
    setStatus(null);
    void loadStatus();
    return () => {
      setStatus(null);
    };
  }, [loadStatus, adapter.myAgent]);

  const handleDeliverNow = async () => {
    if (!adapter.deliverArrivalInfo) return;
    setDelivering(true);
    try {
      const res = await adapter.deliverArrivalInfo(requestHash);
      setStatus(res);
      onToast(
        res.delivered_now.length > 0
          ? 'Arrival information sealed and delivered to the guest.'
          : 'Arrival sharing status checked.',
      );
    } catch (err) {
      onToast(sanitizePrivateError(err), true);
    } finally {
      setDelivering(false);
    }
  };

  if (loading && !status) {
    return (
      <div className="mt-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-[11px] text-[#6B625C]">
        Checking private arrival sharing status…
      </div>
    );
  }

  if (error) {
    const missingDetails = error.toLowerCase().includes('no private details');
    return (
      <div
        data-testid={`host-sharing-error-${requestHash}`}
        className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3 py-2 text-[11px] text-[#6B625C]"
      >
        <span className="flex items-center gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />
          <span>{missingDetails ? 'Information unavailable — add private property address & check-in details.' : error}</span>
        </span>
        {missingDetails && onConfigurePrivateDetails && (
          <button
            type="button"
            onClick={onConfigurePrivateDetails}
            className="rounded-lg bg-[#2B2320] px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer"
          >
            Add private details
          </button>
        )}
      </div>
    );
  }

  if (!status) return null;

  const addrView = describeHostItemStatus(status.address, status.eligibility, 'Address');
  const accessView = describeHostItemStatus(status.access, status.eligibility, 'Access');
  const isEligible = status.eligibility.eligibility === 'Eligible';
  const showIrrevocability = addrView.showIrrevocabilityNote || accessView.showIrrevocabilityNote;
  const showReadDisclaimer = addrView.showReadDisclaimer || accessView.showReadDisclaimer;

  return (
    <div
      data-testid={`host-sharing-status-${requestHash}`}
      className="mt-2 space-y-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-semibold text-[#231D1A]">
          <Lock className="h-3.5 w-3.5 text-[#B86B21]" aria-hidden="true" />
          Private arrival sharing
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void loadStatus()}
            aria-label="Refresh arrival sharing status"
            className="inline-flex items-center gap-1 rounded-lg border border-[#E8E2D9] bg-white px-2 py-1 text-[11px] font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
          >
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
            <span>Refresh</span>
          </button>
          {isEligible && (
            <button
              type="button"
              disabled={delivering}
              data-testid={`deliver-arrival-btn-${requestHash}`}
              onClick={() => void handleDeliverNow()}
              className="inline-flex items-center gap-1 rounded-lg bg-[#2B2320] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#1A1513] disabled:opacity-50 cursor-pointer"
            >
              <Send className="h-3 w-3" aria-hidden="true" />
              <span>{delivering ? 'Sending…' : 'Deliver due info'}</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="rounded-lg border border-[#E8E2D9] bg-white p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[11px] font-semibold text-[#6B625C]">Address &amp; arrival</span>
            <span
              data-testid={`host-address-status-pill-${requestHash}`}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${TONE_PILL[addrView.tone]}`}
            >
              {addrView.tone === 'success' ? (
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              ) : (
                <Clock className="h-3 w-3" aria-hidden="true" />
              )}
              {addrView.label}
            </span>
          </div>
          <p className="mt-1 text-[11px] leading-snug text-[#4A423D]">{addrView.detail}</p>
        </div>

        <div className="rounded-lg border border-[#E8E2D9] bg-white p-2.5">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#6B625C]">
              <KeyRound className="h-3 w-3" aria-hidden="true" />
              Access codes
            </span>
            <span
              data-testid={`host-access-status-pill-${requestHash}`}
              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${TONE_PILL[accessView.tone]}`}
            >
              {accessView.tone === 'success' ? (
                <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
              ) : (
                <Clock className="h-3 w-3" aria-hidden="true" />
              )}
              {accessView.label}
            </span>
          </div>
          <p className="mt-1 text-[11px] leading-snug text-[#4A423D]">{accessView.detail}</p>
        </div>
      </div>

      {showReadDisclaimer && (
        <p className="text-[11px] text-[#6B625C]">
          An encrypted delivery becoming available on the network does not prove the guest has opened or read it yet
          (only a material address correction records an explicit guest acknowledgement).
        </p>
      )}
      {showIrrevocability && (
        <p className="flex items-start gap-1.5 text-[11px] text-[#6B625C]">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />
          <span>
            Previously disclosed arrival information cannot be withdrawn from a guest’s possession if they already
            opened it. Change reusable codes if a confirmed booking is cancelled.
          </span>
        </p>
      )}
    </div>
  );
}

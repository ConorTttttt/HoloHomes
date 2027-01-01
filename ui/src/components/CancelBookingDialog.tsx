import { useState } from 'react';
import { Info, Loader2, X } from 'lucide-react';
import { countNights, formatRangeShort, formatUnixUsDate } from '../lib/dates';
import { buildCancellationTimeline } from '../lib/cancellation';
import { lifecycleOf } from '../lib/bookingLifecycle';
import { getEscrowSession } from '../unyt/session';
import { raw } from '../../../unyt/lib/transactor.ts';
import { sendEscrowSignal } from '../../../unyt/lib/escrow.ts';
import type { BookingView, HoloHomesAdapter, Listing } from '../adapters/HoloHomesAdapter';

type Props = {
  adapter: HoloHomesAdapter;
  booking: BookingView;
  listing: Listing | undefined;
  viewer: 'guest' | 'host';
  onClose: () => void;
  /** After a successful cancellation: reconcile, then tell the person what actually happened. */
  onDone: (message: string) => void | Promise<void>;
  onError: (message: string) => void;
};

/**
 * The one cancellation dialog for guests and hosts. The coordinator's lifecycle says which route
 * applies: an ordinary cancellation (no escrow payment: a HoloHomes record releases the dates),
 * or an escrow cancellation (a signal to the Unyt agreement, mirrored on HoloHomes, with the
 * money moved later by the escrow executor). Amounts shown are estimates until it does.
 */
export function CancelBookingDialog({ adapter, booking, listing, viewer, onClose, onDone, onError }: Props) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const lc = lifecycleOf(booking);
  const est = lc.cancellation;
  const escrowRoute = lc.actions.can_escrow_cancel && est?.route === 'Escrow';
  const allowed = escrowRoute || lc.actions.can_cancel;
  const terms = booking.payment?.terms;
  const policy = listing?.extras?.cancellation_policy ?? 'Flexible';
  const timeline = buildCancellationTimeline(policy, booking.request.check_in);
  const nights = countNights(booking.request.check_in, booking.request.check_out);
  const money = (x: string | null | undefined) => (x == null ? null : `${x} ${est?.currency ?? terms?.currency ?? ''}`.trim());
  const resend = lc.status === 'CancellationPending';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !allowed) return;
    setBusy(true);
    try {
      if (escrowRoute) {
        const session = await getEscrowSession();
        if (!session) throw new Error('The escrow connection is not available in this session');
        const view = booking.payment ?? (await session.hh.getBookingPayment(raw(booking.request_hash)));
        if (!view) throw new Error('This booking has no escrow payment details yet');
        const { mirrored } = await sendEscrowSignal(
          { hh: session.hh, unyt: session.unyt },
          view,
          'cancel',
          reason.trim(),
        );
        await onDone(
          mirrored
            ? 'Cancellation sent to the escrow. Nothing is refunded until the escrow executor runs; the booking shows it when it does.'
            : 'Cancellation sent to the escrow. The booking record will show it once it has synchronised; you can re-send it from the booking.',
        );
      } else {
        await adapter.cancelBooking(booking.request_hash, reason.trim() || undefined);
        await onDone(
          lc.payment_status === 'Unpaid'
            ? 'Booking cancelled before payment. Nothing was charged and the dates are released.'
            : 'Booking cancelled and dates released.',
        );
      }
      onClose();
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to cancel booking');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="cancel-booking-title"
      data-testid="cancel-booking-dialog"
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-[#2B2320]/45 sm:p-4 backdrop-blur-[2px]"
    >
      <div className="max-h-[90dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl sm:rounded-2xl border border-[#E8E2D9] bg-white p-6 shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 id="cancel-booking-title" className="font-editorial text-xl font-semibold text-[#231D1A]">
            {resend ? 'Re-send cancellation' : viewer === 'host' ? 'Cancel this stay' : 'Cancel booking'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close cancellation dialog"
            className="rounded-lg p-1.5 text-[#6B625C] hover:bg-[#F4EDE4] hover:text-[#231D1A] cursor-pointer"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <p className="mt-1 text-sm text-[#6B625C]">
          {listing?.title ?? 'Holochain Stay'} · {formatRangeShort(booking.request.check_in, booking.request.check_out)} ·{' '}
          {nights} {nights === 1 ? 'night' : 'nights'}
        </p>

        {escrowRoute && est ? (
          <div className="mt-4 space-y-2 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-4 text-xs text-[#231D1A]" data-testid="cancel-estimate">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold uppercase tracking-wide text-[#6B625C]">Escrow cancellation · estimate</span>
              {terms && (
                <span className="rounded-full border border-[#E8E2D9] bg-white px-2.5 py-0.5 font-mono font-semibold">{terms.policy}</span>
              )}
            </div>
            {est.held !== null ? (
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 tabular-nums">
                <dt className="text-[#6B625C]">Held in escrow</dt>
                <dd className="text-right font-semibold">{money(est.held)}</dd>
                {terms && (
                  <>
                    <dt className="text-[#6B625C]">of which refundable deposit</dt>
                    <dd className="text-right">{money(terms.deposit)}</dd>
                  </>
                )}
                <dt className="text-[#6B625C]">Back to the guest</dt>
                <dd className="text-right font-semibold">{money(est.guest_refund)}</dd>
                <dt className="text-[#6B625C]">To the host</dt>
                <dd className="text-right">{money(est.host_amount)}</dd>
                <dt className="text-[#6B625C]">HomesDemo fee</dt>
                <dd className="text-right">{money(est.fee_amount)}</dd>
              </dl>
            ) : (
              <p>The payment has not been locked yet, so everything the guest sent is returned in full.</p>
            )}
            <p className="text-[#6B625C]">
              {est.cancelled_by === 'Host'
                ? 'A host cancellation refunds the guest in full.'
                : est.late
                  ? `The free-cancellation deadline${terms ? ` (${formatUnixUsDate(terms.cancel_deadline)})` : ''} has passed, so the host keeps part of the stay price under the policy.`
                  : `Free cancellation applies until ${terms ? formatUnixUsDate(terms.cancel_deadline) : 'the policy deadline'}.`}
            </p>
            {est.requires_executor && (
              <p className="flex items-start gap-1.5 rounded-lg border border-[#E8E2D9] bg-white p-2 text-[#4A423D]">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#B86B21]" aria-hidden="true" />
                The money is moved by the trusted HomesDemo test executor, not by this click. Until it runs, the booking shows
                "Cancellation pending" and nothing has been refunded. Amounts are in HHT test credits, with no real monetary value.
              </p>
            )}
          </div>
        ) : (
          <div className="mt-4 rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold uppercase tracking-wide text-[#6B625C]">Cancellation policy</span>
              <span className="rounded-full border border-[#E8E2D9] bg-white px-2.5 py-0.5 text-xs font-semibold text-[#231D1A]">
                {policy}
              </span>
            </div>
            <p className="mt-2 text-sm font-semibold text-[#231D1A]">{timeline.headline}</p>
            <p className="mt-1 text-xs text-[#6B625C]">{timeline.subline}</p>
            <p className="mt-2 text-xs text-[#6B625C]" data-testid="cancel-no-money">
              {lc.payment_status === 'Unpaid'
                ? 'Nothing has been paid into the escrow yet, so no money moves. The dates are released straight away.'
                : 'No escrow payment is attached to this booking: HomesDemo moves no money. Settle any refund directly between guest and host.'}
            </p>
          </div>
        )}

        {!allowed && (
          <p className="mt-3 text-xs text-[#C83E37]">This booking can no longer be cancelled from here.</p>
        )}

        <form onSubmit={submit} className="mt-4 space-y-4">
          <label className="block">
            <span className="mb-1.5 block text-xs font-semibold text-[#231D1A]">
              Optional note to {viewer === 'host' ? 'the guest' : 'your host'}
            </span>
            <span className="mb-1.5 block text-[11px] text-[#6B625C]">
              Sent privately in this booking's messages. The public record shows only that the booking was cancelled.
            </span>
            <textarea
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={viewer === 'host' ? 'Let the guest know why…' : 'Let your host know why your plans changed…'}
              className="w-full rounded-xl border border-[#E8E2D9] bg-[#FAF9F6] px-3.5 py-2.5 text-sm text-[#231D1A] focus:border-[#B86B21] focus:outline-none"
            />
          </label>

          <div className="flex justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[#E8E2D9] bg-white px-4 py-2.5 text-xs font-semibold text-[#231D1A] hover:bg-[#F4EDE4] cursor-pointer"
            >
              Keep booking
            </button>
            <button
              type="submit"
              data-testid="confirm-cancel-booking-btn"
              disabled={busy || !allowed}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#C83E37] px-5 py-2.5 text-xs font-semibold text-white transition-colors hover:bg-[#A8302A] disabled:opacity-50 cursor-pointer"
            >
              {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {busy ? 'Cancelling…' : escrowRoute ? 'Send cancellation to escrow' : 'Confirm cancellation'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

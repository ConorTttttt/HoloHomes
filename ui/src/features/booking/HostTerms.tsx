import { escrowServiceFor } from '../../../../unyt/lib/escrow';
import { b64 } from '../../../../unyt/lib/transactor';
import { getEscrowSession } from '../../unyt/session';
import { useEffect, useState } from 'react';
import type { BookingPolicy, OfferTerms, MoneyBreakdownV2 } from '../../contracts/bookingAgreementsV2';
import type { HoloHomesAdapter } from '../../adapters/HoloHomesAdapter';
import { feedback } from './agreements';

type Props = { adapter: HoloHomesAdapter; listing: string };
const formStyle =
  'grid gap-2 text-xs [&_input]:w-full [&_select]:w-full [&_input]:rounded-lg [&_select]:rounded-lg [&_input]:border [&_select]:border [&_input]:p-2 [&_select]:p-2 disabled:opacity-60';
const button = 'rounded-lg bg-[#2B2320] px-3 py-2 font-semibold text-white disabled:opacity-50';

export function HostEarnings({ money: m }: { money: MoneyBreakdownV2 }) {
  const unit = m.currency ?? m.listing_currency;
  return (
    <dl className="grid grid-cols-2 gap-1 tabular-nums">
      <dt>Accommodation</dt>
      <dd>
        {m.accommodation} {unit}
      </dd>
      <dt>Service fee ({m.fee_payer.toLowerCase()})</dt>
      <dd>
        {m.service_fee} {unit}
      </dd>
      <dt>Net earnings on completion</dt>
      <dd className="font-bold">
        {m.host_payout} {unit}
      </dd>
      <dt>Refundable deposit</dt>
      <dd>
        {m.security_deposit} {unit}
      </dd>
    </dl>
  );
}

export function OfferForm({ adapter, listing, guest, request }: Props & { guest?: string; request?: string }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  const [percent, setPercent] = useState(true);
  const api = adapter.agreements;
  return (
    <details className="my-2 text-xs">
      <summary className="cursor-pointer py-2 font-semibold">
        {guest ? 'Personalised offer' : 'New promotion'}
        {!api && ' · unavailable'}
      </summary>
      {!api && (
        <p>
          Requires booking agreements v2.{' '}
          {guest
            ? 'Private offers must be signed for the guest.'
            : 'Use Pricing & offers for current listing discounts.'}
        </p>
      )}
      <form
        className="mt-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!api || busy) return;
          const data = new FormData(e.currentTarget);
          const field = (name: string) => String(data.get(name) ?? '').trim();
          const terms: OfferTerms = {
            host: adapter.myAgent,
            recipient: guest ?? null,
            listings: [listing],
            discount: percent ? { Percent: Number(field('amount')) } : { Fixed: field('amount') },
            stay_from: field('from') ? Date.parse(field('from')) * 1000 : null,
            stay_until: field('until') ? Date.parse(field('until')) * 1000 : null,
            min_nights: Number(field('nights')),
            max_redemptions: Number(field('uses')),
            expires_at: Date.parse(field('expiry')) * 1000,
            nonce: crypto.randomUUID(),
            title: field('title'),
          };
          if (terms.expires_at <= Date.now() * 1000) return setResult('Choose a future expiry.');
          setBusy(true);
          setResult('');
          try {
            if (guest) {
              await api.send_private_offer({ terms, request_hash: request ?? null });
              setResult('Offer sent in this private conversation.');
            } else setResult('Published. Promotion ID ' + (await api.publish_promotion(terms)));
          } catch (error) {
            setResult(feedback(error));
          } finally {
            setBusy(false);
          }
        }}
      >
        <fieldset disabled={!api || busy} className={formStyle}>
          <label>
            Offer name
            <input name="title" required />
          </label>
          <label>
            Discount
            <select onChange={(e) => setPercent(e.target.value === 'Percent')}>
              <option>Percent</option>
              <option>Fixed in listing currency</option>
            </select>
          </label>
          <label>
            Amount
            <input
              name="amount"
              type="number"
              min={percent ? 1 : '0.000001'}
              step={percent ? 1 : '0.000001'}
              max={percent ? 90 : undefined}
              required
            />
          </label>
          <label>
            Earliest check-in
            <input name="from" type="date" />
          </label>
          <label>
            Latest checkout
            <input name="until" type="date" />
          </label>
          <label>
            Minimum nights
            <input type="number" name="nights" defaultValue="1" min="1" required />
          </label>
          <label>
            Redemption limit
            <input type="number" name="uses" defaultValue="1" min="1" required />
          </label>
          <label>
            Expiry (your local time)
            <input type="datetime-local" name="expiry" required />
          </label>
          <button className={button}>
            {busy ? 'Saving…' : guest ? 'Send private offer' : 'Publish promotion'}
          </button>
        </fieldset>
        <p className="wrap-anywhere" role="status">
          {result}
        </p>
      </form>
    </details>
  );
}

const asTime = (minutes: number) =>
  [Math.floor(minutes / 60), minutes % 60].map((v) => String(v).padStart(2, '0')).join(':');
export function Preferences({ adapter, listing, currency }: Props & { currency: string }) {
  const api = adapter.agreements;
  const [policy, setPolicy] = useState<BookingPolicy>();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState('');
  useEffect(() => {
    if (!api) return;
    let active = true;
    api.get_booking_policy(listing).then(
      (v) => {
        if (!active) return;
        if (v) setPolicy(v.policy);
        else {
          setResult('Review these defaults and enter the property time zone before publishing.');
          setPolicy({
            listing_hash: listing,
            time_zone: '',
            check_in_minutes: 900,
            check_out_minutes: 660,
            payment: 'NoEscrow',
            security_deposit: '0',
            cancellation_policy: 'Flexible',
            acceptance: 'Manual',
            conditions: { min_notice_minutes: 0, min_nights: 1, max_nights: 1, max_guests: 1 },
            escrow_service: null,
            inspection_hours: 24,
          });
        }
      },
      (e) => active && setResult(feedback(e)),
    );
    return () => {
      active = false;
    };
  }, [api, listing]);
  return (
    <details className="my-2 rounded-xl border border-[#E8E2D9] p-3 text-xs">
      <summary className="cursor-pointer font-semibold">Booking preferences &amp; promotions</summary>
      <p className="my-2">
        Manual requests need your approval. Instant and conditional acceptance require your host device online.
        Offline requests wait for you.
      </p>
      {!api && (
        <p>
          Manual only on this network. Choose escrow at acceptance. The escrow service sets the refundable deposit.
        </p>
      )}
      <fieldset className={formStyle} disabled={!policy || busy}>
        <label>
          Acceptance
          <select
            value={policy?.acceptance ?? 'Manual'}
            onChange={(e) =>
              policy && setPolicy({ ...policy, acceptance: e.target.value as BookingPolicy['acceptance'] })
            }
          >
            <option value="Manual">Manual</option>
            <option value="Automatic">Instant booking</option>
            <option value="Conditional">Conditional</option>
          </select>
        </label>
        {policy?.acceptance === 'Conditional' &&
          (['min_notice_minutes', 'min_nights', 'max_nights', 'max_guests'] as const).map((k) => (
            <label key={k}>
              {k.replaceAll('_', ' ')}
              <input
                type="number"
                min={k === 'min_notice_minutes' ? 0 : 1}
                value={policy.conditions[k]}
                onChange={(e) =>
                  setPolicy({ ...policy, conditions: { ...policy.conditions, [k]: Number(e.target.value) } })
                }
              />
            </label>
          ))}
        {policy && (
          <>
            <label>
              Property time zone
              <input
                placeholder="Europe/London"
                value={policy.time_zone}
                onChange={(e) => setPolicy({ ...policy, time_zone: e.target.value })}
              />
            </label>
            {(['check_in_minutes', 'check_out_minutes'] as const).map((key) => (
              <label key={key}>
                {key === 'check_in_minutes' ? 'Check-in' : 'Checkout'} (local time)
                <input
                  type="time"
                  value={asTime(policy[key])}
                  onChange={(e) => {
                    if (!e.target.value) return;
                    const [h, m] = e.target.value.split(':').map(Number);
                    setPolicy({ ...policy, [key]: h * 60 + m });
                  }}
                />
              </label>
            ))}
            <label>
              Payment
              <select
                value={policy.payment}
                onChange={(e) => setPolicy({ ...policy, payment: e.target.value as BookingPolicy['payment'] })}
              >
                <option value="Escrow">Require escrow</option>
                <option value="NoEscrow">No escrow payment</option>
              </select>
            </label>
            {policy.payment === 'Escrow' && (
              <label>
                Refundable deposit ({currency}) · held through the {policy.inspection_hours} h inspection
                <input
                  inputMode="decimal"
                  value={policy.security_deposit}
                  onChange={(e) => setPolicy({ ...policy, security_deposit: e.target.value })}
                />
              </label>
            )}
            <label>
              Cancellation
              <select
                value={policy.cancellation_policy}
                onChange={(e) =>
                  setPolicy({
                    ...policy,
                    cancellation_policy: e.target.value as BookingPolicy['cancellation_policy'],
                  })
                }
              >
                <option>Flexible</option>
                <option>Moderate</option>
                <option>Strict</option>
              </select>
            </label>
            <button
              className={button}
              type="button"
              disabled={!policy.time_zone.trim()}
              onClick={async () => {
                if (!api || busy) return;
                setBusy(true);
                try {
                  let draft = policy;
                  if (draft.payment === 'NoEscrow')
                    draft = { ...policy, security_deposit: '0', escrow_service: null };
                  else if (!draft.escrow_service) {
                    const session = await getEscrowSession();
                    const service = session && escrowServiceFor(session.services, currency);
                    if (service) {
                      draft = { ...policy, escrow_service: b64(service.service_hash) };
                    } else if (draft.acceptance !== 'Manual') {
                      return setResult('Connect a compatible escrow service to enable automatic acceptance.');
                    }
                  }
                  const next = await api.set_booking_policy(draft);
                  setPolicy(next.policy);
                  setResult('Booking preferences saved.');
                } catch (error) {
                  setResult(feedback(error));
                } finally {
                  setBusy(false);
                }
              }}
            >
              Save preferences
            </button>
          </>
        )}
      </fieldset>
      <p role="status">{result}</p>
      <OfferForm adapter={adapter} listing={listing} />
    </details>
  );
}

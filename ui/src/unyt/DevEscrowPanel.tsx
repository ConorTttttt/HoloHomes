import { useCallback, useEffect, useState } from 'react';
import { FlaskConical, Loader2 } from 'lucide-react';
import { collectPayouts, runExecutorPass, type BookingPaymentView } from '../../../unyt/lib/escrow.ts';
import { latestPriceSheet, type DemoPriceSheet } from '../../../unyt/lib/price-oracle.ts';
import { b64, unitAmount, type UnitMap } from '../../../unyt/lib/transactor.ts';
import { useEscrowSession } from './EscrowPanel';
import { currentDevnet } from './session';

/**
 * Development-only devnet panel: which test agent you are, your HHT balances (one per currency), links to switch
 * agent, and — as holohomes-ops — the executor controls. Mounted only in dev builds with
 * `?devnet=`; see main.tsx.
 */
export function DevEscrowPanel() {
  const session = useEscrowSession();
  const [open, setOpen] = useState(false);
  const [balance, setBalance] = useState<UnitMap | null>(null);
  const [priceSheet, setPriceSheet] = useState<DemoPriceSheet | null>(null);
  const [work, setWork] = useState<BookingPaymentView[]>([]);
  const [awards, setAwards] = useState<Record<string, string>>({});
  const [log, setLog] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const dn = currentDevnet();
  const isExecutor = session?.agentName === 'holohomes-ops';

  const refresh = useCallback(async () => {
    if (!session) return;
    setBalance((await session.unyt.getLedger()).balance);
    setPriceSheet(await latestPriceSheet(session.unyt));
    if (isExecutor) setWork(await session.hh.getEscrowWork());
  }, [session, isExecutor]);

  useEffect(() => {
    if (!open) return;
    refresh().catch(() => {});
    const t = setInterval(() => refresh().catch(() => {}), 5000);
    return () => clearInterval(t);
  }, [open, refresh]);

  if (!dn) return null;
  const note = (m: string) => setLog(l => [`${new Date().toLocaleTimeString()} ${m}`, ...l].slice(0, 30));

  const runPass = async (resolutions?: Map<string, string>) => {
    if (!session) return;
    setBusy(true);
    try {
      const results = await runExecutorPass({ hh: session.hh, unyt: session.unyt, service: session.service, log: note }, { resolutions });
      results.forEach(r => note(`${r.booking.slice(0, 12)}… ${r.outcome ?? r.error}`));
      if (!results.length) note('nothing to do');
      const got = await collectPayouts(session.unyt);
      if (got.length) note(`collected ${got.length} fee payout(s)`);
      await refresh();
    } catch (e) {
      note(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed bottom-4 left-4 z-[60] max-w-md text-xs" data-testid="dev-escrow-panel">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="inline-flex items-center gap-1.5 rounded-full border border-[#B86B21]/40 bg-[#FFF8EF] px-3 py-1.5 font-semibold text-[#B86B21] shadow cursor-pointer"
      >
        <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
        DEV · {dn.info.network.name} · {dn.name}
      </button>
      {open && (
        <div className="mt-2 max-h-[70vh] overflow-auto rounded-2xl border border-[#E8E2D9] bg-white p-4 shadow-2xl">
          <p className="font-semibold">Development only: local test network</p>
          <p className="mt-1 text-[#6B625C]">
            HHT test credits ({dn.info.network.currencies.map(c => c.symbol).join(', ')}) have no real monetary value. Escrow executor:
            trusted test service <span className="font-mono">{dn.info.network.executor.slice(0, 12)}…</span>
          </p>
          <p className="mt-2 tabular-nums">
            Your balances:{' '}
            {balance ? dn.info.network.currencies.map(c => `${unitAmount(balance, c.index)} ${c.symbol}`).join(' · ') : '…'}
          </p>
          <div className="mt-2 rounded-lg border border-dashed border-[#B86B21]/50 p-2">
            <p className="font-semibold">Price oracle (demo)</p>
            {priceSheet ? (
              <p className="tabular-nums">
                1 HOT = {priceSheet.data.prices.GBP} GBP · {priceSheet.data.prices.USD} USD · {priceSheet.data.prices.EUR} EUR
                <br />
                source {priceSheet.data.source}, updated {new Date(priceSheet.data.sourceUpdatedAt * 1000).toLocaleTimeString()}
              </p>
            ) : (
              <p>No price sheet yet (the oracle publishes on start and every 5 minutes; it needs internet access).</p>
            )}
            <p className="mt-1 text-[10px] font-semibold text-[#B86B21]">
              HOT is a stand-in for HoloFuel. Upgrade to actual HoloFuel pricing before release.
            </p>
          </div>
          <p className="mt-2">
            Switch agent:{' '}
            {Object.keys(dn.info.agents)
              .filter(a => a !== 'unyt-admin')
              .map(a => (
                <a key={a} href={`?devnet=${a}`} className={`mr-2 underline ${a === dn.name ? 'font-semibold' : ''}`}>
                  {a}
                </a>
              ))}
          </p>
          {isExecutor && (
            <div className="mt-3 border-t border-[#E8E2D9] pt-3">
              <p className="font-semibold">Executor (also runs automatically in `npm run devnet`)</p>
              <button
                type="button"
                disabled={busy}
                onClick={() => runPass()}
                className="mt-2 inline-flex items-center gap-1.5 rounded-xl bg-[#231D1A] px-3 py-1.5 font-semibold text-white disabled:opacity-50 cursor-pointer"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                Run executor pass now
              </button>
              <ul className="mt-3 space-y-2">
                {work.map(v => {
                  const ref = b64(v.request_hash);
                  return (
                    <li key={ref} className="rounded-lg border border-[#E8E2D9] p-2">
                      <span className="font-mono">{ref.slice(0, 12)}…</span> · {v.state.booking_status} · {v.state.payment_status}
                      {v.state.payment_status === 'Disputed' && (
                        <div className="mt-1 flex items-center gap-2">
                          <input
                            value={awards[ref] ?? ''}
                            onChange={e => setAwards(a => ({ ...a, [ref]: e.target.value }))}
                            placeholder={`host award, 0–${Number(v.terms.accommodation) + Number(v.terms.deposit)}`}
                            className="w-40 rounded-lg border border-[#E8E2D9] px-2 py-1"
                          />
                          <button
                            type="button"
                            disabled={busy || !/^\d+(\.\d{1,6})?$/.test(awards[ref] ?? '')}
                            onClick={() => runPass(new Map([[ref, awards[ref]]]))}
                            className="rounded-lg border border-[#E8E2D9] px-2 py-1 font-semibold disabled:opacity-50 cursor-pointer"
                          >
                            Resolve dispute
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {log.length > 0 && (
            <pre className="mt-3 max-h-40 overflow-auto whitespace-pre-wrap rounded-lg bg-[#F4EDE4] p-2 text-[10px]">{log.join('\n')}</pre>
          )}
        </div>
      )}
    </div>
  );
}

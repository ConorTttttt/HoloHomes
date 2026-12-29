/**
 * The HoloHomes test executor as its own process, attached to a running devnet as the
 * holohomes-ops agent, plus read-only recovery tooling for any devnet agent. Use it to show
 * executor outages and recovery: stop it, make payments, start it again — its first pass
 * re-derives every outstanding operation from Unyt and HoloHomes and carries on.
 *
 *   npm run devnet -w unyt -- --no-executor      # in one terminal
 *   npm run executor -w unyt                     # in another; Ctrl-C and re-run at will
 *   npm run executor -w unyt -- --once           # one reconciliation pass, print the report, exit
 *   npm run executor -w unyt -- --resolve <booking> <host-amount>   # settle a dispute once
 *   npm run recovery:status -w unyt              # read-only: outstanding work, verified outcomes
 *   npm run recovery:status -w unyt -- --agent guest   # the same, from the guest's side
 *   npm run executor -w unyt -- --devnet <file>         # another connection file (see below)
 *
 * Local test network only: it reads the devnet's test signing keys from .devnet/devnet.json, or
 * from `--devnet <file>` / HOLOHOMES_DEVNET_FILE (a connection file written by
 * `devnet/network-node.ts` or the multi-conductor test topology for one conductor). The pass
 * interval is HOLOHOMES_EXECUTOR_INTERVAL_MS (default 3000).
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { connectAdmin, connectApp } from '../lib/conductor.ts';
import { HoloHomesClient, runExecutorPass, type BookingViewWithLifecycle, type EscrowService, type ExecutorContext } from '../lib/escrow.ts';
import { executorLoop, summarise } from '../lib/executor-loop.ts';
import { UNYT_DIR } from '../lib/library.ts';
import { recoveryReport } from '../lib/recovery.ts';
import { b64, raw, UnytClient } from '../lib/transactor.ts';

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const devnetFile = arg('--devnet') ?? process.env.HOLOHOMES_DEVNET_FILE ?? path.join(process.env.HOLOHOMES_DEVNET_DIR ? path.resolve(process.env.HOLOHOMES_DEVNET_DIR) : path.join(UNYT_DIR, '.devnet'), 'devnet.json');
const devnet = JSON.parse(readFileSync(devnetFile, 'utf8'));
const agent = arg('--agent') ?? 'holohomes-ops';
const log = (m: string) => console.log(`[${agent === 'holohomes-ops' ? 'executor' : agent}] ${m}`);

async function connect(): Promise<ExecutorContext> {
  const admin = await connectAdmin(devnet.adminPort);
  const hh = new HoloHomesClient(await connectApp(admin, devnet.appPort, `holohomes-${agent}`));
  const unyt = new UnytClient(await connectApp(admin, devnet.appPort, `unyt-${agent}`));
  const services = await hh.getEscrowServices();
  const view = services.find(s => s.service.code_template === devnet.network.codeTemplate && b64(s.executor) === devnet.network.executor);
  if (!view) throw new Error('the devnet EscrowService is not visible yet; is the devnet running?');
  const service: EscrowService = view.service;
  return { hh, unyt, service, log };
}

const ctx = await connect();

/** A participant's escrow bookings: their trips as a guest, and the requests on their listings as a host. */
async function participantViews() {
  const trips = (await ctx.hh.call<BookingViewWithLifecycle[]>('get_my_bookings')) ?? [];
  const listings = (await ctx.hh.call<{ listing_hash: Uint8Array }[]>('get_my_listings')) ?? [];
  const hosted: BookingViewWithLifecycle[] = [];
  for (const l of listings) {
    hosted.push(...((await ctx.hh.call<BookingViewWithLifecycle[]>('get_booking_requests_for_listing', l.listing_hash)) ?? []));
  }
  return [...trips, ...hosted].filter(b => b.payment).map(b => ({ view: b.payment!, lifecycle: b.lifecycle }));
}

if (process.argv.includes('--status')) {
  // Read-only. The executor sees the bookings that name it; a participant sees their own trips.
  const isExecutor = agent === 'holohomes-ops';
  const views = isExecutor
    ? (await ctx.hh.getEscrowWork()).map(view => ({ view, lifecycle: null }))
    : await participantViews();
  const report = await recoveryReport(ctx, views, isExecutor ? 'executor' : agent === 'host' ? 'host' : 'guest');
  for (const r of report) {
    const a = r.assessment;
    console.log(
      [
        `${r.booking.slice(0, 16)}…  ${r.booking_status}/${r.payment_status}  recovery=${a.status}`,
        `  outstanding: ${a.outstanding ?? 'none'}   verified outcome on Unyt: ${a.verified_outcome ?? 'none'} (${a.financial_outcome_verified ? 'verified' : 'unverified'})`,
        a.unrecorded.length ? `  Unyt executions not yet on HoloHomes: ${a.unrecorded.map(u => u.outcome).join(', ')}` : null,
        a.accounting
          ? `  accounting (${a.accounting.currency}): in ${a.accounting.paid_in} = host ${a.accounting.to_host} + guest ${a.accounting.to_guest} + fee ${a.accounting.to_fee} + locked ${a.accounting.still_locked}  ${a.accounting.balanced ? 'balanced' : `UNBALANCED by ${a.accounting.unaccounted}`}`
          : null,
        a.problems.length ? `  PROBLEMS: ${a.problems.join('; ')}` : null,
        `  recovery method: ${a.profile.method}; participant recovery: ${a.profile.participant_recovery ? 'yes' : 'not supported by the Unyt runtime'}`,
      ]
        .filter(Boolean)
        .join('\n'),
    );
  }
  if (!report.length) console.log('no escrow bookings visible to this agent');
  process.exit(0);
}

if (agent !== 'holohomes-ops') throw new Error('Only holohomes-ops runs the executor; use --status for a read-only view as another agent');

const resolve = process.argv.indexOf('--resolve');
if (resolve > 0) {
  const [booking, amount] = process.argv.slice(resolve + 1, resolve + 3);
  if (!booking || !amount) throw new Error('usage: --resolve <booking request hash> <host amount in HHT>');
  raw(booking); // validates the hash
  const results = await runExecutorPass(ctx, { resolutions: new Map([[booking, amount]]) });
  console.log(results);
  process.exit(0);
}

if (process.argv.includes('--once')) {
  const report = summarise(await runExecutorPass(ctx), true);
  console.log(JSON.stringify({ counts: report.counts, attention: report.attention, results: report.results }, null, 2));
  process.exit(0);
}

log(`running as ${devnet.network.executor} (trusted test executor). Ctrl-C to stop.`);
const abort = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    abort.abort();
    process.exit(0);
  });
}
await executorLoop(ctx, {
  signal: abort.signal,
  reconnect: connect,
  intervalMs: Number(process.env.HOLOHOMES_EXECUTOR_INTERVAL_MS ?? 3000),
});

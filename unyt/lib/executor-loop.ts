/**
 * The HoloHomes test executor's run loop. It holds no state that matters: the first pass after a
 * start or restart re-derives all outstanding work from Unyt and HoloHomes (see `runExecutorPass`),
 * and the only thing kept between passes is a retry schedule.
 *
 * - Per booking: bounded retries with exponential backoff and jitter (`RetryTracker`).
 * - Whole pass: if the conductor connection fails, back off and, if given, reconnect.
 * - Every pass reports what it did; the first pass's report is the startup recovery summary.
 */
import { collectPayouts, runExecutorPass, type ExecutorContext, type ExecutorResult } from './escrow.ts';
import { backoffDelay, classifyError, DEFAULT_BACKOFF, RetryTracker, type BackoffPolicy } from './retry.ts';

export interface LoopOptions {
  intervalMs?: number;
  signal?: AbortSignal;
  /** Dispute awards to apply, by booking (base64 request hash) → host amount. */
  resolutions?: Map<string, string>;
  backoff?: BackoffPolicy;
  /** Called after each pass with what it did (and once with `startup: true`). */
  onPass?: (report: PassReport) => void;
  /** Re-creates the conductor connections after a transport failure. */
  reconnect?: () => Promise<ExecutorContext>;
}

export interface PassReport {
  startup: boolean;
  at: number;
  results: ExecutorResult[];
  collected: number;
  counts: Record<string, number>;
  /** Bookings whose retries are used up, or whose records failed verification. */
  attention: ExecutorResult[];
}

export function summarise(results: ExecutorResult[], startup = false, collected = 0): PassReport {
  const counts: Record<string, number> = {};
  for (const r of results) counts[r.action] = (counts[r.action] ?? 0) + 1;
  return {
    startup,
    at: Date.now(),
    results,
    collected,
    counts,
    attention: results.filter(r => r.exhausted || r.action === 'verification_failed' || r.error_class === 'terminal'),
  };
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>(resolve => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });

export async function executorLoop(initial: ExecutorContext, opts: LoopOptions = {}) {
  let ctx = initial;
  const log = ctx.log ?? console.log;
  const interval = opts.intervalMs ?? 3000;
  const retries = new RetryTracker(opts.backoff ?? DEFAULT_BACKOFF);
  let failures = 0;
  let startup = true;
  while (!opts.signal?.aborted) {
    try {
      const results = await runExecutorPass(ctx, { resolutions: opts.resolutions, retries });
      for (const r of results) {
        if (r.action === 'executed') log(`executor: ${r.booking} agreement executed (${r.rave})`);
        if (r.action === 'recorded') log(`executor: ${r.booking} → ${r.outcome} recorded (${r.rave})`);
        if (r.action === 'discovered_orphan_payment') log(`executor: ${r.booking} has a payment parked with no authorisation event; handling it`);
      }
      const collected = (await collectPayouts(ctx.unyt)).length;
      if (collected) log(`executor: collected ${collected} fee payout(s)`);
      const report = summarise(results, startup, collected);
      if (startup) {
        log(`executor: startup recovery pass: ${JSON.stringify(report.counts)}${report.attention.length ? `; ${report.attention.length} need attention` : ''}`);
      }
      for (const a of report.attention) log(`executor: ATTENTION ${a.booking}: ${a.action} ${a.error ?? ''}`);
      opts.onPass?.(report);
      startup = false;
      failures = 0;
      await sleep(interval, opts.signal);
    } catch (e) {
      failures += 1;
      const delay = backoffDelay(failures, opts.backoff ?? DEFAULT_BACKOFF);
      log(`executor: pass failed (${classifyError(e)}, attempt ${failures}), retrying in ${Math.round(delay / 1000)} s: ${String((e as Error)?.message ?? e)}`);
      await sleep(delay, opts.signal);
      if (opts.reconnect && classifyError(e) === 'retryable') {
        try {
          ctx = await opts.reconnect();
          log('executor: reconnected to the conductor');
        } catch (re) {
          log(`executor: reconnect failed: ${String((re as Error)?.message ?? re)}`);
        }
      }
    }
  }
}

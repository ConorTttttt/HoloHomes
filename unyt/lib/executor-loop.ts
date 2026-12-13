/**
 * The HoloHomes test executor's run loop: on every tick, one executor pass over the bookings that
 * name this agent, then collect its own fee payouts. It holds no state of its own: after a crash
 * or restart it picks up from what Unyt and HoloHomes record (see `reconcile`).
 */
import { collectPayouts, runExecutorPass, type ExecutorContext } from './escrow.ts';

export interface LoopOptions {
  intervalMs?: number;
  signal?: AbortSignal;
  /** Dispute awards to apply, by booking (base64 request hash) → host amount. */
  resolutions?: Map<string, string>;
}

export async function executorLoop(ctx: ExecutorContext, opts: LoopOptions = {}) {
  const log = ctx.log ?? console.log;
  const interval = opts.intervalMs ?? 3000;
  while (!opts.signal?.aborted) {
    try {
      for (const r of await runExecutorPass(ctx, { resolutions: opts.resolutions })) {
        if (r.outcome) log(`executor: ${r.booking} → ${r.outcome}`);
      }
      const collected = await collectPayouts(ctx.unyt);
      if (collected.length) log(`executor: collected ${collected.length} fee payout(s)`);
    } catch (e) {
      log(`executor: pass failed, will retry: ${String((e as Error)?.message ?? e)}`);
    }
    await new Promise(r => setTimeout(r, interval));
  }
}

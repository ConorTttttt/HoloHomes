/**
 * Retry policy for escrow operations: which failures are worth retrying, and when. Dependency-free
 * so the executor, the recovery module and the UI can share it.
 *
 * A retry schedule is not state: losing it on a restart loses nothing, because the executor
 * re-derives its work from Unyt and HoloHomes on every pass.
 */

export type ErrorClass =
  /** The script found nothing due: not an error. */
  | 'idle'
  /** Worth retrying: transport, timeouts, DHT propagation, chain-head races. */
  | 'retryable'
  /** The escrow script refused, for a reason about this booking (e.g. under-payment). */
  | 'script_refusal'
  /** The records do not match the terms, or the runtime refused on authority grounds. Needs a person. */
  | 'terminal';

const IDLE = /nothing to execute|no payment has been parked|escrow is closed/i;
const RETRYABLE =
  /timed? ?out|timeout|websocket|socket|ECONNREFUSED|ECONNRESET|EPIPE|closed|not connected|network|source chain head has moved|head moved|could not be found|not found|No Global Definition|unavailable|deferred|retry|cell is disabled|CellDisabled|not (?:yet )?(?:visible|held)|NotHeld|Failed to fetch|kept failing|Unable to get/i;
const TERMINAL = /does not match|mismatched agreement|not an authorized executor|does not match authorized executor|another executor|names another|Refusing to pay/i;

/** Sorts an error into what the caller should do about it. Order matters: idle and terminal first. */
export function classifyError(e: unknown): ErrorClass {
  const text = String((e as { message?: string })?.message ?? e);
  if (IDLE.test(text)) return 'idle';
  if (TERMINAL.test(text)) return 'terminal';
  if (/escrow: /.test(text)) return 'script_refusal';
  if (RETRYABLE.test(text)) return 'retryable';
  // Unknown failures are retried (bounded), not treated as facts about the booking.
  return 'retryable';
}

export interface BackoffPolicy {
  baseMs: number;
  maxMs: number;
  /** Attempts before an operation is reported as needing a person. */
  maxAttempts: number;
  /** 0..1: the share of each delay that is randomised ("full jitter" on that share). */
  jitter: number;
}

export const DEFAULT_BACKOFF: BackoffPolicy = { baseMs: 2_000, maxMs: 5 * 60_000, maxAttempts: 8, jitter: 0.5 };

/** Delay before retry number `attempt` (1-based): exponential, capped, with jitter. */
export function backoffDelay(attempt: number, policy: BackoffPolicy = DEFAULT_BACKOFF, random: () => number = Math.random): number {
  const exp = Math.min(policy.maxMs, policy.baseMs * 2 ** Math.max(0, attempt - 1));
  const fixed = exp * (1 - policy.jitter);
  return Math.round(fixed + exp * policy.jitter * random());
}

/**
 * Per-operation retry bookkeeping for one executor process. It is only a schedule: losing it on a
 * restart loses nothing, because every pass re-derives the work from Unyt and HoloHomes.
 */
export class RetryTracker {
  private entries = new Map<string, { attempts: number; nextAt: number; lastError: string; class: ErrorClass }>();
  private policy: BackoffPolicy;
  private now: () => number;
  private random: () => number;
  constructor(policy: BackoffPolicy = DEFAULT_BACKOFF, now: () => number = Date.now, random: () => number = Math.random) {
    this.policy = policy;
    this.now = now;
    this.random = random;
  }
  /** Whether `key` may be attempted now. */
  due(key: string): boolean {
    const e = this.entries.get(key);
    return !e || this.now() >= e.nextAt;
  }
  failed(key: string, error: unknown): { attempts: number; nextAt: number; exhausted: boolean; class: ErrorClass } {
    const prev = this.entries.get(key);
    const attempts = (prev?.attempts ?? 0) + 1;
    const cls = classifyError(error);
    const nextAt = this.now() + backoffDelay(attempts, this.policy, this.random);
    this.entries.set(key, { attempts, nextAt, lastError: String((error as Error)?.message ?? error), class: cls });
    return { attempts, nextAt, exhausted: attempts >= this.policy.maxAttempts, class: cls };
  }
  succeeded(key: string) {
    this.entries.delete(key);
  }
  get(key: string) {
    return this.entries.get(key) ?? null;
  }
  snapshot() {
    return [...this.entries.entries()].map(([key, v]) => ({ key, ...v }));
  }
}


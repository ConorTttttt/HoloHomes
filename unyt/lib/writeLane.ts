/**
 * One write lane per cell: the writes one client makes to one source chain, one at a time, with
 * person-initiated writes ahead of background work (docs/FINANCIAL_RECONCILIATION.md, "Concurrency").
 *
 * Why: two concurrent writes to one chain race for its head; the loser is refused with "source
 * chain head has moved" (nothing committed) and must be retried. Since private messaging, the UI
 * writes in the background (conversation sync writes delivery receipts; escrow panels write Unyt
 * receipts) while the person acts (accepts, pays, checks out). Serialising this client's own writes
 * removes those races instead of retrying through them.
 *
 * What it does not do: writes that do not come from this client (the conductor's scheduled arrival
 * deliveries, a remote call handled by this agent's conductor, another tab or device on the same
 * agent) still race. So callers keep the retry for refused commits; the lane makes it rare.
 *
 * Guarantees:
 * - at most one write per lane in flight;
 * - a person's write waits at most for the one write already running, never for queued
 *   background work (background work cannot delay a person's action beyond one call);
 * - queued background writes with the same `coalesce` key run once (a sync asked for twice while
 *   one is queued is one sync);
 * - reads never go through a lane.
 *
 * Browser- and Node-safe; no dependencies.
 */
export type WritePriority = 'user' | 'background';

interface Task {
  priority: WritePriority;
  coalesce?: string;
  run: () => Promise<unknown>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  queuedAt: number;
}

export interface WriteLaneStats {
  completed: number;
  coalesced: number;
  /** Longest a person's write waited for the lane, in ms. */
  maxUserWaitMs: number;
  /** Longest a background write waited, in ms. */
  maxBackgroundWaitMs: number;
}

export class WriteLane {
  private running = false;
  private readonly user: Task[] = [];
  private readonly background: Task[] = [];
  readonly stats: WriteLaneStats = { completed: 0, coalesced: 0, maxUserWaitMs: 0, maxBackgroundWaitMs: 0 };

  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** Runs `fn` when the lane is free; resolves or rejects with its outcome. */
  run<T>(priority: WritePriority, fn: () => Promise<T>, opts: { coalesce?: string } = {}): Promise<T> {
    if (priority === 'background' && opts.coalesce) {
      const queued = this.background.find(t => t.coalesce === opts.coalesce);
      if (queued) {
        this.stats.coalesced++;
        return new Promise<T>((resolve, reject) => {
          const prev = { resolve: queued.resolve, reject: queued.reject };
          queued.resolve = v => {
            prev.resolve(v);
            resolve(v as T);
          };
          queued.reject = e => {
            prev.reject(e);
            reject(e);
          };
        });
      }
    }
    return new Promise<T>((resolve, reject) => {
      const task: Task = { priority, coalesce: opts.coalesce, run: fn, resolve: resolve as (v: unknown) => void, reject, queuedAt: this.now() };
      (priority === 'user' ? this.user : this.background).push(task);
      this.pump();
    });
  }

  /** Writes waiting (not counting the one running). */
  get queued(): number {
    return this.user.length + this.background.length;
  }

  get busy(): boolean {
    return this.running;
  }

  private pump() {
    if (this.running) return;
    const task = this.user.shift() ?? this.background.shift();
    if (!task) return;
    this.running = true;
    const waited = this.now() - task.queuedAt;
    if (task.priority === 'user') this.stats.maxUserWaitMs = Math.max(this.stats.maxUserWaitMs, waited);
    else this.stats.maxBackgroundWaitMs = Math.max(this.stats.maxBackgroundWaitMs, waited);
    let p: Promise<unknown>;
    try {
      p = task.run();
    } catch (e) {
      p = Promise.reject(e);
    }
    p.then(task.resolve, task.reject).finally(() => {
      this.running = false;
      this.stats.completed++;
      this.pump();
    });
  }
}

/**
 * Lanes keyed by cell (or any string naming one source chain). One instance per process should
 * own a chain's lane: the UI shares `sharedWriteLanes` between every client of the same cell.
 */
export class WriteLanes {
  private readonly lanes = new Map<string, WriteLane>();
  lane(cell: string): WriteLane {
    let l = this.lanes.get(cell);
    if (!l) this.lanes.set(cell, (l = new WriteLane()));
    return l;
  }
}

/**
 * HoloHomes `rentals` externs that write to the caller's chain (checked against the coordinator:
 * every extern whose body, directly or through helpers, creates, updates or deletes an entry or
 * link). Everything else is a read and never waits for a lane.
 */
export const HOLOHOMES_WRITES: ReadonlySet<string> = new Set([
  'accept_booking_with_escrow',
  'acknowledge_arrival_info',
  'add_listing_photo',
  'block_dates',
  'cancel_booking',
  'create_listing',
  'create_review',
  'deliver_arrival_info',
  'deliver_due_arrival_info',
  'enable_arrival_scheduler',
  'mark_conversation_read',
  'publish_escrow_service',
  'record_booking_event',
  'record_escrow_cancellation',
  'request_booking',
  'respond_to_booking',
  'send_private_message',
  'set_access_details',
  'set_payment_terms',
  'set_private_property_details',
  'sync_private_messages',
  'unblock_dates',
  'update_listing',
  'withdraw_booking_request',
]);

/** HoloHomes writes the UI makes on its own (polling, syncing), not because the person acted. */
export const HOLOHOMES_BACKGROUND_WRITES: ReadonlySet<string> = new Set(['sync_private_messages', 'deliver_due_arrival_info', 'mark_conversation_read']);

/** Unyt transactor externs that write to the caller's chain, as HoloHomes uses them. */
export const UNYT_WRITES: ReadonlySet<string> = new Set([
  'init',
  'create_receipt_from_rave',
  'create_parked_spend',
  'create_smart_agreement',
  'create_parked_link',
  'create_commitment',
  'create_accept',
  'create_code_template',
  'execute_rave',
  'initiate_credit_check',
]);

/** Unyt writes the UI makes on its own: collecting payouts as they arrive. */
export const UNYT_BACKGROUND_WRITES: ReadonlySet<string> = new Set(['create_receipt_from_rave']);

/**
 * Wraps a zome call in the lane of the chain it writes to: reads run at once; writes wait their
 * turn, background ones behind the person's. `cell` names the chain (role and agent).
 */
export function laneCall<T>(
  lanes: WriteLanes | null | undefined,
  cell: string,
  fn: string,
  kinds: { writes: ReadonlySet<string>; background: ReadonlySet<string> },
  call: () => Promise<T>,
  coalesce?: string,
): Promise<T> {
  if (!lanes || !kinds.writes.has(fn)) return call();
  const priority: WritePriority = kinds.background.has(fn) ? 'background' : 'user';
  return lanes.lane(cell).run(priority, call, { coalesce: priority === 'background' ? coalesce ?? fn : undefined });
}

/** The UI's lanes: every HoloHomes and Unyt client in this page shares them. */
export const sharedWriteLanes = new WriteLanes();

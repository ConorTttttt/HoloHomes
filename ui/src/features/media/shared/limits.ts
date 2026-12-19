/** Configurable limits for shared media. Defaults are measured in docs/MEDIA_BENCHMARKS.md. */
export type SharedMediaLimits = {
  /** Cap on third-party photographs a browsing participant keeps cached. */
  maxCacheBytes: number;
  /** Simultaneous chunk transfers; kept low so media never starves bookings or escrow calls. */
  maxConcurrentTransfers: number;
  /** Photographs per listing (same as the existing UI limit). */
  maxPhotosPerListing: number;
};
export const DEFAULT_SHARED_MEDIA_LIMITS: SharedMediaLimits = {
  maxCacheBytes: 64 * 1024 * 1024,
  maxConcurrentTransfers: 2,
  maxPhotosPerListing: 10,
};

/** Runs async jobs with a concurrency cap; `background` jobs yield to `interactive` ones. */
export class TransferScheduler {
  private active = 0;
  private readonly queues: { interactive: Array<() => void>; background: Array<() => void> } = {
    interactive: [],
    background: [],
  };
  constructor(private readonly max: number) {}

  run<T>(job: () => Promise<T>, priority: 'interactive' | 'background' = 'interactive'): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const start = () => {
        this.active++;
        job().then(resolve, reject).finally(() => {
          this.active--;
          this.next();
        });
      };
      if (this.active < this.max) start();
      else this.queues[priority].push(start);
    });
  }

  private next() {
    const job = this.queues.interactive.shift() ?? this.queues.background.shift();
    if (job && this.active < this.max) job();
  }
  get inFlight() {
    return this.active;
  }
}

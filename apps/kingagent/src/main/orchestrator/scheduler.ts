/**
 * RequestScheduler: the global concurrency limiter for model requests.
 *
 * 13 agents must not mean 13 simultaneous requests. `run()` queues the work and starts it
 * when a slot is free under (a) the global cap and (b) the per-provider cap. Requests of
 * one agent can be cancelled (queued ones are dropped, running ones are aborted through
 * their AbortSignal). Failures that look like rate limits or outages are retried with
 * exponential backoff; everything else is thrown at once.
 */

export class RequestCancelled extends Error {
  constructor() {
    super("Request cancelled.");
    this.name = "RequestCancelled";
  }
}

export interface RunOptions {
  agentId: string;
  providerId: string;
  /** Higher runs first among queued requests. */
  priority?: number;
  /** Extra attempts after the first, for retryable errors. */
  retries?: number;
}

export interface SchedulerLimits {
  maxConcurrent: number;
  perProvider: Record<string, number>;
}

interface Job {
  opts: RunOptions;
  work: (signal: AbortSignal) => Promise<unknown>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  seq: number;
  controller: AbortController;
  started: boolean;
}

export interface SchedulerStats {
  running: number;
  queued: number;
  perProvider: Record<string, number>;
}

/** Errors worth retrying: HTTP 429/5xx, timeouts and network failures. */
export function isRetryable(err: unknown): boolean {
  const e = err as { status?: unknown; code?: unknown; timeout?: unknown; network?: unknown } | null;
  if (!e || typeof e !== "object") return false;
  if (typeof e.status === "number") return e.status === 408 || e.status === 429 || e.status >= 500;
  return e.timeout === true || e.network === true || e.code === "ECONNRESET" || e.code === "ETIMEDOUT";
}

export class RequestScheduler {
  private readonly queue: Job[] = [];
  private readonly active = new Set<Job>();
  private seq = 0;

  constructor(
    private limits: SchedulerLimits,
    private readonly sleep: (ms: number, signal: AbortSignal) => Promise<void> = defaultSleep,
    private readonly baseBackoffMs = 500,
  ) {}

  /** New limits apply to requests started later; running ones are never interrupted. */
  setLimits(limits: SchedulerLimits): void {
    this.limits = limits;
    this.pump();
  }

  run<T>(opts: RunOptions, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push({ opts, work: work as Job["work"], resolve: resolve as Job["resolve"], reject, seq: this.seq++, controller: new AbortController(), started: false });
      this.pump();
    });
  }

  private runningFor(providerId: string): number {
    let n = 0;
    for (const j of this.active) if (j.opts.providerId === providerId) n += 1;
    return n;
  }

  private canStart(j: Job): boolean {
    if (this.active.size >= this.limits.maxConcurrent) return false;
    const cap = this.limits.perProvider[j.opts.providerId];
    return cap === undefined || this.runningFor(j.opts.providerId) < cap;
  }

  private pump(): void {
    if (this.active.size >= this.limits.maxConcurrent) return;
    // Highest priority first, then arrival order. A blocked job (provider full) does not block others.
    const order = [...this.queue].sort((a, b) => (b.opts.priority ?? 0) - (a.opts.priority ?? 0) || a.seq - b.seq);
    for (const j of order) {
      if (!this.canStart(j)) continue;
      this.queue.splice(this.queue.indexOf(j), 1);
      this.start(j);
      if (this.active.size >= this.limits.maxConcurrent) return;
    }
  }

  private start(j: Job): void {
    j.started = true;
    this.active.add(j);
    void this.execute(j).then(
      (v) => this.finish(j, () => j.resolve(v)),
      (e) => this.finish(j, () => j.reject(e)),
    );
  }

  private finish(j: Job, settle: () => void): void {
    this.active.delete(j);
    settle();
    this.pump();
  }

  private async execute(j: Job): Promise<unknown> {
    const retries = j.opts.retries ?? 0;
    for (let attempt = 0; ; attempt++) {
      if (j.controller.signal.aborted) throw new RequestCancelled();
      try {
        return await j.work(j.controller.signal);
      } catch (e) {
        if (j.controller.signal.aborted) throw new RequestCancelled();
        if (attempt >= retries || !isRetryable(e)) throw e;
        await this.sleep(this.baseBackoffMs * 2 ** attempt, j.controller.signal).catch(() => undefined);
      }
    }
  }

  /** Cancel an agent's queued and running requests. Returns how many were affected. */
  cancelAgent(agentId: string): number {
    let n = 0;
    for (const j of [...this.queue]) {
      if (j.opts.agentId === agentId) {
        this.queue.splice(this.queue.indexOf(j), 1);
        j.reject(new RequestCancelled());
        n += 1;
      }
    }
    for (const j of this.active) {
      if (j.opts.agentId === agentId) {
        j.controller.abort();
        n += 1;
      }
    }
    return n;
  }

  stats(): SchedulerStats {
    const per: Record<string, number> = {};
    for (const j of this.active) per[j.opts.providerId] = (per[j.opts.providerId] ?? 0) + 1;
    return { running: this.active.size, queued: this.queue.length, perProvider: per };
  }
}

function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new RequestCancelled());
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new RequestCancelled());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

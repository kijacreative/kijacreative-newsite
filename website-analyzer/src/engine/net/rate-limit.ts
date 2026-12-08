/**
 * Politeness controls: a per-host minimum delay between requests and a small
 * concurrency limiter. Clock and sleep are injectable so tests never wait.
 * State lives inside each limiter instance, never at module level.
 */

export type Clock = () => number;
export type Sleep = (ms: number) => Promise<void>;

const MAX_DELAY_MS = 60_000;

const realSleep: Sleep = (ms) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const monotonicNow: Clock = () => performance.now();

function sanitizeDelay(ms: number): number {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return 0;
  return Math.min(ms, MAX_DELAY_MS);
}

export interface HostRateLimiter {
  /**
   * Reserve the next request slot for `host` and wait until it is due. Slots
   * are reserved synchronously, so concurrent callers are spaced correctly.
   */
  acquire(host: string, minDelayMs: number): Promise<void>;
  /** Raise (never lower) the delay floor for a host, for example from a robots Crawl-delay. */
  raiseDelay(host: string, delayMs: number): void;
  /** The delay that would apply to the next request for the host. */
  delayFor(host: string, minDelayMs: number): number;
}

export function createHostRateLimiter(options: { now?: Clock; sleep?: Sleep } = {}): HostRateLimiter {
  const now = options.now ?? monotonicNow;
  const sleep = options.sleep ?? realSleep;
  const lastStart = new Map<string, number>();
  const floors = new Map<string, number>();

  const delayFor = (host: string, minDelayMs: number): number => Math.max(sanitizeDelay(minDelayMs), floors.get(host.toLowerCase()) ?? 0);

  return {
    delayFor,
    raiseDelay(host, delayMs) {
      const key = host.toLowerCase();
      const next = sanitizeDelay(delayMs);
      if (next > (floors.get(key) ?? 0)) floors.set(key, next);
    },
    async acquire(host, minDelayMs) {
      const key = host.toLowerCase();
      const delay = delayFor(key, minDelayMs);
      const current = now();
      const last = lastStart.get(key);
      const start = last === undefined ? current : Math.max(current, last + delay);
      lastStart.set(key, start);
      const wait = start - current;
      if (wait > 0) await sleep(wait);
    },
  };
}

export interface ConcurrencyLimiter {
  run<T>(task: () => Promise<T>): Promise<T>;
  readonly active: number;
  readonly pending: number;
}

export function createConcurrencyLimiter(max: number): ConcurrencyLimiter {
  const limit = typeof max === "number" && max >= 1 ? (Number.isFinite(max) ? Math.floor(max) : Number.POSITIVE_INFINITY) : 1;
  let active = 0;
  const waiting: Array<() => void> = [];

  const release = (): void => {
    const next = waiting.shift();
    if (next) {
      next(); // hand the slot straight to the next waiter, `active` stays the same
    } else {
      active -= 1;
    }
  };

  return {
    get active() {
      return active;
    },
    get pending() {
      return waiting.length;
    },
    async run<T>(task: () => Promise<T>): Promise<T> {
      if (active < limit) {
        active += 1;
      } else {
        await new Promise<void>((resolve) => {
          waiting.push(resolve);
        });
      }
      try {
        return await task();
      } finally {
        release();
      }
    },
  };
}

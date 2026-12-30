/** Best-effort in-memory limits for the paid Claude path. Per serverless instance only. */
export class SlidingWindowLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Seconds to wait before `key` may run again; 0 when it may run now. */
  retryAfter(key: string): number {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((h) => t - h < this.windowMs);
    this.hits.set(key, recent);
    if (recent.length < this.limit) return 0;
    return Math.max(1, Math.ceil((recent[0]! + this.windowMs - t) / 1000));
  }

  record(key: string): void {
    this.hits.set(key, [...(this.hits.get(key) ?? []), this.now()]);
  }
}

export const IP_RUNS_PER_HOUR = 5;
export const GLOBAL_RUNS_PER_DAY = 100;

let perIp = new SlidingWindowLimiter(IP_RUNS_PER_HOUR, 3_600_000);
let daily = new SlidingWindowLimiter(GLOBAL_RUNS_PER_DAY, 86_400_000);

/** Returns Retry-After seconds when limited (nothing is recorded), or 0 after recording the run. */
export function takeClaudeRun(ip: string): number {
  const wait = Math.max(perIp.retryAfter(ip), daily.retryAfter('global'));
  if (wait > 0) return wait;
  perIp.record(ip);
  daily.record('global');
  return 0;
}

export function resetLimits(): void {
  perIp = new SlidingWindowLimiter(IP_RUNS_PER_HOUR, 3_600_000);
  daily = new SlidingWindowLimiter(GLOBAL_RUNS_PER_DAY, 86_400_000);
}

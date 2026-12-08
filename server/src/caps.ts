/** Daily and per-IP counters. Pure decisions live here so tests do not need Redis. */

export interface CapConfig {
  installLimit: number;
  globalLimit: number;
  ipLimit: number;
  ipWindowSec: number;
}

export interface RedisClient {
  pipeline(commands: string[][]): Promise<unknown[]>;
}

export type QuotaScope = "ip" | "install" | "global";

export interface QuotaDenial {
  ok: false;
  status: 429;
  scope: QuotaScope;
  error: "ip_rate_limit" | "install_daily_limit" | "global_daily_limit";
  message: string;
  limit: number;
  remaining: number;
  resetAt: string;
}

export interface QuotaAllowance {
  ok: true;
  limit: number;
  remaining: number;
  resetAt: string;
}

export type QuotaDecision = QuotaDenial | QuotaAllowance;

const GEMINI_KEY_URL = "https://aistudio.google.com/apikey";

export function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

export function nextUtcMidnight(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

export function secondsUntil(now: Date, then: Date): number {
  return Math.max(1, Math.ceil((then.getTime() - now.getTime()) / 1000));
}

/** Start of the fixed IP window, in unix seconds. */
export function windowStart(now: Date, windowSec: number): number {
  const sec = Math.floor(now.getTime() / 1000);
  const size = Math.max(1, windowSec);
  return sec - (sec % size);
}

export function decideQuota(input: {
  ipCount: number;
  installCount: number;
  globalCount: number;
  config: CapConfig;
  now: Date;
}): QuotaDecision {
  const resetAt = nextUtcMidnight(input.now).toISOString();
  if (input.ipCount > input.config.ipLimit) {
    const reset = new Date((windowStart(input.now, input.config.ipWindowSec) + input.config.ipWindowSec) * 1000);
    return {
      ok: false,
      status: 429,
      scope: "ip",
      error: "ip_rate_limit",
      message: "Too many free AI requests from this network. Wait a minute and try again, or add your own API key.",
      limit: input.config.ipLimit,
      remaining: 0,
      resetAt: reset.toISOString(),
    };
  }
  if (input.installCount > input.config.installLimit) {
    return {
      ok: false,
      status: 429,
      scope: "install",
      error: "install_daily_limit",
      message: `You've used today's ${input.config.installLimit} free Code Sentinel AI requests. They reset at ${resetAt}. Add your own API key to keep going. A free Gemini key is at ${GEMINI_KEY_URL}.`,
      limit: input.config.installLimit,
      remaining: 0,
      resetAt,
    };
  }
  if (input.globalCount > input.config.globalLimit) {
    return {
      ok: false,
      status: 429,
      scope: "global",
      error: "global_daily_limit",
      message: `The shared free AI limit for today has been reached. It resets at ${resetAt}. Add your own API key to keep going. A free Gemini key is at ${GEMINI_KEY_URL}.`,
      limit: input.config.globalLimit,
      remaining: 0,
      resetAt,
    };
  }
  return {
    ok: true,
    limit: input.config.installLimit,
    remaining: Math.max(0, input.config.installLimit - input.installCount),
    resetAt,
  };
}

/**
 * Counts one request. The IP counter is incremented first and a burst over the
 * IP limit does not consume a daily slot. The global counter is incremented
 * only after the install is still under its own cap, so a capped install cannot
 * burn the shared quota.
 */
export async function consumeQuota(
  redis: RedisClient,
  input: { installId: string; ipHash: string; now: Date; config: CapConfig },
): Promise<QuotaDecision> {
  const day = utcDay(input.now);
  const window = windowStart(input.now, input.config.ipWindowSec);
  const ipKey = `cs:ip:${input.ipHash}:${window}`;
  const installKey = `cs:install:${input.installId}:${day}`;
  const globalKey = `cs:global:${day}`;
  const ipTtl = String(Math.max(1, input.config.ipWindowSec * 2));
  const dayTtl = String(secondsUntil(input.now, nextUtcMidnight(input.now)) + 120);

  const ipResult = await redis.pipeline([
    ["INCR", ipKey],
    ["EXPIRE", ipKey, ipTtl, "NX"],
  ]);
  const ipCount = asCount(ipResult[0]);
  if (ipCount > input.config.ipLimit) {
    return decideQuota({ ipCount, installCount: 0, globalCount: 0, config: input.config, now: input.now });
  }

  const installResult = await redis.pipeline([
    ["INCR", installKey],
    ["EXPIRE", installKey, dayTtl, "NX"],
  ]);
  const installCount = asCount(installResult[0]);
  if (installCount > input.config.installLimit) {
    return decideQuota({ ipCount, installCount, globalCount: 0, config: input.config, now: input.now });
  }

  const globalResult = await redis.pipeline([
    ["INCR", globalKey],
    ["EXPIRE", globalKey, dayTtl, "NX"],
  ]);
  const globalCount = asCount(globalResult[0]);
  return decideQuota({ ipCount, installCount, globalCount, config: input.config, now: input.now });
}

function asCount(value: unknown): number {
  const count = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(count)) throw new Error("Redis counter was not a number.");
  return count;
}

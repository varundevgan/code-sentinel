import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { consumeQuota, decideQuota, nextUtcMidnight, utcDay, windowStart, type CapConfig, type RedisClient } from "../src/caps";

const config: CapConfig = { installLimit: 20, globalLimit: 5, ipLimit: 2, ipWindowSec: 60 };
const now = new Date("2026-12-08T12:00:00.000Z");

describe("cap decisions", () => {
  it("allows a request under every cap and reports remaining for the install", () => {
    const decision = decideQuota({ ipCount: 1, installCount: 4, globalCount: 4, config, now });
    assert.equal(decision.ok, true);
    if (!decision.ok) return;
    assert.equal(decision.remaining, 16);
    assert.equal(decision.limit, 20);
    assert.equal(decision.resetAt, "2026-12-09T00:00:00.000Z");
  });

  it("stops an install on the request after the daily cap", () => {
    const allowed = decideQuota({ ipCount: 1, installCount: 20, globalCount: 1, config, now });
    assert.equal(allowed.ok, true);
    if (allowed.ok) assert.equal(allowed.remaining, 0);
    const denied = decideQuota({ ipCount: 1, installCount: 21, globalCount: 1, config, now });
    assert.equal(denied.ok, false);
    if (denied.ok) return;
    assert.equal(denied.status, 429);
    assert.equal(denied.scope, "install");
    assert.equal(denied.remaining, 0);
    assert.equal(denied.limit, 20);
    assert.equal(denied.resetAt, nextUtcMidnight(now).toISOString());
    assert.match(denied.message, /20 free Code Sentinel AI requests/);
    assert.match(denied.message, /aistudio\.google\.com\/apikey/);
  });

  it("stops everyone when the shared daily cap is reached", () => {
    const denied = decideQuota({ ipCount: 1, installCount: 1, globalCount: 6, config, now });
    assert.equal(denied.ok, false);
    if (denied.ok) return;
    assert.equal(denied.scope, "global");
    assert.equal(denied.limit, 5);
    assert.match(denied.message, /shared free AI limit/);
  });

  it("prefers the IP limit over the daily caps", () => {
    const denied = decideQuota({ ipCount: 3, installCount: 100, globalCount: 100, config, now });
    assert.equal(denied.ok, false);
    if (denied.ok) return;
    assert.equal(denied.scope, "ip");
    assert.equal(denied.limit, 2);
    assert.equal(denied.resetAt, "2026-12-08T12:01:00.000Z");
  });

  it("names the UTC day and the IP window", () => {
    assert.equal(utcDay(now), "2026-12-08");
    assert.equal(windowStart(now, 60), Math.floor(now.getTime() / 1000) - (Math.floor(now.getTime() / 1000) % 60));
    assert.equal(nextUtcMidnight(new Date("2026-12-08T23:59:00.000Z")).toISOString(), "2026-12-09T00:00:00.000Z");
  });
});

describe("consumeQuota", () => {
  it("does not spend a daily slot when the IP window is already full", async () => {
    const redis = memoryRedis();
    const first = await consumeQuota(redis, { installId: "a", ipHash: "ip", now, config });
    const second = await consumeQuota(redis, { installId: "a", ipHash: "ip", now, config });
    const third = await consumeQuota(redis, { installId: "a", ipHash: "ip", now, config });
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(third.ok, false);
    if (third.ok) return;
    assert.equal(third.scope, "ip");
    const installKey = `cs:install:a:${utcDay(now)}`;
    assert.equal(redis.values.get(installKey), 2);
    assert.equal(redis.values.has(`cs:global:${utcDay(now)}`), true);
    assert.equal(redis.values.get(`cs:global:${utcDay(now)}`), 2);
  });

  it("does not increment the global counter after an install is over its cap", async () => {
    const tight: CapConfig = { installLimit: 1, globalLimit: 10, ipLimit: 10, ipWindowSec: 60 };
    const redis = memoryRedis();
    const ok = await consumeQuota(redis, { installId: "a", ipHash: "ip", now, config: tight });
    const over = await consumeQuota(redis, { installId: "a", ipHash: "ip", now, config: tight });
    assert.equal(ok.ok, true);
    assert.equal(over.ok, false);
    if (over.ok) return;
    assert.equal(over.scope, "install");
    assert.equal(redis.values.get(`cs:global:${utcDay(now)}`), 1);
    assert.equal(redis.values.get(`cs:install:a:${utcDay(now)}`), 2);
  });

  it("keeps installs separate and shares the global counter", async () => {
    const redis = memoryRedis();
    await consumeQuota(redis, { installId: "a", ipHash: "one", now, config });
    await consumeQuota(redis, { installId: "b", ipHash: "two", now, config });
    assert.equal(redis.values.get(`cs:install:a:${utcDay(now)}`), 1);
    assert.equal(redis.values.get(`cs:install:b:${utcDay(now)}`), 1);
    assert.equal(redis.values.get(`cs:global:${utcDay(now)}`), 2);
  });

  it("sets an expiry once, with NX, so a later request does not extend the key", async () => {
    const redis = memoryRedis();
    await consumeQuota(redis, { installId: "a", ipHash: "ip", now, config });
    await consumeQuota(redis, { installId: "a", ipHash: "ip", now, config });
    const expires = redis.commands.filter((command) => command[0] === "EXPIRE");
    assert.ok(expires.length >= 2);
    assert.ok(expires.every((command) => command.includes("NX")));
  });
});

function memoryRedis(): RedisClient & { values: Map<string, number>; commands: string[][] } {
  const values = new Map<string, number>();
  const ttl = new Set<string>();
  const commands: string[][] = [];
  return {
    values,
    commands,
    async pipeline(batch) {
      return batch.map((command) => {
        commands.push(command);
        const [op, key, seconds] = command;
        if (op === "INCR") {
          const next = (values.get(key) ?? 0) + 1;
          values.set(key, next);
          return next;
        }
        if (op === "EXPIRE") {
          if (command.includes("NX") && ttl.has(key)) return 0;
          ttl.add(key);
          assert.ok(Number(seconds) > 0);
          return 1;
        }
        throw new Error(op);
      });
    },
  };
}

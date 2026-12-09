import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_GEMINI_MODEL, readEnv } from "../src/env";

const base = {
  GEMINI_API_KEY: "test-key",
};

describe("readEnv redis fallback", () => {
  it("prefers the Upstash names when both pairs are set", () => {
    const env = readEnv({
      ...base,
      UPSTASH_REDIS_REST_URL: " https://upstash.example ",
      UPSTASH_REDIS_REST_TOKEN: " upstash-token ",
      KV_REST_API_URL: "https://kv.example",
      KV_REST_API_TOKEN: "kv-token",
    });
    assert.equal("error" in env, false);
    if ("error" in env) return;
    assert.equal(env.redisUrl, "https://upstash.example");
    assert.equal(env.redisToken, "upstash-token");
  });

  it("uses KV_REST_API_URL and KV_REST_API_TOKEN when the Upstash names are missing", () => {
    const env = readEnv({
      ...base,
      KV_REST_API_URL: "https://kv.example/",
      KV_REST_API_TOKEN: "kv-token",
    });
    assert.equal("error" in env, false);
    if ("error" in env) return;
    assert.equal(env.redisUrl, "https://kv.example");
    assert.equal(env.redisToken, "kv-token");
    assert.equal(env.geminiModel, DEFAULT_GEMINI_MODEL);
    assert.equal(env.geminiModel, "gemini-3.5-flash-lite");
  });

  it("treats a blank Upstash value as unset and falls back to KV", () => {
    const env = readEnv({
      ...base,
      UPSTASH_REDIS_REST_URL: "  ",
      UPSTASH_REDIS_REST_TOKEN: "",
      KV_REST_API_URL: "https://kv.example",
      KV_REST_API_TOKEN: " kv-token ",
    });
    assert.equal("error" in env, false);
    if ("error" in env) return;
    assert.equal(env.redisUrl, "https://kv.example");
    assert.equal(env.redisToken, "kv-token");
  });

  it("reports Redis as missing when neither pair is set", () => {
    const env = readEnv({ ...base, KV_URL: "redis://unused", REDIS_URL: "redis://unused" });
    assert.deepEqual(env, { error: "Upstash Redis is not configured." });
  });

  it("keeps an explicit GEMINI_MODEL", () => {
    const env = readEnv({
      ...base,
      GEMINI_MODEL: " gemini-3.5-flash ",
      KV_REST_API_URL: "https://kv.example",
      KV_REST_API_TOKEN: "kv-token",
    });
    assert.equal("error" in env, false);
    if ("error" in env) return;
    assert.equal(env.geminiModel, "gemini-3.5-flash");
  });
});

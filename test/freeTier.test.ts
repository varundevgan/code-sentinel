import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { isFreeTierError, postFreeTask, resetFreeTierForTests } from "../src/ai/freeClient";
import { freeCompleteUrl } from "../src/ai/freeUrl";
import {
  aiSettingsFromRoute,
  chooseAiRoute,
  ensureInstallId,
  lowRemainingMessage,
  takeLowRemainingNotice,
  INSTALL_ID_KEY,
} from "../src/ai/route";
import { requestAiFix } from "../src/fixes/ai";
import { generateAiCases } from "../src/testgen/ai";
import { buildTestPlan } from "../src/testgen/plan";
import { prepareFile } from "../src/testgen/extract";

const installId = "8b1e2a10-6c3d-4e5f-8a7b-9c0d1e2f3a4b";
const free = { serverUrl: "https://code-sentinel-api.vercel.app", installId };

describe("AI route", () => {
  it("uses a saved key directly and ignores the free server", () => {
    const route = chooseAiRoute({
      apiKey: " sk-user ",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      freeServerUrl: "https://example.test",
      installId,
    });
    assert.deepEqual(route, { mode: "own", apiKey: "sk-user", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" });
    assert.equal(aiSettingsFromRoute(route).free, undefined);
  });

  it("falls back to the free server when the key is missing or blank", () => {
    for (const apiKey of [undefined, "", "   "]) {
      const route = chooseAiRoute({
        apiKey,
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-mini",
        freeServerUrl: " https://code-sentinel-api.vercel.app/ ",
        installId,
      });
      assert.equal(route.mode, "free");
      if (route.mode !== "free") continue;
      assert.equal(route.serverUrl, "https://code-sentinel-api.vercel.app");
      assert.equal(route.installId, installId);
      const settings = aiSettingsFromRoute(route);
      assert.equal(settings.apiKey, "");
      assert.deepEqual(settings.free, free);
    }
    const missing = chooseAiRoute({
      apiKey: undefined,
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      freeServerUrl: "  ",
      installId,
    });
    assert.equal(missing.mode, "free");
    if (missing.mode === "free") assert.equal(missing.serverUrl, "https://code-sentinel-api.vercel.app");
  });

  it("keeps one install id in global state", async () => {
    const stored = new Map<string, string>();
    const store = {
      get: (key: string) => stored.get(key),
      update: async (key: string, value: string) => {
        stored.set(key, value);
      },
    };
    const created = await ensureInstallId(store, () => installId);
    const again = await ensureInstallId(store, () => "ffffffff-ffff-4fff-8fff-ffffffffffff");
    assert.equal(created, installId);
    assert.equal(again, installId);
    assert.equal(stored.get(INSTALL_ID_KEY), installId);
  });

  it("mentions the remaining free requests when they run low, once per band", () => {
    assert.equal(lowRemainingMessage(6, 20), undefined);
    assert.match(lowRemainingMessage(5, 20) ?? "", /5 requests left today/);
    assert.match(lowRemainingMessage(1, 20) ?? "", /1 request left today/);
    assert.match(lowRemainingMessage(0, 20) ?? "", /last free Code Sentinel AI request/);
    assert.match(lowRemainingMessage(0, 20) ?? "", /aistudio\.google\.com\/apikey/);
    const state = { seen: new Set<string>() };
    const first = takeLowRemainingNotice({ remaining: 5, limit: 20, resetAt: "2026-12-09T00:00:00.000Z" }, state);
    const repeat = takeLowRemainingNotice({ remaining: 4, limit: 20, resetAt: "2026-12-09T00:00:00.000Z" }, state);
    const last = takeLowRemainingNotice({ remaining: 0, limit: 20, resetAt: "2026-12-09T00:00:00.000Z" }, state);
    assert.match(first ?? "", /5 requests left/);
    assert.equal(repeat, undefined);
    assert.match(last ?? "", /last free/);
  });
});

describe("free server client", { concurrency: false }, () => {
  beforeEach(() => resetFreeTierForTests());
  it("posts a task, not a chat transcript, and stops after the daily cap", async () => {
    resetFreeTierForTests();
    const seen: unknown[] = [];
    let calls = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      calls += 1;
      seen.push(JSON.parse(String(init?.body)));
      assert.equal(String(input), "https://code-sentinel-api.vercel.app/api/complete");
      assert.equal(new Headers(init?.headers).get("authorization"), null);
      return new Response(JSON.stringify({
        error: "install_daily_limit",
        message: "You've used today's 20 free Code Sentinel AI requests. Add your own API key to keep going.",
        scope: "install",
        limit: 20,
        remaining: 0,
        resetAt: "2026-12-09T00:00:00.000Z",
      }), { status: 429 });
    };
    await assert.rejects(
      () => postFreeTask({ serverUrl: free.serverUrl, installId, task: "ping", payload: {}, fetchImpl, timeoutMs: 1000 }),
      (error: unknown) => {
        assert.equal(isFreeTierError(error), true);
        if (!isFreeTierError(error)) return false;
        assert.equal(error.status, 429);
        assert.equal(error.scope, "install");
        assert.equal(error.quota?.remaining, 0);
        assert.equal(error.quota?.resetAt, "2026-12-09T00:00:00.000Z");
        return true;
      },
    );
    await assert.rejects(() => postFreeTask({
      serverUrl: free.serverUrl,
      installId,
      task: "ping",
      payload: {},
      fetchImpl,
      timeoutMs: 1000,
    }));
    assert.equal(calls, 1);
    assert.deepEqual(seen[0], { installId, task: "ping", input: {} });
    resetFreeTierForTests();
  });

  it("joins the server URL once", () => {
    assert.equal(freeCompleteUrl("https://code-sentinel-api.vercel.app/"), "https://code-sentinel-api.vercel.app/api/complete");
    assert.equal(freeCompleteUrl("https://code-sentinel-api.vercel.app/api/complete"), "https://code-sentinel-api.vercel.app/api/complete");
  });
});

describe("extension fallback", { concurrency: false }, () => {
  beforeEach(() => resetFreeTierForTests());
  it("sends test generation to the free server when no key is saved", async () => {
    resetFreeTierForTests();
    let body = "";
    const fetchImpl: typeof fetch = async (_input, init) => {
      body = String(init?.body);
      return new Response(JSON.stringify({
        content: '{"cases":[{"args":[1,2],"expected":3,"description":"adds"}]}',
        remaining: 19,
        limit: 20,
        resetAt: "2026-12-09T00:00:00.000Z",
      }), { status: 200 });
    };
    const generated = await generateAiCases({
      functionName: "add",
      source: "function add(a, b) { return a + b; }",
      params: [],
      jsdoc: "",
      settings: { apiKey: "", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", free },
      fetchImpl,
    });
    const sent = JSON.parse(body) as { task: string; input: { name: string }; messages?: unknown };
    assert.equal(sent.task, "tests");
    assert.equal(sent.input.name, "add");
    assert.equal(sent.messages, undefined);
    assert.equal(generated.cases[0]?.origin, "ai");
    assert.equal(generated.cases[0]?.description, "adds");
    resetFreeTierForTests();
  });

  it("keeps the user's endpoint when a key is set, even if a free route is also present", async () => {
    let url = "";
    let auth = "";
    const fetchImpl: typeof fetch = async (input, init) => {
      url = String(input);
      auth = new Headers(init?.headers).get("authorization") ?? "";
      const sent = JSON.parse(String(init?.body)) as { messages?: unknown };
      assert.ok(sent.messages);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"cases":[{"args":[1],"expected":1,"description":"one"}]}' } }] }), { status: 200 });
    };
    await generateAiCases({
      functionName: "id",
      source: "function id(value) { return value; }",
      params: [],
      jsdoc: "",
      settings: { apiKey: "user-key", baseUrl: "https://example.test/v1", model: "demo", free },
      fetchImpl,
    });
    assert.equal(url, "https://example.test/v1/chat/completions");
    assert.equal(auth, "Bearer user-key");
  });

  it("plans AI cases from the free tier and falls back when the cap is hit", async () => {
    resetFreeTierForTests();
    const target = prepareFile("function add(a, b) { return a + b; }\n", "add.js").functions[0];
    assert.ok(target);
    const ok = await buildTestPlan({
      target,
      maxCases: 4,
      ai: { apiKey: "", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", free },
      fetchImpl: async () => new Response(JSON.stringify({
        content: '{"cases":[{"args":[2,3],"expected":5,"description":"adds"}]}',
        remaining: 18,
        limit: 20,
        resetAt: "2026-12-09T00:00:00.000Z",
      }), { status: 200 }),
    });
    assert.equal(ok.cases.some((testCase) => testCase.origin === "ai"), true);
    assert.match(ok.notes.join(" "), /free AI tier/);

    const capped = await buildTestPlan({
      target,
      maxCases: 4,
      ai: { apiKey: "", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", free },
      fetchImpl: async () => new Response(JSON.stringify({
        message: "You've used today's 20 free Code Sentinel AI requests.",
        scope: "install",
        limit: 20,
        remaining: 0,
        resetAt: "2026-12-09T00:00:00.000Z",
      }), { status: 429 }),
    });
    assert.ok(capped.cases.every((testCase) => testCase.origin === "heuristic"));
    assert.match(capped.notes.join(" "), /Fell back/);
    assert.match(capped.notes.join(" "), /20 free Code Sentinel AI requests/);
    resetFreeTierForTests();
  });

  it("asks the free server to build a fix instead of sending a chat prompt", async () => {
    resetFreeTierForTests();
    let sent: { task?: string; input?: { code?: string; sliceStart?: number } } = {};
    const edit = await requestAiFix({
      source: "const value = 1 == 2;\n",
      diagnostic: { code: "eqeqeq", message: "Use ===", start: 14, length: 2 },
      settings: { apiKey: "", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini", free },
      fetchImpl: async (_input, init) => {
        sent = JSON.parse(String(init?.body));
        return new Response(JSON.stringify({
          content: '{"start":14,"end":16,"replacement":"==="}',
          remaining: 17,
          limit: 20,
          resetAt: "2026-12-09T00:00:00.000Z",
        }), { status: 200 });
      },
    });
    assert.equal(sent.task, "fix");
    assert.equal(sent.input?.code, "eqeqeq");
    assert.equal(sent.input?.sliceStart, 0);
    assert.deepEqual(edit, { start: 14, end: 16, newText: "===" });
    resetFreeTierForTests();
  });
});

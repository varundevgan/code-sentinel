import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { modelSettingSource, noHeadersMessage } from "../src/ai/chat";
import { testAiConnection } from "../src/ai/connection";
import { chatCompletionsUrl, chatModelName, modelSuggestionText, userMessageForAiFailure } from "../src/ai/endpoint";
import { ExplainCache, explainFunction, findExplainTarget } from "../src/hover/explain";
import { renderAiPanel } from "../src/hover/tabs";

describe("AI endpoint", () => {
  it("joins the Gemini base URL once and does not add /v1 or models/", () => {
    assert.equal(
      chatCompletionsUrl("https://generativelanguage.googleapis.com/v1beta/openai"),
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    );
    assert.equal(
      chatCompletionsUrl("https://generativelanguage.googleapis.com/v1beta/openai/"),
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    );
    assert.equal(chatCompletionsUrl("https://api.openai.com/v1"), "https://api.openai.com/v1/chat/completions");
    assert.equal(
      chatCompletionsUrl("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"),
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    );
    assert.equal(chatModelName("models/gemini-3.5-flash-lite"), "gemini-3.5-flash-lite");
    assert.equal(chatModelName(" gemini-3.5-flash-lite "), "gemini-3.5-flash-lite");
  });

  it("does not send the Gemini body that hangs, and uses a fresh request", async () => {
    const source = "function clamp(value) {\n  return value;\n}\n";
    const target = findExplainTarget(source, "sample.js", source.indexOf("clamp"));
    assert.ok(target);
    const logs: string[] = [];
    let calls = 0;
    const started = Date.now();
    const fetchImpl: typeof fetch = (_input, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      if ("reasoning_effort" in body) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        });
      }
      assert.equal(String(_input), "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
      assert.equal(body.model, "gemini-3.5-flash-lite");
      assert.equal(body.max_tokens, 800);
      assert.equal(body.temperature, 0);
      assert.equal(body.stream, true);
      assert.equal(body.reasoning_effort, undefined);
      return Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"Keeps a number in range."}' } }] }), { status: 200 }));
    };
    const summary = await explainFunction({
      target,
      settings: {
        apiKey: "key",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
        model: "models/gemini-3.5-flash-lite",
      },
      cache: new ExplainCache(),
      fetchImpl,
      timeoutMs: 400,
      log: (line) => logs.push(line),
    });
    assert.equal(summary, "Keeps a number in range.");
    assert.equal(calls, 1);
    assert.ok(Date.now() - started < 400);
    assert.match(logs[0] ?? "", /AI request start https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai\/chat\/completions model gemini-3\.5-flash-lite/);
    assert.match(logs[1] ?? "", /AI request 200 in \d+ms/);
  });

  it("names a 404, a rate limit, and a rejected key", async () => {
    const source = "function clamp(value) {\n  return value;\n}\n";
    const target = findExplainTarget(source, "sample.js", source.indexOf("clamp"));
    assert.ok(target);
    const fetchImpl: typeof fetch = async () => new Response("missing", { status: 404, statusText: "Not Found" });
    await assert.rejects(
      () =>
        explainFunction({
          target,
          settings: { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite" },
          cache: new ExplainCache(),
          fetchImpl,
        }),
      /model or endpoint not found: https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai\/chat\/completions gemini-3\.5-flash-lite/,
    );
    assert.equal(userMessageForAiFailure({ status: 429, gemini: true }), "Gemini quota or rate limit reached");
    assert.match(userMessageForAiFailure({ status: 401 }), /API key was rejected/);
    assert.match(userMessageForAiFailure({ status: 403 }), /API key was rejected/);
    const waiting = renderAiPanel({ name: "clamp", status: "streaming", summary: "", nonce: "n" });
    assert.match(waiting, /class="caret"/);
    assert.equal(/Loading/.test(waiting), false);
    assert.equal(/explanation for[\s\S]*\d+s/.test(waiting), false);
  });

  it("shows Google's 404 model suggestion in the panel", async () => {
    const source = "function clamp(value) {\n  return value;\n}\n";
    const target = findExplainTarget(source, "sample.js", source.indexOf("clamp"));
    assert.ok(target);
    const google = "models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite.";
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ error: { message: google, status: "NOT_FOUND" } }), { status: 404 });
    await assert.rejects(
      () =>
        explainFunction({
          target,
          settings: { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
          cache: new ExplainCache(),
          fetchImpl,
        }),
      /use models\/gemini-3\.5-flash-lite/,
    );
    const shown = modelSuggestionText(JSON.stringify({ error: { message: `${google} ${"x".repeat(400)}` } }));
    assert.ok(shown);
    assert.ok(shown.length <= 240);
    assert.match(shown, /\.\.\.$/);
    assert.match(renderAiPanel({ name: "clamp", status: "error", error: google, nonce: "n" }), /use models\/gemini-3\.5-flash-lite/);
  });

  it("logs a hang that never returns an HTTP status", async () => {
    const source = "function summarize(count) {\n  return count;\n}\n";
    const target = findExplainTarget(source, "sample.js", source.indexOf("summarize"));
    assert.ok(target);
    const logs: string[] = [];
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    const started = Date.now();
    await assert.rejects(
      () =>
        explainFunction({
          target,
          settings: { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.6-flash" },
          cache: new ExplainCache(),
          fetchImpl,
          timeoutMs: 5_000,
          headerTimeoutMs: 40,
          modelScope: "workspace",
          log: (line) => logs.push(line),
        }),
      /No response from generativelanguage\.googleapis\.com for model gemini-3\.6-flash - check codeSentinel\.ai\.model is valid, e\.g\. gemini-3\.5-flash-lite/,
    );
    assert.ok(Date.now() - started >= 20);
    assert.ok(Date.now() - started < 1_000);
    assert.match(logs[0] ?? "", /AI request start .+ model gemini-3\.6-flash/);
    assert.match(logs.join("\n"), /AI request no HTTP status in \d+ms; model gemini-3\.6-flash from workspace settings/);
    assert.equal(logs.some((line) => /AI request \d{3} in/.test(line)), false);
  });

  it("keeps the full timeout for a body that arrives after the headers", async () => {
    const source = "function summarize(count) {\n  return count;\n}\n";
    const target = findExplainTarget(source, "sample.js", source.indexOf("summarize"));
    assert.ok(target);
    const logs: string[] = [];
    const fetchImpl: typeof fetch = async () =>
      ({
        status: 200,
        ok: true,
        text: () => new Promise<string>(() => undefined),
      }) as Response;
    const started = Date.now();
    await assert.rejects(
      () =>
        explainFunction({
          target,
          settings: { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite" },
          cache: new ExplainCache(),
          fetchImpl,
          timeoutMs: 80,
          headerTimeoutMs: 20,
          modelScope: "user",
          log: (line) => logs.push(line),
        }),
      /went over 1 sec/,
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 60);
    assert.ok(elapsed < 500);
    assert.match(logs.join("\n"), /timed out reading the body in \d+ms; model gemini-3\.5-flash-lite from user settings/);
    assert.equal(logs.some((line) => line.includes("no HTTP status")), false);
  });

  it("names the settings scope from inspect()", () => {
    assert.equal(modelSettingSource(undefined), "default");
    assert.equal(modelSettingSource({ globalValue: "gemini-3.6-flash" }), "user");
    assert.equal(modelSettingSource({ globalValue: "gemini-3.5-flash-lite", workspaceValue: "gemini-3.6-flash" }), "workspace");
    assert.equal(modelSettingSource({ workspaceFolderValue: "gemini-3.6-flash", workspaceValue: "gemini-3.5-flash-lite" }), "workspace folder");
    assert.equal(modelSettingSource({ globalLanguageValue: "gemini-3.6-flash", languageId: "typescript" }), "user (typescript)");
    assert.equal(
      noHeadersMessage("https://generativelanguage.googleapis.com/v1beta/openai", "gemini-3.6-flash"),
      "No response from generativelanguage.googleapis.com for model gemini-3.6-flash - check codeSentinel.ai.model is valid, e.g. gemini-3.5-flash-lite",
    );
  });

  it("reports status, model, and latency for a tiny connection check", async () => {
    const logs: string[] = [];
    const report = await testAiConnection({
      settings: { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "models/gemini-3.5-flash-lite" },
      timeoutMs: 1_000,
      modelScope: "user",
      log: (line) => logs.push(line),
      fetchImpl: async (input, init) => {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        assert.equal(String(input), "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
        assert.equal(body.model, "gemini-3.5-flash-lite");
        assert.equal(body.max_tokens, 16);
        assert.equal(body.reasoning_effort, undefined);
        assert.equal(body.stream, undefined);
        return new Response("{}", { status: 200 });
      },
    });
    assert.equal(report.ok, true);
    assert.equal(report.status, 200);
    assert.equal(report.model, "gemini-3.5-flash-lite");
    assert.match(report.message, /HTTP 200 for gemini-3\.5-flash-lite in \d+ms/);

    const hung = await testAiConnection({
      settings: { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.6-flash" },
      timeoutMs: 5_000,
      headerTimeoutMs: 40,
      modelScope: "workspace",
      log: (line) => logs.push(line),
      fetchImpl: (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        }),
    });
    assert.equal(hung.ok, false);
    assert.equal(hung.status, undefined);
    assert.match(hung.message, /No response from generativelanguage\.googleapis\.com for model gemini-3\.6-flash/);
    assert.match(logs.join("\n"), /from workspace settings/);
  });
});

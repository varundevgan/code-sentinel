import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { chatCompletionsUrl, chatModelName, userMessageForAiFailure } from "../src/ai/endpoint";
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
    assert.equal(chatModelName("models/gemini-2.5-flash"), "gemini-2.5-flash");
    assert.equal(chatModelName(" gemini-2.5-flash "), "gemini-2.5-flash");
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
      if ("reasoning_effort" in body || body.stream === true) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        });
      }
      assert.equal(String(_input), "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
      assert.equal(body.model, "gemini-2.5-flash");
      assert.equal(body.max_tokens, 800);
      assert.equal(body.temperature, 0);
      return Promise.resolve(new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"Keeps a number in range."}' } }] }), { status: 200 }));
    };
    const summary = await explainFunction({
      target,
      settings: {
        apiKey: "key",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
        model: "models/gemini-2.5-flash",
      },
      cache: new ExplainCache(),
      fetchImpl,
      timeoutMs: 400,
      log: (line) => logs.push(line),
    });
    assert.equal(summary, "Keeps a number in range.");
    assert.equal(calls, 1);
    assert.ok(Date.now() - started < 400);
    assert.match(logs[0] ?? "", /AI request start https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai\/chat\/completions model gemini-2\.5-flash/);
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
          settings: { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
          cache: new ExplainCache(),
          fetchImpl,
        }),
      /model or endpoint not found: https:\/\/generativelanguage\.googleapis\.com\/v1beta\/openai\/chat\/completions gemini-2\.5-flash/,
    );
    assert.equal(userMessageForAiFailure({ status: 429, gemini: true }), "Gemini quota or rate limit reached");
    assert.match(userMessageForAiFailure({ status: 401 }), /API key was rejected/);
    assert.match(userMessageForAiFailure({ status: 403 }), /API key was rejected/);
    assert.match(renderAiPanel({ name: "clamp", status: "loading", nonce: "n", elapsedSeconds: 4 }), /4s/);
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
          settings: { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
          cache: new ExplainCache(),
          fetchImpl,
          timeoutMs: 40,
          log: (line) => logs.push(line),
        }),
      /went over 1 sec/,
    );
    assert.ok(Date.now() - started >= 20);
    assert.ok(Date.now() - started < 1_000);
    assert.match(logs[0] ?? "", /AI request start .+ model gemini-2\.5-flash/);
    assert.match(logs.join("\n"), /AI request no HTTP status in \d+ms/);
    assert.equal(logs.some((line) => /AI request \d{3} in/.test(line)), false);
  });
});

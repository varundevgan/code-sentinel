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

  it("retries when Gemini returns 404 for reasoning_effort none", async () => {
    const source = "function clamp(value) {\n  return value;\n}\n";
    const target = findExplainTarget(source, "sample.js", source.indexOf("clamp"));
    assert.ok(target);
    const bodies: Array<Record<string, unknown>> = [];
    const urls: string[] = [];
    let calls = 0;
    const fetchImpl: typeof fetch = async (input, init) => {
      calls += 1;
      urls.push(String(input));
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (calls === 1) return new Response('{"error":{"code":404,"message":"NotFound"}}', { status: 404, statusText: "Not Found" });
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"Keeps a number in range."}' } }] }), { status: 200 });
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
    });
    assert.equal(summary, "Keeps a number in range.");
    assert.equal(urls[0], "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
    assert.equal(urls[0]?.includes("/openai/v1/"), false);
    assert.equal(bodies[0]?.model, "gemini-2.5-flash");
    assert.equal(bodies[0]?.reasoning_effort, "none");
    assert.equal(bodies[1]?.reasoning_effort, undefined);
    assert.equal(bodies[1]?.model, "gemini-2.5-flash");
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
});

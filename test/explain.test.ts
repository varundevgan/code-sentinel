import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ExplainCache, composeExplanationHover, explainFunction, findExplainTarget, hashFunctionBody, parseExplanation } from "../src/hover/explain";

const source = `function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
const label = "ok";
function run() { return clamp(1, 0, 2); }
`;

function at(name: string): number {
  return source.indexOf(name);
}

describe("AI explain", () => {
  it("finds a declared function and a call to it, and skips plain values", () => {
    const declared = findExplainTarget(source, "sample.js", at("clamp"));
    const called = findExplainTarget(source, "sample.js", source.indexOf("clamp(1"));
    assert.ok(declared);
    assert.ok(called);
    assert.equal(declared.hasBody, true);
    assert.equal(called.hasBody, true);
    assert.equal(declared.body, called.body);
    assert.match(declared.body, /function clamp/);
    assert.equal(findExplainTarget(source, "sample.js", at("label")), undefined);

    const math = findExplainTarget(source, "sample.js", source.indexOf("Math.max") + "Math.".length);
    assert.ok(math);
    assert.equal(math.hasBody, false);
    assert.equal(math.body, "Math.max");
    assert.equal(hashFunctionBody(math.body), hashFunctionBody("Math.max"));
  });

  it("caches a summary by function body and does not send the key again", async () => {
    const secret = "super-secret-key";
    let calls = 0;
    const fetchImpl: typeof fetch = async (_input, init) => {
      calls += 1;
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      assert.equal(auth, `Bearer ${secret}`);
      assert.equal(JSON.stringify(init?.body).includes(secret), false);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"Keeps a number inside a range."}' } }] }), { status: 200 });
    };
    const target = findExplainTarget(source, "sample.js", at("clamp"));
    assert.ok(target);
    const cache = new ExplainCache();
    const settings = { apiKey: secret, baseUrl: "https://example.test/v1/", model: "demo" };
    const first = await explainFunction({ target, settings, cache, fetchImpl });
    const second = await explainFunction({ target, settings, cache, fetchImpl });
    assert.equal(first, "Keeps a number inside a range.");
    assert.equal(second, first);
    assert.equal(calls, 1);

    const other = findExplainTarget(source, "sample.js", at("run"));
    assert.ok(other);
    await explainFunction({ target: other, settings, cache, fetchImpl });
    assert.equal(calls, 2);
  });

  it("rejects an empty summary and a summary that contains the key", () => {
    assert.equal(parseExplanation('```json\n{"summary":"Adds the numbers."}\n```'), "Adds the numbers.");
    assert.throws(() => parseExplanation('{"summary":"  "}'), /missing a summary/);
    assert.throws(() => parseExplanation('{"summary":"key is super-secret-key"}', "super-secret-key"), /API key/);
  });

  it("asks Gemini to skip thinking and still reads a summary when content is empty", async () => {
    let sent: Record<string, unknown> = {};
    const fetchImpl: typeof fetch = async (_input, init) => {
      sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: null,
                reasoning_content: 'thinking {"summary":"Groups items by a label."}',
              },
            },
          ],
        }),
        { status: 200 },
      );
    };
    const target = findExplainTarget(source, "sample.js", at("clamp"));
    assert.ok(target);
    const summary = await explainFunction({
      target,
      settings: { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite" },
      cache: new ExplainCache(),
      fetchImpl,
    });
    assert.equal(summary, "Groups items by a label.");
    assert.equal(sent.reasoning_effort, undefined);
    assert.equal(sent.max_tokens, 800);

    let openai: Record<string, unknown> = {};
    const openAiFetch: typeof fetch = async (_input, init) => {
      openai = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"Keeps a number inside a range."}' } }] }), { status: 200 });
    };
    await explainFunction({
      target,
      settings: { apiKey: "key", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini" },
      cache: new ExplainCache(),
      fetchImpl: openAiFetch,
    });
    assert.equal(openai.reasoning_effort, undefined);
    assert.equal(openai.max_tokens, 800);
  });

  it("reads a Gemini message split into reasoning and text parts", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: [
                  { type: "reasoning", text: "let me think" },
                  { type: "text", text: '{"summary":"Groups items by a label."}' },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    const target = findExplainTarget(source, "sample.js", at("clamp"));
    assert.ok(target);
    const summary = await explainFunction({
      target,
      settings: { apiKey: "key", baseUrl: "https://example.test/v1", model: "gemini-3.5-flash-lite" },
      cache: new ExplainCache(),
      fetchImpl,
    });
    assert.equal(summary, "Groups items by a label.");
  });

  it("reports a token-limit response and does not cache the failure", async () => {
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(JSON.stringify({ choices: [{ finish_reason: "length", message: { content: "", reasoning_content: "still thinking" } }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"Groups items by a label."}' } }] }), { status: 200 });
    };
    const target = findExplainTarget(source, "sample.js", at("clamp"));
    assert.ok(target);
    const cache = new ExplainCache();
    const settings = { apiKey: "key", baseUrl: "https://example.test/v1", model: "gemini-3.5-flash-lite" };
    await assert.rejects(() => explainFunction({ target, settings, cache, fetchImpl }), /token limit/);
    const summary = await explainFunction({ target, settings, cache, fetchImpl });
    assert.equal(summary, "Groups items by a label.");
    assert.equal(calls, 2);
  });

  it("settles when the server never answers and when the hover is cancelled", async () => {
    const hanging: typeof fetch = () => new Promise(() => undefined);
    const target = findExplainTarget(source, "sample.js", at("clamp"));
    assert.ok(target);
    const settings = { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite" };
    const started = Date.now();
    await assert.rejects(
      () => explainFunction({ target, settings, cache: new ExplainCache(), fetchImpl: hanging, timeoutMs: 40 }),
      /No response from generativelanguage\.googleapis\.com for model gemini-3\.5-flash-lite/,
    );
    assert.ok(Date.now() - started < 1_000);

    const controller = new AbortController();
    let aborted = false;
    const listening: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          aborted = true;
          reject(Object.assign(new Error("The operation was aborted"), { name: "AbortError" }));
        });
      });
    const pending = explainFunction({ target, settings, cache: new ExplainCache(), fetchImpl: listening, signal: controller.signal, timeoutMs: 5_000 });
    controller.abort();
    await assert.rejects(pending, /cancelled/);
    assert.equal(aborted, true);
  });

  it("keeps the signature hint when the explanation fails and drops it when a summary arrives", () => {
    const failed = composeExplanationHover({ base: "Add a comment.", error: "AI explanation timed out after 8 seconds." });
    assert.match(failed, /Add a comment\./);
    assert.match(failed, /AI explanation unavailable: AI explanation timed out after 8 seconds\./);
    const ready = composeExplanationHover({ base: "Add a comment.", hintOnly: true, summary: "Groups items by a label." });
    assert.match(ready, /What it does/);
    assert.match(ready, /Groups items by a label\./);
    assert.equal(ready.includes("Add a comment"), false);
  });
});

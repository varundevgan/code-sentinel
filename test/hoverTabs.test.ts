import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ExplainCache, explainFunction, findExplainTarget, findPythonExplainTarget } from "../src/hover/explain";
import { readAnchor, renderAiPanel, renderFunctionHover } from "../src/hover/tabs";

const anchor = { uri: "file:///sample.js", line: 2, character: 9 };

describe("hover tabs", () => {
  it("leads with the docs and does not ask for an AI request from the hover itself", () => {
    const card = renderFunctionHover({
      defaultTab: "explanation",
      explanation: "Keep a count in range.",
      explainEnabled: true,
      anchor,
    });
    assert.ok(card.indexOf("**Explanation**") < card.indexOf("**AI Explanation**"));
    assert.match(card, /Keep a count in range\./);
    assert.match(card, /Not generated yet\./);
    assert.match(card, /\[Open AI Explanation\]\(command:codeSentinel\.hover\.showAi\?/);
    assert.equal(card.includes("Loading..."), false);
  });

  it("puts a cached summary first when the default section is ai, and still includes the docs", () => {
    const card = renderFunctionHover({
      defaultTab: "ai",
      explanation: "Keep a count in range.",
      cached: "Groups items by a label.",
      explainEnabled: true,
      anchor,
    });
    assert.ok(card.indexOf("**AI Explanation**") < card.indexOf("**Explanation**"));
    assert.match(card, /Groups items by a label\./);
    assert.match(card, /Keep a count in range\./);
    const parsed = readAnchor(JSON.parse(decodeURIComponent(/showAi\?([^)]+)/.exec(card)?.[1] ?? "")));
    assert.equal(parsed?.uri, anchor.uri);
    assert.equal(parsed?.line, anchor.line);
    assert.equal(parsed?.character, anchor.character);
  });

  it("reads command arguments from an object, an array, or a JSON string", () => {
    const packed = { uri: "file:///sample.js", line: 4, character: 2, tab: "ai" as const };
    assert.deepEqual(readAnchor(packed), packed);
    assert.deepEqual(readAnchor([packed]), packed);
    assert.deepEqual(readAnchor(JSON.stringify(packed)), packed);
    assert.equal(readAnchor({ uri: "file:///sample.js" }), undefined);
  });

  it("renders loading, a result, and a retry button in the side panel", () => {
    const waiting = renderAiPanel({ name: "classify", status: "streaming", summary: "", nonce: "n1" });
    assert.match(waiting, /class="caret"/);
    assert.equal(/Loading/.test(waiting), false);
    assert.equal(/explanation for[\s\S]*\d+s/.test(waiting), false);
    assert.equal(waiting.includes("<button"), false);

    const ready = renderAiPanel({ name: "classify", status: "ready", summary: "Groups items by a label.", nonce: "n2" });
    assert.match(ready, /Groups items by a label\./);
    assert.match(ready, /id="retry"/);

    const failed = renderAiPanel({ name: "classify", status: "error", error: "AI explanation timed out after 8 seconds.", nonce: "n3" });
    assert.match(failed, /timed out after 8 seconds/);
    assert.match(failed, /postMessage\(\{ type: "retry" \}\)/);

    const missing = renderAiPanel({ name: "classify", status: "no-key", nonce: "n4" });
    assert.match(missing, /Set AI API Key/);
  });

  it("reads a Gemini-style summary that a later hover can show inline", async () => {
    const source = "/** Keep a count in range. */\nfunction classify(count) {\n  return count;\n}\n";
    const target = findExplainTarget(source, "sample.js", source.indexOf("classify"));
    assert.ok(target);
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: null, reasoning_content: '{"summary":"Groups items by a label."}' } }],
        }),
        { status: 200 },
      );
    const cache = new ExplainCache();
    const summary = await explainFunction({
      target,
      settings: { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite" },
      cache,
      fetchImpl,
    });
    const card = renderFunctionHover({
      defaultTab: "explanation",
      explanation: "Keep a count in range.",
      cached: cache.get(target.body),
      explainEnabled: true,
      anchor,
    });
    assert.equal(summary, "Groups items by a label.");
    assert.match(card, /Groups items by a label\./);
    assert.match(card, /Keep a count in range\./);
  });

  it("finds a Python function for the same hover link", () => {
    const source = "def classify(count):\n    return count\n";
    const target = findPythonExplainTarget(source, source.indexOf("classify"));
    assert.ok(target);
    assert.equal(target.hasBody, true);
    assert.match(target.body, /return count/);
  });
});

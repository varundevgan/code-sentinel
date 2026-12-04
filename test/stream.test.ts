import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deltaText, streamingDisplay, streamUnsupported } from "../src/ai/stream";
import { ExplainCache, explainFunction, findExplainTarget, PartialExplanationError } from "../src/hover/explain";
import { renderAiPanel } from "../src/hover/tabs";

const source = "function clamp(value) {\n  return value;\n}\n";

function target() {
  const found = findExplainTarget(source, "sample.js", source.indexOf("clamp"));
  assert.ok(found);
  return found;
}

function event(content: unknown, finish?: string): string {
  return `data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: finish ?? null }] })}\n\n`;
}

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

describe("streaming explanation", () => {
  it("shows the summary as SSE chunks arrive and caches the finished text", async () => {
    const found = target();
    const seen: string[] = [];
    let sent: Record<string, unknown> = {};
    const fetchImpl: typeof fetch = async (input, init) => {
      sent = JSON.parse(String(init?.body)) as Record<string, unknown>;
      assert.equal(String(input), "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions");
      const chunks = [
        event('{"summary":"'),
        event("Keeps a "),
        event('number in range."}'),
        "data: [DONE]\n\n",
      ];
      return sseResponse([chunks.slice(0, 2).join(""), chunks.slice(2).join("")]);
    };
    const cache = new ExplainCache();
    const summary = await explainFunction({
      target: found,
      settings: { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite" },
      cache,
      fetchImpl,
      onDelta: (text) => seen.push(text),
    });
    assert.equal(sent.stream, true);
    assert.equal(sent.reasoning_effort, undefined);
    assert.equal(sent.model, "gemini-3.5-flash-lite");
    assert.equal(sent.max_tokens, 800);
    assert.equal(summary, "Keeps a number in range.");
    assert.equal(cache.get(found.body), summary);
    assert.ok(seen.includes("Keeps a"));
    assert.equal(seen.at(-1), "Keeps a number in range.");
    assert.equal(seen.some((text) => text.includes("summary")), false);
  });

  it("skips reasoning parts and still shows the text", () => {
    const piece = deltaText(
      JSON.stringify({
        choices: [
          {
            delta: {
              content: [
                { type: "reasoning", text: "secret thought" },
                { type: "text", text: '{"summary":"Groups items."}' },
              ],
            },
          },
        ],
      }),
    );
    assert.equal(streamingDisplay(piece), "Groups items.");
    assert.equal(piece.includes("secret thought"), false);
  });

  it("falls back to one non-streaming request when the provider rejects stream", async () => {
    const found = target();
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      bodies.push(body);
      if (body.stream === true) return new Response(JSON.stringify({ error: { message: "stream is not supported" } }), { status: 400 });
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"Keeps a number in range."}' } }] }), { status: 200 });
    };
    const summary = await explainFunction({
      target: found,
      settings: { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-3.5-flash-lite" },
      cache: new ExplainCache(),
      fetchImpl,
    });
    assert.equal(summary, "Keeps a number in range.");
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0]?.stream, true);
    assert.equal(bodies[1]?.stream, undefined);
    assert.equal(bodies[0]?.reasoning_effort, undefined);
    assert.equal(bodies[1]?.reasoning_effort, undefined);
    assert.equal(streamUnsupported(400, "stream is not supported"), true);
    assert.equal(streamUnsupported(404, "models/gemini-2.5-flash is no longer available. use models/gemini-3.5-flash-lite"), false);
  });

  it("does not retry a 404 that names a replacement model", async () => {
    const found = target();
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      const google = "models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite.";
      return new Response(JSON.stringify({ error: { message: google } }), { status: 404 });
    };
    await assert.rejects(
      () =>
        explainFunction({
          target: found,
          settings: { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
          cache: new ExplainCache(),
          fetchImpl,
        }),
      /use models\/gemini-3\.5-flash-lite/,
    );
    assert.equal(calls, 1);
  });

  it("keeps partial text when the stream fails partway and does not cache it", async () => {
    const found = target();
    const encoder = new TextEncoder();
    let sent = false;
    const fetchImpl: typeof fetch = async () => {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!sent) {
            sent = true;
            controller.enqueue(encoder.encode(event('{"summary":"Keeps')));
            return;
          }
          throw new Error("connection reset");
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    };
    const cache = new ExplainCache();
    await assert.rejects(
      () =>
        explainFunction({
          target: found,
          settings: { apiKey: "key", baseUrl: "https://example.test/v1", model: "gpt-4o-mini" },
          cache,
          fetchImpl,
        }),
      (error: unknown) => {
        assert.ok(error instanceof PartialExplanationError);
        assert.match(error.partial, /Keeps/);
        assert.match(error.message, /connection reset/);
        return true;
      },
    );
    assert.equal(cache.get(found.body), undefined);
  });

  it("renders a blinking cursor while streaming and keeps partial text on error", () => {
    const html = renderAiPanel({ name: "clamp", status: "streaming", summary: "Keeps a", nonce: "n" });
    assert.match(html, /id="stream"/);
    assert.match(html, /class="caret"/);
    assert.match(html, /Keeps a/);
    assert.equal(html.includes("<button"), false);
    const failed = renderAiPanel({ name: "clamp", status: "error", summary: "Keeps a", error: "connection reset", nonce: "n2" });
    assert.match(failed, /Keeps a/);
    assert.match(failed, /connection reset/);
    assert.match(failed, /id="retry"/);
  });
});

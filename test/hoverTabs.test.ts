import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { explainFunction, ExplainCache, findExplainTarget, findPythonExplainTarget } from "../src/hover/explain";
import { HoverTabSession, NO_API_KEY, planAiView, readAnchor, reopenHover, renderHoverTabs, shouldRefreshHover, stepAway } from "../src/hover/tabs";

const anchor = { uri: "file:///sample.js", line: 2, character: 9 };

describe("hover tabs", () => {
  it("marks the active tab and keeps the AI request off the explanation tab", () => {
    const view = planAiView({ tab: "explanation", explainEnabled: true });
    assert.equal(view.fetch, false);
    const card = renderHoverTabs({
      tab: "explanation",
      explanation: "Keep a count in range.",
      ai: view,
      anchor,
    });
    assert.match(card, /\*\*Explanation\*\*/);
    assert.match(card, /\[AI Explanation\]\(command:codeSentinel\.hover\.selectTab\?/);
    assert.match(card, /Keep a count in range\./);
    assert.equal(card.includes("Loading..."), false);
  });

  it("shows Loading on the AI tab until a summary is cached, then the summary", () => {
    const loading = planAiView({ tab: "ai", explainEnabled: true });
    assert.equal(loading.fetch, true);
    assert.match(renderHoverTabs({ tab: "ai", explanation: "docs", ai: loading, anchor }), /Loading\.\.\./);

    const ready = planAiView({ tab: "ai", explainEnabled: true, cached: "Groups items by a label." });
    assert.equal(ready.fetch, false);
    const card = renderHoverTabs({ tab: "ai", explanation: "docs", ai: ready, anchor });
    assert.match(card, /\*\*AI Explanation\*\*/);
    assert.match(card, /Groups items by a label\./);
    assert.equal(card.includes("docs"), false);
  });

  it("shows a retry link after an error and the API key hint when no key is saved", () => {
    const failed = planAiView({ tab: "ai", explainEnabled: true, error: "AI explanation timed out after 8 seconds." });
    assert.equal(failed.fetch, false);
    const card = renderHoverTabs({ tab: "ai", explanation: "", ai: failed, anchor });
    assert.match(card, /timed out after 8 seconds/);
    assert.match(card, /\[Retry\]\(command:codeSentinel\.hover\.retryAi\?/);

    const missing = planAiView({ tab: "ai", explainEnabled: true, error: NO_API_KEY });
    assert.match(renderHoverTabs({ tab: "ai", explanation: "", ai: missing, anchor }), /Set AI API Key/);
    assert.equal(planAiView({ tab: "ai", explainEnabled: false }).slot, "off");
  });

  it("reopens the hover only for the latest AI request", () => {
    assert.equal(shouldRefreshHover({ requestId: 2, latestId: 2, tab: "ai" }), true);
    assert.equal(shouldRefreshHover({ requestId: 1, latestId: 2, tab: "ai" }), false);
    assert.equal(shouldRefreshHover({ requestId: 2, latestId: 2, tab: "explanation" }), false);
  });

  it("reads a Gemini-style summary into the AI tab for a function that already has JSDoc", async () => {
    const source = "/** Keep a count in range. */\nfunction classify(count) {\n  return count;\n}\n";
    const target = findExplainTarget(source, "sample.js", source.indexOf("classify"));
    assert.ok(target);
    const fetchImpl: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: { content: null, reasoning_content: '{"summary":"Groups items by a label."}' },
            },
          ],
        }),
        { status: 200 },
      );
    const summary = await explainFunction({
      target,
      settings: { apiKey: "key", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-2.5-flash" },
      cache: new ExplainCache(),
      fetchImpl,
    });
    const card = renderHoverTabs({
      tab: "ai",
      explanation: "Keep a count in range.",
      ai: planAiView({ tab: "ai", explainEnabled: true, cached: summary }),
      anchor,
    });
    assert.match(card, /Groups items by a label\./);
    assert.equal(card.includes("Keep a count in range."), false);
    const parsed = readAnchor(JSON.parse(decodeURIComponent(/selectTab\?([^)]+)/.exec(card)?.[1] ?? "")));
    assert.equal(parsed?.tab, "explanation");
  });

  it("remembers the picked tab and accepts command arguments from a link", () => {
    const session = new HoverTabSession();
    assert.equal(session.current("explanation"), "explanation");
    session.select("ai");
    assert.equal(session.current("explanation"), "ai");

    const packed = { uri: "file:///sample.js", line: 4, character: 2, tab: "ai" };
    assert.deepEqual(readAnchor(packed), packed);
    assert.deepEqual(readAnchor([packed]), packed);
    assert.deepEqual(readAnchor(JSON.stringify(packed)), packed);
    assert.equal(readAnchor({ uri: "file:///sample.js" }), undefined);
  });

  it("hides the open hover, parks the caret, then shows it again on the same word", async () => {
    const moves: Array<{ line: number; character: number }> = [];
    const steps: string[] = [];
    const opened = await reopenHover({
      anchor,
      editor: {
        uri: anchor.uri,
        setSelection(line, character) {
          moves.push({ line, character });
        },
      },
      hide: async () => {
        steps.push("hide");
      },
      wait: async () => {
        steps.push("wait");
      },
      show: async () => {
        steps.push("show");
      },
    });
    assert.equal(opened, true);
    assert.deepEqual(steps, ["hide", "wait", "wait", "show"]);
    assert.deepEqual(moves[0], stepAway(anchor));
    assert.deepEqual(moves[1], { line: anchor.line, character: anchor.character });
    assert.equal(await reopenHover({ anchor, editor: { uri: "file:///other.js", setSelection() {} }, hide: async () => {}, wait: async () => {}, show: async () => {} }), false);
  });

  it("finds a Python function for the same tabs", () => {
    const source = "def classify(count):\n    return count\n";
    const target = findPythonExplainTarget(source, source.indexOf("classify"));
    assert.ok(target);
    assert.equal(target.hasBody, true);
    assert.match(target.body, /return count/);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { explainDiagnostic, parseErrorExplanation, readExplainErrorArgument, snippetAround, userPrompt } from "../src/lint/explainError";

describe("explain this error", () => {
  it("reads the lightbulb argument and a short snippet", () => {
    assert.equal(readExplainErrorArgument(undefined), undefined);
    assert.deepEqual(readExplainErrorArgument({ code: "no-debugger", message: "Unexpected debugger", start: 4, length: 8 }), {
      code: "no-debugger",
      message: "Unexpected debugger",
      start: 4,
      length: 8,
    });
    const source = "function demo() {\n  debugger;\n  return 1;\n}\n";
    const snippet = snippetAround(source, source.indexOf("debugger"), "debugger".length);
    assert.match(snippet, /debugger;/);
    assert.match(snippet, /function demo/);
  });

  it("asks why the code is wrong and how to fix it, without sending the key", async () => {
    const secret = "super-secret-key";
    let sent = "";
    const fetchImpl: typeof fetch = async (_input, init) => {
      sent = String(init?.body);
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      assert.equal(auth, `Bearer ${secret}`);
      assert.equal(sent.includes(secret), false);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"The debugger statement stops the program. Remove that line before you share the code."}' } }] }), {
        status: 200,
      });
    };
    const problem = { code: "no-debugger", message: "Unexpected 'debugger' statement.", language: "JavaScript", snippet: "debugger;" };
    const prompt = userPrompt(problem);
    assert.match(prompt, /no-debugger/);
    assert.match(prompt, /debugger;/);
    const first = await explainDiagnostic({
      problem,
      settings: { apiKey: secret, baseUrl: "https://example.test/v1", model: "demo" },
      fetchImpl,
    });
    const body = JSON.parse(sent) as { messages: Array<{ content: string }> };
    assert.match(body.messages[0]!.content, /why/i);
    assert.match(body.messages[0]!.content, /how to fix/i);
    assert.match(first, /Remove that line/);
    let calls = 1;
    const counting: typeof fetch = async (input, init) => {
      calls += 1;
      return fetchImpl(input, init);
    };
    const second = await explainDiagnostic({
      problem,
      settings: { apiKey: secret, baseUrl: "https://example.test/v1", model: "demo" },
      fetchImpl: counting,
    });
    assert.equal(second, first);
    assert.equal(calls, 1);
  });

  it("parses a fenced explanation and rejects the API key", () => {
    assert.equal(parseErrorExplanation('```json\n{"explanation":"Use === so the types have to match."}\n```'), "Use === so the types have to match.");
    assert.throws(() => parseErrorExplanation('{"summary":"key is super-secret-key"}', "super-secret-key"), /API key/);
  });
});

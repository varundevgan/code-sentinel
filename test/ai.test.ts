import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { generateAiCases, parseAiCases } from "../src/testgen/ai";
import { buildTestPlan } from "../src/testgen/plan";
import { prepareFile } from "../src/testgen/extract";

describe("AI test generation", () => {
  it("parses fenced JSON and ignores unusable cases", () => {
    const cases = parseAiCases(
      '```json\n{"cases":[{"args":[2,3],"expected":5,"description":"adds"},{"args":["no"],"expectThrow":true,"description":"bad type"},{"args":[1]}]}\n```',
      6,
    );
    assert.equal(cases.length, 3);
    assert.equal(cases[0]?.origin, "ai");
    assert.deepEqual(cases[0]?.assertion, { kind: "equals", expected: 5 });
    assert.equal(cases[1]?.assertion.kind, "throws");
    assert.equal(cases[2]?.assertion.kind, "no-throw");
  });

  it("sends the key only as a bearer token and falls back when the request fails", async () => {
    const secret = "super-secret-key";
    let seenUrl = "";
    let seenAuth = "";
    const fetchImpl: typeof fetch = async (input, init) => {
      seenUrl = String(input);
      seenAuth = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(JSON.stringify({ error: `bad key ${secret}` }), { status: 401, statusText: "Unauthorized" });
    };

    await assert.rejects(
      () =>
        generateAiCases({
          functionName: "add",
          source: "function add(a, b) { return a + b; }",
          params: [],
          jsdoc: "",
          settings: { apiKey: secret, baseUrl: "https://example.test/v1/", model: "demo" },
          fetchImpl,
        }),
      (error: unknown) => {
        assert.match(String(error), /401/);
        assert.equal(String(error).includes(secret), false);
        return true;
      },
    );
    assert.equal(seenUrl, "https://example.test/v1/chat/completions");
    assert.equal(seenAuth, `Bearer ${secret}`);

    const target = prepareFile("function add(a, b) { return a + b; }\n", "add.js").functions[0];
    assert.ok(target);
    const plan = await buildTestPlan({
      target,
      maxCases: 4,
      ai: { apiKey: secret, baseUrl: "https://example.test/v1", model: "demo" },
      fetchImpl,
    });
    assert.ok(plan.cases.length > 0);
    assert.ok(plan.cases.every((testCase) => testCase.origin === "heuristic"));
    assert.equal(JSON.stringify(plan).includes(secret), false);
    assert.ok(plan.notes.some((note) => note.includes("Fell back")));
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyze } from "../src/analyze/analyze";
import { parseAiFix, requestAiFix } from "../src/fixes/ai";
import { applyEdits, quickFixesFor } from "../src/fixes/edits";

function applyFirst(source: string, code: string, fileName = "sample.js"): string {
  const diagnostic = analyze(source, fileName).diagnostics.find((item) => item.code === code);
  assert.ok(diagnostic, `missing ${code}`);
  const fixes = quickFixesFor(source, fileName, diagnostic);
  assert.ok(fixes[0], `no fix for ${code}`);
  return applyEdits(source, fixes[0].edits);
}

describe("quick fixes", () => {
  it("replaces loose equality with strict equality", () => {
    const source = "function f(n) { if (n == 1) return n; if (n != 2) return n; }\n";
    const once = applyFirst(source, "eqeqeq");
    assert.match(once, /n === 1/);
    assert.equal(once.includes("n == 1"), false);
    const twice = applyFirst(once, "eqeqeq");
    assert.match(twice, /n !== 2/);
  });

  it("awaits a floating promise and marks the function async", () => {
    const source = "async function load() { return 1; }\nfunction main() { load(); }\n";
    const fixed = applyFirst(source, "floating-promise");
    assert.match(fixed, /async function main\(\) \{\s*await load\(\);/);
  });

  it("only adds await when the function is already async", () => {
    const source = "async function load() { return 1; }\nasync function main() { load(); }\n";
    const fixed = applyFirst(source, "floating-promise");
    assert.match(fixed, /async function main\(\) \{\s*await load\(\);/);
    assert.equal(fixed.split("async").length, 3);
  });

  it("adds async on an exported function and an arrow function", () => {
    const exported = applyFirst("async function load() { return 1; }\nexport function main() { load(); }\n", "floating-promise", "sample.ts");
    assert.match(exported, /export async function main/);
    const arrow = applyFirst("async function load() { return 1; }\nconst main = () => { load(); };\n", "floating-promise");
    assert.match(arrow, /const main = async \(\) => \{\s*await load\(\);/);
  });

  it("removes an unused variable, a spare declarator, and an unused parameter", () => {
    const variable = applyFirst("function f() { const unused = 1; return 2; }\n", "TS6133");
    assert.equal(variable.includes("unused"), false);
    assert.match(variable, /return 2/);

    const spare = applyFirst("function f() { const kept = 1, unused = 2; return kept; }\n", "TS6133");
    assert.equal(spare.includes("unused"), false);
    assert.match(spare, /const kept = 1/);

    const parameterSource = "function f(value, unused) { return value; }\n";
    const parameterStart = parameterSource.indexOf("unused");
    const parameterFixes = quickFixesFor(parameterSource, "sample.js", {
      code: "TS6133",
      message: "unused is declared but its value is never read.",
      start: parameterStart,
      length: "unused".length,
    });
    assert.ok(parameterFixes[0]);
    assert.match(applyEdits(parameterSource, parameterFixes[0].edits), /function f\(value\)/);
  });

  it("removes an unused import and unreachable code", () => {
    const imported = applyFirst('import { kept, unused } from "./mod";\nexport const value = kept;\n', "TS6133", "sample.ts");
    assert.equal(imported.includes("unused"), false);
    assert.match(imported, /import \{ kept \} from "\.\/mod"/);

    const unreachable = applyFirst("function f() { return 1; const after = 2; }\n", "TS7027");
    assert.equal(unreachable.includes("after"), false);
    assert.match(unreachable, /return 1;/);
  });
});

describe("AI fix", () => {
  it("parses a fenced edit and rejects offsets outside the file", () => {
    const edit = parseAiFix('```json\n{"start":2,"end":4,"replacement":"==="}\n```', 10);
    assert.deepEqual(edit, { start: 2, end: 4, newText: "===" });
    assert.throws(() => parseAiFix('{"start":0,"end":50,"replacement":"x"}', 10), /outside the file/);
    assert.throws(() => parseAiFix('{"start":0,"end":1,"replacement":"super-secret"}', 10, "super-secret"), /API key/);
  });

  it("sends the key only as a bearer token", async () => {
    const secret = "super-secret-key";
    let seenAuth = "";
    const fetchImpl: typeof fetch = async (_input, init) => {
      seenAuth = new Headers(init?.headers).get("authorization") ?? "";
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"start":0,"end":2,"replacement":"==="}' } }] }), { status: 200 });
    };
    const edit = await requestAiFix({
      source: "==",
      diagnostic: { code: "eqeqeq", message: "Use ===", start: 0, length: 2 },
      settings: { apiKey: secret, baseUrl: "https://example.test/v1/", model: "demo" },
      fetchImpl,
    });
    assert.equal(seenAuth, `Bearer ${secret}`);
    assert.deepEqual(edit, { start: 0, end: 2, newText: "===" });
  });
});

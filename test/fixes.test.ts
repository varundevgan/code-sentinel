import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyze } from "../src/analyze/analyze";
import { parseAiFix, requestAiFix } from "../src/fixes/ai";
import { lintWithEslint } from "../src/lint/eslintRun";
import { resolveFixAllWithLint } from "../src/fixes/fixAll";
import { lintFixesForFixAll } from "../src/lint/safeFixes";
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
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"start":2,"end":4,"replacement":"==="}' } }] }), { status: 200 });
    };
    const edit = await requestAiFix({
      source: "a == b",
      diagnostic: { code: "eqeqeq", message: "Use ===", start: 2, length: 2 },
      settings: { apiKey: secret, baseUrl: "https://example.test/v1/", model: "demo" },
      fetchImpl,
    });
    assert.equal(seenAuth, `Bearer ${secret}`);
    assert.deepEqual(edit, { start: 2, end: 4, newText: "===" });
  });
});

describe("fixes for a shadowed token in a long function", () => {
  const source = [
    "export const userRefreshToken = ({ name, email }) => name + email;",
    "export const registerUser = async (response) => {",
    ...Array.from({ length: 55 }, (_, index) => `  // Registration step ${index}`),
    "  const userRefreshToken = userRefreshToken({ name: response.name, email: response.email });",
    "  return userRefreshToken;",
    "};",
  ].join("\n");
  const fileName = "/tmp/sentinel-shadow.js";
  const diagnostics = analyze(source, fileName, { complexity: { maxLines: 40, maxCyclomatic: 10, maxDepth: 4 } }).diagnostics;
  const start = source.indexOf("export const registerUser");
  const settings = { apiKey: "fixture-key", baseUrl: "https://example.test/v1", model: "mock" };

  it("has no destructive native or lint fix and rejects an external fix that removes the function", async () => {
    assert.deepEqual(diagnostics.map((item) => item.code).sort(), ["TS2448", "complexity-length"]);
    for (const diagnostic of diagnostics) assert.deepEqual(quickFixesFor(source, fileName, diagnostic), []);
    const lint = await lintWithEslint({ source, fileName, cwd: "/tmp", root: "/tmp", preset: "recommended" });
    assert.deepEqual(lint, []);
    const input = { source, fileName, diagnostics, lintFixes: lintFixesForFixAll(lint) };
    assert.equal(resolveFixAllWithLint(input).preview, source);
    assert.equal(resolveFixAllWithLint({
      ...input,
      lintFixes: [{ ...diagnostics[0]!, edits: [{ start, end: source.length, newText: "" }] }],
    }).preview, source);
  });

  it("blocks complexity AI fixes before requesting an edit", async () => {
    const diagnostic = diagnostics.find((item) => item.code === "complexity-length")!;
    let requests = 0;
    await assert.rejects(requestAiFix({ source, fileName, diagnostic, settings, fetchImpl: async () => {
      requests++;
      throw new Error("Unexpected request");
    } }), /manual refactor/);
    assert.equal(requests, 0);
  });

  it("allows local deletions and shorter expressions but never deletion of a whole function", async () => {
    const source = `export const fn = () => { debugger; return ${"true && ".repeat(16)}true; };`;
    const request = (start: number, end: number, replacement: string, diagnosticStart = start, length = end - start) =>
      requestAiFix({
        source, fileName, settings,
        diagnostic: { code: "test-rule", message: "Simplify the expression.", start: diagnosticStart, length },
        fetchImpl: async () => Response.json({
          choices: [{ message: { content: JSON.stringify({ start, end, replacement }) } }],
        }),
      });

    const statement = source.indexOf("debugger;");
    const deleted = await request(statement, statement + "debugger;".length, "");
    assert.doesNotMatch(applyEdits(source, [deleted]), /debugger/);
    await assert.rejects(request(statement, statement, ""), /within the diagnostic range/);
    await assert.rejects(request(statement - 1, statement + 9, "", statement, 9), /within the diagnostic range/);
    const expression = await request(source.indexOf("true"), source.lastIndexOf("; }"), "true");
    assert.match(applyEdits(source, [expression]), /return true;/);
    await assert.rejects(request(0, source.length, ""), /delete an entire function/);
  });

  it("rejects empty, shortened, truncated, and function-removing AI edits", async () => {
    const diagnostic = diagnostics.find((item) => item.code === "TS2448")!;
    const request = (start: number, end: number, replacement: string, finish_reason = "stop") =>
      requestAiFix({ source, fileName, diagnostic, settings, fetchImpl: async () => Response.json({
        choices: [{ finish_reason, message: { content: JSON.stringify({ start, end, replacement }) } }],
      }) });
    await assert.rejects(request(start, source.length, " "), /within the diagnostic range/);
    await assert.rejects(request(start, source.length, "export const registerUser = async () => {};"), /much shorter/);
    await assert.rejects(request(diagnostic.start, diagnostic.start + diagnostic.length, "other", "length"), /truncated/);
    await assert.rejects(request(source.indexOf("registerUser"), source.indexOf("registerUser") + "registerUser".length, "other"), /remove or rename/);
    await assert.rejects(request(source.lastIndexOf("}"), source.lastIndexOf("}") + 1, ")"), /syntax error/);
    const bindingStart = source.indexOf("const userRefreshToken =", start) + "const ".length;
    const edit = await request(bindingStart, bindingStart + "userRefreshToken".length, "refreshToken");
    assert.match(applyEdits(source, [edit]), /const refreshToken = userRefreshToken/);
  });
});

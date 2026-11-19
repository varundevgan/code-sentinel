import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyze } from "../src/analyze/analyze";
import type { AnalysisDiagnostic } from "../src/types";

function diagnostics(source: string, fileName = "sample.js"): AnalysisDiagnostic[] {
  return analyze(source, fileName).diagnostics;
}

describe("analyze", () => {
  it("reports a syntax error", () => {
    const found = diagnostics("function (\n");
    assert.ok(found.some((diagnostic) => diagnostic.severity === "error"));
  });

  it("reports an undefined variable", () => {
    const found = diagnostics("function f() { return missing; }\n");
    assert.ok(found.some((diagnostic) => diagnostic.message.includes("missing") && diagnostic.severity === "error"));
  });

  it("warns about an unused local", () => {
    const found = diagnostics("function f() { const unused = 1; return 2; }\n");
    assert.ok(found.some((diagnostic) => /unused/.test(diagnostic.message) && diagnostic.severity === "warning"));
  });

  it("warns about unreachable code", () => {
    const found = diagnostics("function f() { return 1; const after = 2; }\n");
    assert.ok(found.some((diagnostic) => /unreachable/i.test(diagnostic.message)));
  });

  it("warns about loose equality and leaves null checks alone", () => {
    const loose = "function f(n) { if (n == 1) return n; if (n === 2) return n; }\n";
    const found = diagnostics(loose);
    const equality = found.filter((diagnostic) => diagnostic.code === "eqeqeq");
    assert.equal(equality.length, 1);
    assert.equal(loose.slice(equality[0]!.start, equality[0]!.start + equality[0]!.length), "==");

    const nullish = diagnostics("function f(n) { return n == null || n != undefined; }\n");
    assert.equal(nullish.filter((diagnostic) => diagnostic.code === "eqeqeq").length, 0);
  });

  it("warns when an async call is not awaited", () => {
    const floating = diagnostics("async function load() { return 1; }\nasync function main() { load(); }\n");
    assert.ok(floating.some((diagnostic) => diagnostic.code === "floating-promise"));

    const awaited = diagnostics("async function load() { return 1; }\nasync function main() { await load(); return load(); }\n");
    assert.equal(awaited.filter((diagnostic) => diagnostic.code === "floating-promise").length, 0);

    const fetchCall = diagnostics("async function main() { fetch('/api'); }\n");
    assert.ok(fetchCall.some((diagnostic) => diagnostic.code === "floating-promise"));
  });

  it("catches a misspelled method", () => {
    const found = diagnostics("function f() { const text = 'hi'; return text.toUppercase(); }\n");
    assert.ok(found.some((diagnostic) => diagnostic.message.includes("toUppercase") || diagnostic.message.includes("toUpperCase")));
  });

  it("typechecks a TypeScript return type", () => {
    const found = diagnostics("export function f(n: number): string { return n; }\n", "sample.ts");
    assert.ok(found.some((diagnostic) => diagnostic.severity === "error" && /not assignable|Type/.test(diagnostic.message)));
  });

  it("does not require a tsconfig to accept process and console", () => {
    const found = diagnostics("function f() { console.log(process.env.NODE_ENV); return 1; }\n");
    assert.equal(
      found.filter((diagnostic) => /cannot find name/i.test(diagnostic.message)).length,
      0,
    );
  });

  it("suppresses missing-module errors for imports", () => {
    const found = diagnostics("import fs from 'fs';\nexport function f() { return 1; }\n", "sample.ts");
    assert.equal(found.filter((diagnostic) => /cannot find module/i.test(diagnostic.message)).length, 0);
  });

  it("flags implicit any only when strict mode is on", () => {
    const source = "export function f(n) { return n; }\n";
    const loose = analyze(source, "sample.ts", { strict: false }).diagnostics;
    const strict = analyze(source, "sample.ts", { strict: true }).diagnostics;
    assert.equal(loose.filter((diagnostic) => /implicitly has an 'any' type/i.test(diagnostic.message)).length, 0);
    assert.ok(strict.some((diagnostic) => /implicitly has an 'any' type/i.test(diagnostic.message)));
  });

  it("skips oversized files", () => {
    const result = analyze("x".repeat(200_001), "big.js");
    assert.equal(result.diagnostics.length, 0);
    assert.ok(result.skipped);
  });
});

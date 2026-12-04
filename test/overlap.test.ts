import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { issueFamily, mergeLintDiagnostics } from "../src/lint/overlap";
import type { AnalysisDiagnostic } from "../src/types";

function diagnostic(code: string, start: number, length = 2, message = code): AnalysisDiagnostic {
  return { code, message, severity: "warning", start, length };
}

describe("lint overlap", () => {
  it("keeps the existing check when ESLint reports the same issue", () => {
    const native = [diagnostic("eqeqeq", 10, 2, "Loose equality (==) coerces values and can hide bugs. Use ===.")];
    const external = [diagnostic("eqeqeq", 10, 2, "Expected === and instead saw ==")];
    const merged = mergeLintDiagnostics(native, external);
    assert.equal(merged.length, 1);
    assert.match(merged[0]!.message, /Loose equality/);
  });

  it("keeps an ESLint rule that Code Sentinel does not report", () => {
    const native = [diagnostic("eqeqeq", 10)];
    const external = [diagnostic("no-debugger", 0, 8, "Unexpected 'debugger' statement.")];
    const merged = mergeLintDiagnostics(native, external);
    assert.deepEqual(merged.map((item) => item.code).sort(), ["eqeqeq", "no-debugger"]);
  });

  it("treats unused names, syntax errors, and security checks as the same issue", () => {
    assert.equal(issueFamily("TS6133"), issueFamily("no-unused-vars"));
    assert.equal(issueFamily("F401"), "unused");
    assert.equal(issueFamily("TS1005"), issueFamily("invalid-syntax"));
    assert.equal(issueFamily("python-syntax"), "syntax");
    assert.equal(issueFamily("security-eval"), issueFamily("S307"));
    assert.equal(issueFamily("prefer-const"), undefined);
  });

  it("keeps both diagnostics when the same rule hits different spans", () => {
    const native = [diagnostic("eqeqeq", 4), diagnostic("eqeqeq", 40)];
    const external = [diagnostic("eqeqeq", 4, 2, "eslint"), diagnostic("eqeqeq", 40, 2, "eslint")];
    const merged = mergeLintDiagnostics(native, external);
    assert.equal(merged.length, 2);
    assert.ok(merged.every((item) => item.message === "eqeqeq"));
  });
});

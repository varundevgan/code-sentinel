import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { analyze } from "../src/analyze/analyze";
import { applyEdits, quickFixesFor } from "../src/fixes/edits";
import { appendEdits, fixAllSummary, planFixAll, resolveFixAll, resolveJavaScriptFixAll } from "../src/fixes/fixAll";

describe("fix all", () => {
  it("applies every safe fix in examples/demo.js and leaves the real error", () => {
    const source = readFileSync("examples/demo.js", "utf8");
    const result = resolveJavaScriptFixAll(source, "examples/demo.js");
    assert.ok(result.fixed >= 4);
    assert.equal(result.preview.includes("count == 0"), false);
    assert.match(result.preview, /count === 0/);
    assert.equal(result.preview.includes("const unused"), false);
    assert.equal(result.preview.includes('return "never"'), false);
    assert.match(result.preview, /await loadCount\(\)/);
    assert.match(result.preview, /await fetch\("\/api\/count"\)/);
    assert.equal(result.preview.includes("async async"), false);
    assert.match(result.preview, /notDefined/);
    assert.ok(result.manual >= 1);
    assert.equal(applyEdits(source, result.edits), result.preview);
  });

  it("inserts async once when two promises share a function", () => {
    const source = "function main() {\n  load();\n  fetch('/api');\n}\nasync function load() { return 1; }\n";
    const result = resolveJavaScriptFixAll(source, "sample.js");
    assert.match(result.preview, /async function main\(\)/);
    assert.equal(result.preview.includes("async async"), false);
    assert.match(result.preview, /await load\(\)/);
    assert.match(result.preview, /await fetch\('\/api'\)/);
    assert.equal(result.fixed, 2);
  });

  it("keeps both equality fixes and drops an edit inside a deleted statement", () => {
    const source = "function f(n) {\n  if (n == 1) return n;\n  if (n != 2) return n;\n  const unused = 1;\n  return 0;\n}\n";
    const diagnostics = analyze(source, "sample.js").diagnostics;
    const plan = planFixAll(source, "sample.js", diagnostics);
    const preview = applyEdits(source, plan.edits);
    assert.match(preview, /n === 1/);
    assert.match(preview, /n !== 2/);
    assert.equal(preview.includes("unused"), false);

    const base = [{ start: 0, end: 10, newText: "HELLO" }];
    const inside = [{ start: 1, end: 4, newText: "X" }];
    const kept = appendEdits(base, inside);
    assert.equal(kept.length, 1);
    assert.deepEqual(kept[0], base[0]);
    const after = [{ start: 5, end: 5, newText: "!" }];
    const extended = appendEdits(base, after);
    assert.equal(applyEdits("0123456789REST", extended), applyEdits(applyEdits("0123456789REST", base), after));
  });

  it("maps a second pass back onto the original source", () => {
    const original = "function f(n) { if (n == 1) return n; }\n";
    const first = [{ start: original.indexOf("function"), end: original.indexOf("function"), newText: "async " }];
    const updated = applyEdits(original, first);
    const secondStart = updated.indexOf("==");
    const second = [{ start: secondStart, end: secondStart + 2, newText: "===" }];
    const combined = appendEdits(first, second);
    assert.equal(applyEdits(original, combined), applyEdits(updated, second));
    assert.match(applyEdits(original, combined), /async function f\(n\) \{ if \(n === 1\)/);
  });

  it("reports problems that have no automatic fix, including Python", () => {
    const source = "function f() { return missing; }\n";
    const diagnostics = analyze(source, "sample.js").diagnostics;
    const plan = planFixAll(source, "sample.js", diagnostics);
    assert.equal(plan.fixed.length, 0);
    assert.ok(plan.manual.length >= 1);
    const resolved = resolveFixAll({ source, fileName: "sample.js", diagnostics });
    assert.equal(resolved.fixed, 0);
    assert.match(fixAllSummary(0, resolved.manual), /manual edit/);

    const python = planFixAll("def f():\n    eval(name)\n", "sample.py", [
      { code: "security-eval", message: "eval() runs a string as code.", start: 10, length: 4 },
    ]);
    assert.equal(python.fixed.length, 0);
    assert.equal(python.manual.length, 1);
    assert.equal(quickFixesFor("def f():\n    eval(name)\n", "sample.py", python.manual[0]!).length, 0);
  });

  it("writes a sentence for a clean file and a mixed file", () => {
    assert.match(fixAllSummary(0, 0), /nothing to fix/);
    assert.match(fixAllSummary(2, 0), /Fixed 2 problems/);
    assert.match(fixAllSummary(1, 1), /1 problem still needs a manual edit/);
    assert.match(fixAllSummary(1, 2), /2 problems still need/);
  });
});

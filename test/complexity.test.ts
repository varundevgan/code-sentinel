import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyze } from "../src/analyze/analyze";
import { DEFAULT_COMPLEXITY } from "../src/analyze/complexity";

function codes(source: string, fileName = "sample.js"): string[] {
  return analyze(source, fileName).diagnostics.map((diagnostic) => diagnostic.code);
}

describe("complexity warnings", () => {
  it("flags a function that is longer than the line limit", () => {
    const lines = ["function longOne() {", ...Array.from({ length: 45 }, (_, index) => `  const v${index} = ${index};`), "  return v0;", "}"];
    const found = analyze(lines.join("\n"), "sample.js", { complexity: { ...DEFAULT_COMPLEXITY, maxLines: 20 } }).diagnostics;
    const hit = found.find((diagnostic) => diagnostic.code === "complexity-length");
    assert.ok(hit);
    assert.match(hit.message, /longOne is \d+ lines long/);
    assert.match(hit.message, /Split it into smaller functions/);
    assert.equal(lines.join("\n").slice(hit.start, hit.start + hit.length), "longOne");
  });

  it("flags high cyclomatic complexity and counts logical operators", () => {
    const source = `function branchy(a, b, c, d) {
      if (a && b) return 1;
      if (c || d) return 2;
      for (const x of a) { if (x) return 3; }
      while (a) { break; }
      return a ?? b;
    }`;
    const found = analyze(source, "sample.js", { complexity: { ...DEFAULT_COMPLEXITY, maxCyclomatic: 5 } }).diagnostics;
    const hit = found.find((diagnostic) => diagnostic.code === "complexity-cyclomatic");
    assert.ok(hit);
    assert.match(hit.message, /cyclomatic complexity \d+/);
    assert.match(hit.message, /Extract each branch/);
  });

  it("flags deep nesting and suggests flattening it", () => {
    const source = `function nested(a) {
      if (a) {
        if (a) {
          if (a) {
            if (a) {
              if (a) return 1;
            }
          }
        }
      }
      return 0;
    }`;
    const found = analyze(source, "sample.js", { complexity: { ...DEFAULT_COMPLEXITY, maxDepth: 3 } }).diagnostics;
    const hit = found.find((diagnostic) => diagnostic.code === "complexity-depth");
    assert.ok(hit);
    assert.match(hit.message, /nests \d+ levels deep/);
    assert.match(hit.message, /Return early/);
  });

  it("does not count a nested function toward its parent", () => {
    const source = `function outer(a) {
      function inner(b) {
        if (b) return 1;
        if (b) return 2;
        if (b) return 3;
        if (b) return 4;
        if (b) return 5;
      }
      return inner(a);
    }`;
    const found = analyze(source, "sample.js", { complexity: { ...DEFAULT_COMPLEXITY, maxCyclomatic: 4 } }).diagnostics.filter(
      (diagnostic) => diagnostic.code === "complexity-cyclomatic",
    );
    assert.equal(found.length, 1);
    assert.match(found[0]!.message, /^inner /);
  });

  it("stays quiet under the default thresholds and when the check is off", () => {
    const source = "function small(n) { if (n) return n; return 0; }\n";
    assert.equal(codes(source).filter((code) => code.startsWith("complexity-")).length, 0);
    const noisy = analyze(`${"function longOne() {\n"}${"  const x = 1;\n".repeat(50)}  return x;\n}\n`, "sample.js", { complexity: false });
    assert.equal(noisy.diagnostics.filter((diagnostic) => diagnostic.code.startsWith("complexity-")).length, 0);
  });

  it("names class methods and const arrow functions", () => {
    const source = `class Box {
      unpack(a) {
        if (a) { if (a) { if (a) { if (a) { if (a) return a; } } } }
        return a;
      }
    }
    const arrow = (a) => { if (a) { if (a) { if (a) { if (a) { if (a) return a; } } } } return a; };`;
    const found = analyze(source, "sample.js", { complexity: { ...DEFAULT_COMPLEXITY, maxDepth: 2 } }).diagnostics.filter(
      (diagnostic) => diagnostic.code === "complexity-depth",
    );
    const messages = found.map((diagnostic) => diagnostic.message).join("\n");
    assert.match(messages, /Box\.unpack/);
    assert.match(messages, /arrow/);
  });
});

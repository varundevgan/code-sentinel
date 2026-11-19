import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyzePython } from "../src/python/analyze";
import { parseDoctests } from "../src/python/doctest";
import { getPythonHover } from "../src/python/hover";
import { buildPythonPlan, pythonHeuristic } from "../src/python/plan";
import { executePython } from "../src/python/runner";
import { collectPythonFunctions } from "../src/python/scan";

const clamp = `def clamp(value, low, high):
    """Keep value inside the range.

    >>> clamp(5, 0, 10)
    5
    >>> clamp(-2, 0, 10)
    0
    """
    return min(high, max(low, value))
`;

describe("Python support", () => {
  it("reports a real syntax error and accepts a valid file", async () => {
    const valid = await analyzePython(clamp);
    assert.equal(valid.diagnostics.filter((diagnostic) => diagnostic.code === "python-syntax").length, 0);
    const broken = await analyzePython("def f(\n");
    const syntax = broken.diagnostics.find((diagnostic) => diagnostic.code === "python-syntax");
    assert.ok(syntax);
    assert.match(syntax.message, /Syntax error/);
  });

  it("keeps complexity and security when Python is not installed", async () => {
    const source = `${"def long_one(value):\n"}${"    x = 1\n".repeat(30)}    return x\n`;
    const result = await analyzePython(`${source}\npassword = "k3P9aL2mQ8vR4tY7wX1z"\n`, {
      probe: async () => ({ ok: false, unavailable: true, message: "Python was not found (python3)." }),
      complexity: { maxLines: 10, maxCyclomatic: 10, maxDepth: 4 },
    });
    assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "python-missing" && /not found/.test(diagnostic.message)));
    assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "complexity-length"));
    assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "security-secret"));
  });

  it("flags deep nesting, eval, and a concatenated shell command", async () => {
    const source = `import os
def nested(value):
    if value:
        if value:
            if value:
                if value:
                    if value:
                        eval(value)
                        os.system("echo " + value)
                        return value
    return None
os.system("ls")
`;
    const result = await analyzePython(source, {
      probe: async () => ({ ok: true }),
      complexity: { maxLines: 80, maxCyclomatic: 20, maxDepth: 3 },
    });
    assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "complexity-depth" && /Return early/.test(diagnostic.message)));
    assert.ok(result.diagnostics.some((diagnostic) => diagnostic.code === "security-eval"));
    const execs = result.diagnostics.filter((diagnostic) => diagnostic.code === "security-exec");
    assert.equal(execs.length, 1);
  });

  it("shows a docstring for a function and a docs link for a builtin", () => {
    const functions = collectPythonFunctions(clamp);
    assert.equal(functions[0]?.name, "clamp");
    assert.equal(functions[0]?.params.join(","), "value,low,high");
    assert.equal(functions[0]?.examples.length, 2);
    const nameAt = clamp.indexOf("clamp");
    const declared = getPythonHover(clamp, nameAt);
    assert.match(declared?.markdown ?? "", /def clamp/);
    assert.match(declared?.markdown ?? "", /Keep value inside the range/);
    const callAt = clamp.indexOf("clamp(5");
    assert.match(getPythonHover(clamp, callAt)?.markdown ?? "", /Keep value inside the range/);
    const lengthAt = clamp.indexOf("min(");
    assert.match(getPythonHover(clamp, lengthAt)?.markdown ?? "", /docs\.python\.org/);
  });

  it("reads doctests and builds heuristic cases without a key", async () => {
    const parsed = parseDoctests(">>> clamp(1, 0)\nTraceback (most recent call last):\nZeroDivisionError\n", "clamp");
    assert.equal(parsed.cases[0]?.assertion.kind, "throws");
    const fn = collectPythonFunctions(clamp)[0];
    assert.ok(fn);
    const plan = await buildPythonPlan({ fn, maxCases: 3, ai: null });
    assert.ok(plan.cases.some((testCase) => testCase.origin === "example" && testCase.assertion.kind === "equals"));
    assert.ok(plan.cases.some((testCase) => testCase.origin === "heuristic"));
    assert.equal(pythonHeuristic(["count"], 3)[1]?.args[0], 0);
  });

  it("runs doctests in python3 and reports a missing interpreter", async () => {
    const fn = collectPythonFunctions(clamp)[0];
    assert.ok(fn);
    const report = await executePython({
      code: clamp,
      functionName: "clamp",
      cases: fn.examples.map((example) => ({ ...example, origin: "example" as const })),
      perCaseTimeoutMs: 1000,
      fileName: "demo.py",
      line: 0,
      notes: [],
    });
    assert.equal(report.failed, 0);
    assert.equal(report.passed, 2);

    const missing = await executePython({
      code: clamp,
      functionName: "clamp",
      cases: [{ args: [], assertion: { kind: "no-throw" }, description: "call", origin: "heuristic" }],
      perCaseTimeoutMs: 500,
      fileName: "demo.py",
      line: 0,
      notes: [],
      command: "python-does-not-exist",
    });
    assert.match(missing.notes.join(" "), /not found/);
    assert.equal(missing.cases[0]?.status, "error");
  });

  it("stops a synchronous infinite loop", async () => {
    const report = await executePython({
      code: "def loop():\n    while True:\n        pass\n",
      functionName: "loop",
      cases: [{ args: [], assertion: { kind: "no-throw" }, description: "loops", origin: "heuristic" }],
      perCaseTimeoutMs: 400,
      fileName: "loop.py",
      line: 0,
      notes: [],
    });
    assert.equal(report.cases[0]?.status, "timeout");
  });
});

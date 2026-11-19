import assert from "node:assert/strict";
import * as vm from "node:vm";
import { describe, it } from "node:test";
import { decode, encode, formatValue } from "../src/runner/codec";
import { valuesEqual } from "../src/runner/compare";
import { formatRunReport } from "../src/runner/format";
import { judge } from "../src/runner/judge";
import { SANDBOX_PRELUDE } from "../src/runner/prelude";
import { executeCases } from "../src/runner/run";
import { prepareFile } from "../src/testgen/extract";
import { pickExpression } from "../src/testgen/invoke";
import { buildTestPlan } from "../src/testgen/plan";

describe("codec and comparison", () => {
  it("round-trips values the sandbox has to preserve", () => {
    const samples = [undefined, null, true, 0, -1, Number.NaN, Infinity, "a,b", { ok: true, items: [1, "x"] }];
    for (const sample of samples) {
      assert.equal(valuesEqual(decode(encode(sample)), sample), true, formatValue(sample));
    }
  });

  it("matches the sandbox prelude", () => {
    const encoded = encode({ count: undefined, items: [Number.NaN, "hi"] });
    const context = vm.createContext({
      JSON,
      BigInt,
      Number,
      Array,
      Object,
      WeakSet,
      Error,
      Date,
      String,
    });
    vm.runInContext(SANDBOX_PRELUDE, context);
    const decoded = vm.runInContext(`__cs_decode(JSON.parse(${JSON.stringify(JSON.stringify(encoded))}))`, context) as unknown;
    assert.equal(valuesEqual(decoded, decode(encoded)), true);
  });

  it("judges expected values, throws, and timeouts", () => {
    assert.equal(judge({ kind: "equals", expected: 5 }, { kind: "return", value: encode(5), durationMs: 1 }).status, "pass");
    assert.equal(judge({ kind: "equals", expected: 5 }, { kind: "return", value: encode(4), durationMs: 1 }).status, "fail");
    assert.equal(judge({ kind: "throws" }, { kind: "throw", error: encode(new Error("nope")), durationMs: 1 }).status, "pass");
    assert.equal(judge({ kind: "no-throw" }, { kind: "throw", error: encode(new Error("nope")), durationMs: 1 }).status, "fail");
    assert.equal(judge({ kind: "no-throw" }, { kind: "timeout", durationMs: 10 }).status, "timeout");
  });
});

describe("sandboxed runner", () => {
  it("passes, fails, and reports a thrown error", async () => {
    const report = await executeCases({
      code: "function add(a, b) { if (b === undefined) throw new Error('missing argument'); return a + b; }\n",
      pick: "add",
      cases: [
        { args: [2, 3], assertion: { kind: "equals", expected: 5 }, description: "adds", origin: "example" },
        { args: [2, 2], assertion: { kind: "equals", expected: 5 }, description: "wrong", origin: "example" },
        { args: [], assertion: { kind: "no-throw" }, description: "missing", origin: "heuristic" },
      ],
      perCaseTimeoutMs: 1000,
      functionName: "add",
      fileName: "math.js",
      line: 0,
      notes: [],
    });
    assert.deepEqual(
      report.cases.map((testCase) => testCase.status),
      ["pass", "fail", "fail"],
    );
    assert.match(report.cases[2]?.errorText ?? "", /missing argument/);
    assert.match(formatRunReport(report), /PASS/);
    assert.match(formatRunReport(report), /FAIL/);
  });

  it("runs an async function and preserves undefined arguments", async () => {
    const report = await executeCases({
      code: "async function echo(value) { return value; }\n",
      pick: "echo",
      cases: [
        { args: [undefined], assertion: { kind: "equals", expected: undefined }, description: "undefined", origin: "example" },
        { args: [{ ok: true }], assertion: { kind: "equals", expected: { ok: true } }, description: "object", origin: "example" },
      ],
      perCaseTimeoutMs: 1000,
      functionName: "echo",
      fileName: "echo.js",
      line: 0,
      notes: [],
    });
    assert.deepEqual(
      report.cases.map((testCase) => testCase.status),
      ["pass", "pass"],
    );
  });

  it("stops a synchronous infinite loop", { timeout: 15_000 }, async () => {
    const report = await executeCases({
      code: "function spin() { while (true) {} }\n",
      pick: "spin",
      cases: [{ args: [], assertion: { kind: "no-throw" }, description: "loop", origin: "heuristic" }],
      perCaseTimeoutMs: 400,
      functionName: "spin",
      fileName: "spin.js",
      line: 0,
      notes: [],
    });
    assert.equal(report.cases[0]?.status, "timeout");
  });

  it("runs @example cases for a TypeScript function", async () => {
    const source = [
      "/**",
      " * @param {number[]} nums",
      " * @example sum([1, 2, 3]) // => 6",
      " * @example sum([]) // => 0",
      " */",
      "export function sum(nums: number[]): number {",
      "  return nums.reduce((total, value) => total + value, 0);",
      "}",
      "",
    ].join("\n");
    const prepared = prepareFile(source, "sum.ts");
    const target = prepared.functions[0];
    assert.ok(target);
    const plan = await buildTestPlan({ target, fileNotes: prepared.notes, maxCases: 3, ai: null });
    const report = await executeCases({
      code: prepared.bundle,
      pick: pickExpression(target.invoke),
      cases: plan.cases,
      perCaseTimeoutMs: 1000,
      functionName: target.name,
      fileName: "sum.ts",
      line: target.lensLine,
      notes: plan.notes,
    });
    const examples = report.cases.filter((testCase) => testCase.origin === "example");
    assert.equal(examples.length, 2);
    assert.ok(examples.every((testCase) => testCase.status === "pass"), formatRunReport(report));
  });
});

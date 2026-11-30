import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeTestFile, renderSavedTests, testFileName, type SavedFunction } from "../src/testgen/save";

const clamp: SavedFunction = {
  name: "clamp",
  invoke: { kind: "function", name: "clamp" },
  cases: [
    { description: "inside the range", args: [5, 0, 10], assertion: { kind: "equals", expected: 5 } },
    { description: "rejects a bad call", args: [1, 0], assertion: { kind: "throws" } },
    { description: "accepts zero", args: [0, 0, 1], assertion: { kind: "no-throw" } },
    { description: "returns the list", args: [], assertion: { kind: "equals", expected: { ok: true } } },
  ],
};

describe("save tests", () => {
  it("names the test file beside the source", () => {
    assert.equal(testFileName("/work/examples/demo.js"), "demo.test.js");
    assert.equal(testFileName("/work/examples/demo.ts"), "demo.test.ts");
    assert.equal(testFileName("/work/examples/demo.tsx"), "demo.test.ts");
  });

  it("writes node:test and assert by default", () => {
    const rendered = renderSavedTests({ framework: "node", sourceFileName: "demo.js", typescript: false, fn: clamp });
    const file = mergeTestFile(undefined, rendered);
    assert.match(file, /require\("node:test"\)/);
    assert.match(file, /require\("node:assert\/strict"\)/);
    assert.match(file, /require\("\.\/demo\.js"\)/);
    assert.match(file, /assert\.equal\(clamp\(5, 0, 10\), 5\)/);
    assert.match(file, /assert\.throws\(\(\) => clamp\(1, 0\)\)/);
    assert.match(file, /assert\.doesNotThrow\(\(\) => clamp\(0, 0, 1\)\)/);
    assert.match(file, /assert\.deepEqual\(clamp\(\), \{ ok: true \}\)/);
    assert.match(file, /\/\/ code-sentinel:begin clamp/);
  });

  it("writes Jest and Vitest styles", () => {
    const jest = mergeTestFile(undefined, renderSavedTests({ framework: "jest", sourceFileName: "demo.ts", typescript: true, fn: clamp }));
    assert.match(jest, /expect\(clamp\(5, 0, 10\)\)\.toBe\(5\)/);
    assert.match(jest, /expect\(\(\) => clamp\(1, 0\)\)\.toThrow\(\)/);
    assert.equal(jest.includes("node:test"), false);
    assert.match(jest, /from "\.\/demo"/);

    const vitest = mergeTestFile(undefined, renderSavedTests({ framework: "vitest", sourceFileName: "demo.js", typescript: false, fn: clamp }));
    assert.match(vitest, /from "vitest"/);
    assert.match(vitest, /expect\(clamp\(\)\)\.toEqual\(\{ ok: true \}\)/);
  });

  it("replaces one function's block and keeps another", () => {
    const first = mergeTestFile(undefined, renderSavedTests({ framework: "node", sourceFileName: "demo.js", typescript: false, fn: clamp }));
    const other: SavedFunction = {
      name: "sum",
      invoke: { kind: "function", name: "sum" },
      cases: [{ description: "adds", args: [1, 2], assertion: { kind: "equals", expected: 3 } }],
    };
    const both = mergeTestFile(first, renderSavedTests({ framework: "node", sourceFileName: "demo.js", typescript: false, fn: other }));
    assert.match(both, /require\("\.\/demo\.js"\)/);
    assert.match(both, /code-sentinel:begin clamp/);
    assert.match(both, /code-sentinel:begin sum/);
    assert.match(both, /sum\(1, 2\)/);

    const updated: SavedFunction = { ...clamp, cases: [clamp.cases[0]!] };
    const replaced = mergeTestFile(both, renderSavedTests({ framework: "node", sourceFileName: "demo.js", typescript: false, fn: updated }));
    assert.equal(replaced.includes("rejects a bad call"), false);
    assert.match(replaced, /inside the range/);
    assert.match(replaced, /code-sentinel:begin sum/);
  });

  it("calls class and object methods through their binding", () => {
    const method = renderSavedTests({
      framework: "node",
      sourceFileName: "demo.js",
      typescript: false,
      fn: {
        name: "Box.id",
        invoke: { kind: "instance-method", className: "Box", methodName: "id" },
        cases: [{ description: "id", args: [], assertion: { kind: "equals", expected: 1 } }],
      },
    });
    assert.match(method.block, /new Box\(\)\.id\(\)/);
    assert.match(method.importLine, /\{ Box \}/);
  });
});

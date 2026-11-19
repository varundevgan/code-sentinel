import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseExamples } from "../src/testgen/examples";
import { tryParseArguments, tryParseLiteral } from "../src/testgen/literals";

const jsdoc = `
/**
 * @example add(2, 3) // => 5
 * @example add("a,b", 1) // => "a,b1"
 * @example add(0, -1) // => -1
 * @example sum([1, 2]) // => 3
 * @example make({ ok: true }) // => { ok: true }
 * @example divide(1, 0) // throws
 * @example
 * greet('hi') // => "hi"
 * @example add(notALiteral, 1) // => 2
 */
`;

describe("example literals", () => {
  it("parses nested literals", () => {
    const parsed = tryParseArguments(' "a,b", [1, { ok: true }], null, undefined ');
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.deepEqual(parsed.value, ["a,b", [1, { ok: true }], null, undefined]);
    }
    const objectValue = tryParseLiteral("{ name: 'Ada', n: -2 }");
    assert.equal(objectValue.ok, true);
    if (objectValue.ok) assert.deepEqual(objectValue.value, { name: "Ada", n: -2 });
  });

  it("rejects non-literals", () => {
    const parsed = tryParseLiteral("2 + 3");
    assert.equal(parsed.ok, false);
  });

  it("reads @example lines for the named function", () => {
    const add = parseExamples(["add"], jsdoc);
    assert.equal(add.cases.length, 3);
    assert.deepEqual(add.cases[0]?.args, [2, 3]);
    assert.deepEqual(add.cases[0]?.assertion, { kind: "equals", expected: 5 });
    assert.deepEqual(add.cases[1]?.args, ["a,b", 1]);
    assert.deepEqual(add.cases[2]?.assertion, { kind: "equals", expected: -1 });
    assert.ok(add.notes.some((note) => note.includes("notALiteral")));

    const sum = parseExamples(["sum"], jsdoc);
    assert.equal(sum.cases.length, 1);
    assert.deepEqual(sum.cases[0]?.args, [[1, 2]]);

    const make = parseExamples(["make"], jsdoc);
    assert.deepEqual(make.cases[0]?.assertion, { kind: "equals", expected: { ok: true } });

    const divide = parseExamples(["divide"], jsdoc);
    assert.equal(divide.cases[0]?.assertion.kind, "throws");

    const greet = parseExamples(["greet"], jsdoc);
    assert.deepEqual(greet.cases[0]?.args, ["hi"]);
    assert.deepEqual(greet.cases[0]?.assertion, { kind: "equals", expected: "hi" });
  });
});

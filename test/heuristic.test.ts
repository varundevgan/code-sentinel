import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { prepareFile } from "../src/testgen/extract";
import { generateHeuristicCases } from "../src/testgen/heuristic";
import type { ParamInfo } from "../src/types";

function param(overrides: Partial<ParamInfo> & Pick<ParamInfo, "name">): ParamInfo {
  return { optional: false, rest: false, ...overrides };
}

describe("heuristic test generator", () => {
  it("uses zero, negative, and positive values for numbers", () => {
    const cases = generateHeuristicCases([param({ name: "count", typeText: "number" })], 6);
    const args = cases.map((testCase) => testCase.args);
    assert.ok(args.some((value) => value[0] === 0));
    assert.ok(args.some((value) => value[0] === -1));
    assert.ok(args.some((value) => value[0] === 1));
    assert.ok(cases.every((testCase) => testCase.assertion.kind === "no-throw" && testCase.origin === "heuristic"));
  });

  it("uses an empty string for text and booleans for flags", () => {
    const labels = generateHeuristicCases([param({ name: "label", typeText: "string" })], 6);
    assert.ok(labels.some((testCase) => testCase.args[0] === ""));
    const flags = generateHeuristicCases([param({ name: "isReady" })], 6);
    assert.deepEqual(flags.map((testCase) => testCase.args[0]).sort(), [false, true]);
  });

  it("uses empty collections for arrays and objects", () => {
    const lists = generateHeuristicCases([param({ name: "items", typeText: "number[]" })], 6);
    assert.ok(lists.some((testCase) => Array.isArray(testCase.args[0]) && testCase.args[0].length === 0));
    assert.ok(lists.every((testCase) => Array.isArray(testCase.args[0])));
    const options = generateHeuristicCases([param({ name: "options" })], 4);
    assert.deepEqual(options[0]?.args, [{}]);
  });

  it("calls a function that has no parameters once", () => {
    const cases = generateHeuristicCases([], 6);
    assert.equal(cases.length, 1);
    assert.deepEqual(cases[0]?.args, []);
  });

  it("respects the case cap and omits optional trailing parameters", () => {
    const capped = generateHeuristicCases([param({ name: "count", typeText: "number" })], 1);
    assert.equal(capped.length, 1);
    const optional = generateHeuristicCases(
      [param({ name: "count", typeText: "number" }), param({ name: "label", typeText: "string", optional: true })],
      8,
    );
    assert.ok(optional.some((testCase) => testCase.args.length === 1));
  });

  it("spreads rest parameters instead of passing one nested array", () => {
    const cases = generateHeuristicCases([param({ name: "nums", typeText: "number[]", rest: true })], 6);
    assert.ok(cases.some((testCase) => testCase.args.length === 0));
    assert.ok(cases.every((testCase) => testCase.args.every((arg) => typeof arg === "number")));
  });

  it("reads JSDoc parameter types from the function", () => {
    const prepared = prepareFile("/**\n * @param {string} name\n */\nfunction greet(name) { return name; }\n", "greet.js");
    assert.equal(prepared.functions[0]?.params[0]?.typeText, "string");
    const cases = generateHeuristicCases(prepared.functions[0]!.params, 6);
    assert.ok(cases.some((testCase) => testCase.args[0] === ""));
  });
});

import * as path from "node:path";
import { formatValue } from "../runner/codec";
import type { InvokeSpec, TestAssertion } from "../types";

export type TestFramework = "node" | "jest" | "vitest";

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

export interface SavedCase {
  description: string;
  args: unknown[];
  assertion: TestAssertion;
}

export interface SavedFunction {
  name: string;
  invoke: InvokeSpec;
  cases: SavedCase[];
}

export interface RenderedTests {
  header: string;
  importLine: string;
  binding: string;
  block: string;
}

export function testFramework(value: unknown): TestFramework {
  return value === "jest" || value === "vitest" ? value : "node";
}

/** `<name>.test.js` or `<name>.test.ts` beside the source file. */
export function testFileName(sourceFileName: string): string {
  const extension = path.extname(sourceFileName);
  const base = path.basename(sourceFileName, extension) || "source";
  const outExtension = extension === ".ts" || extension === ".tsx" ? ".ts" : ".js";
  return `${base}.test${outExtension}`;
}

export function renderSavedTests(input: { framework: TestFramework; sourceFileName: string; typescript: boolean; fn: SavedFunction }): RenderedTests {
  const binding = bindingName(input.fn.invoke);
  const specifier = moduleSpecifier(input.sourceFileName, input.framework, input.typescript);
  const importLine = importBinding(input.framework, input.typescript, binding, specifier);
  const header = [runtimeHeader(input.framework, input.typescript), importLine].filter(Boolean).join("\n");
  const tests = input.fn.cases.map((testCase) => renderCase(input.framework, input.fn.invoke, testCase));
  const block = [`// code-sentinel:begin ${safeMarker(input.fn.name)}`, ...tests, `// code-sentinel:end ${safeMarker(input.fn.name)}`].join("\n");
  return { header, importLine, binding, block };
}

export function mergeTestFile(existing: string | undefined, rendered: RenderedTests): string {
  const block = rendered.block.trim();
  if (!existing || !existing.trim()) return `${rendered.header.trim()}\n\n${block}\n`;

  let next = existing;
  if (!new RegExp(`\\b${escapeRegExp(rendered.binding)}\\b`).test(next)) {
    next = `${rendered.importLine}\n${next}`;
  }
  const begin = `// code-sentinel:begin ${markerOf(block)}`;
  const end = `// code-sentinel:end ${markerOf(block)}`;
  const startIdx = next.indexOf(begin);
  const endIdx = next.indexOf(end);
  if (startIdx >= 0 && endIdx > startIdx) {
    const after = next.slice(endIdx + end.length).replace(/^\n/, "");
    return `${next.slice(0, startIdx)}${block}\n${after}`.replace(/\n{3,}/g, "\n\n");
  }
  return `${next.replace(/\s*$/, "")}\n\n${block}\n`;
}

function markerOf(block: string): string {
  const match = /^\/\/ code-sentinel:begin (.+)$/m.exec(block);
  return match?.[1] ?? "";
}

function renderCase(framework: TestFramework, invoke: InvokeSpec, testCase: SavedCase): string {
  const call = `${callTarget(invoke)}(${testCase.args.map((arg) => formatValue(arg)).join(", ")})`;
  const title = JSON.stringify(testCase.description.replace(/\s+/g, " ").trim().slice(0, 120) || "passing case");
  const body = assertionLine(framework, call, testCase.assertion);
  return `test(${title}, () => {\n${body}\n});`;
}

function assertionLine(framework: TestFramework, call: string, assertion: TestAssertion): string {
  const deep = assertion.kind === "equals" && assertion.expected !== null && typeof assertion.expected === "object";
  if (framework === "node") {
    if (assertion.kind === "throws") return `  assert.throws(() => ${call});`;
    if (assertion.kind === "no-throw") return `  assert.doesNotThrow(() => ${call});`;
    if (deep) return `  assert.deepEqual(${call}, ${formatValue(assertion.expected)});`;
    return `  assert.equal(${call}, ${formatValue(assertion.expected)});`;
  }
  if (assertion.kind === "throws") return `  expect(() => ${call}).toThrow();`;
  if (assertion.kind === "no-throw") return `  expect(() => ${call}).not.toThrow();`;
  if (deep) return `  expect(${call}).toEqual(${formatValue(assertion.expected)});`;
  return `  expect(${call}).toBe(${formatValue(assertion.expected)});`;
}

function callTarget(invoke: InvokeSpec): string {
  switch (invoke.kind) {
    case "function":
      return invoke.name;
    case "static-method":
      return `${invoke.className}.${invoke.methodName}`;
    case "instance-method":
      return `new ${invoke.className}().${invoke.methodName}`;
    case "object-method":
      return `${invoke.objectName}.${invoke.methodName}`;
  }
}

function bindingName(invoke: InvokeSpec): string {
  const name = invoke.kind === "function" ? invoke.name : invoke.kind === "object-method" ? invoke.objectName : invoke.className;
  if (!IDENTIFIER.test(name)) throw new Error(`Cannot import "${name}" into a test file.`);
  return name;
}

function moduleSpecifier(sourceFileName: string, framework: TestFramework, typescript: boolean): string {
  const extension = path.extname(sourceFileName);
  const base = path.basename(sourceFileName, extension) || "source";
  if (framework === "node" && !typescript) return `./${base}${extension || ".js"}`;
  return `./${base}`;
}

function runtimeHeader(framework: TestFramework, typescript: boolean): string {
  if (framework === "vitest") return `import { expect, test } from "vitest";`;
  if (framework === "jest") return "";
  if (typescript) return `import test from "node:test";\nimport assert from "node:assert/strict";`;
  return `const { test } = require("node:test");\nconst assert = require("node:assert/strict");`;
}

function importBinding(framework: TestFramework, typescript: boolean, binding: string, specifier: string): string {
  if (framework === "node" && !typescript) return `const { ${binding} } = require(${JSON.stringify(specifier)});`;
  return `import { ${binding} } from ${JSON.stringify(specifier)};`;
}

function safeMarker(name: string): string {
  return name.replace(/\s+/g, " ").trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

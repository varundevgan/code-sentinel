import type { ExampleCase } from "../types";

export function parseDoctests(docstring: string, functionName: string): { cases: ExampleCase[]; notes: string[] } {
  const lines = docstring.split(/\r?\n/);
  const cases: ExampleCase[] = [];
  const notes: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index]?.trim() ?? "";
    if (!trimmed.startsWith(">>>")) continue;
    let statement = trimmed.slice(3).trim();
    while (index + 1 < lines.length && (lines[index + 1]?.trim().startsWith("...") ?? false)) {
      index += 1;
      statement += ` ${lines[index]?.trim().slice(3).trim() ?? ""}`;
    }
    const expected: string[] = [];
    while (index + 1 < lines.length) {
      const next = lines[index + 1]?.trim() ?? "";
      if (!next || next.startsWith(">>>") || next.startsWith("...")) break;
      expected.push(next);
      index += 1;
    }
    const call = parseCall(statement);
    if (!call || call.name !== functionName) {
      notes.push(`Skipped doctest that is not a direct call to ${functionName}.`);
      continue;
    }
    const output = expected.join("\n");
    if (output.startsWith("Traceback")) {
      cases.push({ args: call.args, assertion: { kind: "throws" }, raw: statement, description: "doctest expects an exception" });
      continue;
    }
    if (!output) {
      cases.push({ args: call.args, assertion: { kind: "no-throw" }, raw: statement, description: "doctest call" });
      continue;
    }
    const literal = parsePythonLiteral(output);
    if (!literal.ok || literal.rest.trim()) {
      notes.push(`Could not read the doctest result ${output}.`);
      continue;
    }
    cases.push({ args: call.args, assertion: { kind: "equals", expected: literal.value }, raw: statement, description: `doctest ${statement}` });
  }
  return { cases, notes };
}

export function parseCall(statement: string): { name: string; args: unknown[] } | undefined {
  const match = /^([A-Za-z_]\w*)\s*\(/.exec(statement.trim());
  if (!match) return undefined;
  const open = statement.indexOf("(");
  const inside = readCall(statement, open);
  if (inside === undefined) return undefined;
  const args: unknown[] = [];
  for (const part of splitTopLevel(inside)) {
    if (!part.trim()) continue;
    const literal = parsePythonLiteral(part.trim());
    if (!literal.ok || literal.rest.trim()) return undefined;
    args.push(literal.value);
  }
  return { name: match[1] ?? "", args };
}

export function parsePythonLiteral(text: string): { ok: true; value: unknown; rest: string } | { ok: false } {
  const parsed = parseValue(text.trimStart());
  if (!parsed) return { ok: false };
  return { ok: true, value: parsed.value, rest: parsed.rest };
}

function parseValue(text: string): { value: unknown; rest: string } | undefined {
  if (text.startsWith("None")) return { value: null, rest: text.slice(4) };
  if (text.startsWith("True")) return { value: true, rest: text.slice(4) };
  if (text.startsWith("False")) return { value: false, rest: text.slice(5) };
  const number = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text);
  if (number) return { value: Number(number[0]), rest: text.slice(number[0].length) };
  if (text.startsWith("'") || text.startsWith('"')) return parseString(text);
  if (text.startsWith("[")) return parseList(text);
  if (text.startsWith("{")) return parseDict(text);
  return undefined;
}

function parseString(text: string): { value: unknown; rest: string } | undefined {
  const quote = text[0];
  if (!quote) return undefined;
  let value = "";
  for (let index = 1; index < text.length; index += 1) {
    const character = text[index];
    if (character === "\\") {
      value += text[index + 1] ?? "";
      index += 1;
      continue;
    }
    if (character === quote) return { value, rest: text.slice(index + 1) };
    value += character;
  }
  return undefined;
}

function parseList(text: string): { value: unknown; rest: string } | undefined {
  const values: unknown[] = [];
  let rest = text.slice(1).trimStart();
  if (rest.startsWith("]")) return { value: values, rest: rest.slice(1) };
  while (rest.length > 0) {
    const item = parseValue(rest);
    if (!item) return undefined;
    values.push(item.value);
    rest = item.rest.trimStart();
    if (rest.startsWith(",")) {
      rest = rest.slice(1).trimStart();
      continue;
    }
    if (rest.startsWith("]")) return { value: values, rest: rest.slice(1) };
    return undefined;
  }
  return undefined;
}

function parseDict(text: string): { value: unknown; rest: string } | undefined {
  const value: Record<string, unknown> = {};
  let rest = text.slice(1).trimStart();
  if (rest.startsWith("}")) return { value, rest: rest.slice(1) };
  while (rest.length > 0) {
    const key = parseValue(rest);
    if (!key || (typeof key.value !== "string" && typeof key.value !== "number")) return undefined;
    rest = key.rest.trimStart();
    if (!rest.startsWith(":")) return undefined;
    const item = parseValue(rest.slice(1).trimStart());
    if (!item) return undefined;
    value[String(key.value)] = item.value;
    rest = item.rest.trimStart();
    if (rest.startsWith(",")) {
      rest = rest.slice(1).trimStart();
      continue;
    }
    if (rest.startsWith("}")) return { value, rest: rest.slice(1) };
    return undefined;
  }
  return undefined;
}

function readCall(statement: string, open: number): string | undefined {
  let depth = 0;
  let quote: string | undefined;
  for (let index = open; index < statement.length; index += 1) {
    const character = statement[index];
    if (quote) {
      if (character === "\\") {
        index += 1;
        continue;
      }
      if (character === quote) quote = undefined;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (character === "(") depth += 1;
    if (character === ")") {
      depth -= 1;
      if (depth === 0) return statement.slice(open + 1, index);
    }
  }
  return undefined;
}

function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let current = "";
  let depth = 0;
  let quote: string | undefined;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quote) {
      current += character;
      if (character === "\\") {
        current += text[index + 1] ?? "";
        index += 1;
      } else if (character === quote) quote = undefined;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      current += character;
      continue;
    }
    if (character === "(" || character === "[" || character === "{") depth += 1;
    if (character === ")" || character === "]" || character === "}") depth -= 1;
    if (character === "," && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

import type { ExampleCase } from "../types";
import { tryParseArguments, tryParseLiteral } from "./literals";

export interface ExampleParse {
  cases: ExampleCase[];
  notes: string[];
}

/**
 * Reads `@example name(args) // => value` and `@example name(args) // throws`
 * lines from a JSDoc block. Expected values must be literals, not expressions.
 */
export function parseExamples(acceptedNames: readonly string[], jsdoc: string): ExampleParse {
  const accepted = new Set(acceptedNames);
  const lines = jsdocLines(jsdoc);
  const cases: ExampleCase[] = [];
  const notes: string[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    let body = "";
    if (line === "@example") {
      const next = lines[index + 1];
      if (!next || next.startsWith("@")) continue;
      body = next;
      index += 1;
    } else if (line.startsWith("@example ")) {
      body = line.slice("@example ".length).trim();
    } else {
      continue;
    }

    const parsed = parseExampleBody(body, accepted);
    if (parsed.ok) cases.push(parsed.example);
    else notes.push(parsed.note);
  }

  return { cases, notes };
}

function parseExampleBody(body: string, accepted: Set<string>): { ok: true; example: ExampleCase } | { ok: false; note: string } {
  const header = /^([A-Za-z_$][\w$]*)\s*(?:\.\s*([A-Za-z_$][\w$]*))?\s*\(/.exec(body);
  if (!header) {
    return { ok: false, note: `Could not read @example \`${trimNote(body)}\`. Use name(arguments) // => expected.` };
  }
  const called = header[2] ? `${header[1]}.${header[2]}` : header[1] ?? "";
  if (!accepted.has(called) && !(header[1] && accepted.has(header[1]))) {
    return { ok: false, note: `Skipped @example for \`${called}\` because it does not call this function.` };
  }
  const open = header[0].length - 1;
  const close = findMatchingParen(body, open);
  if (close < 0) return { ok: false, note: `Could not find the end of the call in \`${trimNote(body)}\`.` };

  const argsResult = tryParseArguments(body.slice(open + 1, close));
  if (!argsResult.ok) {
    return { ok: false, note: `Could not parse the arguments in \`${trimNote(body)}\`: ${argsResult.error}` };
  }

  const tail = parseTail(body.slice(close + 1));
  if (tail.kind === "bad") {
    return { ok: false, note: `Could not read the expected result in \`${trimNote(body)}\`. Use // => value or // throws.` };
  }
  if (tail.kind === "equals") {
    const expected = tryParseLiteral(tail.raw);
    if (!expected.ok) {
      return { ok: false, note: `The expected value in \`${trimNote(body)}\` must be a literal (${expected.error}).` };
    }
    return {
      ok: true,
      example: {
        args: argsResult.value,
        assertion: { kind: "equals", expected: expected.value },
        raw: body.trim(),
        description: body.trim(),
      },
    };
  }
  if (tail.kind === "throws") {
    return {
      ok: true,
      example: {
        args: argsResult.value,
        assertion: { kind: "throws" },
        raw: body.trim(),
        description: body.trim(),
      },
    };
  }
  return {
    ok: true,
    example: {
      args: argsResult.value,
      assertion: { kind: "no-throw" },
      raw: body.trim(),
      description: body.trim(),
    },
  };
}

function parseTail(rest: string): { kind: "none" } | { kind: "throws" } | { kind: "equals"; raw: string } | { kind: "bad" } {
  const trimmed = rest.trim();
  if (!trimmed) return { kind: "none" };
  if (/^(?:\/\/\s*)?throws\b/i.test(trimmed)) return { kind: "throws" };
  const equals = /^(?:\/\/\s*)?(?:=>|→|->)\s*([\s\S]+)$/.exec(trimmed);
  if (equals?.[1]) return { kind: "equals", raw: equals[1].trim() };
  return { kind: "bad" };
}

function findMatchingParen(source: string, openIndex: number): number {
  let depth = 0;
  let quote: string | undefined;
  for (let index = openIndex; index < source.length; index += 1) {
    const ch = source[index];
    if (quote) {
      if (ch === "\\") {
        index += 1;
        continue;
      }
      if (ch === quote) quote = undefined;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function jsdocLines(jsdoc: string): string[] {
  return jsdoc
    .replace(/^\/\*\*?/, "")
    .replace(/\*\/\s*$/, "")
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*\*\s?/, "").trim())
    .filter(Boolean);
}

function trimNote(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 80 ? `${clean.slice(0, 77)}...` : clean;
}

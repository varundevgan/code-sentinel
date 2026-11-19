import type { AnalysisDiagnostic, ExampleCase } from "../types";
import { parseDoctests } from "./doctest";

export interface ComplexityThresholds {
  maxLines: number;
  maxCyclomatic: number;
  maxDepth: number;
}

export interface PyFunction {
  name: string;
  async: boolean;
  start: number;
  end: number;
  nameStart: number;
  line: number;
  indent: number;
  params: string[];
  signature: string;
  docstring: string;
  source: string;
  examples: ExampleCase[];
  exampleNotes: string[];
}

interface Line {
  number: number;
  start: number;
  text: string;
  indent: number;
}

export function collectPythonFunctions(source: string): PyFunction[] {
  const lines = splitLines(source);
  const headers: Array<{ line: number; name: string; async: boolean; params: string[]; signature: string; headerEnd: number }> = [];
  for (let index = 0; index < lines.length; index += 1) {
    const header = readHeader(source, lines, index);
    if (!header) continue;
    headers.push(header);
    index = header.headerEnd;
  }
  return headers.map((header) => {
    const defLine = lines[header.line];
    if (!defLine) throw new Error("missing def line");
    const endLine = bodyEnd(lines, header.headerEnd, defLine.indent);
    const start = defLine.start;
    const end = endLine + 1 < lines.length ? lines[endLine + 1]!.start : source.length;
    const sourceText = source.slice(start, end).replace(/\s+$/, "");
    const docstring = readDocstring(source, lines, header.headerEnd, end);
    const parsed = parseDoctests(docstring, header.name);
    const nameStart = defLine.start + defLine.text.indexOf(header.name);
    return {
      name: header.name,
      async: header.async,
      start,
      end: start + sourceText.length,
      nameStart: nameStart >= defLine.start ? nameStart : defLine.start,
      line: defLine.number,
      indent: defLine.indent,
      params: header.params,
      signature: header.signature,
      docstring,
      source: sourceText,
      examples: parsed.cases,
      exampleNotes: parsed.notes,
    };
  });
}

export function collectPythonComplexity(source: string, thresholds: ComplexityThresholds): AnalysisDiagnostic[] {
  const lines = splitLines(source);
  const functions = collectPythonFunctions(source);
  const unit = indentUnit(lines);
  const diagnostics: AnalysisDiagnostic[] = [];
  for (const fn of functions) {
    const nested = functions.filter((other) => other !== fn && other.start >= fn.start && other.end <= fn.end && other.indent > fn.indent);
    const own = lines.filter((line) => {
      const offset = line.start;
      if (offset < fn.start || offset >= fn.end) return false;
      return !nested.some((inner) => offset >= inner.start && offset < inner.end);
    });
    const length = lineNumberAt(source, Math.max(fn.start, fn.end - 1)) - lineNumberAt(source, fn.start) + 1;
    let cyclomatic = 1;
    let depth = 0;
    for (const line of own) {
      if (line.indent < 0) continue;
      cyclomatic += decisionPoints(stripStrings(line.text));
      const level = Math.max(0, Math.round((line.indent - fn.indent) / unit) - 1);
      if (level > depth) depth = level;
    }
    const anchor = { start: fn.nameStart, length: Math.max(1, fn.name.length) };
    if (length > thresholds.maxLines) {
      diagnostics.push(warning(anchor, "complexity-length", `${fn.name} is ${length} lines long (limit ${thresholds.maxLines}). Split it into smaller functions that each do one thing.`));
    }
    if (cyclomatic > thresholds.maxCyclomatic) {
      diagnostics.push(warning(anchor, "complexity-cyclomatic", `${fn.name} has cyclomatic complexity ${cyclomatic} (limit ${thresholds.maxCyclomatic}). Extract each branch into its own function.`));
    }
    if (depth > thresholds.maxDepth) {
      diagnostics.push(warning(anchor, "complexity-depth", `${fn.name} nests ${depth} levels deep (limit ${thresholds.maxDepth}). Return early, or move the inner block into a helper.`));
    }
  }
  return diagnostics;
}

export function collectPythonSecurity(source: string): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  const seen = new Set<number>();
  const flag = (start: number, length: number, code: string, message: string): void => {
    if (seen.has(start)) return;
    seen.add(start);
    diagnostics.push({ message, severity: "warning", code, start, length: Math.max(1, length) });
  };

  for (const call of findCalls(source)) {
    if (call.kind === "eval") {
      flag(call.start, call.name.length, "security-eval", `${call.name}() runs a string as code. Call a real function, or parse structured data instead.`);
    } else if (call.concatenated && (call.kind === "system" || call.shell)) {
      flag(call.start, call.name.length, "security-exec", "This shell command is built with string concatenation. Pass an argument list to subprocess.run without shell=True.");
    }
  }

  for (const literal of findStrings(source)) {
    if (PLACEHOLDER.test(literal.text)) continue;
    if (SECRET_PATTERNS.some((pattern) => pattern.test(literal.text))) {
      flag(literal.start, literal.length, "security-secret", "This looks like a hard-coded API key or token. Read it from the environment.");
      continue;
    }
    if (literal.assignedTo && SENSITIVE_NAME.test(literal.assignedTo) && isHighEntropy(literal.text)) {
      flag(literal.start, literal.length, "security-secret", `This high-entropy string is assigned to ${literal.assignedTo}. Don't commit a password, token, or key.`);
    }
  }
  return diagnostics;
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}\b/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z\-_]{20,}\b/,
];
const PLACEHOLDER = /^(?:password|secret|token|changeme|change-me|your[-_ ]?api[-_ ]?key|xxx+|todo|placeholder|example|test|dummy)$/i;
const SENSITIVE_NAME = /(api[_-]?key|secret|token|password|passwd|credential)/i;

function warning(anchor: { start: number; length: number }, code: string, message: string): AnalysisDiagnostic {
  return { message, severity: "warning", code, start: anchor.start, length: anchor.length };
}

function splitLines(source: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  const parts = source.split("\n");
  parts.forEach((text, number) => {
    const blank = text.trim() === "" || /^\s*#/.test(text);
    lines.push({ number, start, text, indent: blank ? -1 : measureIndent(text) });
    start += text.length + 1;
  });
  return lines;
}

function measureIndent(text: string): number {
  let width = 0;
  for (const character of text) {
    if (character === " ") width += 1;
    else if (character === "\t") width += 4;
    else break;
  }
  return width;
}

function readHeader(source: string, lines: Line[], index: number): { line: number; name: string; async: boolean; params: string[]; signature: string; headerEnd: number } | undefined {
  const line = lines[index];
  if (!line || line.indent < 0) return undefined;
  const match = /^(async\s+)?def\s+([A-Za-z_]\w*)\s*\(/.exec(line.text.trimStart());
  if (!match || match.index === undefined) return undefined;
  const open = line.start + line.text.indexOf("(");
  const close = matchParen(source, open, index, lines);
  if (!close) return undefined;
  const params = paramNames(close.inside);
  const signature = close.signature.trim();
  return { line: index, name: match[2] ?? "", async: Boolean(match[1]), params, signature, headerEnd: close.line };
}

function matchParen(source: string, open: number, lineIndex: number, lines: Line[]): { inside: string; signature: string; line: number } | undefined {
  let depth = 0;
  let quote: "'" | '"' | undefined;
  let triple = false;
  for (let index = open; index < source.length; index += 1) {
    const character = source[index];
    const next = source.slice(index, index + 3);
    if (quote) {
      if (triple && next === quote.repeat(3)) {
        quote = undefined;
        triple = false;
        index += 2;
        continue;
      }
      if (!triple && character === "\\") {
        index += 1;
        continue;
      }
      if (!triple && character === quote) quote = undefined;
      continue;
    }
    if (next === '"""' || next === "'''") {
      quote = next[0] as "'" | '"';
      triple = true;
      index += 2;
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      continue;
    }
    if (character === "(") depth += 1;
    if (character === ")") {
      depth -= 1;
      if (depth === 0) {
        const after = source.slice(index + 1);
        const colon = /^\s*:/.exec(after);
        if (!colon) return undefined;
        const end = index + 1 + colon[0].length;
        let line = lineIndex;
        for (let itemIndex = lineIndex; itemIndex < lines.length; itemIndex += 1) {
          const nextStart = lines[itemIndex + 1]?.start ?? Number.POSITIVE_INFINITY;
          if (nextStart > end) {
            line = itemIndex;
            break;
          }
        }
        return { inside: source.slice(open + 1, index), signature: source.slice(lines[lineIndex]!.start, end), line };
      }
    }
  }
  return undefined;
}

function paramNames(inside: string): string[] {
  return splitCommas(inside)
    .map((part) => part.trim().replace(/^\*+/, "").split(/[:=]/)[0]?.trim() ?? "")
    .filter((name) => /^[A-Za-z_]\w*$/.test(name) && name !== "self" && name !== "cls");
}

function splitCommas(text: string): string[] {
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
        continue;
      }
      if (character === quote) quote = undefined;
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

function bodyEnd(lines: Line[], headerEnd: number, defIndent: number): number {
  let end = headerEnd;
  for (let index = headerEnd + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) break;
    if (line.indent < 0) {
      end = index;
      continue;
    }
    if (line.indent <= defIndent) break;
    end = index;
  }
  return end;
}

function readDocstring(source: string, lines: Line[], headerEnd: number, end: number): string {
  const region = source.slice(lines[headerEnd] ? sourceIndexAfterHeader(lines, headerEnd) : 0, end);
  const match = /^\s*(?:[rRuUfFbB]{0,2})?("""|'''|"|')([\s\S]*?)\1/.exec(region);
  if (!match) return "";
  return (match[2] ?? "").trim();
}

function sourceIndexAfterHeader(lines: Line[], headerEnd: number): number {
  const line = lines[headerEnd];
  if (!line) return 0;
  const colon = line.text.lastIndexOf(":");
  return line.start + (colon >= 0 ? colon + 1 : line.text.length);
}

function indentUnit(lines: Line[]): number {
  let previous = 0;
  let unit = 4;
  for (const line of lines) {
    if (line.indent < 0) continue;
    if (line.indent > previous) unit = Math.min(unit, line.indent - previous);
    previous = line.indent;
  }
  return unit > 0 ? unit : 4;
}

function decisionPoints(code: string): number {
  const keywords = code.match(/\b(if|elif|for|while|except|case)\b/g)?.length ?? 0;
  const logic = code.match(/\b(and|or)\b/g)?.length ?? 0;
  return keywords + logic;
}

function stripStrings(text: string): string {
  return text.replace(/("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g, "''");
}

function lineNumberAt(source: string, offset: number): number {
  let line = 0;
  for (let index = 0; index < offset && index < source.length; index += 1) {
    if (source[index] === "\n") line += 1;
  }
  return line;
}

interface FoundCall {
  kind: "eval" | "system" | "subprocess";
  name: string;
  start: number;
  concatenated: boolean;
  shell: boolean;
}

function findCalls(source: string): FoundCall[] {
  const calls: FoundCall[] = [];
  const pattern = /\b(eval|exec)\s*\(|\bos\.system\s*\(|\bsubprocess\.(?:run|call|Popen|check_output|check_call)\s*\(/g;
  for (const span of codeSpans(source)) {
    pattern.lastIndex = 0;
    let match = pattern.exec(span.text);
    while (match) {
      const text = match[0];
      const start = span.start + match.index;
      const open = start + text.lastIndexOf("(");
      const inside = readBalanced(source, open);
      const kind = text.startsWith("eval") || text.startsWith("exec") ? "eval" : text.startsWith("os.system") ? "system" : "subprocess";
      const name = text.slice(0, text.lastIndexOf("(")).trim();
      calls.push({
        kind,
        name,
        start,
        concatenated: inside ? isConcatenated(inside) : false,
        shell: inside ? /shell\s*=\s*True/.test(stripStrings(inside)) : false,
      });
      match = pattern.exec(span.text);
    }
  }
  return calls;
}

function isConcatenated(inside: string): boolean {
  const stripped = stripStrings(inside);
  if (stripped.includes("+")) return true;
  return /\bf(?:"""|'''|"|')/.test(inside) && /\{/.test(inside);
}

function readBalanced(source: string, open: number): string | undefined {
  let depth = 0;
  let quote: string | undefined;
  for (let index = open; index < source.length; index += 1) {
    const character = source[index];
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
      if (depth === 0) return source.slice(open + 1, index);
    }
  }
  return undefined;
}

interface FoundString {
  text: string;
  start: number;
  length: number;
  assignedTo?: string;
}

function findStrings(source: string): FoundString[] {
  const found: FoundString[] = [];
  const pattern = /([rRuUfFbB]{0,2})("""|'''|("|'))/g;
  let match = pattern.exec(source);
  while (match) {
    const quote = match[2] ?? "";
    const from = match.index + match[0].length;
    const end = source.indexOf(quote, from);
    if (end < 0) break;
    const text = source.slice(from, end);
    const start = match.index;
    const before = source.slice(Math.max(0, start - 80), start);
    const assigned = /([A-Za-z_]\w*)\s*=\s*$/.exec(before) ?? /["']([A-Za-z_]\w*)["']\s*:\s*$/.exec(before);
    found.push({ text, start, length: end + quote.length - start, assignedTo: assigned?.[1] });
    pattern.lastIndex = end + quote.length;
    match = pattern.exec(source);
  }
  return found;
}

function codeSpans(source: string): Array<{ start: number; text: string }> {
  const masked = source
    .replace(/([rRuUfFbB]{0,2})("""|'''|("|'))[\s\S]*?\2/g, (token) => " ".repeat(token.length))
    .replace(/#.*/g, (token) => " ".repeat(token.length));
  return [{ start: 0, text: masked }];
}

export function isHighEntropy(value: string): boolean {
  if (value.length < 16 || value.length > 400) return false;
  if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) return false;
  const counts = new Map<string, number>();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy >= 3.5;
}

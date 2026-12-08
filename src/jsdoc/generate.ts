import * as ts from "typescript";
import { chatCompletionsUrl, chatModelName } from "../ai/endpoint";
import { isFreeTierError, postFreeTask } from "../ai/freeClient";
import { usesFreeTier } from "../ai/route";
import { withService } from "../analyze/service";
import type { AiSettings } from "../testgen/ai";
import { errorMessage } from "../util";
import { collectPythonFunctions } from "../python/scan";

export interface DocParam {
  name: string;
  typeText: string;
  optional: boolean;
  rest: boolean;
}

export interface DocTarget {
  /** Display name, such as `classify` or `Box.id`. */
  name: string;
  /** Offset where the comment is inserted. */
  insertAt: number;
  /** 0-based line of the insertion, for a CodeLens. */
  line: number;
  indent: string;
  params: DocParam[];
  returnType: string;
  isAsync: boolean;
  throws: boolean;
  /** Short source sent to the AI. */
  source: string;
  /** End offset of the function, so automatic docs can avoid the cursor. */
  end: number;
  /** A `/** *\/` comment or Python docstring already attached to the function. */
  comment?: { start: number; end: number; text: string };
  kind: "javascript" | "python";
}

export interface DocDescription {
  summary: string;
  params: Record<string, string>;
  returns?: string;
}

const BATCH = 6;

export function summaryFromName(name: string): string {
  const short = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
  const words = short
    .replace(/[_$]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .trim()
    .split(/\s+/)
    .filter((word) => word && word !== "default");
  if (words.length === 0) return "TODO.";
  const phrase = words.join(" ").toLowerCase();
  return `${phrase.charAt(0).toUpperCase()}${phrase.slice(1)}.`;
}

export function findJsDocTargets(source: string, fileName: string): DocTarget[] {
  return findTrackedDocTargets(source, fileName).filter((target) => !target.comment);
}

/** Every documentable function, including ones that already have a comment. */
export function findTrackedDocTargets(source: string, fileName: string): DocTarget[] {
  if (fileName.endsWith(".py")) return collectPython(source, true);
  try {
    return withService(source, fileName, {}, ({ sourceFile, checker }) => collectJavaScript(sourceFile, checker));
  } catch {
    return [];
  }
}

export function findPythonDocTargets(source: string): DocTarget[] {
  return collectPython(source, false);
}

function collectPython(source: string, documented: boolean): DocTarget[] {
  const targets: DocTarget[] = [];
  for (const fn of collectPythonFunctions(source)) {
    const comment = pythonDocstring(source, fn.start, fn.end, fn.docstring);
    if (fn.docstring && !documented) continue;
    const lineBreak = source.indexOf("\n", fn.start);
    const firstLine = source.slice(fn.start, lineBreak === -1 ? source.length : lineBreak);
    const colon = firstLine.lastIndexOf(":");
    if (colon < 0) continue;
    if (firstLine.slice(colon + 1).trim()) continue;
    if (lineBreak === -1) continue;
    const insertAt = lineBreak + 1;
    const indent = `${" ".repeat(fn.indent)}    `;
    targets.push({
      name: fn.name,
      insertAt,
      line: lineNumber(source, insertAt),
      indent,
      params: fn.params.map((name) => ({ name, typeText: "any", optional: false, rest: false })),
      returnType: "any",
      isAsync: fn.async,
      throws: /\braise\b/.test(fn.source),
      source: fn.source.slice(0, 1500),
      end: fn.end,
      comment,
      kind: "python",
    });
  }
  return targets;
}

function pythonDocstring(source: string, start: number, end: number, docstring: string): { start: number; end: number; text: string } | undefined {
  if (!docstring) return undefined;
  const body = source.indexOf("\n", start);
  if (body < 0) return undefined;
  const region = source.slice(body + 1, end);
  const match = /[ \t]*("""|''')[\s\S]*?\1/.exec(region);
  if (!match) return undefined;
  const commentStart = body + 1 + match.index;
  return { start: commentStart, end: commentStart + match[0].length, text: match[0] };
}

export function renderDoc(target: DocTarget, description?: DocDescription): string {
  return target.kind === "python" ? renderPython(target, description) : renderJavaScript(target, description);
}

export function applyInserts(source: string, inserts: readonly { at: number; text: string }[]): string {
  const ordered = [...inserts].sort((left, right) => right.at - left.at || right.text.length - left.text.length);
  let text = source;
  for (const insert of ordered) {
    text = text.slice(0, insert.at) + insert.text + text.slice(insert.at);
  }
  return text;
}

export interface FileDocPlan {
  /** Functions that still need a comment, in source order. */
  targets: DocTarget[];
  /** Functions that already have a JSDoc block or a Python docstring. */
  skipped: number;
  kind: "javascript" | "python";
}

/** Undocumented functions in a file, plus how many already had a comment. */
export function planFileDocs(source: string, fileName: string): FileDocPlan {
  const tracked = findTrackedDocTargets(source, fileName);
  const targets = tracked.filter((target) => !target.comment);
  return {
    targets,
    skipped: tracked.length - targets.length,
    kind: fileName.endsWith(".py") ? "python" : "javascript",
  };
}

export function fileDocSummary(added: number, skipped: number, kind: "javascript" | "python"): string {
  const noun = kind === "python" ? (added === 1 ? "docstring" : "docstrings") : "JSDoc";
  const functions = `${added} function${added === 1 ? "" : "s"}`;
  return `Added ${noun} to ${functions}, skipped ${skipped} that already had docs.`;
}

export function fileDocResultMessage(input: {
  added: number;
  skipped: number;
  kind: "javascript" | "python";
  fromAi?: number;
  hadKey?: boolean;
}): string {
  if (input.added === 0 && input.skipped === 0) return "No functions found in this file.";
  if (input.added === 0) {
    const noun = input.kind === "python" ? "docstring" : "JSDoc comment";
    return `Every function in this file already has a ${noun}.`;
  }
  const summary = fileDocSummary(input.added, input.skipped, input.kind);
  const templates = input.added - (input.fromAi ?? 0);
  if (input.hadKey && templates > 0) {
    return `${summary} ${templates} used a template because the AI response was not usable.`;
  }
  return summary;
}

/** AI calls always report progress. A template pass reports it once the file has more than one batch. */
export function shouldShowDocProgress(count: number, usingAi: boolean): boolean {
  return count > 0 && (usingAi || count > BATCH);
}

export function docProgressMessage(index: number, total: number, kind: "javascript" | "python"): string {
  const noun = kind === "python" ? "docstrings" : "JSDoc";
  return `Writing ${noun} (${index} of ${total})`;
}

export async function describeWithAi(input: {
  targets: readonly DocTarget[];
  settings: AiSettings;
  fetchImpl?: typeof fetch;
  onBatch?: (index: number, total: number) => void;
}): Promise<Map<string, DocDescription>> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const found = new Map<string, DocDescription>();
  const batches = Math.ceil(input.targets.length / BATCH) || 0;
  for (let index = 0; index < input.targets.length; index += BATCH) {
    input.onBatch?.(index / BATCH + 1, batches);
    const batch = input.targets.slice(index, index + BATCH);
    try {
      const text = await requestBatch(batch, input.settings, fetchImpl);
      for (const [name, description] of parseDocBatch(text, batch.map((target) => target.name), input.settings.apiKey)) {
        found.set(name, description);
      }
    } catch (error) {
      if (error instanceof Error && error.name === "JsdocCancelled") throw error;
      if (isFreeTierError(error) && (error.status === 429 || error.status === 503)) return found;
      // This batch keeps the template. Other batches can still succeed.
    }
  }
  return found;
}

export function parseDocBatch(text: string, expectedNames: readonly string[], secret?: string): Map<string, DocDescription> {
  const expected = new Set(expectedNames);
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJson(text));
  } catch (error) {
    throw new Error(`AI docs were not JSON (${errorMessage(error)}).`);
  }
  const functions = (parsed as { functions?: unknown }).functions;
  if (!Array.isArray(functions)) throw new Error("AI docs are missing a functions array.");
  const found = new Map<string, DocDescription>();
  for (const item of functions) {
    if (!item || typeof item !== "object") continue;
    const record = item as { name?: unknown; summary?: unknown; params?: unknown; returns?: unknown };
    if (typeof record.name !== "string" || !expected.has(record.name)) continue;
    const summary = cleanSentence(record.summary, secret);
    if (!summary) continue;
    const params: Record<string, string> = {};
    if (Array.isArray(record.params)) {
      for (const param of record.params) {
        if (!param || typeof param !== "object") continue;
        const entry = param as { name?: unknown; description?: unknown };
        const description = cleanSentence(entry.description, secret);
        if (typeof entry.name === "string" && description) params[entry.name] = description;
      }
    }
    const returns = cleanSentence(record.returns, secret);
    found.set(record.name, { summary, params, returns });
  }
  if (found.size === 0) throw new Error("AI docs did not include a usable function.");
  return found;
}

function collectJavaScript(sourceFile: ts.SourceFile, checker: ts.TypeChecker): DocTarget[] {
  const text = sourceFile.getFullText();
  const targets: DocTarget[] = [];
  const visit = (node: ts.Node): void => {
    if (isDocumentable(node)) {
      const owner = commentOwner(node);
      targets.push(buildJavaScript(sourceFile, checker, node, owner, text));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return targets;
}

function buildJavaScript(sourceFile: ts.SourceFile, checker: ts.TypeChecker, node: ts.Node, owner: ts.Node, text: string): DocTarget {
  const signature = node as ts.SignatureDeclaration;
  const start = owner.getStart(sourceFile);
  const insertAt = lineStart(text, start);
  const params = signature.parameters?.map((param) => readParam(sourceFile, checker, signature, param)) ?? [];
  return {
    name: functionName(sourceFile, node),
    insertAt,
    line: sourceFile.getLineAndCharacterOfPosition(insertAt).line,
    indent: text.slice(insertAt, start),
    params,
    returnType: inferReturn(sourceFile, checker, signature),
    isAsync: isAsync(signature),
    throws: throwsIn(signature),
    source: node.getText(sourceFile).slice(0, 1500),
    end: owner.getEnd(),
    comment: precedingJsDoc(text, start),
    kind: "javascript",
  };
}

function readParam(sourceFile: ts.SourceFile, checker: ts.TypeChecker, fn: ts.SignatureDeclaration, param: ts.ParameterDeclaration): DocParam {
  const name = ts.isIdentifier(param.name) ? param.name.text : param.name.getText(sourceFile);
  let typeText = param.type?.getText(sourceFile);
  if (!typeText && param.initializer) typeText = literalType(param.initializer);
  if (!typeText) typeText = checkerType(checker, param);
  const body = functionBody(fn);
  if (!typeText && body) typeText = usageType(name, body);
  return {
    name,
    typeText: safeType(typeText),
    optional: Boolean(param.questionToken || param.initializer),
    rest: Boolean(param.dotDotDotToken),
  };
}

function inferReturn(sourceFile: ts.SourceFile, checker: ts.TypeChecker, fn: ts.SignatureDeclaration): string {
  let typeText = fn.type?.getText(sourceFile);
  if (!typeText) {
    const signature = checker.getSignatureFromDeclaration(fn);
    const printed = signature ? checker.typeToString(checker.getReturnTypeOfSignature(signature)) : "";
    if (printed && printed !== "any" && printed !== "error") typeText = printed;
  }
  const body = functionBody(fn);
  if (!typeText && body) typeText = returnedType(body);
  const type = safeType(typeText === "void" || !typeText ? typeText || "void" : typeText);
  if (!isAsync(fn)) return type;
  if (type.startsWith("Promise")) return type;
  return `Promise<${type}>`;
}

function functionBody(fn: ts.Node): ts.Node | undefined {
  return (fn as { body?: ts.Node }).body;
}

function returnedType(body: ts.Node): string | undefined {
  const types = new Set<string>();
  let bare = false;
  const visit = (node: ts.Node): void => {
    if (node !== body && isFunctionLike(node)) return;
    if (ts.isReturnStatement(node)) {
      if (!node.expression) bare = true;
      else types.add(expressionType(node.expression) ?? "any");
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  if (types.size === 0) return bare ? "void" : undefined;
  if (types.size === 1) return [...types][0];
  return "any";
}

function usageType(name: string, body: ts.Node): string | undefined {
  let found: string | undefined;
  const visit = (node: ts.Node): void => {
    if (found || (node !== body && isFunctionLike(node))) return;
    if (ts.isIdentifier(node) && node.text === name) found = guessFromUse(node);
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

function guessFromUse(node: ts.Identifier): string | undefined {
  const parent = node.parent;
  if (!parent) return undefined;
  if (ts.isCallExpression(parent) && parent.expression === node) return "Function";
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
    const method = parent.name.text;
    if (["map", "filter", "forEach", "reduce", "push", "pop", "join", "slice", "concat", "find"].includes(method)) return "any[]";
    if (["toUpperCase", "toLowerCase", "trim", "startsWith", "endsWith", "includes", "split", "replace", "padStart"].includes(method)) return "string";
    if (method === "toFixed") return "number";
  }
  if (ts.isElementAccessExpression(parent) && parent.expression === node) return "any[]";
  if ((ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) && parent.expression === node) return "boolean";
  if (!ts.isBinaryExpression(parent)) return undefined;
  const other = parent.left === node ? parent.right : parent.left;
  const operator = parent.operatorToken.kind;
  if (operator === ts.SyntaxKind.PlusToken && (ts.isStringLiteral(other) || ts.isNoSubstitutionTemplateLiteral(other))) return "string";
  if (
    operator === ts.SyntaxKind.PlusToken ||
    operator === ts.SyntaxKind.MinusToken ||
    operator === ts.SyntaxKind.AsteriskToken ||
    operator === ts.SyntaxKind.SlashToken ||
    operator === ts.SyntaxKind.PercentToken
  ) {
    return "number";
  }
  if (ts.isNumericLiteral(other)) return "number";
  if (ts.isStringLiteral(other)) return "string";
  if (other.kind === ts.SyntaxKind.TrueKeyword || other.kind === ts.SyntaxKind.FalseKeyword) return "boolean";
  return undefined;
}

function expressionType(expression: ts.Expression): string | undefined {
  if (ts.isNumericLiteral(expression)) return "number";
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression) || ts.isTemplateExpression(expression)) return "string";
  if (expression.kind === ts.SyntaxKind.TrueKeyword || expression.kind === ts.SyntaxKind.FalseKeyword) return "boolean";
  if (expression.kind === ts.SyntaxKind.NullKeyword) return "null";
  if (ts.isArrayLiteralExpression(expression)) return "any[]";
  if (ts.isObjectLiteralExpression(expression)) return "object";
  if (ts.isPrefixUnaryExpression(expression) && expression.operator === ts.SyntaxKind.ExclamationToken) return "boolean";
  if (!ts.isBinaryExpression(expression)) return undefined;
  const operator = expression.operatorToken.kind;
  if (
    operator === ts.SyntaxKind.EqualsEqualsEqualsToken ||
    operator === ts.SyntaxKind.ExclamationEqualsEqualsToken ||
    operator === ts.SyntaxKind.LessThanToken ||
    operator === ts.SyntaxKind.GreaterThanToken ||
    operator === ts.SyntaxKind.LessThanEqualsToken ||
    operator === ts.SyntaxKind.GreaterThanEqualsToken ||
    operator === ts.SyntaxKind.AmpersandAmpersandToken ||
    operator === ts.SyntaxKind.BarBarToken
  ) {
    return "boolean";
  }
  if (operator === ts.SyntaxKind.PlusToken && (expressionType(expression.left) === "string" || expressionType(expression.right) === "string")) return "string";
  if (operator === ts.SyntaxKind.PlusToken || operator === ts.SyntaxKind.MinusToken || operator === ts.SyntaxKind.AsteriskToken || operator === ts.SyntaxKind.SlashToken) return "number";
  return undefined;
}

function literalType(expression: ts.Expression): string | undefined {
  if (ts.isPrefixUnaryExpression(expression) && (expression.operator === ts.SyntaxKind.MinusToken || expression.operator === ts.SyntaxKind.PlusToken)) {
    return literalType(expression.operand);
  }
  return expressionType(expression);
}

function checkerType(checker: ts.TypeChecker, node: ts.Node): string | undefined {
  const text = checker.typeToString(checker.getTypeAtLocation(node));
  if (!text || text === "any" || text === "error") return undefined;
  return text;
}

function throwsIn(fn: ts.SignatureDeclaration): boolean {
  const body = functionBody(fn);
  if (!body) return false;
  let found = false;
  const visit = (node: ts.Node): void => {
    if (found || (node !== body && isFunctionLike(node))) return;
    if (ts.isThrowStatement(node)) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

function renderJavaScript(target: DocTarget, description?: DocDescription): string {
  const indent = target.indent;
  const summary = sanitize(description?.summary || summaryFromName(target.name));
  const lines = [`${indent}/**`, `${indent} * ${summary}`];
  if (target.params.length > 0) lines.push(`${indent} *`);
  for (const param of target.params) {
    const note = sanitize(description?.params[param.name] ?? "");
    const type = param.rest ? `...${param.typeText.replace(/\[\]$/, "") || "any"}` : param.typeText;
    const name = param.optional && !param.rest ? `[${param.name}]` : param.name;
    lines.push(`${indent} * @param {${type}} ${name}${note ? ` ${note}` : ""}`);
  }
  const returns = sanitize(description?.returns ?? "");
  lines.push(`${indent} * @returns {${target.returnType}}${returns ? ` ${returns}` : ""}`);
  if (target.isAsync) lines.push(`${indent} * @async`);
  if (target.throws) lines.push(`${indent} * @throws {Error}`);
  lines.push(`${indent} */`, "");
  return `${lines.join("\n")}\n`;
}

function renderPython(target: DocTarget, description?: DocDescription): string {
  const indent = target.indent;
  const summary = sanitize(description?.summary || summaryFromName(target.name)).replace(/"""/g, "'''");
  const lines = [`${indent}"""${summary}`];
  if (target.params.length > 0) {
    lines.push("", `${indent}Args:`);
    for (const param of target.params) {
      const note = sanitize(description?.params[param.name] || `The ${param.name}.`).replace(/"""/g, "'''");
      lines.push(`${indent}    ${param.name}: ${note}`);
    }
  }
  if (target.throws) lines.push("", `${indent}Raises:`, `${indent}    Exception: When the function fails.`);
  lines.push(`${indent}"""`, "");
  return `${lines.join("\n")}\n`;
}

function isDocumentable(node: ts.Node): node is ts.SignatureDeclaration & { body: ts.Node } {
  if (!isFunctionLike(node) || !functionBody(node)) return false;
  if (ts.isFunctionDeclaration(node)) return true;
  if (ts.isConstructorDeclaration(node) || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) return true;
  if (ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
    const parent = node.parent;
    if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isIdentifier(parent.name)) return true;
    if (ts.isPropertyAssignment(parent) && parent.initializer === node) return true;
    if (ts.isExportAssignment(parent)) return true;
  }
  return false;
}

function commentOwner(node: ts.Node): ts.Node {
  if (!(ts.isFunctionExpression(node) || ts.isArrowFunction(node))) return node;
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent) && parent.initializer === node) {
    const list = parent.parent;
    if (ts.isVariableDeclarationList(list) && ts.isVariableStatement(list.parent)) return list.parent;
  }
  // The comment belongs above the export or the property, not in the middle of the line.
  if (ts.isPropertyAssignment(parent) && parent.initializer === node) return parent;
  if (ts.isExportAssignment(parent)) return parent;
  return node;
}

function functionName(sourceFile: ts.SourceFile, node: ts.Node): string {
  if ((ts.isFunctionExpression(node) || ts.isArrowFunction(node)) && ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) {
    return node.parent.name.text;
  }
  if ((ts.isFunctionExpression(node) || ts.isArrowFunction(node)) && ts.isPropertyAssignment(node.parent)) {
    return node.parent.name.getText(sourceFile);
  }
  if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) return node.name?.text ?? "default";
  if (ts.isConstructorDeclaration(node)) {
    const parent = node.parent;
    return ts.isClassLike(parent) && parent.name ? `${parent.name.text}.constructor` : "constructor";
  }
  if ((ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) && node.name) {
    const method = node.name.getText(sourceFile);
    const parent = node.parent;
    return ts.isClassLike(parent) && parent.name ? `${parent.name.text}.${method}` : method;
  }
  return "default";
}

function precedingJsDoc(text: string, nodeStart: number): { start: number; end: number; text: string } | undefined {
  let end = nodeStart;
  while (end > 0 && /\s/.test(text[end - 1] ?? "")) end -= 1;
  if (!text.slice(0, end).endsWith("*/")) return undefined;
  const open = text.lastIndexOf("/**", end);
  if (open < 0) return undefined;
  const comment = text.slice(open, end);
  if (!comment.startsWith("/**") || !comment.endsWith("*/") || comment.slice(3, -2).includes("*/")) return undefined;
  let close = end;
  if (text[close] === "\r") close += 1;
  if (text[close] === "\n") close += 1;
  return { start: open, end: close, text: comment };
}

function isFunctionLike(node: ts.Node): boolean {
  return ts.isFunctionLike(node);
}

function isAsync(fn: ts.Node): boolean {
  return Boolean(ts.canHaveModifiers(fn) && ts.getModifiers(fn)?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword));
}

function safeType(typeText: string | undefined): string {
  const text = (typeText ?? "any").replace(/\s+/g, " ").trim();
  if (!text || text.length > 80 || text.includes("}") || text.includes("{")) return "any";
  return text;
}

function sanitize(value: string): string {
  return value.replace(/\s+/g, " ").replace(/\*\//g, "* /").trim().slice(0, 180);
}

function lineStart(text: string, offset: number): number {
  const newline = text.lastIndexOf("\n", Math.max(0, offset - 1));
  return newline < 0 ? 0 : newline + 1;
}

function lineNumber(text: string, offset: number): number {
  let line = 0;
  for (let index = 0; index < offset && index < text.length; index += 1) {
    if (text[index] === "\n") line += 1;
  }
  return line;
}

const DOC_SYSTEM = `You write short documentation for functions.
Return JSON only, with this shape:
{"functions":[{"name":"exact name","summary":"One sentence.","params":[{"name":"param","description":"short"}],"returns":"short"}]}
Use the exact function names. Describe only the parameters you are given. Keep every description to one sentence.`;

async function requestBatch(batch: readonly DocTarget[], settings: AiSettings, fetchImpl: typeof fetch): Promise<string> {
  if (usesFreeTier(settings) && settings.free) {
    const result = await postFreeTask({
      serverUrl: settings.free.serverUrl,
      installId: settings.free.installId,
      task: "jsdoc",
      payload: {
        functions: batch.map((target) => ({
          name: target.name,
          params: target.params.map((param) => param.name),
          source: target.source,
        })),
      },
      fetchImpl,
      timeoutMs: 20_000,
    });
    return result.text;
  }
  const response = await fetchImpl(chatCompletionsUrl(settings.baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${settings.apiKey}` },
    body: JSON.stringify({
      model: chatModelName(settings.model),
      temperature: 0,
      max_tokens: 1200,
      messages: [
        { role: "system", content: DOC_SYSTEM },
        { role: "user", content: batch.map((target) => `${target.name}(${target.params.map((param) => param.name).join(", ")})\n${target.source}`).join("\n\n") },
      ],
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`AI request failed (${response.status}).`);
  const payload = JSON.parse(body) as { choices?: Array<{ message?: { content?: unknown } }> };
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new Error("AI docs did not include a message.");
  return content;
}

function extractJson(text: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = fenced?.[1] ?? text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object");
  return body.slice(start, end + 1);
}

function cleanSentence(value: unknown, secret?: string): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = sanitize(value);
  if (!cleaned || (secret && cleaned.includes(secret))) return undefined;
  return cleaned;
}

import { createHash } from "node:crypto";
import * as ts from "typescript";
import type { AiSettings } from "../testgen/ai";
import { errorMessage } from "../util";

export interface ExplainTarget {
  name: string;
  /** Function source, or the callee text when the body is not in this file. */
  body: string;
  hasBody: boolean;
  start: number;
  length: number;
}

const SYSTEM_PROMPT = `You explain one function in one or two plain sentences for a developer hovering its name.
Return JSON only: {"summary":"..."}
Do not repeat the source. Do not mention that you are a model.`;

export function hashFunctionBody(body: string): string {
  return createHash("sha256").update(body).digest("hex");
}

export class ExplainCache {
  private readonly values = new Map<string, string>();

  get(body: string): string | undefined {
    return this.values.get(hashFunctionBody(body));
  }

  set(body: string, summary: string): void {
    this.values.set(hashFunctionBody(body), summary);
  }
}

export function findExplainTarget(source: string, fileName: string, offset: number): ExplainTarget | undefined {
  if (offset < 0 || offset > source.length) return undefined;
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, scriptKind(fileName));
  const node = nodeAt(sourceFile, offset);
  if (!node || !ts.isIdentifier(node)) return undefined;

  const declared = declaredFunction(node);
  if (declared) return targetFromNode(sourceFile, node, declared, true);

  const called = calledFunction(node, sourceFile);
  if (!called) return undefined;
  if (called.local) return targetFromNode(sourceFile, node, called.local, true);
  const callee = called.call.expression.getText(sourceFile);
  return {
    name: callee,
    body: callee,
    hasBody: false,
    start: node.getStart(sourceFile),
    length: Math.max(1, node.getWidth(sourceFile)),
  };
}

export async function explainFunction(input: {
  target: ExplainTarget;
  settings: AiSettings;
  cache: ExplainCache;
  fetchImpl?: typeof fetch;
}): Promise<string> {
  const cached = input.cache.get(input.target.body);
  if (cached) return cached;
  const summary = await requestExplanation(input.target, input.settings, input.fetchImpl ?? fetch);
  input.cache.set(input.target.body, summary);
  return summary;
}

export function parseExplanation(text: string, secret?: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJson(text));
  } catch (error) {
    throw new Error(`AI explanation was not a JSON object (${errorMessage(error)}).`);
  }
  const summary = (parsed as { summary?: unknown }).summary;
  if (typeof summary !== "string" || !summary.trim()) throw new Error("AI explanation is missing a summary.");
  const cleaned = summary.replace(/\s+/g, " ").trim();
  if (secret && cleaned.includes(secret)) throw new Error("AI explanation included the API key.");
  return cleaned.length > 500 ? `${cleaned.slice(0, 497)}...` : cleaned;
}

async function requestExplanation(target: ExplainTarget, settings: AiSettings, fetchImpl: typeof fetch): Promise<string> {
  const base = settings.baseUrl.replace(/\/+$/, "");
  const response = await fetchImpl(`${base}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${settings.apiKey}`,
    },
    body: JSON.stringify({
      model: settings.model,
      temperature: 0,
      max_tokens: 200,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userPrompt(target) },
      ],
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`AI request failed (${response.status} ${response.statusText}): ${redact(body.slice(0, 180), settings.apiKey)}`);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new Error("AI response was not JSON.");
  }
  return parseExplanation(messageText(payload), settings.apiKey);
}

function userPrompt(target: ExplainTarget): string {
  if (!target.hasBody) {
    return `The body of ${target.name} is not in this file. Explain what a call to it is generally for.\n\n${target.body}`;
  }
  return `Function ${target.name}\n\n${target.body}`;
}

function declaredFunction(identifier: ts.Identifier): ts.Node | undefined {
  const parent = identifier.parent;
  if (!parent) return undefined;
  if ((ts.isFunctionDeclaration(parent) || ts.isFunctionExpression(parent) || ts.isMethodDeclaration(parent)) && parent.name === identifier && functionBody(parent)) {
    return parent;
  }
  if (ts.isVariableDeclaration(parent) && parent.name === identifier && parent.initializer && isFunctionValue(parent.initializer)) return parent.initializer;
  if (ts.isPropertyAssignment(parent) && parent.name === identifier && isFunctionValue(parent.initializer)) return parent.initializer;
  return undefined;
}

function calledFunction(identifier: ts.Identifier, sourceFile: ts.SourceFile): { local?: ts.Node; call: ts.CallExpression } | undefined {
  const parent = identifier.parent;
  if (!parent) return undefined;
  const call = ts.isCallExpression(parent) && parent.expression === identifier
    ? parent
    : ts.isPropertyAccessExpression(parent) && parent.name === identifier && ts.isCallExpression(parent.parent)
      ? parent.parent
      : undefined;
  if (!call) return undefined;
  return { local: localFunctionNamed(sourceFile, identifier.text), call };
}

function localFunctionNamed(sourceFile: ts.SourceFile, name: string): ts.Node | undefined {
  let found: ts.Node | undefined;
  const visit = (node: ts.Node): void => {
    if (found) return;
    if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) && node.name && ts.isIdentifier(node.name) && node.name.text === name && functionBody(node)) {
      found = node;
      return;
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer && isFunctionValue(node.initializer)) {
      found = node.initializer;
      return;
    }
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === name && isFunctionValue(node.initializer)) {
      found = node.initializer;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function targetFromNode(sourceFile: ts.SourceFile, identifier: ts.Identifier, fn: ts.Node, hasBody: boolean): ExplainTarget {
  return {
    name: identifier.text,
    body: fn.getText(sourceFile),
    hasBody,
    start: identifier.getStart(sourceFile),
    length: Math.max(1, identifier.getWidth(sourceFile)),
  };
}

function isFunctionValue(node: ts.Node): boolean {
  return (ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isFunctionDeclaration(node)) && Boolean(functionBody(node));
}

function functionBody(node: ts.Node): ts.Node | undefined {
  return (node as { body?: ts.Node }).body;
}

function nodeAt(sourceFile: ts.SourceFile, offset: number): ts.Node | undefined {
  function visit(node: ts.Node): ts.Node | undefined {
    if (offset < node.getStart(sourceFile) || offset >= node.getEnd()) return undefined;
    let best: ts.Node | undefined;
    ts.forEachChild(node, (child) => {
      const found = visit(child);
      if (found) best = found;
    });
    return best ?? node;
  }
  return visit(sourceFile);
}

function scriptKind(fileName: string): ts.ScriptKind {
  if (fileName.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (fileName.endsWith(".ts")) return ts.ScriptKind.TS;
  if (fileName.endsWith(".jsx")) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

function messageText(payload: unknown): string {
  const content = (payload as { choices?: Array<{ message?: { content?: unknown } }> }).choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((part) => (typeof part === "string" ? part : ((part as { text?: string }).text ?? ""))).join("");
  throw new Error("AI response did not include a message.");
}

function extractJson(text: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = fenced?.[1] ?? text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object");
  return body.slice(start, end + 1);
}

function redact(text: string, secret: string): string {
  return secret ? text.split(secret).join("[redacted]") : text;
}

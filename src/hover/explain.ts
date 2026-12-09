import { createHash } from "node:crypto";
import * as ts from "typescript";
import { postChat } from "../ai/chat";
import { AiHttpError, chatCompletionsUrl, chatModelName, isGeminiTarget, userMessageForAiFailure } from "../ai/endpoint";
import { postFreeTask } from "../ai/freeClient";
import { usesFreeTier } from "../ai/route";
import { readCompletion, streamingDisplay, streamUnsupported } from "../ai/stream";
import { collectPythonFunctions } from "../python/scan";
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

/** Used when a caller does not pass its own limit. The panel uses `codeSentinel.ai.timeoutMs`. */
export const EXPLAIN_TIMEOUT_MS = 30_000;

const SUMMARY_TOKENS = 800;

export function isHoverCancellation(error: unknown): boolean {
  return error instanceof Error && error.message === "Hover was cancelled.";
}

/** The stream failed after some explanation text had already arrived. */
export class PartialExplanationError extends Error {
  readonly partial: string;

  constructor(message: string, partial: string) {
    super(message);
    this.name = "PartialExplanationError";
    this.partial = partial;
  }
}

/** Builds the hover markdown. A summary replaces the "set an API key" hint. A failure keeps the hint and says why. */
export function composeExplanationHover(input: { base?: string; hintOnly?: boolean; summary?: string; error?: string }): string {
  if (input.summary) {
    const extra = input.hintOnly ? "" : (input.base ?? "");
    return ["**What it does**", "", input.summary, extra].filter(Boolean).join("\n\n");
  }
  const reason = input.error ? `AI explanation unavailable: ${input.error}` : "";
  return [input.base, reason].filter(Boolean).join("\n\n");
}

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

export function findPythonExplainTarget(source: string, offset: number): ExplainTarget | undefined {
  const functions = collectPythonFunctions(source);
  const declared = functions.find((fn) => offset >= fn.nameStart && offset < fn.nameStart + fn.name.length);
  if (declared) {
    return { name: declared.name, body: declared.source, hasBody: true, start: declared.nameStart, length: declared.name.length };
  }
  const word = readWord(source, offset);
  if (!word || !/^\s*\(/.test(source.slice(word.end))) return undefined;
  const called = functions.find((fn) => fn.name === word.text);
  if (called) return { name: called.name, body: called.source, hasBody: true, start: word.start, length: word.text.length };
  return { name: word.text, body: word.text, hasBody: false, start: word.start, length: word.text.length };
}

function readWord(source: string, offset: number): { text: string; start: number; end: number } | undefined {
  if (offset < 0 || offset > source.length) return undefined;
  let start = offset;
  let end = offset;
  while (start > 0 && /[A-Za-z0-9_]/.test(source[start - 1] ?? "")) start -= 1;
  while (end < source.length && /[A-Za-z0-9_]/.test(source[end] ?? "")) end += 1;
  if (end === start || !/[A-Za-z_]/.test(source[start] ?? "")) return undefined;
  return { text: source.slice(start, end), start, end };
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
  signal?: AbortSignal;
  timeoutMs?: number;
  headerTimeoutMs?: number;
  bypassCache?: boolean;
  modelScope?: string;
  log?: (line: string) => void;
  onDelta?: (text: string) => void;
}): Promise<string> {
  const cached = input.bypassCache ? undefined : input.cache.get(input.target.body);
  if (cached) return cached;
  if (input.signal?.aborted) throw new Error("Hover was cancelled.");
  const timeoutMs = input.timeoutMs ?? EXPLAIN_TIMEOUT_MS;
  if (usesFreeTier(input.settings) && input.settings.free) {
    try {
      const result = await postFreeTask({
        serverUrl: input.settings.free.serverUrl,
        installId: input.settings.free.installId,
        task: "explain-function",
        payload: { name: input.target.name, body: input.target.body, hasBody: input.target.hasBody },
        fetchImpl: input.fetchImpl,
        signal: input.signal,
        timeoutMs,
        log: input.log,
      });
      const summary = parseExplanation(result.text);
      input.cache.set(input.target.body, summary);
      return summary;
    } catch (error) {
      if (input.signal?.aborted || isHoverCancellation(error)) throw new Error("Hover was cancelled.");
      throw error;
    }
  }
  const summary = await requestExplanation(
    input.target,
    input.settings,
    input.fetchImpl ?? fetch,
    input.signal,
    timeoutMs,
    input.log,
    input.modelScope,
    input.headerTimeoutMs,
    input.onDelta,
  );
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
  return cleanSummary(summary, secret);
}

export function cleanSummary(summary: string, secret?: string): string {
  const cleaned = summary.replace(/\s+/g, " ").trim();
  if (!cleaned) throw new Error("AI explanation is missing a summary.");
  if (secret && cleaned.includes(secret)) throw new Error("AI explanation included the API key.");
  return cleaned.length > 500 ? `${cleaned.slice(0, 497)}...` : cleaned;
}

async function requestExplanation(
  target: ExplainTarget,
  settings: AiSettings,
  fetchImpl: typeof fetch,
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
  log?: (line: string) => void,
  modelScope?: string,
  headerTimeoutMs?: number,
  onDelta?: (text: string) => void,
): Promise<string> {
  const url = chatCompletionsUrl(settings.baseUrl);
  const model = chatModelName(settings.model);
  const gemini = isGeminiTarget({ baseUrl: settings.baseUrl, model });
  try {
    return await requestOnce({ target, settings, fetchImpl, parentSignal, timeoutMs, log, modelScope, headerTimeoutMs, onDelta, url, model, gemini, stream: true });
  } catch (error) {
    if (error instanceof AiHttpError && streamUnsupported(error.status, error.body)) {
      log?.("AI request stream unsupported, retrying without stream");
      return requestOnce({ target, settings, fetchImpl, parentSignal, timeoutMs, log, modelScope, headerTimeoutMs, onDelta, url, model, gemini, stream: false });
    }
    throw error;
  }
}

async function requestOnce(input: {
  target: ExplainTarget;
  settings: AiSettings;
  fetchImpl: typeof fetch;
  parentSignal: AbortSignal | undefined;
  timeoutMs: number;
  log?: (line: string) => void;
  modelScope?: string;
  headerTimeoutMs?: number;
  onDelta?: (text: string) => void;
  url: string;
  model: string;
  gemini: boolean;
  stream: boolean;
}): Promise<string> {
  let partial = "";
  let streamed = false;
  let content = "";
  let truncated = false;
  try {
    // Gemini's OpenAI endpoint hangs until the abort when reasoning_effort is set.
    // Quick tests and JSDoc omit that field and finish, so this request uses the same body, plus stream.
    const result = await postChat({
      url: input.url,
      baseUrl: input.settings.baseUrl,
      model: input.model,
      apiKey: input.settings.apiKey,
      body: requestBody(input.target, input.model, input.stream),
      fetchImpl: input.fetchImpl,
      signal: input.parentSignal,
      timeoutMs: input.timeoutMs,
      headerTimeoutMs: input.headerTimeoutMs,
      log: input.log,
      modelScope: input.modelScope,
      readBody: input.stream
        ? async (response) => {
            const read = await readCompletion(response, (display) => {
              partial = display;
              input.onDelta?.(display);
            });
            streamed = read.streamed;
            content = read.content;
            truncated = read.truncated;
            if (!read.streamed) return read.raw;
            return JSON.stringify({ choices: [{ message: { content: read.content } }] });
          }
        : undefined,
    });
    if (result.status < 200 || result.status >= 300) {
      const body = redact(result.text, input.settings.apiKey);
      throw new AiHttpError(
        userMessageForAiFailure({ status: result.status, url: input.url, model: input.model, gemini: input.gemini, body }),
        result.status,
        body,
        input.url,
        input.model,
      );
    }
    return finishSummary(result.text, streamed, content, truncated, input.settings.apiKey);
  } catch (error) {
    if (isHoverCancellation(error) || input.parentSignal?.aborted) throw error instanceof Error ? error : new Error("Hover was cancelled.");
    if (partial.trim()) throw new PartialExplanationError(errorMessage(error), partial);
    throw error;
  }
}

function finishSummary(payloadText: string, streamed: boolean, content: string, truncated: boolean, apiKey: string): string {
  let payload: unknown;
  try {
    payload = JSON.parse(payloadText);
  } catch {
    if (streamed && content.trim()) return cleanSummary(streamingDisplay(content), apiKey);
    throw new Error("AI response was not JSON.");
  }
  try {
    return parseExplanation(messageText(payload), apiKey);
  } catch (error) {
    if (truncated) throw new Error("The model used the whole token limit before it wrote a summary.");
    if (streamed) {
      const display = streamingDisplay(content);
      if (display) return cleanSummary(display, apiKey);
    }
    throw error;
  }
}

function requestBody(target: ExplainTarget, model: string, stream: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model,
    temperature: 0,
    max_tokens: SUMMARY_TOKENS,
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: userPrompt(target) },
    ],
  };
  if (stream) body.stream = true;
  return body;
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
  const choice = (payload as { choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown; reasoning_content?: unknown; reasoning?: unknown } }> }).choices?.[0];
  const message = choice?.message;
  const content = visibleContent(message?.content);
  if (content.trim()) return content;
  const reasoning = visibleContent(message?.reasoning_content ?? message?.reasoning);
  if (reasoning.includes("{")) return reasoning;
  if (choice?.finish_reason === "length") throw new Error("The model used the whole token limit before it wrote a summary.");
  throw new Error("AI response did not include a message.");
}

function visibleContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (!part || typeof part !== "object") return "";
      const record = part as { type?: unknown; text?: unknown };
      if (record.type === "reasoning" || record.type === "thinking") return "";
      return typeof record.text === "string" ? record.text : "";
    })
    .join("");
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

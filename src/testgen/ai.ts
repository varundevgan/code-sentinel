import { chatCompletionsUrl, chatModelName } from "../ai/endpoint";
import { postFreeTask } from "../ai/freeClient";
import { usesFreeTier, type FreeTierTarget } from "../ai/route";
import type { ParamInfo, TestAssertion, TestCase } from "../types";
import { errorMessage } from "../util";

export interface AiSettings {
  baseUrl: string;
  model: string;
  apiKey: string;
  /** Set when the request should use the free server instead of `apiKey`. */
  free?: FreeTierTarget;
}

export interface AiGeneration {
  cases: TestCase[];
}

const SYSTEM_PROMPT = `You write executable test cases for one JavaScript function.
Return JSON only, with this shape:
{"cases":[{"args":[...],"expected":0,"expectThrow":false,"description":"short reason"}]}
Rules:
- Produce 4 to 6 cases.
- args is an array of JSON values (numbers, strings, booleans, null, arrays, objects).
- Cover typical inputs and edges such as 0, negatives, and empty strings or arrays when those match the parameters.
- Include "expected" only when the source makes the return value obvious. JSON null is a real expected value, so omit the key when you do not know.
- Set expectThrow to true when the function should throw, and omit expected in that case.
- Keep descriptions short.`;

export async function generateAiCases(input: {
  functionName: string;
  source: string;
  params: readonly ParamInfo[];
  jsdoc: string;
  settings: AiSettings;
  maxCases?: number;
  fetchImpl?: typeof fetch;
}): Promise<AiGeneration> {
  const fetchImpl = input.fetchImpl ?? fetch;
  if (usesFreeTier(input.settings) && input.settings.free) {
    const result = await postFreeTask({
      serverUrl: input.settings.free.serverUrl,
      installId: input.settings.free.installId,
      task: "tests",
      payload: {
        language: "javascript",
        name: input.functionName,
        signature: signatureOf(input.params),
        source: input.source,
        docs: input.jsdoc,
      },
      fetchImpl,
      timeoutMs: 20_000,
    });
    return { cases: parseAiCases(result.text, input.maxCases ?? 6) };
  }
  const url = chatCompletionsUrl(input.settings.baseUrl);
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${input.settings.apiKey}`,
    },
    body: JSON.stringify({
      model: chatModelName(input.settings.model),
      temperature: 0,
      max_tokens: 800,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userPrompt(input) },
      ],
    }),
    signal: AbortSignal.timeout(20_000),
  });

  const body = await response.text();
  if (!response.ok) {
    throw new Error(`AI request failed (${response.status} ${response.statusText}): ${redact(body.slice(0, 180), input.settings.apiKey)}`);
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    throw new Error("AI response was not JSON.");
  }
  const text = messageText(payload);
  return { cases: parseAiCases(text, input.maxCases ?? 6, input.settings.apiKey) };
}

function signatureOf(params: readonly ParamInfo[]): string {
  return params
    .map((param) => `${param.rest ? "..." : ""}${param.name}${param.optional ? "?" : ""}${param.typeText ? `: ${param.typeText}` : ""}`)
    .join(", ");
}

function userPrompt(input: { functionName: string; source: string; params: readonly ParamInfo[]; jsdoc: string }): string {
  return [`Function ${input.functionName}(${signatureOf(input.params)})`, "", input.jsdoc.trim(), "", input.source.trim()].filter(Boolean).join("\n");
}

function messageText(payload: unknown): string {
  const choices = (payload as { choices?: Array<{ message?: { content?: unknown } }> }).choices;
  const content = choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : ((part as { text?: string }).text ?? "")))
      .join("");
  }
  throw new Error("AI response did not include a message.");
}

export function parseAiCases(text: string, maxCases: number, secret?: string): TestCase[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJson(text));
  } catch (error) {
    throw new Error(`AI response did not contain a JSON object (${errorMessage(error)}).`);
  }
  const cases = (parsed as { cases?: unknown }).cases;
  if (!Array.isArray(cases)) throw new Error("AI response is missing a cases array.");

  const accepted: TestCase[] = [];
  for (const item of cases) {
    if (!item || typeof item !== "object") continue;
    const record = item as { args?: unknown; expected?: unknown; expectThrow?: unknown; description?: unknown };
    if (!Array.isArray(record.args) || record.args.length > 16 || !record.args.every((value) => jsonValueOk(value, 0))) continue;
    let assertion: TestAssertion;
    if (record.expectThrow === true) assertion = { kind: "throws" };
    else if (Object.prototype.hasOwnProperty.call(record, "expected") && jsonValueOk(record.expected, 0)) {
      assertion = { kind: "equals", expected: record.expected };
    } else assertion = { kind: "no-throw" };
    const description = typeof record.description === "string" && record.description.trim() ? record.description.trim().slice(0, 160) : "generated case";
    if (secret && description.includes(secret)) continue;
    accepted.push({ args: record.args, assertion, description, origin: "ai" });
    if (accepted.length >= maxCases) break;
  }
  if (accepted.length === 0) throw new Error("AI response did not include any usable cases.");
  return accepted;
}

function extractJson(text: string): string {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = fenced?.[1] ?? text;
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object");
  return body.slice(start, end + 1);
}

function jsonValueOk(value: unknown, depth: number): boolean {
  if (value === null) return true;
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return true;
  if (kind === "number") return Number.isFinite(value as number);
  if (depth > 5) return false;
  if (Array.isArray(value)) return value.length <= 20 && value.every((item) => jsonValueOk(item, depth + 1));
  if (kind === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    return entries.length <= 20 && entries.every(([, entry]) => jsonValueOk(entry, depth + 1));
  }
  return false;
}

function redact(text: string, secret: string): string {
  return secret ? text.split(secret).join("[redacted]") : text;
}

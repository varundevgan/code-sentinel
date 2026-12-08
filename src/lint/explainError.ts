import { createHash } from "node:crypto";
import { postChat } from "../ai/chat";
import { AiHttpError, chatCompletionsUrl, chatModelName, isGeminiTarget, userMessageForAiFailure } from "../ai/endpoint";
import { postFreeTask } from "../ai/freeClient";
import { usesFreeTier } from "../ai/route";
import type { AiSettings } from "../testgen/ai";

const SYSTEM_PROMPT = `You explain one underlined error or warning to a programmer who may not know the rule name.
Use simple words. Say why the code is wrong, then how to fix it.
Write at most four short sentences.
Return JSON only: {"summary":"..."}
Do not mention that you are a model.`;

export interface ProblemExplainRequest {
  code: string;
  message: string;
  language: string;
  snippet: string;
}

const cache = new Map<string, string>();

export function readExplainErrorArgument(value: unknown): { code: string; message: string; start: number; length: number } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as { code?: unknown; message?: unknown; start?: unknown; length?: unknown };
  if (typeof record.code !== "string" || typeof record.message !== "string") return undefined;
  if (typeof record.start !== "number" || typeof record.length !== "number") return undefined;
  if (!Number.isFinite(record.start) || !Number.isFinite(record.length)) return undefined;
  return { code: record.code, message: record.message, start: record.start, length: record.length };
}

/** A few lines around the underline, capped so the request stays small. */
export function snippetAround(source: string, start: number, length: number): string {
  const begin = Math.max(0, Math.min(source.length, Math.floor(start)));
  const end = Math.max(begin, Math.min(source.length, begin + Math.max(0, Math.floor(length))));
  let from = source.lastIndexOf("\n", Math.max(0, begin - 1)) + 1;
  for (let extra = 0; extra < 2; extra += 1) {
    const previous = source.lastIndexOf("\n", from - 2);
    if (previous < 0) {
      from = 0;
      break;
    }
    from = previous + 1;
  }
  let to = end;
  for (let extra = 0; extra < 3; extra += 1) {
    const next = source.indexOf("\n", to);
    if (next < 0) {
      to = source.length;
      break;
    }
    to = next + 1;
  }
  const text = source.slice(from, to).replace(/\s+$/, "");
  if (text.length <= 1500) return text;
  return `${text.slice(0, 1500)}\n...`;
}

export async function explainDiagnostic(input: {
  problem: ProblemExplainRequest;
  settings: AiSettings;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  log?: (line: string) => void;
  bypassCache?: boolean;
}): Promise<string> {
  const key = createHash("sha256")
    .update(`${input.problem.language}\n${input.problem.code}\n${input.problem.message}\n${input.problem.snippet}`)
    .digest("hex");
  if (!input.bypassCache) {
    const cached = cache.get(key);
    if (cached) return cached;
  }
  if (usesFreeTier(input.settings) && input.settings.free) {
    const result = await postFreeTask({
      serverUrl: input.settings.free.serverUrl,
      installId: input.settings.free.installId,
      task: "explain-error",
      payload: {
        code: input.problem.code,
        message: input.problem.message,
        language: input.problem.language,
        snippet: input.problem.snippet,
      },
      fetchImpl: input.fetchImpl,
      timeoutMs: input.timeoutMs ?? 30_000,
      log: input.log,
    });
    const summary = parseErrorExplanation(result.text);
    cache.set(key, summary);
    return summary;
  }
  const url = chatCompletionsUrl(input.settings.baseUrl);
  const model = chatModelName(input.settings.model);
  const result = await postChat({
    url,
    baseUrl: input.settings.baseUrl,
    model,
    apiKey: input.settings.apiKey,
    body: {
      model,
      temperature: 0.2,
      max_tokens: 400,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userPrompt(input.problem) },
      ],
    },
    fetchImpl: input.fetchImpl,
    timeoutMs: input.timeoutMs ?? 30_000,
    log: input.log,
  });
  if (result.status < 200 || result.status >= 300) {
    const body = redact(result.text, input.settings.apiKey);
    throw new AiHttpError(
      userMessageForAiFailure({
        status: result.status,
        url,
        model,
        gemini: isGeminiTarget({ baseUrl: input.settings.baseUrl, model }),
        body,
      }),
      result.status,
      body,
      url,
      model,
    );
  }
  const summary = parseErrorExplanation(messageText(JSON.parse(result.text)), input.settings.apiKey);
  cache.set(key, summary);
  return summary;
}

export function parseErrorExplanation(text: string, secret?: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJson(text));
  } catch {
    throw new Error("The explanation was not JSON.");
  }
  const summary = (parsed as { summary?: unknown; explanation?: unknown }).summary ?? (parsed as { explanation?: unknown }).explanation;
  if (typeof summary !== "string" || !summary.trim()) throw new Error("The explanation was empty.");
  const cleaned = summary.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (secret && cleaned.includes(secret)) throw new Error("The explanation included the API key.");
  return cleaned.length > 800 ? `${cleaned.slice(0, 797)}...` : cleaned;
}

export function userPrompt(problem: ProblemExplainRequest): string {
  return [`Language: ${problem.language}`, `Rule: ${problem.code || "unknown"}`, `Message: ${problem.message}`, "", "Code:", problem.snippet || "(no code)"].join("\n");
}

function messageText(payload: unknown): string {
  const choice = (payload as { choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown } }> }).choices?.[0];
  const content = visible(choice?.message?.content);
  if (content.trim()) return content;
  const reasoning = visible(choice?.message?.reasoning_content);
  if (reasoning.includes("{")) return reasoning;
  throw new Error("The AI response did not include an explanation.");
}

function visible(content: unknown): string {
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

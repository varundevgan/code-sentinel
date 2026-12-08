import { chatCompletionsUrl, chatModelName } from "../ai/endpoint";
import { postFreeTask } from "../ai/freeClient";
import { usesFreeTier } from "../ai/route";
import type { AiSettings } from "../testgen/ai";
import { errorMessage } from "../util";
import type { FixDiagnostic, SourceEdit } from "./edits";

const SYSTEM_PROMPT = `You fix one diagnostic in a source file.
Return JSON only: {"start":0,"end":0,"replacement":"new text"}
start and end are absolute character offsets in the full file. replacement is the text that replaces source.slice(start, end).
Change only what the diagnostic requires. Keep the rest of the file untouched.
Do not include markdown fences.`;

export async function requestAiFix(input: {
  source: string;
  diagnostic: FixDiagnostic;
  settings: AiSettings;
  fetchImpl?: typeof fetch;
}): Promise<SourceEdit> {
  const fetchImpl = input.fetchImpl ?? fetch;
  if (usesFreeTier(input.settings) && input.settings.free) {
    const windowed = sourceWindow(input.source, input.diagnostic);
    const result = await postFreeTask({
      serverUrl: input.settings.free.serverUrl,
      installId: input.settings.free.installId,
      task: "fix",
      payload: {
        code: input.diagnostic.code,
        message: input.diagnostic.message,
        start: input.diagnostic.start,
        length: input.diagnostic.length,
        source: windowed.text,
        sliceStart: windowed.sliceStart,
      },
      fetchImpl,
      timeoutMs: 20_000,
    });
    return parseAiFix(result.text, input.source.length);
  }
  const response = await fetchImpl(chatCompletionsUrl(input.settings.baseUrl), {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${input.settings.apiKey}`,
    },
    body: JSON.stringify({
      model: chatModelName(input.settings.model),
      temperature: 0,
      max_tokens: 1200,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userPrompt(input.source, input.diagnostic) },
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
  return parseAiFix(messageText(payload), input.source.length, input.settings.apiKey);
}

export function parseAiFix(text: string, sourceLength: number, secret?: string): SourceEdit {
  let parsed: unknown;
  try {
    parsed = JSON.parse(extractJson(text));
  } catch (error) {
    throw new Error(`AI fix was not a JSON object (${errorMessage(error)}).`);
  }
  const record = parsed as { start?: unknown; end?: unknown; replacement?: unknown };
  if (typeof record.start !== "number" || typeof record.end !== "number" || !Number.isInteger(record.start) || !Number.isInteger(record.end)) {
    throw new Error("AI fix is missing integer start and end offsets.");
  }
  if (typeof record.replacement !== "string") throw new Error("AI fix is missing a replacement string.");
  if (record.start < 0 || record.end < record.start || record.end > sourceLength) {
    throw new Error("AI fix offsets are outside the file.");
  }
  if (record.replacement.length > 8_000) throw new Error("AI fix replacement is too long.");
  if (secret && record.replacement.includes(secret)) throw new Error("AI fix included the API key.");
  return { start: record.start, end: record.end, newText: record.replacement };
}

function userPrompt(source: string, diagnostic: FixDiagnostic): string {
  const window = sourceWindow(source, diagnostic);
  const snippet = source.slice(diagnostic.start, diagnostic.start + diagnostic.length);
  return [
    `Diagnostic ${diagnostic.code}: ${diagnostic.message}`,
    `The diagnostic covers offsets [${diagnostic.start}, ${diagnostic.start + diagnostic.length}) and the text ${JSON.stringify(snippet)}.`,
    window.note,
    "",
    window.text,
  ].join("\n");
}

function sourceWindow(source: string, diagnostic: FixDiagnostic): { text: string; note: string; sliceStart: number } {
  if (source.length <= 12_000) return { text: source, note: "The source below is the full file. Offsets are positions in it.", sliceStart: 0 };
  const start = Math.max(0, diagnostic.start - 2_000);
  const end = Math.min(source.length, diagnostic.start + diagnostic.length + 2_000);
  return {
    text: source.slice(start, end),
    sliceStart: start,
    note: `The source below is a slice of a longer file. The slice starts at offset ${start}. Return absolute offsets in the full file.`,
  };
}

function messageText(payload: unknown): string {
  const content = (payload as { choices?: Array<{ message?: { content?: unknown } }> }).choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => (typeof part === "string" ? part : ((part as { text?: string }).text ?? ""))).join("");
  }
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

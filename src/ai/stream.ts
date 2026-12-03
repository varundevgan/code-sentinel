/** Incremental text from an OpenAI-compatible `stream: true` chat completion. */

export function streamUnsupported(status: number, body: string): boolean {
  if (status !== 400 && status !== 422) return false;
  return /stream/i.test(body) && /(support|recogn|invalid|unknown|unexpected|not allowed|extra)/i.test(body);
}

export function takeSseEvents(buffer: string, flush: boolean): { rest: string; events: string[] } {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const parts = normalized.split("\n\n");
  let rest = "";
  if (!flush) rest = parts.pop() ?? "";
  else if (parts.length === 0 && normalized.trim()) parts.push(normalized);
  const events: string[] = [];
  for (const part of parts) {
    const data = part
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n")
      .trim();
    if (data) events.push(data);
  }
  return { rest, events };
}

/** Text the panel can show while `{"summary":"..."}` is still incomplete. */
export function streamingDisplay(raw: string): string {
  const withoutFence = raw.replace(/^\s*```(?:json)?\s*/i, "");
  const trimmed = withoutFence.trimStart();
  if (!trimmed.startsWith("{")) return collapse(withoutFence.replace(/```\s*$/g, ""));
  const key = /"summary"\s*:\s*"/.exec(trimmed);
  if (!key) return "";
  return collapse(readJsonString(trimmed, key.index + key[0].length).value);
}

export function deltaText(eventData: string): string {
  const trimmed = eventData.trim();
  if (!trimmed || trimmed === "[DONE]") return "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return "";
  }
  const record = parsed as { error?: { message?: unknown }; choices?: Array<{ finish_reason?: unknown; delta?: { content?: unknown }; message?: { content?: unknown } }> };
  if (record.error && typeof record.error === "object" && typeof record.error.message === "string" && record.error.message.trim()) {
    throw new Error(record.error.message.trim());
  }
  const choice = record.choices?.[0];
  return visibleContent(choice?.delta?.content ?? choice?.message?.content);
}

export function eventTruncated(eventData: string): boolean {
  try {
    const parsed = JSON.parse(eventData) as { choices?: Array<{ finish_reason?: unknown }> };
    return parsed.choices?.[0]?.finish_reason === "length";
  } catch {
    return false;
  }
}

export async function readCompletion(
  response: Response,
  onDelta?: (display: string) => void,
): Promise<{ raw: string; content: string; streamed: boolean; truncated: boolean }> {
  const body = response.body;
  if (!body || typeof body.getReader !== "function") {
    return { raw: await response.text(), content: "", streamed: false, truncated: false };
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  let unparsed = "";
  let sseFed = 0;
  let content = "";
  let truncated = false;
  let mode: "unknown" | "json" | "sse" | "text" = "unknown";

  const applySse = (flush: boolean): void => {
    if (sseFed < raw.length) {
      unparsed += raw.slice(sseFed);
      sseFed = raw.length;
    }
    const taken = takeSseEvents(unparsed, flush);
    unparsed = taken.rest;
    for (const event of taken.events) {
      if (eventTruncated(event)) truncated = true;
      const piece = deltaText(event);
      if (!piece) continue;
      content += piece;
      onDelta?.(streamingDisplay(content));
    }
  };

  while (true) {
    const next = await reader.read();
    if (next.done) break;
    raw += decoder.decode(next.value, { stream: true });
    if (mode === "unknown") mode = detectMode(raw);
    if (mode === "text") {
      content = raw;
      onDelta?.(streamingDisplay(content));
    } else if (mode === "sse") applySse(false);
  }
  raw += decoder.decode();
  if (mode === "unknown") mode = detectMode(raw);
  if (mode === "sse") applySse(true);
  if (mode === "text") {
    content = raw;
    onDelta?.(streamingDisplay(content));
  }
  return { raw, content, streamed: mode === "sse" || mode === "text", truncated };
}

function detectMode(raw: string): "unknown" | "json" | "sse" | "text" {
  const head = raw.trimStart();
  if (!head) return "unknown";
  if (head.startsWith("{") || head.startsWith("[")) return "json";
  if (head.startsWith("data:") || head.startsWith("event:") || head.startsWith(":")) return "sse";
  if ("data:".startsWith(head) || "event:".startsWith(head)) return "unknown";
  return "text";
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

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function readJsonString(source: string, start: number): { value: string; closed: boolean } {
  let value = "";
  for (let i = start; i < source.length; i += 1) {
    const char = source[i];
    if (char === "\\") {
      const next = source[i + 1];
      if (next === undefined) break;
      if (next === "u") {
        const hex = source.slice(i + 2, i + 6);
        if (hex.length < 4 || !/^[0-9a-fA-F]{4}$/.test(hex)) break;
        value += String.fromCharCode(Number.parseInt(hex, 16));
        i += 5;
        continue;
      }
      const mapped: Record<string, string> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", '"': '"', "\\": "\\", "/": "/" };
      value += mapped[next] ?? next;
      i += 1;
      continue;
    }
    if (char === '"') return { value, closed: true };
    value += char;
  }
  return { value, closed: false };
}

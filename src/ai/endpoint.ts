/** Join a configured base URL to the chat completions path. Never inserts an extra `/v1`. */
export function chatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
  return `${trimmed}/chat/completions`;
}

/** The OpenAI-compatible Gemini path wants `gemini-3.5-flash-lite`, not `models/gemini-3.5-flash-lite`. */
export function chatModelName(model: string): string {
  return model.trim().replace(/^models\//i, "");
}

export function isGeminiTarget(input: { baseUrl: string; model: string }): boolean {
  return /gemini/i.test(input.model) || /generativelanguage\.googleapis\.com/i.test(input.baseUrl);
}

export class AiHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: string,
    readonly url: string,
    readonly model: string,
  ) {
    super(message);
    this.name = "AiHttpError";
  }
}

const PANEL_ERROR_LIMIT = 240;

/** Google's 404 text when it names a replacement model, shortened for the panel. */
export function modelSuggestionText(body: string | undefined): string | undefined {
  if (!body?.trim()) return undefined;
  const text = providerErrorText(body).replace(/\s+/g, " ").trim();
  if (!/models\/[A-Za-z0-9._-]+/.test(text)) return undefined;
  if (!/\b(use|available|try|instead|update|switch)\b/i.test(text)) return undefined;
  if (text.length <= PANEL_ERROR_LIMIT) return text;
  return `${text.slice(0, PANEL_ERROR_LIMIT - 3)}...`;
}

function providerErrorText(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: unknown } | string; message?: unknown };
    if (typeof parsed.error === "string") return parsed.error;
    if (parsed.error && typeof parsed.error === "object" && typeof parsed.error.message === "string") return parsed.error.message;
    if (typeof parsed.message === "string") return parsed.message;
  } catch {
    // A plain-text body is the message.
  }
  return body;
}

export function userMessageForAiFailure(input: {
  timedOut?: boolean;
  timeoutMs?: number;
  status?: number;
  url?: string;
  model?: string;
  gemini?: boolean;
  body?: string;
}): string {
  if (input.timedOut) {
    const seconds = Math.max(1, Math.round((input.timeoutMs ?? 0) / 1000));
    return `The request went over ${seconds} sec.`;
  }
  if (input.status === 404) {
    const suggestion = modelSuggestionText(input.body);
    if (suggestion) return suggestion;
    return `model or endpoint not found: ${input.url ?? ""} ${input.model ?? ""}`.replace(/\s+/g, " ").trim();
  }
  if (input.status === 429) return input.gemini ? "Gemini quota or rate limit reached" : "API quota or rate limit reached";
  if (input.status === 401 || input.status === 403) return "The API key was rejected. Run Code Sentinel: Set AI API Key and paste the key again.";
  if (input.status) return `AI request failed (${input.status}).`;
  return "The AI request failed.";
}

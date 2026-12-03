/** Join a configured base URL to the chat completions path. Never inserts an extra `/v1`. */
export function chatCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
  return `${trimmed}/chat/completions`;
}

/** The OpenAI-compatible Gemini path wants `gemini-2.5-flash`, not `models/gemini-2.5-flash`. */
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

export function userMessageForAiFailure(input: {
  timedOut?: boolean;
  timeoutMs?: number;
  status?: number;
  url?: string;
  model?: string;
  gemini?: boolean;
}): string {
  if (input.timedOut) {
    const seconds = Math.max(1, Math.round((input.timeoutMs ?? 0) / 1000));
    return `The request went over ${seconds} sec.`;
  }
  if (input.status === 404) return `model or endpoint not found: ${input.url ?? ""} ${input.model ?? ""}`.replace(/\s+/g, " ").trim();
  if (input.status === 429) return input.gemini ? "Gemini quota or rate limit reached" : "API quota or rate limit reached";
  if (input.status === 401 || input.status === 403) return "The API key was rejected. Run Code Sentinel: Set AI API Key and paste the key again.";
  if (input.status) return `AI request failed (${input.status}).`;
  return "The AI request failed.";
}

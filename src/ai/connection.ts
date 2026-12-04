import { chatCompletionsUrl, chatModelName, isGeminiTarget, userMessageForAiFailure } from "./endpoint";
import { postChat } from "./chat";
import type { AiSettings } from "../testgen/ai";
import { errorMessage } from "../util";

export interface ConnectionReport {
  ok: boolean;
  status?: number;
  model: string;
  elapsedMs: number;
  message: string;
}

/** A short chat completion used to check the configured model, key, and base URL. */
export async function testAiConnection(input: {
  settings: AiSettings;
  fetchImpl?: typeof fetch;
  timeoutMs: number;
  headerTimeoutMs?: number;
  modelScope?: string;
  log?: (line: string) => void;
}): Promise<ConnectionReport> {
  const model = chatModelName(input.settings.model);
  const url = chatCompletionsUrl(input.settings.baseUrl);
  const started = Date.now();
  try {
    const result = await postChat({
      url,
      baseUrl: input.settings.baseUrl,
      model,
      apiKey: input.settings.apiKey,
      body: {
        model,
        temperature: 0,
        max_tokens: 16,
        messages: [{ role: "user", content: "Reply with ok" }],
      },
      fetchImpl: input.fetchImpl,
      timeoutMs: input.timeoutMs,
      headerTimeoutMs: input.headerTimeoutMs,
      log: input.log,
      modelScope: input.modelScope,
    });
    if (result.status < 200 || result.status >= 300) {
      const detail = userMessageForAiFailure({
        status: result.status,
        url,
        model,
        gemini: isGeminiTarget({ baseUrl: input.settings.baseUrl, model }),
        body: result.text,
      });
      return {
        ok: false,
        status: result.status,
        model,
        elapsedMs: result.elapsedMs,
        message: `HTTP ${result.status} for ${model} in ${result.elapsedMs}ms. ${detail}`,
      };
    }
    return {
      ok: true,
      status: result.status,
      model,
      elapsedMs: result.elapsedMs,
      message: `HTTP ${result.status} for ${model} in ${result.elapsedMs}ms`,
    };
  } catch (error) {
    return {
      ok: false,
      model,
      elapsedMs: Date.now() - started,
      message: `${errorMessage(error)} (${Date.now() - started}ms)`,
    };
  }
}

import type { CapConfig } from "./caps";

export interface ServerEnv {
  geminiApiKey: string;
  geminiModel: string;
  geminiBaseUrl: string;
  redisUrl: string;
  redisToken: string;
  caps: CapConfig;
  maxInputChars: number;
  maxOutputTokens: number;
}

export type EnvResult = ServerEnv | { error: string };

/** Cheap current lite model. `gemini-2.5-flash-lite` returns 404 for new API keys. */
export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

export function readEnv(source: NodeJS.ProcessEnv): EnvResult {
  const geminiApiKey = source.GEMINI_API_KEY?.trim() ?? "";
  const redisUrl = firstNonEmpty(source.UPSTASH_REDIS_REST_URL, source.KV_REST_API_URL);
  const redisToken = firstNonEmpty(source.UPSTASH_REDIS_REST_TOKEN, source.KV_REST_API_TOKEN);
  if (!geminiApiKey) return { error: "GEMINI_API_KEY is not set." };
  if (!redisUrl || !redisToken) return { error: "Upstash Redis is not configured." };
  return {
    geminiApiKey,
    geminiModel: source.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
    geminiBaseUrl: (source.GEMINI_BASE_URL?.trim() || "https://generativelanguage.googleapis.com/v1beta/openai").replace(/\/+$/, ""),
    redisUrl: redisUrl.replace(/\/+$/, ""),
    redisToken,
    caps: {
      installLimit: positiveInt(source.INSTALL_DAILY_LIMIT, 20, 100_000),
      globalLimit: positiveInt(source.GLOBAL_DAILY_LIMIT, 1000, 1_000_000),
      ipLimit: positiveInt(source.IP_RATE_LIMIT, 10, 10_000),
      ipWindowSec: positiveInt(source.IP_RATE_WINDOW_SEC, 60, 86_400),
    },
    maxInputChars: positiveInt(source.MAX_INPUT_CHARS, 12_000, 100_000),
    maxOutputTokens: positiveInt(source.MAX_OUTPUT_TOKENS, 1200, 8192),
  };
}

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) return trimmed;
  }
  return "";
}

function positiveInt(value: string | undefined, fallback: number, max: number): number {
  if (!value?.trim()) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return Math.min(parsed, max);
}

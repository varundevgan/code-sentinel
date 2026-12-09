import { randomUUID } from "node:crypto";

/** Placeholder host. Change `codeSentinel.ai.freeServerUrl` after the server is deployed. */
export const DEFAULT_FREE_SERVER_URL = "https://code-sentinel-api.vercel.app";

export const GEMINI_API_KEY_URL = "https://aistudio.google.com/apikey";
export const GEMINI_OPENAI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
export const GEMINI_PRESET_MODEL = "gemini-3.5-flash-lite";
export const OPENAI_BASE_URL = "https://api.openai.com/v1";
export const OPENAI_PRESET_MODEL = "gpt-4o-mini";

/** Show a remaining-requests notice at this number and below, including the last request. */
export const LOW_REMAINING_AT = 5;

export const INSTALL_ID_KEY = "codeSentinel.installId";

const INSTALL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface FreeTierTarget {
  serverUrl: string;
  installId: string;
}

export type AiRoute =
  | { mode: "own"; apiKey: string; baseUrl: string; model: string }
  | { mode: "free"; serverUrl: string; installId: string };

export interface RoutedSettings {
  apiKey: string;
  baseUrl: string;
  model: string;
  free?: FreeTierTarget;
}

/** A saved key always wins. Otherwise the request goes to the free server. */
export function chooseAiRoute(input: {
  apiKey: string | undefined;
  baseUrl: string;
  model: string;
  freeServerUrl: string | undefined;
  installId: string;
}): AiRoute {
  const key = input.apiKey?.trim() ?? "";
  if (key) return { mode: "own", apiKey: key, baseUrl: input.baseUrl, model: input.model };
  return { mode: "free", serverUrl: normalizeFreeServerUrl(input.freeServerUrl), installId: input.installId };
}

export function normalizeFreeServerUrl(value: string | undefined): string {
  const trimmed = value?.trim().replace(/\/+$/, "");
  return trimmed || DEFAULT_FREE_SERVER_URL;
}

export function aiSettingsFromRoute(route: AiRoute): RoutedSettings {
  if (route.mode === "own") return { apiKey: route.apiKey, baseUrl: route.baseUrl, model: route.model };
  return {
    apiKey: "",
    baseUrl: route.serverUrl,
    model: "free",
    free: { serverUrl: route.serverUrl, installId: route.installId },
  };
}

export function usesFreeTier(settings: { apiKey?: string; free?: { serverUrl?: string; installId?: string } }): boolean {
  if (settings.apiKey?.trim()) return false;
  return Boolean(settings.free?.serverUrl && settings.free.installId);
}

export function aiConfigured<T extends { apiKey?: string; free?: { serverUrl?: string; installId?: string } }>(
  settings: T | null | undefined,
): settings is T {
  if (!settings) return false;
  return Boolean(settings.apiKey?.trim()) || usesFreeTier(settings);
}

export function aiSourceLabel(settings: { apiKey?: string; model: string }): string {
  return settings.apiKey?.trim() ? settings.model : "the free AI tier";
}

export function lowRemainingMessage(remaining: number, limit: number): string | undefined {
  if (!Number.isFinite(remaining) || remaining < 0 || remaining > LOW_REMAINING_AT) return undefined;
  if (remaining === 0) {
    return `That was the last free Code Sentinel AI request for today (${limit} total). Add your own key to keep going. A free Gemini key is at ${GEMINI_API_KEY_URL}.`;
  }
  const noun = remaining === 1 ? "request" : "requests";
  return `Code Sentinel free AI: ${remaining} ${noun} left today. Add your own key for unlimited use. A free Gemini key is at ${GEMINI_API_KEY_URL}.`;
}

/** Warn once per UTC day when the balance first drops to the low band, and once when it hits zero. */
export function takeLowRemainingNotice(
  input: { remaining: number; limit: number; resetAt: string },
  state: { seen: Set<string> },
): string | undefined {
  const message = lowRemainingMessage(input.remaining, input.limit);
  if (!message) return undefined;
  const key = `${input.resetAt}:${input.remaining === 0 ? "empty" : "low"}`;
  if (state.seen.has(key)) return undefined;
  state.seen.add(key);
  return message;
}

export function isInstallId(value: unknown): value is string {
  return typeof value === "string" && INSTALL_ID.test(value);
}

export interface InstallStore {
  get(key: string): unknown;
  update(key: string, value: string): Thenable<void> | Promise<void>;
}

export async function ensureInstallId(store: InstallStore, create: () => string = randomUUID): Promise<string> {
  const existing = store.get(INSTALL_ID_KEY);
  if (isInstallId(existing)) return existing;
  const created = create();
  await store.update(INSTALL_ID_KEY, created);
  return created;
}

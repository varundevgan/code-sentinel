import { userMessageForAiFailure } from "./endpoint";
import { freeCompleteUrl } from "./freeUrl";

export interface FreeQuota {
  remaining: number;
  limit: number;
  resetAt: string;
}

export type FreeScope = "install" | "global" | "ip" | "service" | "request";

export class FreeTierError extends Error {
  readonly name = "FreeTierError";

  constructor(
    message: string,
    readonly status: number,
    readonly scope: FreeScope | undefined,
    readonly quota?: FreeQuota,
  ) {
    super(message);
  }
}

export function isFreeTierError(error: unknown): error is FreeTierError {
  return error instanceof FreeTierError;
}

type ProblemListener = (error: FreeTierError) => void;
type QuotaListener = (quota: FreeQuota) => void;

let onProblem: ProblemListener = () => undefined;
let onQuota: QuotaListener = () => undefined;
let blocked: { message: string; scope: "install" | "global"; quota?: FreeQuota } | undefined;

export function setFreeTierListeners(listeners: { problem?: ProblemListener; quota?: QuotaListener }): void {
  if (listeners.problem) onProblem = listeners.problem;
  if (listeners.quota) onQuota = listeners.quota;
}

export function resetFreeTierForTests(): void {
  blocked = undefined;
  onProblem = () => undefined;
  onQuota = () => undefined;
}

export async function postFreeTask(input: {
  serverUrl: string;
  installId: string;
  task: "ping" | "explain-function" | "explain-error" | "fix" | "tests" | "jsdoc";
  payload: unknown;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs: number;
  log?: (line: string) => void;
}): Promise<{ text: string; remaining: number; limit: number; resetAt: string }> {
  if (blocked) {
    const error = new FreeTierError(blocked.message, 429, blocked.scope, blocked.quota);
    onProblem(error);
    throw error;
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const url = freeCompleteUrl(input.serverUrl);
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  if (input.signal?.aborted) controller.abort();
  else input.signal?.addEventListener("abort", onAbort);
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, input.timeoutMs);
  const started = Date.now();
  input.log?.(`AI request start ${url} task ${input.task}`);
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ installId: input.installId, task: input.task, input: input.payload }),
      signal: controller.signal,
    });
    const raw = await response.text();
    input.log?.(`AI request ${response.status} in ${Date.now() - started}ms`);
    const parsed = parseBody(raw);
    if (response.status === 429 || response.status === 503) {
      const scope = readScope(parsed.scope);
      const message = typeof parsed.message === "string" && parsed.message.trim()
        ? parsed.message.trim()
        : response.status === 429
          ? "The free AI limit was reached. Add your own API key to keep going."
          : "The free AI service is not available right now. Add your own API key to keep going.";
      const quota = readQuota(parsed);
      if (scope === "install" || scope === "global") blocked = { message, scope, quota };
      const error = new FreeTierError(message, response.status, scope, quota);
      onProblem(error);
      throw error;
    }
    if (!response.ok) {
      const message = typeof parsed.message === "string" && parsed.message.trim()
        ? parsed.message.trim()
        : `Free AI request failed (${response.status}).`;
      throw new FreeTierError(message, response.status, "request");
    }
    if (typeof parsed.content !== "string" || !parsed.content.trim()) {
      throw new FreeTierError("The free AI service returned an empty response.", 502, "service");
    }
    const quota = readQuota(parsed);
    if (quota) onQuota(quota);
    return { text: parsed.content, remaining: quota?.remaining ?? 0, limit: quota?.limit ?? 0, resetAt: quota?.resetAt ?? "" };
  } catch (error) {
    if (isFreeTierError(error)) throw error;
    if (input.signal?.aborted) throw error;
    if (timedOut) throw new Error(userMessageForAiFailure({ timedOut: true, timeoutMs: input.timeoutMs }));
    throw error;
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onAbort);
  }
}

function parseBody(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
  return {};
}

function readScope(value: unknown): FreeScope | undefined {
  if (value === "install" || value === "global" || value === "ip" || value === "service" || value === "request") return value;
  return undefined;
}

function readQuota(parsed: Record<string, unknown>): FreeQuota | undefined {
  if (typeof parsed.remaining !== "number" || typeof parsed.limit !== "number") return undefined;
  return {
    remaining: parsed.remaining,
    limit: parsed.limit,
    resetAt: typeof parsed.resetAt === "string" ? parsed.resetAt : "",
  };
}

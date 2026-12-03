import { userMessageForAiFailure } from "./endpoint";

/** How long to wait for response headers. The body still uses the full `timeoutMs`. */
export const HEADER_TIMEOUT_MS = 10_000;

export interface ModelInspect {
  globalValue?: unknown;
  workspaceValue?: unknown;
  workspaceFolderValue?: unknown;
  globalLanguageValue?: unknown;
  workspaceLanguageValue?: unknown;
  workspaceFolderLanguageValue?: unknown;
  languageId?: string;
}

/** The settings scope that supplied `codeSentinel.ai.model`, from `WorkspaceConfiguration.inspect`. */
export function modelSettingSource(inspected: ModelInspect | undefined): string {
  if (!inspected) return "default";
  const language = inspected.languageId;
  if (inspected.workspaceFolderLanguageValue !== undefined) return language ? `workspace folder (${language})` : "workspace folder";
  if (inspected.workspaceLanguageValue !== undefined) return language ? `workspace (${language})` : "workspace";
  if (inspected.globalLanguageValue !== undefined) return language ? `user (${language})` : "user";
  if (inspected.workspaceFolderValue !== undefined) return "workspace folder";
  if (inspected.workspaceValue !== undefined) return "workspace";
  if (inspected.globalValue !== undefined) return "user";
  return "default";
}

export function responseHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl.trim();
  }
}

export function noHeadersMessage(baseUrl: string, model: string): string {
  return `No response from ${responseHost(baseUrl)} for model ${model} - check codeSentinel.ai.model is valid, e.g. gemini-3.5-flash-lite`;
}

export async function postChat(input: {
  url: string;
  baseUrl: string;
  model: string;
  apiKey: string;
  body: unknown;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs: number;
  headerTimeoutMs?: number;
  log?: (line: string) => void;
  modelScope?: string;
  /** Replaces `response.text()` after a successful status. Error bodies are still read as text. */
  readBody?: (response: Response) => Promise<string>;
}): Promise<{ status: number; text: string; elapsedMs: number }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  const onAbort = (): void => controller.abort();
  if (input.signal?.aborted) controller.abort();
  else input.signal?.addEventListener("abort", onAbort);
  const started = Date.now();
  const scope = input.modelScope ? ` from ${input.modelScope} settings` : "";
  input.log?.(`AI request start ${input.url} model ${input.model}`);
  const request = fetchImpl(input.url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${input.apiKey}`,
    },
    body: JSON.stringify(input.body),
    signal: controller.signal,
  });
  void request.then(
    () => undefined,
    () => undefined,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut: "headers" | "body" | undefined;
  const headerMs = Math.min(input.headerTimeoutMs ?? HEADER_TIMEOUT_MS, input.timeoutMs);
  try {
    const response = await new Promise<Response>((resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = "headers";
        controller.abort();
        reject(abortError());
      }, headerMs);
      request.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (error) => {
          clearTimeout(timer);
          reject(error);
        },
      );
    });
    const read = response.ok && input.readBody ? input.readBody(response) : response.text();
    void read.then(
      () => undefined,
      () => undefined,
    );
    const text = await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = "body";
        controller.abort();
        reject(abortError());
      }, input.timeoutMs);
      read.then(resolve, reject);
    });
    const elapsedMs = Date.now() - started;
    input.log?.(`AI request ${response.status} in ${elapsedMs}ms`);
    return { status: response.status, text, elapsedMs };
  } catch (error) {
    if (input.signal?.aborted) throw new Error("Hover was cancelled.");
    const elapsedMs = Date.now() - started;
    if (timedOut === "headers") {
      input.log?.(`AI request no HTTP status in ${elapsedMs}ms; model ${input.model}${scope}`);
      throw new Error(noHeadersMessage(input.baseUrl, input.model));
    }
    if (timedOut === "body" || isAbortError(error)) {
      input.log?.(`AI request timed out reading the body in ${elapsedMs}ms; model ${input.model}${scope}`);
      throw new Error(userMessageForAiFailure({ timedOut: true, timeoutMs: input.timeoutMs }));
    }
    throw error;
  } finally {
    clearTimeout(timer);
    input.signal?.removeEventListener("abort", onAbort);
  }
}

function abortError(): Error {
  return Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

import { createHash } from "node:crypto";
import { consumeQuota, type QuotaDecision, type RedisClient } from "./caps";
import { readEnv, type ServerEnv } from "./env";
import { askGemini } from "./gemini";
import { PromptError, buildPrompt } from "./prompts";
import { upstashRedis } from "./redis";

const UNAVAILABLE = "The free AI service is not available right now. Add your own API key to keep going. A free Gemini key is at https://aistudio.google.com/apikey.";
const RAW_BODY_LIMIT = 80_000;

export interface HandlerDeps {
  now: () => Date;
  env: ServerEnv;
  redis: RedisClient;
  fetchImpl: typeof fetch;
}

export function depsFromEnv(source: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): HandlerDeps | { error: string } {
  const env = readEnv(source);
  if ("error" in env) return env;
  return {
    now: () => new Date(),
    env,
    redis: upstashRedis(env, fetchImpl),
    fetchImpl,
  };
}

export async function handleComplete(request: Request, deps: HandlerDeps): Promise<Response> {
  if (request.method === "GET") return json(200, { ok: true, service: "code-sentinel" });
  if (request.method !== "POST") return json(405, { error: "method_not_allowed", message: "Use POST." });

  const raw = await request.text();
  if (raw.length > RAW_BODY_LIMIT) {
    return json(413, { error: "payload_too_large", message: "That request is too large for the free AI tier." });
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json(400, { error: "bad_request", message: "The body must be JSON." });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json(400, { error: "bad_request", message: "The body must be a JSON object." });
  }
  const record = body as Record<string, unknown>;
  if ("messages" in record || "prompt" in record || "model" in record) {
    return json(400, {
      error: "unsupported_task",
      message: "This server only accepts Code Sentinel tasks. It is not a general chat API.",
    });
  }
  const extra = Object.keys(record).filter((key) => key !== "installId" && key !== "task" && key !== "input");
  if (extra.length > 0) return json(400, { error: "bad_request", message: "Unexpected field." });
  if (typeof record.installId !== "string" || !isInstallId(record.installId)) {
    return json(400, { error: "bad_request", message: "installId must be the anonymous id from the extension." });
  }
  if (typeof record.task !== "string") return json(400, { error: "bad_request", message: "task is required." });

  let prompt;
  try {
    prompt = buildPrompt(record.task, record.input, deps.env.maxInputChars, deps.env.maxOutputTokens);
  } catch (error) {
    if (error instanceof PromptError) return json(error.status, { error: error.error, message: error.message });
    throw error;
  }

  let decision: QuotaDecision;
  try {
    decision = await consumeQuota(deps.redis, {
      installId: record.installId,
      ipHash: hashIp(clientIp(request.headers)),
      now: deps.now(),
      config: deps.env.caps,
    });
  } catch (error) {
    console.error(`quota failed: ${error instanceof Error ? error.message : "unknown"}`);
    return json(503, { error: "unavailable", message: UNAVAILABLE });
  }
  if (!decision.ok) return quotaResponse(decision);

  const answer = await askGemini({
    baseUrl: deps.env.geminiBaseUrl,
    apiKey: deps.env.geminiApiKey,
    model: deps.env.geminiModel,
    temperature: prompt.temperature,
    maxTokens: prompt.maxTokens,
    messages: prompt.messages,
    fetchImpl: deps.fetchImpl,
  });
  if (!answer.ok) {
    console.error(`gemini failed status ${answer.status} task ${prompt.task}`);
    return json(502, {
      error: "upstream",
      message: "The free AI service could not complete that request. Try again, or add your own API key.",
      remaining: decision.remaining,
      limit: decision.limit,
      resetAt: decision.resetAt,
    });
  }
  return json(
    200,
    { content: answer.content, remaining: decision.remaining, limit: decision.limit, resetAt: decision.resetAt },
    rateHeaders(decision.limit, decision.remaining, decision.resetAt),
  );
}

function quotaResponse(decision: Extract<QuotaDecision, { ok: false }>): Response {
  return json(
    429,
    {
      error: decision.error,
      message: decision.message,
      scope: decision.scope,
      limit: decision.limit,
      remaining: decision.remaining,
      resetAt: decision.resetAt,
    },
    rateHeaders(decision.limit, decision.remaining, decision.resetAt),
  );
}

function rateHeaders(limit: number, remaining: number, resetAt: string): Record<string, string> {
  const reset = Math.floor(new Date(resetAt).getTime() / 1000);
  return {
    "X-RateLimit-Limit": String(limit),
    "X-RateLimit-Remaining": String(remaining),
    "X-RateLimit-Reset": String(Number.isFinite(reset) ? reset : 0),
  };
}

function json(status: number, body: unknown, extra?: Record<string, string>): Response {
  const headers = new Headers({ "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  if (extra) {
    for (const [key, value] of Object.entries(extra)) headers.set(key, value);
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export function isInstallId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function clientIp(headers: Headers): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 80);
  }
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real.slice(0, 80);
  return "unknown";
}

export function hashIp(ip: string): string {
  return createHash("sha256").update(ip).digest("hex").slice(0, 32);
}

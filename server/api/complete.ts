import type { IncomingMessage, ServerResponse } from "node:http";
import { depsFromEnv, handleComplete, type HandlerDeps } from "../src/handler";

const UNAVAILABLE = "The free AI service is not available right now. Add your own API key to keep going. A free Gemini key is at https://aistudio.google.com/apikey.";

let cached: HandlerDeps | { error: string } | undefined;

/** Vercel Node handler. The project root on Vercel is this `server/` directory. */
export default async function handler(req: IncomingMessage & { body?: unknown }, res: ServerResponse): Promise<void> {
  try {
    cached ??= depsFromEnv();
    if ("error" in cached) {
      console.error(cached.error);
      sendJson(res, 503, { ok: false, error: "not_configured", message: UNAVAILABLE });
      return;
    }
    const request = await toRequest(req);
    const response = await handleComplete(request, cached);
    const text = await response.text();
    res.statusCode = response.status;
    response.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });
    res.end(text);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "request failed");
    sendJson(res, 500, { error: "internal", message: UNAVAILABLE });
  }
}

async function toRequest(req: IncomingMessage & { body?: unknown }): Promise<Request> {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === "string") headers.set(key, value);
    else if (Array.isArray(value)) headers.set(key, value.join(", "));
  }
  const method = req.method ?? "GET";
  const body = method === "GET" || method === "HEAD" ? undefined : await readBody(req);
  return new Request("https://code-sentinel.local/api/complete", { method, headers, body });
}

async function readBody(req: IncomingMessage & { body?: unknown }): Promise<string> {
  if (typeof req.body === "string") return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  if (req.body && typeof req.body === "object") return JSON.stringify(req.body);
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("cache-control", "no-store");
  res.end(JSON.stringify(body));
}

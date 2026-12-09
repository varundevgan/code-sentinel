import type { RedisClient } from "./caps";

/** Upstash Redis REST pipeline. The Marketplace integration sets the URL and token. */
export function upstashRedis(input: { redisUrl: string; redisToken: string }, fetchImpl: typeof fetch = fetch): RedisClient {
  return {
    async pipeline(commands: string[][]): Promise<unknown[]> {
      const response = await fetchImpl(`${input.redisUrl}/pipeline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${input.redisToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(commands),
      });
      const text = await response.text();
      if (!response.ok) throw new Error(`Redis request failed (${response.status}).`);
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error("Redis response was not JSON.");
      }
      if (!Array.isArray(parsed)) throw new Error("Redis response was not a pipeline.");
      return parsed.map((item) => {
        const record = item as { result?: unknown; error?: unknown };
        if (record && typeof record === "object" && record.error) throw new Error("Redis command failed.");
        return record?.result;
      });
    },
  };
}

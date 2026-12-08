export async function askGemini(input: {
  baseUrl: string;
  apiKey: string;
  model: string;
  temperature: number;
  maxTokens: number;
  messages: Array<{ role: "system" | "user"; content: string }>;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; content: string } | { ok: false; status: number }> {
  const fetchImpl = input.fetchImpl ?? fetch;
  const url = `${input.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${input.apiKey}`,
    },
    body: JSON.stringify({
      model: input.model.replace(/^models\//i, ""),
      temperature: input.temperature,
      max_tokens: input.maxTokens,
      messages: input.messages,
    }),
  });
  const text = await response.text();
  if (!response.ok) return { ok: false, status: response.status };
  const content = messageContent(text);
  if (!content.trim()) return { ok: false, status: 502 };
  return { ok: true, content };
}

function messageContent(body: string): string {
  try {
    const payload = JSON.parse(body) as { choices?: Array<{ message?: { content?: unknown } }> };
    const content = payload.choices?.[0]?.message?.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      return content
        .map((part) => (typeof part === "string" ? part : ((part as { text?: string }).text ?? "")))
        .join("");
    }
  } catch {
    return "";
  }
  return "";
}

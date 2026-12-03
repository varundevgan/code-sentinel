export type HoverTab = "explanation" | "ai";

export interface HoverAnchor {
  uri: string;
  line: number;
  character: number;
}

export const SHOW_AI_COMMAND = "codeSentinel.hover.showAi";
export const HOVER_COMMANDS = [SHOW_AI_COMMAND];

export function readHoverTab(value: unknown): HoverTab {
  return value === "ai" ? "ai" : "explanation";
}

export function readAnchor(value: unknown): (HoverAnchor & { tab?: HoverTab }) | undefined {
  if (typeof value === "string") {
    try {
      return readAnchor(JSON.parse(value));
    } catch {
      return undefined;
    }
  }
  if (Array.isArray(value)) return readAnchor(value[0]);
  if (!value || typeof value !== "object") return undefined;
  const record = value as { uri?: unknown; line?: unknown; character?: unknown; tab?: unknown };
  if (typeof record.uri !== "string" || !record.uri) return undefined;
  if (typeof record.line !== "number" || typeof record.character !== "number") return undefined;
  if (!Number.isFinite(record.line) || !Number.isFinite(record.character)) return undefined;
  const tab = record.tab === "ai" || record.tab === "explanation" ? record.tab : undefined;
  return { uri: record.uri, line: record.line, character: record.character, tab };
}

/**
 * The hover never tries to rebuild itself. `explanation` leads with the docs.
 * `ai` leads with the cached summary, then the same docs. The link opens a side panel.
 */
export function renderFunctionHover(input: {
  defaultTab: HoverTab;
  explanation: string;
  cached?: string;
  explainEnabled: boolean;
  anchor: HoverAnchor;
}): string {
  const docs = input.explanation.trim() || "No documentation for this function.";
  if (!input.explainEnabled) return docs;
  const summary = input.cached?.trim();
  const ai = [
    "**AI Explanation**",
    "",
    summary || "Not generated yet.",
    "",
    commandLink("Open AI Explanation", SHOW_AI_COMMAND, input.anchor),
  ].join("\n");
  const explanation = `**Explanation**\n\n${docs}`;
  return input.defaultTab === "ai" ? `${ai}\n\n${explanation}` : `${explanation}\n\n${ai}`;
}

export type AiPanelStatus = "loading" | "streaming" | "ready" | "error" | "no-key" | "off";

export function renderAiPanel(input: { name: string; status: AiPanelStatus; summary?: string; error?: string; nonce: string; elapsedSeconds?: number }): string {
  const title = escapeHtml(input.name || "Function");
  let body = "<p>Hover a function name and choose Open AI Explanation.</p>";
  if (input.status === "loading") {
    const elapsed = input.elapsedSeconds && input.elapsedSeconds > 0 ? ` ${input.elapsedSeconds}s` : "";
    body = `<p>Loading explanation for <strong>${title}</strong>…${elapsed}</p>`;
  }
  else if (input.status === "streaming") {
    body = `<h2>${title}</h2><p><span id="stream">${escapeHtml(input.summary ?? "")}</span><span id="cursor" class="caret"></span></p>`;
  }
  else if (input.status === "ready") body = `<h2>${title}</h2><p>${escapeHtml(input.summary?.trim() || "The model did not return an explanation.")}</p>`;
  else if (input.status === "no-key") body = `<p>Set an AI API key with <strong>Code Sentinel: Set AI API Key</strong>, then choose Retry.</p>`;
  else if (input.status === "off") body = "<p>AI explanations are turned off.</p>";
  else if (input.status === "error") {
    const partial = input.summary?.trim() ? `<p>${escapeHtml(input.summary.trim())}</p>` : "";
    body = `${partial}<p>${escapeHtml(input.error?.trim() || "The explanation failed.")}</p>`;
  }
  const retry = input.status === "loading" || input.status === "streaming" ? "" : `<p><button id="retry" type="button">Retry</button></p>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${escapeHtml(input.nonce)}';" />
<style>
  body { font: 14px/1.5 var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); padding: 16px; }
  button { font: inherit; padding: 4px 10px; }
  .caret { display: inline-block; width: 2px; height: 1em; margin-left: 2px; vertical-align: text-bottom; background: var(--vscode-foreground); animation: blink 1s step-end infinite; }
  @keyframes blink { 50% { opacity: 0; } }
</style>
</head>
<body>
${body}
${retry}
<script nonce="${escapeHtml(input.nonce)}">
const vscode = acquireVsCodeApi();
document.getElementById("retry")?.addEventListener("click", () => vscode.postMessage({ type: "retry" }));
const stream = document.getElementById("stream");
window.addEventListener("message", (event) => {
  const message = event.data;
  if (message && message.type === "delta" && stream) stream.textContent = String(message.text ?? "");
});
if (stream) vscode.postMessage({ type: "ready" });
</script>
</body>
</html>`;
}

function commandLink(label: string, command: string, args: unknown): string {
  return `[${label}](command:${command}?${encodeURIComponent(JSON.stringify(args))})`;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

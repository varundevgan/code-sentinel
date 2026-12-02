export type HoverTab = "explanation" | "ai";

export interface HoverAnchor {
  uri: string;
  line: number;
  character: number;
}

export const SELECT_TAB_COMMAND = "codeSentinel.hover.selectTab";
export const RETRY_AI_COMMAND = "codeSentinel.hover.retryAi";
export const HOVER_COMMANDS = [SELECT_TAB_COMMAND, RETRY_AI_COMMAND];

/** Stored on a failed lookup so the card can tell the user to save a key. */
export const NO_API_KEY = "no-key";

export interface AiView {
  slot: "loading" | "ready" | "error" | "no-key" | "off";
  summary?: string;
  error?: string;
  /** True only when the AI tab is showing and a request should start. */
  fetch: boolean;
}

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

/** Remembers the tab the user picked. The next hover uses it even if the card was not rebuilt yet. */
export class HoverTabSession {
  private selected: HoverTab | undefined;

  current(fallback: HoverTab): HoverTab {
    return this.selected ?? fallback;
  }

  select(tab: HoverTab): void {
    this.selected = tab;
  }
}

export const HOVER_REVEAL_WAIT_MS = 50;

export interface HoverCaret {
  uri: string;
  setSelection(line: number, character: number): void;
}

/**
 * VS Code ignores showHover while the previous card is still open, and it can
 * reuse that card for the same caret position. Hide it, move the caret off the
 * word and back, then show the hover again.
 */
export async function reopenHover(input: {
  anchor: HoverAnchor;
  editor: HoverCaret | undefined;
  hide: () => Promise<void>;
  wait: (ms: number) => Promise<void>;
  show: () => Promise<void>;
}): Promise<boolean> {
  const editor = input.editor;
  if (!editor || editor.uri !== input.anchor.uri) return false;
  await input.hide();
  const away = stepAway(input.anchor);
  editor.setSelection(away.line, away.character);
  await input.wait(HOVER_REVEAL_WAIT_MS);
  editor.setSelection(input.anchor.line, input.anchor.character);
  await input.wait(HOVER_REVEAL_WAIT_MS);
  await input.show();
  return true;
}

export function stepAway(anchor: HoverAnchor): { line: number; character: number } {
  if (anchor.character > 0) return { line: anchor.line, character: anchor.character - 1 };
  if (anchor.line > 0) return { line: anchor.line - 1, character: 0 };
  return { line: 0, character: 1 };
}

/**
 * The AI request runs only for the AI tab, and only when there is nothing cached.
 * The explanation tab never spends a token.
 */
export function planAiView(input: { tab: HoverTab; explainEnabled: boolean; cached?: string; error?: string }): AiView {
  if (input.tab !== "ai") return { slot: "ready", fetch: false };
  if (!input.explainEnabled) return { slot: "off", fetch: false };
  if (input.cached) return { slot: "ready", summary: input.cached, fetch: false };
  if (input.error === NO_API_KEY) return { slot: "no-key", fetch: false };
  if (input.error) return { slot: "error", error: input.error, fetch: false };
  return { slot: "loading", fetch: true };
}

export function renderHoverTabs(input: { tab: HoverTab; explanation: string; ai: AiView; anchor: HoverAnchor }): string {
  const bar = tabBar(input.tab, input.anchor);
  const body = input.tab === "ai" ? aiBody(input.ai, input.anchor) : input.explanation.trim() || "No documentation for this function.";
  return `${bar}\n\n${body}`;
}

/** A finished request should reopen the hover only if the user is still on the AI tab and this is the latest request. */
export function shouldRefreshHover(input: { requestId: number; latestId: number; tab: HoverTab }): boolean {
  return input.requestId === input.latestId && input.tab === "ai";
}

function tabBar(active: HoverTab, anchor: HoverAnchor): string {
  const explanation = active === "explanation" ? "**Explanation**" : link("Explanation", SELECT_TAB_COMMAND, { ...anchor, tab: "explanation" });
  const ai = active === "ai" ? "**AI Explanation**" : link("AI Explanation", SELECT_TAB_COMMAND, { ...anchor, tab: "ai" });
  return `${explanation} | ${ai}`;
}

function aiBody(ai: AiView, anchor: HoverAnchor): string {
  if (ai.slot === "off") return "AI explanations are turned off.";
  if (ai.slot === "no-key") {
    return `Set an AI API key with the command **Code Sentinel: Set AI API Key** to see a plain-English explanation.\n\n${link("Retry", RETRY_AI_COMMAND, anchor)}`;
  }
  if (ai.slot === "loading") return "Loading...";
  if (ai.slot === "ready") return ai.summary?.trim() || "The model did not return an explanation.";
  const reason = ai.error?.trim() || "The explanation failed.";
  return `${reason}\n\n${link("Retry", RETRY_AI_COMMAND, anchor)}`;
}

function link(label: string, command: string, args: unknown): string {
  return `[${label}](command:${command}?${encodeURIComponent(JSON.stringify(args))})`;
}

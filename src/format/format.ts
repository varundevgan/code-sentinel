import { errorMessage } from "../util";
import { formatWithRuff } from "../lint/ruffRun";
import { isFormatLanguage } from "./policy";
import { formatWithPrettier } from "./prettier";

export type FormatOutcome =
  | { kind: "formatted"; text: string }
  | { kind: "unchanged" }
  | { kind: "skipped"; reason: string }
  | { kind: "error"; message: string };

const MAX_CHARS = 200_000;

/** Message for an explicit format request. A successful format has no message; the edit is the result. */
export function formatStatus(outcome: FormatOutcome): { level: "error" | "info"; text: string } | undefined {
  if (outcome.kind === "formatted") return undefined;
  if (outcome.kind === "error") return { level: "error", text: `Code Sentinel could not format this file: ${outcome.message}` };
  if (outcome.kind === "unchanged") return { level: "info", text: "Code Sentinel: this file is already formatted." };
  if (outcome.reason === "too-large") return { level: "info", text: "Code Sentinel left this file alone because it is larger than 200 KB." };
  if (outcome.reason === "disabled") return { level: "info", text: "Code Sentinel formatting is turned off. Enable codeSentinel.format.enabled." };
  if (outcome.reason === "changed") return { level: "info", text: "The file changed while Code Sentinel was formatting. Run Code Sentinel: Format Document again." };
  return { level: "info", text: "Code Sentinel formats JavaScript, TypeScript, JSX, TSX, and Python." };
}

/**
 * JavaScript and TypeScript go through Prettier. Python goes through Ruff.
 * Prettier has no official Python parser, so Python is not sent to it.
 */
export async function formatSource(input: {
  source: string;
  filePath: string;
  languageId: string;
  cwd: string;
  root: string;
}): Promise<FormatOutcome> {
  if (!isFormatLanguage(input.languageId)) return { kind: "skipped", reason: "unsupported" };
  if (!input.source || input.source.includes("\0")) return { kind: "unchanged" };
  if (input.source.length > MAX_CHARS) return { kind: "skipped", reason: "too-large" };
  try {
    const next =
      input.languageId === "python"
        ? await formatWithRuff({ source: input.source, fileName: input.filePath, cwd: input.cwd, root: input.root })
        : await formatWithPrettier(input.source, input.filePath, input.root);
    if (next === input.source) return { kind: "unchanged" };
    return { kind: "formatted", text: next };
  } catch (error) {
    return { kind: "error", message: errorMessage(error) };
  }
}

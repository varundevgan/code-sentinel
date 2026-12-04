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

import * as path from "node:path";
import type { AnalysisDiagnostic, LintFix } from "../types";
import { errorMessage } from "../util";
import { positionToOffset } from "./positions";
import { codeIgnored, loadRuffSettings, pathMatchesRuffPattern } from "./ruffConfig";
import { ruffAutofixIsSafe } from "./ruffSafety";

export interface RuffLintInput {
  source: string;
  fileName: string;
  cwd: string;
  root: string;
}

interface RuffEdit {
  content: string | null;
  location: { row: number; column: number };
  end_location: { row: number; column: number };
}

interface RuffDiagnostic {
  code: string | null;
  message: string;
  tags?: string[];
  start_location: { row: number; column: number };
  end_location: { row: number; column: number };
  fix: { message: string | null; edits: RuffEdit[] } | null;
}

interface RuffWorkspace {
  check(contents: string): RuffDiagnostic[];
  format(contents: string): string;
  free(): void;
}

let workspaceCache: { key: string; workspace: RuffWorkspace } | undefined;

/**
 * Lint one Python file with the Ruff WebAssembly build shipped in the extension.
 * The nearest project config is passed through. Otherwise a small built-in select is used.
 */
export async function lintWithRuff(input: RuffLintInput): Promise<AnalysisDiagnostic[]> {
  if (!input.source || input.source.includes("\0") || input.source.length > 200_000) return [];
  const loaded = loadRuffSettings(input.cwd, input.root);
  if (loaded.problems.length > 0 && !loaded.configPath) return loaded.problems;
  try {
    const workspace = await workspaceFor(loaded.settings);
    const found = workspace.check(input.source).flatMap((diagnostic) => {
      const converted = fromRuff(input.source, input.fileName, diagnostic);
      return converted ? [converted] : [];
    });
    const configDir = loaded.configPath ? path.dirname(loaded.configPath) : input.root;
    const filtered = found.filter((diagnostic) => !ignoredByFile(diagnostic.code, input.fileName, configDir, loaded.perFileIgnores));
    return [...loaded.problems, ...filtered];
  } catch (error) {
    return [
      ...loaded.problems,
      {
        message: `Ruff could not lint this file: ${errorMessage(error)}`,
        severity: "warning",
        code: "ruff",
        start: 0,
        length: 1,
      },
    ];
  }
}

/** Format one Python file with the same Ruff settings the linter uses. */
export async function formatWithRuff(input: RuffLintInput): Promise<string> {
  const loaded = loadRuffSettings(input.cwd, input.root);
  const workspace = await workspaceFor(loaded.settings);
  return workspace.format(input.source);
}

async function workspaceFor(settings: Record<string, unknown>): Promise<RuffWorkspace> {
  const key = JSON.stringify(settings);
  if (workspaceCache?.key === key) return workspaceCache.workspace;
  const mod = await import("@astral-sh/ruff-wasm-nodejs");
  const api = (mod as { Workspace?: unknown; PositionEncoding?: { Utf16: number }; default?: { Workspace?: unknown; PositionEncoding?: { Utf16: number } } }).Workspace
    ? (mod as { Workspace: new (options: unknown, encoding: number) => RuffWorkspace; PositionEncoding: { Utf16: number } })
    : (mod as { default: { Workspace: new (options: unknown, encoding: number) => RuffWorkspace; PositionEncoding: { Utf16: number } } }).default;
  workspaceCache?.workspace.free();
  const workspace = new api.Workspace(settings, api.PositionEncoding.Utf16);
  workspaceCache = { key, workspace };
  return workspace;
}

function fromRuff(source: string, fileName: string, diagnostic: RuffDiagnostic): AnalysisDiagnostic | undefined {
  if (!diagnostic?.message || !diagnostic.start_location) return undefined;
  const start = positionToOffset(source, diagnostic.start_location.row, diagnostic.start_location.column);
  const end = positionToOffset(source, diagnostic.end_location.row, diagnostic.end_location.column);
  const code = diagnostic.code ?? "ruff";
  const tags: Array<"unnecessary" | "deprecated"> = [];
  if (diagnostic.tags?.includes("unnecessary")) tags.push("unnecessary");
  if (diagnostic.tags?.includes("deprecated")) tags.push("deprecated");
  const fixes = ruffFixes(source, fileName, code, diagnostic.fix);
  return {
    message: diagnostic.message,
    severity: ruffSeverity(code),
    code,
    start,
    length: Math.max(1, end - start),
    tags: tags.length > 0 ? tags : undefined,
    fixes: fixes.length > 0 ? fixes : undefined,
  };
}

function ruffFixes(source: string, fileName: string, code: string, fix: RuffDiagnostic["fix"]): LintFix[] {
  if (!fix?.edits?.length) return [];
  const edits = fix.edits.map((edit) => ({
    start: positionToOffset(source, edit.location.row, edit.location.column),
    end: positionToOffset(source, edit.end_location.row, edit.end_location.column),
    newText: edit.content ?? "",
  }));
  return [{ title: fix.message || `Fix this ${code} problem`, edits, preferred: true, safe: ruffAutofixIsSafe(code, fileName) }];
}

function ruffSeverity(code: string): AnalysisDiagnostic["severity"] {
  if (code === "invalid-syntax" || code.startsWith("E9")) return "error";
  if (code === "F821" || code === "F822" || code === "F823") return "error";
  if (/^F\d+$/.test(code) && code !== "F401" && code !== "F841" && code !== "F541") return "error";
  return "warning";
}

function ignoredByFile(code: string, fileName: string, configDir: string, ignores: Record<string, string[]>): boolean {
  for (const [pattern, selectors] of Object.entries(ignores)) {
    if (!pathMatchesRuffPattern(pattern, fileName, configDir)) continue;
    if (codeIgnored(code, selectors)) return true;
  }
  return false;
}

import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import type { AnalysisDiagnostic, LintFix } from "../types";
import { errorMessage } from "../util";
import { findEslintConfig, type EslintConfigHit } from "./eslintConfig";
import { positionToOffset } from "./positions";
import { builtinEslintConfig, type LintPreset } from "./presets";

export interface EslintLintInput {
  source: string;
  /** Absolute path used so ESLint can match overrides and resolve plugins. */
  fileName: string;
  cwd: string;
  root: string;
  preset: LintPreset;
}

interface EslintMessage {
  ruleId: string | null;
  severity: number;
  fatal?: boolean;
  message: string;
  line: number;
  column: number;
  endLine?: number;
  endColumn?: number;
  fix?: { range: [number, number]; text: string };
  suggestions?: Array<{ desc?: string; fix: { range: [number, number]; text: string } }>;
}

interface LintEngine {
  lintText(code: string, options?: { filePath?: string; warnIgnored?: boolean }): Promise<Array<{ messages: EslintMessage[] }>>;
}

type LintCtor = new (options: Record<string, unknown>) => LintEngine;

const engines = new Map<string, LintEngine>();

/**
 * Lint one file with ESLint 9.
 * A project config (flat or eslintrc) is used as-is, including its plugins.
 * Otherwise the built-in preset runs on the ESLint copy shipped with the extension.
 */
export async function lintWithEslint(input: EslintLintInput): Promise<AnalysisDiagnostic[]> {
  if (!input.source || input.source.includes("\0") || input.source.length > 200_000) return [];
  const config = findEslintConfig(input.cwd, input.root);
  try {
    const engine = await engineFor(input, config);
    const results = await engine.lintText(input.source, { filePath: input.fileName, warnIgnored: false });
    const messages = results[0]?.messages ?? [];
    return messages.flatMap((message) => {
      const diagnostic = fromMessage(input.source, message);
      return diagnostic ? [diagnostic] : [];
    });
  } catch (error) {
    return [
      {
        message: `ESLint could not lint this file: ${clip(errorMessage(error))}`,
        severity: "warning",
        code: "eslint",
        start: 0,
        length: 1,
      },
    ];
  }
}

async function engineFor(input: EslintLintInput, config: EslintConfigHit | undefined): Promise<LintEngine> {
  const stamp = config ? safeMtime(config.path) : 0;
  const key = `${config?.kind ?? "preset"}:${config?.path ?? input.preset}:${stamp}:${input.root}`;
  const cached = engines.get(key);
  if (cached) return cached;
  const engine = config ? await projectEngine(config) : await presetEngine(input);
  engines.set(key, engine);
  return engine;
}

async function presetEngine(input: EslintLintInput): Promise<LintEngine> {
  const ESLint = await bundledFlat();
  const overrideConfig = await builtinEslintConfig(input.preset);
  return new ESLint({
    cwd: input.root,
    overrideConfigFile: true,
    overrideConfig,
    ignore: false,
  });
}

async function projectEngine(config: EslintConfigHit): Promise<LintEngine> {
  if (config.kind === "flat") {
    const ESLint = await flatConstructor(path.dirname(config.path));
    return new ESLint({
      cwd: path.dirname(config.path),
      overrideConfigFile: config.path,
    });
  }
  const Legacy = await legacyConstructor();
  const directory = path.dirname(config.path);
  if (config.kind === "package") {
    const parsed = JSON.parse(fs.readFileSync(config.path, "utf8")) as { eslintConfig?: Record<string, unknown> };
    return new Legacy({
      cwd: directory,
      useEslintrc: false,
      overrideConfig: parsed.eslintConfig ?? {},
      resolvePluginsRelativeTo: directory,
    });
  }
  return new Legacy({
    cwd: directory,
    useEslintrc: false,
    overrideConfigFile: config.path,
    resolvePluginsRelativeTo: directory,
  });
}

async function flatConstructor(projectDir: string): Promise<LintCtor> {
  try {
    const req = createRequire(path.join(projectDir, "package.json"));
    const pkg = req("eslint/package.json") as { version?: string };
    const major = Number(String(pkg.version ?? "0").split(".")[0]);
    if (major >= 9) {
      const local = req("eslint") as { ESLint?: unknown };
      if (typeof local.ESLint === "function") return local.ESLint as LintCtor;
    }
  } catch {
    // The project has no usable ESLint 9. The copy shipped with the extension loads the config.
  }
  return bundledFlat();
}

async function bundledFlat(): Promise<LintCtor> {
  const mod = await import("eslint");
  const ctor = named(mod, "ESLint");
  if (typeof ctor !== "function") throw new Error("The bundled ESLint build is missing the ESLint class.");
  return ctor as LintCtor;
}

async function legacyConstructor(): Promise<LintCtor> {
  const mod = await import("eslint");
  const load = named(mod, "loadESLint");
  if (typeof load !== "function") throw new Error("This ESLint build cannot read an eslintrc config.");
  const ctor = await (load as (options: { useFlatConfig: boolean }) => Promise<unknown>)({ useFlatConfig: false });
  if (typeof ctor !== "function") throw new Error("This ESLint build cannot read an eslintrc config.");
  return ctor as LintCtor;
}

function named(mod: unknown, key: string): unknown {
  if (mod && typeof mod === "object" && key in mod) return (mod as Record<string, unknown>)[key];
  const fallback = mod && typeof mod === "object" && "default" in mod ? (mod as { default?: unknown }).default : undefined;
  if (fallback && typeof fallback === "object" && key in fallback) return (fallback as Record<string, unknown>)[key];
  return undefined;
}

function fromMessage(source: string, message: EslintMessage): AnalysisDiagnostic | undefined {
  if (!message || message.severity === 0 || !message.message) return undefined;
  const start = positionToOffset(source, message.line || 1, message.column || 1);
  const end = message.endLine && message.endColumn ? positionToOffset(source, message.endLine, message.endColumn) : start + 1;
  const fixes = fixesFrom(message);
  const code = message.ruleId ?? (message.fatal ? "eslint-parse" : "eslint");
  return {
    message: message.message,
    severity: message.fatal || message.severity >= 2 ? "error" : "warning",
    code,
    codeTarget: ruleUrl(message.ruleId),
    start,
    length: Math.max(1, end - start),
    fixes: fixes.length > 0 ? fixes : undefined,
  };
}

function fixesFrom(message: EslintMessage): LintFix[] {
  const fixes: LintFix[] = [];
  if (message.fix) {
    fixes.push({
      title: message.ruleId ? `Fix this ${message.ruleId} problem` : "Fix this ESLint problem",
      edits: [{ start: message.fix.range[0], end: message.fix.range[1], newText: message.fix.text }],
      preferred: true,
      safe: true,
    });
  }
  for (const suggestion of message.suggestions ?? []) {
    if (!suggestion.fix) continue;
    fixes.push({
      title: suggestion.desc || "Apply the ESLint suggestion",
      edits: [{ start: suggestion.fix.range[0], end: suggestion.fix.range[1], newText: suggestion.fix.text }],
      safe: false,
    });
  }
  return fixes;
}

function ruleUrl(ruleId: string | null): string | undefined {
  if (!ruleId) return undefined;
  if (ruleId.startsWith("@typescript-eslint/")) return `https://typescript-eslint.io/rules/${ruleId.slice("@typescript-eslint/".length)}`;
  if (ruleId.startsWith("react-hooks/")) return "https://react.dev/reference/eslint-plugin-react-hooks";
  if (ruleId.startsWith("react/")) return `https://github.com/jsx-eslint/eslint-plugin-react/blob/master/docs/rules/${ruleId.slice("react/".length)}.md`;
  if (!ruleId.includes("/")) return `https://eslint.org/docs/latest/rules/${ruleId}`;
  return undefined;
}

function safeMtime(filePath: string): number {
  try {
    return fs.statSync(filePath).mtimeMs;
  } catch {
    return 0;
  }
}

function clip(text: string): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length > 400 ? `${oneLine.slice(0, 397)}...` : oneLine;
}

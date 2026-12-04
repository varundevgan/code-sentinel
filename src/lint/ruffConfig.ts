import * as fs from "node:fs";
import * as path from "node:path";
import { parse as parseTomlText } from "toml";
import type { AnalysisDiagnostic } from "../types";

/** Used when the project has no ruff.toml, .ruff.toml, or [tool.ruff] table. */
export const BUILTIN_RUFF_SETTINGS: Record<string, unknown> = {
  "target-version": "py311",
  "line-length": 100,
  lint: {
    select: ["E", "F", "W", "I", "UP", "B"],
    ignore: ["E501"],
  },
};

export interface RuffSettings {
  settings: Record<string, unknown>;
  perFileIgnores: Record<string, string[]>;
  configPath?: string;
  problems: AnalysisDiagnostic[];
}

export function findRuffConfig(startDir: string, root: string): { path: string; kind: "toml" | "pyproject" } | undefined {
  for (const dir of directories(startDir, root)) {
    for (const name of ["ruff.toml", ".ruff.toml"]) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return { path: candidate, kind: "toml" };
    }
    const pyproject = path.join(dir, "pyproject.toml");
    if (fs.existsSync(pyproject) && fileMentionsRuff(pyproject)) return { path: pyproject, kind: "pyproject" };
  }
  return undefined;
}

export function loadRuffSettings(startDir: string, root: string): RuffSettings {
  const found = findRuffConfig(startDir, root);
  if (!found) return { settings: BUILTIN_RUFF_SETTINGS, perFileIgnores: {}, problems: [] };
  try {
    const loaded = readSettings(found.path, found.kind, new Set());
    return { ...loaded, configPath: found.path };
  } catch (error) {
    return {
      settings: BUILTIN_RUFF_SETTINGS,
      perFileIgnores: {},
      configPath: found.path,
      problems: [
        {
          message: `Ruff could not read ${path.basename(found.path)}: ${error instanceof Error ? error.message : String(error)}`,
          severity: "warning",
          code: "ruff-config",
          start: 0,
          length: 1,
        },
      ],
    };
  }
}

export function pathMatchesRuffPattern(pattern: string, filePath: string, configDir: string): boolean {
  const relative = path.relative(configDir, filePath).split(path.sep).join("/");
  const normalized = pattern.split("\\").join("/");
  return globMatch(normalized, relative) || globMatch(normalized, path.basename(filePath));
}

function globMatch(pattern: string, value: string): boolean {
  let expression = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "*" && pattern[index + 1] === "*") {
      if (pattern[index + 2] === "/") {
        expression += "(?:.*/)?";
        index += 2;
        continue;
      }
      expression += ".*";
      index += 1;
      continue;
    }
    if (char === "*") {
      expression += "[^/]*";
      continue;
    }
    if (char === "?") {
      expression += "[^/]";
      continue;
    }
    expression += /[.+^${}()|[\]\\]/.test(char ?? "") ? `\\${char}` : char;
  }
  return new RegExp(`${expression}$`).test(value);
}

export function codeIgnored(code: string, selectors: readonly string[]): boolean {
  return selectors.some((selector) => code === selector || code.startsWith(selector));
}

function readSettings(filePath: string, kind: "toml" | "pyproject", seen: Set<string>): { settings: Record<string, unknown>; perFileIgnores: Record<string, string[]>; problems: AnalysisDiagnostic[] } {
  const real = fs.realpathSync(filePath);
  if (seen.has(real)) return { settings: {}, perFileIgnores: {}, problems: [] };
  seen.add(real);
  const parsed = parseToml(fs.readFileSync(filePath, "utf8"));
  const table = kind === "pyproject" ? ruffTable(parsed) : parsed;
  if (!table) return { settings: {}, perFileIgnores: {}, problems: [] };
  const problems: AnalysisDiagnostic[] = [];
  let settings = { ...table };
  const extend = settings.extend;
  delete settings.extend;
  if (typeof extend === "string" || Array.isArray(extend)) {
    const files = (Array.isArray(extend) ? extend : [extend]).filter((item): item is string => typeof item === "string");
    let base: Record<string, unknown> = {};
    for (const item of files) {
      const resolved = path.resolve(path.dirname(filePath), item);
      if (!fs.existsSync(resolved)) {
        problems.push({
          message: `Ruff extend file was not found: ${item}`,
          severity: "warning",
          code: "ruff-config",
          start: 0,
          length: 1,
        });
        continue;
      }
      const parent = readSettings(resolved, "toml", seen);
      problems.push(...parent.problems);
      base = deepMerge(base, parent.settings);
    }
    settings = deepMerge(base, settings);
  }
  const lint = isRecord(settings.lint) ? { ...settings.lint } : undefined;
  const perFileIgnores = lint ? stringMap(lint["per-file-ignores"]) : {};
  if (lint) {
    const select = stringList(lint.select);
    const extendSelect = stringList(lint["extend-select"]);
    const ignore = stringList(lint.ignore);
    const extendIgnore = stringList(lint["extend-ignore"]);
    if (extendSelect.length > 0) lint.select = [...select, ...extendSelect];
    if (extendIgnore.length > 0) lint.ignore = [...ignore, ...extendIgnore];
    delete lint["extend-select"];
    delete lint["extend-ignore"];
    delete lint["per-file-ignores"];
    settings.lint = lint;
  }
  return { settings, perFileIgnores, problems };
}

function parseToml(text: string): Record<string, unknown> {
  const parsed: unknown = parseTomlText(text);
  if (!isRecord(parsed)) throw new Error("The config was not a table.");
  return parsed;
}

function ruffTable(parsed: Record<string, unknown>): Record<string, unknown> | undefined {
  const tool = parsed.tool;
  if (!isRecord(tool) || !isRecord(tool.ruff)) return undefined;
  return tool.ruff;
}

function fileMentionsRuff(filePath: string): boolean {
  try {
    return /^\s*\[tool\.ruff(?:\.|\])/m.test(fs.readFileSync(filePath, "utf8"));
  } catch {
    return false;
  }
}

function directories(startDir: string, root: string): string[] {
  const stop = path.resolve(root);
  const dirs: string[] = [];
  let current = path.resolve(startDir);
  for (;;) {
    dirs.push(current);
    if (current === stop) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

function deepMerge(base: Record<string, unknown>, extra: Record<string, unknown>): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(extra)) {
    const current = merged[key];
    if (isRecord(current) && isRecord(value)) merged[key] = deepMerge(current, value);
    else merged[key] = value;
  }
  return merged;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

function stringMap(value: unknown): Record<string, string[]> {
  if (!isRecord(value)) return {};
  const result: Record<string, string[]> = {};
  for (const [key, item] of Object.entries(value)) result[key] = stringList(item);
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

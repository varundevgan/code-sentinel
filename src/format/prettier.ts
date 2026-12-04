import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { errorMessage } from "../util";

interface PrettierApi {
  format(source: string, options: Record<string, unknown>): Promise<string> | string;
  resolveConfig(filePath: string, options?: { editorconfig?: boolean; useCache?: boolean }): Promise<Record<string, unknown> | null>;
  getFileInfo(filePath: string, options?: { ignorePath?: string; resolveConfig?: boolean }): Promise<{ ignored?: boolean }>;
}

const requireFromHere = createRequire(__filename);

/** Set from the extension's install directory so the bundled copy resolves inside the extension host. */
let extensionRoot: string | undefined;

export function setFormattingExtensionRoot(root: string): void {
  extensionRoot = root;
}

/**
 * Format with the project's Prettier when it is 2 or newer, otherwise the copy
 * shipped with the extension. `resolveConfig` reads `.prettierrc*`, `prettier.config.*`,
 * the `prettier` key in package.json, and `.editorconfig`. No config means Prettier's defaults.
 *
 * Prettier 3's CommonJS entry loads its implementation with a dynamic import. The extension
 * host sometimes rejects that import. Formatting then uses the standalone CommonJS build,
 * which does not.
 */
export async function formatWithPrettier(source: string, filePath: string, root: string): Promise<string> {
  const candidates = [projectPrettier(filePath, root), bundledPrettier()].filter((api): api is PrettierApi => Boolean(api));
  const unique = candidates.filter((api, index) => candidates.indexOf(api) === index);
  let loadError: unknown;
  for (const prettier of unique) {
    try {
      return await formatWithFullApi(prettier, source, filePath, root);
    } catch (error) {
      if (!isPrettierLoadError(error)) throw error;
      loadError = error;
    }
  }
  try {
    if (ignoredByFallback(filePath, root)) return source;
    return await formatWithStandalonePrettier(source, filePath, readStaticPrettierConfig(filePath, root));
  } catch (error) {
    if (loadError && isPrettierLoadError(error)) throw loadError;
    throw error;
  }
}

/** Which Prettier would format this file. Tests use this to prove a project copy wins. */
export function prettierOrigin(filePath: string, root: string): "project" | "bundled" {
  return projectPrettier(filePath, root) ? "project" : "bundled";
}

/** True when Prettier failed to load, not when the source has a syntax error. */
export function isPrettierLoadError(error: unknown): boolean {
  const code = error && typeof error === "object" && "code" in error ? String((error as { code?: unknown }).code) : "";
  if (code === "ERR_VM_DYNAMIC_IMPORT_CALLBACK_MISSING" || code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") return true;
  const message = errorMessage(error);
  return /dynamic import|index\.mjs|Cannot find module|Cannot use import statement|ERR_VM_DYNAMIC_IMPORT/i.test(message);
}

export async function formatWithStandalonePrettier(source: string, filePath: string, options: Record<string, unknown>): Promise<string> {
  const req = prettierRequire();
  const standalone = asStandalone(req(moduleId("standalone")));
  const parser = parserFor(filePath);
  const plugins = parser === "typescript" ? [req(moduleId("plugins/typescript")), req(moduleId("plugins/estree"))] : [req(moduleId("plugins/babel")), req(moduleId("plugins/estree"))];
  const formatted = await standalone.format(source, { ...options, parser, plugins, filepath: filePath });
  return formatted;
}

/** JSON Prettier config used when the full Prettier module cannot load. */
export function readStaticPrettierConfig(filePath: string, root: string): Record<string, unknown> {
  const editor = readEditorConfig(filePath, root);
  for (const dir of directories(path.dirname(filePath), root)) {
    for (const name of [".prettierrc", ".prettierrc.json"]) {
      const candidate = path.join(dir, name);
      if (!fs.existsSync(candidate)) continue;
      return { ...editor, ...readJsonConfig(candidate) };
    }
    for (const name of UNREADABLE_CONFIGS) {
      if (fs.existsSync(path.join(dir, name))) {
        throw new Error(`Code Sentinel found ${name} but could not load the full Prettier module to read it. JSON configs and the prettier key in package.json still work.`);
      }
    }
    const packageConfig = readPackagePrettier(path.join(dir, "package.json"));
    if (packageConfig) return { ...editor, ...packageConfig };
  }
  return editor;
}

function formatWithFullApi(prettier: PrettierApi, source: string, filePath: string, root: string): Promise<string> {
  return formatWithFullApiInner(prettier, source, filePath, root);
}

async function formatWithFullApiInner(prettier: PrettierApi, source: string, filePath: string, root: string): Promise<string> {
  const ignorePath = findPrettierIgnore(path.dirname(filePath), root);
  if (ignorePath) {
    const info = await prettier.getFileInfo(filePath, { ignorePath, resolveConfig: false });
    if (info.ignored) return source;
  }
  const config = await prettier.resolveConfig(filePath, { editorconfig: true, useCache: false });
  return await prettier.format(source, { ...(config ?? {}), filepath: filePath });
}

function projectPrettier(filePath: string, root: string): PrettierApi | undefined {
  for (const dir of directories(path.dirname(filePath), root)) {
    const pkgPath = path.join(dir, "node_modules", "prettier", "package.json");
    if (!fs.existsSync(pkgPath)) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
      const major = Number(String(meta.version ?? "0").split(".")[0]);
      if (!Number.isFinite(major) || major < 2) return undefined;
      return asPrettier(createRequire(pkgPath)("prettier")) ?? undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function bundledPrettier(): PrettierApi | undefined {
  try {
    return asPrettier(prettierRequire()("prettier")) ?? undefined;
  } catch {
    return undefined;
  }
}

function prettierRequire(): NodeRequire {
  if (extensionRoot) return createRequire(path.join(extensionRoot, "package.json"));
  return requireFromHere;
}

function moduleId(suffix: string): string {
  return `prettier/${suffix}`;
}

function asStandalone(mod: unknown): { format(source: string, options: Record<string, unknown>): Promise<string> | string } {
  const candidate = mod && typeof mod === "object" && "format" in mod ? mod : defaultExport(mod);
  if (!candidate || typeof candidate !== "object" || typeof (candidate as { format?: unknown }).format !== "function") {
    throw new Error("The Prettier standalone build is missing format().");
  }
  return candidate as { format(source: string, options: Record<string, unknown>): Promise<string> | string };
}

function asPrettier(mod: unknown): PrettierApi | undefined {
  const candidate = mod && typeof mod === "object" && "format" in mod ? mod : defaultExport(mod);
  if (!candidate || typeof candidate !== "object") return undefined;
  const api = candidate as Partial<PrettierApi>;
  if (typeof api.format !== "function" || typeof api.resolveConfig !== "function" || typeof api.getFileInfo !== "function") return undefined;
  return api as PrettierApi;
}

function defaultExport(mod: unknown): unknown {
  if (!mod || typeof mod !== "object" || !("default" in mod)) return undefined;
  return (mod as { default?: unknown }).default;
}

function parserFor(filePath: string): "babel" | "typescript" {
  const ext = path.extname(filePath);
  if (ext === ".ts" || ext === ".tsx" || ext === ".mts" || ext === ".cts") return "typescript";
  return "babel";
}

function ignoredByFallback(filePath: string, root: string): boolean {
  const ignorePath = findPrettierIgnore(path.dirname(filePath), root);
  if (!ignorePath) return false;
  let text = "";
  try {
    text = fs.readFileSync(ignorePath, "utf8");
  } catch {
    return false;
  }
  const relative = path.relative(path.dirname(ignorePath), filePath).split(path.sep).join("/");
  const base = path.basename(filePath);
  for (const line of text.split(/\r?\n/)) {
    const pattern = line.trim();
    if (!pattern || pattern.startsWith("#") || pattern.startsWith("!")) continue;
    if (pattern === base || pattern === relative || relative.endsWith(`/${pattern}`)) return true;
  }
  return false;
}

const UNREADABLE_CONFIGS = [
  ".prettierrc.js",
  ".prettierrc.cjs",
  ".prettierrc.mjs",
  ".prettierrc.yml",
  ".prettierrc.yaml",
  ".prettierrc.toml",
  ".prettierrc.json5",
  "prettier.config.js",
  "prettier.config.cjs",
  "prettier.config.mjs",
  "prettier.config.ts",
];

function readJsonConfig(filePath: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${path.basename(filePath)} is not a Prettier config object.`);
  return parsed as Record<string, unknown>;
}

function readPackagePrettier(filePath: string): Record<string, unknown> | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as { prettier?: unknown };
    if (!parsed.prettier || typeof parsed.prettier !== "object" || Array.isArray(parsed.prettier)) return undefined;
    return parsed.prettier as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function readEditorConfig(filePath: string, root: string): Record<string, unknown> {
  const ext = path.extname(filePath);
  const base = path.basename(filePath);
  for (const dir of directories(path.dirname(filePath), root)) {
    const candidate = path.join(dir, ".editorconfig");
    if (!fs.existsSync(candidate)) continue;
    return editorConfigForFile(fs.readFileSync(candidate, "utf8"), ext, base);
  }
  return {};
}

function editorConfigForFile(text: string, ext: string, base: string): Record<string, unknown> {
  let sectionMatches = true;
  const values: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const section = /^\[(.+)]$/.exec(line);
    if (section) {
      sectionMatches = sectionApplies(section[1] ?? "", ext, base);
      continue;
    }
    if (!sectionMatches) continue;
    const split = line.indexOf("=");
    if (split === -1) continue;
    values[line.slice(0, split).trim().toLowerCase()] = line.slice(split + 1).trim().toLowerCase();
  }
  const options: Record<string, unknown> = {};
  if (values.indent_style === "tab") options.useTabs = true;
  if (values.indent_style === "space") options.useTabs = false;
  const indent = Number(values.indent_size ?? values.tab_width);
  if (Number.isFinite(indent) && indent > 0) options.tabWidth = indent;
  if (values.end_of_line === "lf" || values.end_of_line === "crlf" || values.end_of_line === "cr") options.endOfLine = values.end_of_line;
  const width = Number(values.max_line_length);
  if (Number.isFinite(width) && width > 0) options.printWidth = width;
  return options;
}

function sectionApplies(section: string, ext: string, base: string): boolean {
  return section.split(",").some((part) => {
    const pattern = part.trim();
    if (pattern === "*" || pattern === "*.*") return true;
    if (pattern.startsWith("*.")) return ext === `.${pattern.slice(2)}`;
    return pattern === base;
  });
}

function findPrettierIgnore(startDir: string, root: string): string | undefined {
  for (const dir of directories(startDir, root)) {
    const candidate = path.join(dir, ".prettierignore");
    if (fs.existsSync(candidate)) return candidate;
  }
  return undefined;
}

function directories(startDir: string, root: string): string[] {
  const stop = path.resolve(root);
  let current = path.resolve(startDir);
  if (current !== stop && !current.startsWith(`${stop}${path.sep}`)) return [stop];
  const dirs: string[] = [];
  for (;;) {
    dirs.push(current);
    if (current === stop) break;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

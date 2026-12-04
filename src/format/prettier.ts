import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";

interface PrettierApi {
  format(source: string, options: Record<string, unknown>): Promise<string> | string;
  resolveConfig(filePath: string, options?: { editorconfig?: boolean; useCache?: boolean }): Promise<Record<string, unknown> | null>;
  getFileInfo(filePath: string, options?: { ignorePath?: string; resolveConfig?: boolean }): Promise<{ ignored?: boolean }>;
}

const requireFromHere = createRequire(__filename);

/**
 * Format with the project's Prettier when it is 2 or newer, otherwise the copy
 * shipped with the extension. `resolveConfig` reads `.prettierrc*`, `prettier.config.*`,
 * the `prettier` key in package.json, and `.editorconfig`. No config means Prettier's defaults.
 */
export async function formatWithPrettier(source: string, filePath: string, root: string): Promise<string> {
  const prettier = loadPrettier(filePath, root);
  const ignorePath = findPrettierIgnore(path.dirname(filePath), root);
  if (ignorePath) {
    const info = await prettier.getFileInfo(filePath, { ignorePath, resolveConfig: false });
    if (info.ignored) return source;
  }
  const config = await prettier.resolveConfig(filePath, { editorconfig: true, useCache: false });
  const formatted = await prettier.format(source, { ...(config ?? {}), filepath: filePath });
  return formatted;
}

/** Which Prettier would format this file. Tests use this to prove a project copy wins. */
export function prettierOrigin(filePath: string, root: string): "project" | "bundled" {
  return projectPrettier(filePath, root) ? "project" : "bundled";
}

function loadPrettier(filePath: string, root: string): PrettierApi {
  return projectPrettier(filePath, root) ?? bundledPrettier();
}

function projectPrettier(filePath: string, root: string): PrettierApi | undefined {
  for (const dir of directories(path.dirname(filePath), root)) {
    const pkgPath = path.join(dir, "node_modules", "prettier", "package.json");
    if (!fs.existsSync(pkgPath)) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { version?: string };
      const major = Number(String(meta.version ?? "0").split(".")[0]);
      if (!Number.isFinite(major) || major < 2) return undefined;
      const api = asPrettier(createRequire(pkgPath)("prettier"));
      if (api) return api;
    } catch {
      return undefined;
    }
    return undefined;
  }
  return undefined;
}

function bundledPrettier(): PrettierApi {
  const api = asPrettier(requireFromHere("prettier"));
  if (!api) throw new Error("The bundled Prettier build is missing format().");
  return api;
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

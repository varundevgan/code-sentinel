import * as fs from "node:fs";
import * as path from "node:path";

const FLAT_FILES = ["eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts", "eslint.config.mts", "eslint.config.cts"];
const LEGACY_FILES = [".eslintrc.js", ".eslintrc.cjs", ".eslintrc.yaml", ".eslintrc.yml", ".eslintrc.json", ".eslintrc"];

export type EslintConfigHit =
  | { kind: "flat"; path: string }
  | { kind: "legacy"; path: string }
  | { kind: "package"; path: string };

/**
 * Nearest ESLint config at or above `startDir`, and not above `root`.
 * Flat config wins over eslintrc when both exist in the same directory.
 */
export function findEslintConfig(startDir: string, root: string): EslintConfigHit | undefined {
  for (const dir of directories(startDir, root)) {
    for (const name of FLAT_FILES) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return { kind: "flat", path: candidate };
    }
  }
  for (const dir of directories(startDir, root)) {
    for (const name of LEGACY_FILES) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) return { kind: "legacy", path: candidate };
    }
    const manifest = path.join(dir, "package.json");
    if (packageHasEslintConfig(manifest)) return { kind: "package", path: manifest };
  }
  return undefined;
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

function packageHasEslintConfig(manifest: string): boolean {
  if (!fs.existsSync(manifest)) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(manifest, "utf8")) as { eslintConfig?: unknown };
    return Boolean(parsed.eslintConfig);
  } catch {
    return false;
  }
}

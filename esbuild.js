"use strict";

const fs = require("node:fs");
const path = require("node:path");
const esbuild = require("esbuild");

const root = __dirname;
const watch = process.argv.includes("--watch");

function copyTypeScriptLibs() {
  const typescriptMain = require.resolve("typescript");
  const sourceDir = path.dirname(typescriptMain);
  const destDir = path.join(root, "dist", "lib");
  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });
  for (const file of fs.readdirSync(sourceDir)) {
    if (!file.startsWith("lib.") || !file.endsWith(".d.ts")) continue;
    // DOM and webworker libs are large and this extension does not load them.
    if (/^lib\.(dom|webworker|scripthost|decorators)/.test(file)) continue;
    fs.copyFileSync(path.join(sourceDir, file), path.join(destDir, file));
  }
}

async function main() {
  copyTypeScriptLibs();
  /** @type {import("esbuild").BuildOptions} */
  const options = {
    entryPoints: {
      extension: path.join(root, "src/extension.ts"),
      "sandbox-runner": path.join(root, "src/runner/sandbox-runner.ts"),
    },
    bundle: true,
    outdir: path.join(root, "dist"),
    external: [
      "vscode",
      "eslint",
      "@eslint/js",
      "typescript-eslint",
      "eslint-plugin-react",
      "eslint-plugin-react-hooks",
      "globals",
      "@astral-sh/ruff-wasm-nodejs",
      "prettier",
      "prettier/standalone",
      "prettier/plugins/babel",
      "prettier/plugins/estree",
      "prettier/plugins/typescript",
    ],
    format: "cjs",
    platform: "node",
    target: "node18",
    sourcemap: true,
    minify: false,
    legalComments: "eof",
    logLevel: "info",
  };

  if (watch) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
    return;
  }

  await esbuild.build(options);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

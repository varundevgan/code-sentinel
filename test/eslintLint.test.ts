import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { analyze } from "../src/analyze/analyze";
import { findEslintConfig } from "../src/lint/eslintConfig";
import { lintWithEslint } from "../src/lint/eslintRun";
import { mergeLintDiagnostics } from "../src/lint/overlap";
import { lintPreset } from "../src/lint/presets";
import { applyEdits } from "../src/fixes/edits";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "code-sentinel-eslint-"));
}

describe("eslint presets and project config", () => {
  it("reads the preset setting", () => {
    assert.equal(lintPreset("strict"), "strict");
    assert.equal(lintPreset("react"), "react");
    assert.equal(lintPreset("nope"), "recommended");
  });

  it("flags debugger with the recommended preset and leaves var alone", async () => {
    const dir = tempDir();
    const fileName = path.join(dir, "sample.js");
    const source = "debugger;\nvar count = 1;\nexport function demo() { return count; }\n";
    const found = await lintWithEslint({ source, fileName, cwd: dir, root: dir, preset: "recommended" });
    assert.ok(found.some((item) => item.code === "no-debugger" && item.severity === "error"));
    assert.equal(found.filter((item) => item.code === "no-var").length, 0);
  });

  it("flags var and offers a prefer-const fix on the strict preset", async () => {
    const dir = tempDir();
    const fileName = path.join(dir, "sample.js");
    const source = "let value = 1;\nconsole.log(value);\n";
    const found = await lintWithEslint({ source, fileName, cwd: dir, root: dir, preset: "strict" });
    const prefer = found.find((item) => item.code === "prefer-const");
    assert.ok(prefer);
    assert.equal(prefer.severity, "error");
    assert.ok(prefer.fixes?.[0]?.preferred);
    assert.equal(prefer.fixes?.[0]?.safe, true);
    const edited = applyEdits(source, prefer.fixes[0]!.edits);
    assert.match(edited, /const value = 1;/);
    const noVar = "var count = 1;\nexport function demo() { return count; }\n";
    const strict = await lintWithEslint({ source: noVar, fileName, cwd: dir, root: dir, preset: "strict" });
    assert.ok(strict.some((item) => item.code === "no-var"));
  });

  it("flags a conditional hook on the react preset", async () => {
    const dir = tempDir();
    const fileName = path.join(dir, "App.jsx");
    const source = `import React from "react";
export function Counter() {
  if (ready) {
    const [value] = React.useState(0);
    return value;
  }
  return 0;
}
`;
    const found = await lintWithEslint({ source, fileName, cwd: dir, root: dir, preset: "react" });
    assert.ok(found.some((item) => item.code === "react-hooks/rules-of-hooks" && item.severity === "error"));
  });

  it("uses a project flat config instead of the preset", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "eslint.config.mjs"), 'export default [{ rules: { "no-console": "error" } }];\n');
    const fileName = path.join(dir, "sample.js");
    const source = "debugger;\nconsole.log(1);\n";
    assert.equal(findEslintConfig(dir, dir)?.kind, "flat");
    const found = await lintWithEslint({ source, fileName, cwd: dir, root: dir, preset: "strict" });
    assert.ok(found.some((item) => item.code === "no-console" && item.severity === "error"));
    assert.equal(found.filter((item) => item.code === "no-debugger" || item.code === "no-var").length, 0);
  });

  it("reads eslintrc and package.json configs", async () => {
    const legacy = tempDir();
    fs.writeFileSync(path.join(legacy, ".eslintrc.json"), JSON.stringify({ rules: { "no-alert": "warn" } }));
    const legacyFile = path.join(legacy, "a.js");
    const legacyFound = await lintWithEslint({ source: "alert(1);\n", fileName: legacyFile, cwd: legacy, root: legacy, preset: "recommended" });
    assert.ok(legacyFound.some((item) => item.code === "no-alert" && item.severity === "warning"));

    const packaged = tempDir();
    fs.writeFileSync(path.join(packaged, "package.json"), JSON.stringify({ eslintConfig: { rules: { "no-alert": "error" } } }));
    assert.equal(findEslintConfig(packaged, packaged)?.kind, "package");
    const packagedFound = await lintWithEslint({
      source: "alert(1);\n",
      fileName: path.join(packaged, "a.js"),
      cwd: packaged,
      root: packaged,
      preset: "recommended",
    });
    assert.ok(packagedFound.some((item) => item.code === "no-alert" && item.severity === "error"));
  });

  it("prefers the nearest config and does not walk above the workspace", () => {
    const parent = tempDir();
    const workspace = path.join(parent, "workspace");
    const nested = path.join(workspace, "app");
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(parent, "eslint.config.js"), "export default [];\n");
    fs.writeFileSync(path.join(nested, "eslint.config.mjs"), "export default [];\n");
    assert.equal(findEslintConfig(nested, workspace)?.path, path.join(nested, "eslint.config.mjs"));
    assert.equal(findEslintConfig(workspace, workspace), undefined);
  });

  it("drops an ESLint eqeqeq underline when Code Sentinel already reported it", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "eslint.config.mjs"), 'export default [{ rules: { eqeqeq: "error" } }];\n');
    const source = "function f(n) { if (n == 1) return n; }\n";
    const fileName = path.join(dir, "sample.js");
    const native = analyze(source, fileName).diagnostics;
    const external = await lintWithEslint({ source, fileName, cwd: dir, root: dir, preset: "recommended" });
    assert.ok(native.some((item) => item.code === "eqeqeq"));
    assert.ok(external.some((item) => item.code === "eqeqeq"));
    const merged = mergeLintDiagnostics(native, external);
    const equality = merged.filter((item) => item.code === "eqeqeq");
    assert.equal(equality.length, 1);
    assert.match(equality[0]!.message, /Loose equality/);
  });
});

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { analyze } from "../src/analyze/analyze";
import { applyEdits } from "../src/fixes/edits";
import { resolveFixAllWithLint } from "../src/fixes/fixAll";
import { lintWithEslint } from "../src/lint/eslintRun";
import { mergeLintDiagnostics } from "../src/lint/overlap";
import { lintWithRuff } from "../src/lint/ruffRun";
import { ruffAutofixIsSafe } from "../src/lint/ruffSafety";
import { lintFixesForFixAll } from "../src/lint/safeFixes";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "code-sentinel-fixall-"));
}

describe("fix all includes safe lint edits", () => {
  it("applies Code Sentinel and ESLint fixes together and leaves suggestions", async () => {
    const dir = tempDir();
    const fileName = path.join(dir, "sample.js");
    const source = 'function demo(count) {\n  const message = "hi\\a";\n  if (!!count) return message;\n  if (count == 0) return message;\n  return notDefined;\n}\n';
    const native = analyze(source, fileName).diagnostics;
    const eslint = await lintWithEslint({ source, fileName, cwd: dir, root: dir, preset: "recommended" });
    const escape = eslint.find((item) => item.code === "no-useless-escape");
    const cast = eslint.find((item) => item.code === "no-extra-boolean-cast");
    assert.ok(escape);
    assert.equal(escape.fixes?.some((fix) => fix.safe === true), false);
    assert.ok(escape.fixes?.some((fix) => fix.safe === false));
    assert.equal(cast?.fixes?.[0]?.safe, true);

    const merged = mergeLintDiagnostics(native, eslint);
    const result = resolveFixAllWithLint({
      source,
      fileName,
      diagnostics: merged,
      lintFixes: lintFixesForFixAll(merged),
      reanalyze: (updated) => analyze(updated, fileName).diagnostics,
    });
    assert.match(result.preview, /count === 0/);
    assert.equal(result.preview.includes(" == "), false);
    assert.equal(result.preview.includes("!!"), false);
    assert.match(result.preview, /\\a/);
    assert.match(result.preview, /notDefined/);
    assert.equal(applyEdits(source, result.edits), result.preview);
    assert.ok(result.fixed >= 2);
    assert.ok(result.manual >= 1);
  });

  it("applies a strict-preset prefer-const fix with the native fixes", async () => {
    const dir = tempDir();
    const fileName = path.join(dir, "sample.js");
    const source = "function demo() {\n  let value = 1;\n  if (value == 1) return value;\n}\n";
    const native = analyze(source, fileName).diagnostics;
    const eslint = await lintWithEslint({ source, fileName, cwd: dir, root: dir, preset: "strict" });
    const merged = mergeLintDiagnostics(native, eslint);
    const result = resolveFixAllWithLint({
      source,
      fileName,
      diagnostics: merged,
      lintFixes: lintFixesForFixAll(merged),
      reanalyze: (updated) => analyze(updated, fileName).diagnostics,
    });
    assert.match(result.preview, /const value = 1/);
    assert.match(result.preview, /value === 1/);
    assert.equal(result.preview.includes("let value"), false);
    assert.equal(applyEdits(source, result.edits), result.preview);
  });

  it("removes an unused Python import and skips unsafe Ruff fixes", async () => {
    const dir = tempDir();
    const fileName = path.join(dir, "demo.py");
    const source = "import os\n\ndef demo(name):\n    unused = name\n    return name+1\n";
    const found = await lintWithRuff({ source, fileName, cwd: dir, root: dir });
    assert.equal(found.find((item) => item.code === "F401")?.fixes?.[0]?.safe, true);
    assert.equal(found.find((item) => item.code === "F841")?.fixes?.[0]?.safe, false);
    const result = resolveFixAllWithLint({
      source,
      fileName,
      diagnostics: found,
      lintFixes: lintFixesForFixAll(found),
    });
    assert.equal(result.preview.includes("import os"), false);
    assert.match(result.preview, /unused = name/);
    assert.equal(applyEdits(source, result.edits), result.preview);

    const initName = path.join(dir, "pkg", "__init__.py");
    const initSource = "import os\n";
    const initFound = await lintWithRuff({ source: initSource, fileName: initName, cwd: dir, root: dir });
    const initFix = initFound.find((item) => item.code === "F401");
    assert.equal(initFix?.fixes?.[0]?.safe, false);
    const initResult = resolveFixAllWithLint({
      source: initSource,
      fileName: initName,
      diagnostics: initFound,
      lintFixes: lintFixesForFixAll(initFound),
    });
    assert.match(initResult.preview, /import os/);
    assert.equal(initResult.fixed, 0);
  });

  it("does not rewrite a comparison Ruff marks unsafe", async () => {
    const dir = tempDir();
    const fileName = path.join(dir, "demo.py");
    const source = "def demo(value):\n    return value == None\n";
    const found = await lintWithRuff({ source, fileName, cwd: dir, root: dir });
    const comparison = found.find((item) => item.code === "E711");
    assert.ok(comparison?.fixes?.length);
    assert.equal(comparison.fixes[0]?.safe, false);
    assert.equal(comparison.fixes[0]?.preferred, true);
    const result = resolveFixAllWithLint({
      source,
      fileName,
      diagnostics: found,
      lintFixes: lintFixesForFixAll(found),
    });
    assert.match(result.preview, /value == None/);
    assert.equal(result.fixed, 0);
  });

  it("classifies Ruff rules the same way Fix all does", () => {
    assert.equal(ruffAutofixIsSafe("F401", "demo.py"), true);
    assert.equal(ruffAutofixIsSafe("F401", "pkg/__init__.py"), false);
    assert.equal(ruffAutofixIsSafe("I001", "demo.py"), true);
    assert.equal(ruffAutofixIsSafe("E225", "demo.py"), true);
    assert.equal(ruffAutofixIsSafe("F841", "demo.py"), false);
    assert.equal(ruffAutofixIsSafe("E711", "demo.py"), false);
    assert.equal(ruffAutofixIsSafe("UP038", "demo.py"), false);
  });
});

import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { applyEdits } from "../src/fixes/edits";
import { codeIgnored, findRuffConfig, loadRuffSettings, pathMatchesRuffPattern } from "../src/lint/ruffConfig";
import { lintWithRuff } from "../src/lint/ruffRun";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "code-sentinel-ruff-"));
}

describe("ruff", () => {
  it("matches per-file patterns and rule prefixes", () => {
    const dir = "/work/app";
    assert.equal(pathMatchesRuffPattern("__init__.py", "/work/app/pkg/__init__.py", dir), true);
    assert.equal(pathMatchesRuffPattern("tests/*.py", "/work/app/tests/test_demo.py", dir), true);
    assert.equal(pathMatchesRuffPattern("tests/*.py", "/work/app/pkg/demo.py", dir), false);
    assert.equal(codeIgnored("F401", ["F401"]), true);
    assert.equal(codeIgnored("F401", ["E"]), false);
    assert.equal(codeIgnored("E225", ["E"]), true);
  });

  it("follows a relative extend and keeps the child select", () => {
    const dir = tempDir();
    const shared = path.join(dir, "shared.toml");
    fs.writeFileSync(shared, 'line-length = 120\n\n[lint]\nselect = ["F"]\n');
    fs.writeFileSync(path.join(dir, "ruff.toml"), 'extend = "shared.toml"\n\n[lint]\nignore = ["F401"]\n');
    const loaded = loadRuffSettings(dir, dir);
    assert.equal(loaded.settings["line-length"], 120);
    const lint = loaded.settings.lint as { select?: string[]; ignore?: string[] };
    assert.deepEqual(lint.select, ["F"]);
    assert.deepEqual(lint.ignore, ["F401"]);
  });

  it("warns about an unused import and can delete that line", async () => {
    const dir = tempDir();
    const source = "import os\n\ndef greet(name):\n    return name\n";
    const found = await lintWithRuff({ source, fileName: path.join(dir, "demo.py"), cwd: dir, root: dir });
    const unused = found.find((item) => item.code === "F401");
    assert.ok(unused);
    assert.equal(unused.severity, "warning");
    assert.equal(source.slice(unused.start, unused.start + unused.length), "os");
    assert.equal(unused.fixes?.[0]?.safe, true);
    assert.equal(unused.fixes?.[0]?.preferred, true);
    const edited = applyEdits(source, unused.fixes![0]!.edits);
    assert.equal(edited.includes("import os"), false);
    assert.match(edited, /def greet/);
  });

  it("uses a project ruff.toml instead of the built-in select", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "ruff.toml"), '[lint]\nselect = ["F401"]\n');
    const source = "import os\n\ndef add(a, b):\n    return a+b\n";
    assert.equal(findRuffConfig(dir, dir)?.kind, "toml");
    const found = await lintWithRuff({ source, fileName: path.join(dir, "demo.py"), cwd: dir, root: dir });
    assert.ok(found.some((item) => item.code === "F401"));
    assert.equal(found.filter((item) => item.code === "E225").length, 0);
  });

  it("reads [tool.ruff] and skips F401 in __init__.py", async () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "pyproject.toml"),
      '[tool.ruff.lint]\nselect = ["F"]\n\n[tool.ruff.lint.per-file-ignores]\n"__init__.py" = ["F401"]\n',
    );
    const source = "import os\n";
    const initFound = await lintWithRuff({ source, fileName: path.join(dir, "pkg", "__init__.py"), cwd: dir, root: dir });
    const other = await lintWithRuff({ source, fileName: path.join(dir, "pkg", "demo.py"), cwd: dir, root: dir });
    assert.equal(initFound.filter((item) => item.code === "F401").length, 0);
    assert.ok(other.some((item) => item.code === "F401"));
  });

  it("reports a syntax error in red", async () => {
    const dir = tempDir();
    const found = await lintWithRuff({ source: "def (\n", fileName: path.join(dir, "bad.py"), cwd: dir, root: dir });
    assert.ok(found.some((item) => item.code === "invalid-syntax" && item.severity === "error"));
  });
});

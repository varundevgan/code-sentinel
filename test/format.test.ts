import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it } from "node:test";
import { formatSource, formatStatus } from "../src/format/format";
import { EXTENSION_ID, shouldFormatOnSave } from "../src/format/policy";
import { formatWithStandalonePrettier, isPrettierLoadError, prettierOrigin, readStaticPrettierConfig } from "../src/format/prettier";

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "code-sentinel-format-"));
}

describe("format on save policy", () => {
  const base = {
    enabled: true,
    onSave: true,
    languageId: "javascript",
    editorFormatOnSave: false,
    defaultFormatter: undefined as string | undefined,
  };

  it("formats on save only when the setting is on and nobody else owns the formatter", () => {
    assert.equal(shouldFormatOnSave(base), true);
    assert.equal(shouldFormatOnSave({ ...base, onSave: false }), false);
    assert.equal(shouldFormatOnSave({ ...base, enabled: false }), false);
    assert.equal(shouldFormatOnSave({ ...base, editorFormatOnSave: true }), true);
    assert.equal(shouldFormatOnSave({ ...base, editorFormatOnSave: true, defaultFormatter: EXTENSION_ID }), false);
    assert.equal(shouldFormatOnSave({ ...base, defaultFormatter: "esbenp.prettier-vscode" }), false);
    assert.equal(shouldFormatOnSave({ ...base, editorFormatOnSave: true, defaultFormatter: "vscode.typescript-language-features" }), false);
    assert.equal(shouldFormatOnSave({ ...base, defaultFormatter: EXTENSION_ID }), true);
    assert.equal(shouldFormatOnSave({ ...base, defaultFormatter: "  " }), true);
    assert.equal(shouldFormatOnSave({ ...base, languageId: "python" }), true);
    assert.equal(shouldFormatOnSave({ ...base, languageId: "markdown" }), false);
  });
});

describe("prettier formatting", () => {
  it("uses Prettier defaults when the project has no config", async () => {
    const dir = tempDir();
    const filePath = path.join(dir, "sample.js");
    const outcome = await formatSource({
      source: "const x=1\n",
      filePath,
      languageId: "javascript",
      cwd: dir,
      root: dir,
    });
    assert.deepEqual(outcome, { kind: "formatted", text: "const x = 1;\n" });
    assert.equal(prettierOrigin(filePath, dir), "bundled");
  });

  it("uses a .prettierrc and a package.json prettier key", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, ".prettierrc"), JSON.stringify({ singleQuote: true, semi: false }));
    const filePath = path.join(dir, "sample.js");
    fs.writeFileSync(filePath, 'const x = "hi"\n');
    const outcome = await formatSource({
      source: 'const x = "hi"\n',
      filePath,
      languageId: "javascript",
      cwd: dir,
      root: dir,
    });
    assert.deepEqual(outcome, { kind: "formatted", text: "const x = 'hi'\n" });

    const packaged = tempDir();
    fs.writeFileSync(path.join(packaged, "package.json"), JSON.stringify({ prettier: { singleQuote: true } }));
    const tsFile = path.join(packaged, "sample.ts");
    const fromPackage = await formatSource({
      source: 'export const x = "hi"\n',
      filePath: tsFile,
      languageId: "typescript",
      cwd: packaged,
      root: packaged,
    });
    assert.deepEqual(fromPackage, { kind: "formatted", text: "export const x = 'hi';\n" });
  });

  it("reads .editorconfig when no Prettier config is present", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, ".editorconfig"), "root = true\n\n[*.js]\nindent_size = 4\n");
    const outcome = await formatSource({
      source: "function f() {\nconsole.log(1)\n}\n",
      filePath: path.join(dir, "sample.js"),
      languageId: "javascript",
      cwd: dir,
      root: dir,
    });
    assert.deepEqual(outcome, { kind: "formatted", text: "function f() {\n    console.log(1);\n}\n" });
  });

  it("skips files listed in .prettierignore", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, ".prettierignore"), "sample.js\n");
    const outcome = await formatSource({
      source: "const x=1\n",
      filePath: path.join(dir, "sample.js"),
      languageId: "javascript",
      cwd: dir,
      root: dir,
    });
    assert.deepEqual(outcome, { kind: "unchanged" });
  });

  it("uses a project Prettier install instead of the bundled copy", async () => {
    const dir = tempDir();
    const pkgDir = path.join(dir, "node_modules", "prettier");
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(
      path.join(pkgDir, "package.json"),
      JSON.stringify({ name: "prettier", version: "3.0.0", main: "index.js" }),
    );
    fs.writeFileSync(
      path.join(pkgDir, "index.js"),
      "exports.format = async (source) => source + '// project\\n';\nexports.resolveConfig = async () => null;\nexports.getFileInfo = async () => ({ ignored: false });\n",
    );
    const filePath = path.join(dir, "sample.js");
    assert.equal(prettierOrigin(filePath, dir), "project");
    const outcome = await formatSource({
      source: "const x=1\n",
      filePath,
      languageId: "javascriptreact",
      cwd: dir,
      root: dir,
    });
    assert.deepEqual(outcome, { kind: "formatted", text: "const x=1\n// project\n" });
  });

  it("ignores a project Prettier older than 2 and keeps the bundled copy", async () => {
    const dir = tempDir();
    const pkgDir = path.join(dir, "node_modules", "prettier");
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, "package.json"), JSON.stringify({ name: "prettier", version: "1.19.1", main: "index.js" }));
    fs.writeFileSync(path.join(pkgDir, "index.js"), "exports.format = () => { throw new Error('old'); };\n");
    const filePath = path.join(dir, "sample.js");
    assert.equal(prettierOrigin(filePath, dir), "bundled");
    const outcome = await formatSource({
      source: "const x=1\n",
      filePath,
      languageId: "typescriptreact",
      cwd: dir,
      root: dir,
    });
    assert.deepEqual(outcome, { kind: "formatted", text: "const x = 1;\n" });
  });

  it("does not throw when the file has a syntax error", async () => {
    const dir = tempDir();
    const outcome = await formatSource({
      source: "function (\n",
      filePath: path.join(dir, "bad.js"),
      languageId: "javascript",
      cwd: dir,
      root: dir,
    });
    assert.equal(outcome.kind, "error");
  });
});

describe("standalone prettier fallback", () => {
  it("formats without the dynamic import entry and still reads a JSON config", async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, ".prettierrc.json"), JSON.stringify({ singleQuote: true, semi: false }));
    const filePath = path.join(dir, "sample.js");
    const text = await formatWithStandalonePrettier('const x = "hi"\n', filePath, readStaticPrettierConfig(filePath, dir));
    assert.equal(text, "const x = 'hi'\n");
    const syntax = new SyntaxError("Unexpected token (1:10)");
    assert.equal(isPrettierLoadError(syntax), false);
    const load = new Error("Cannot find module '/prettier/index.mjs'");
    assert.equal(isPrettierLoadError(load), true);
    assert.equal(formatStatus({ kind: "error", message: "Cannot find module 'prettier'" })?.level, "error");
    assert.match(formatStatus({ kind: "error", message: "Cannot find module 'prettier'" })?.text ?? "", /could not format/);
  });
});

describe("python formatting", () => {
  it("formats Python with Ruff and follows the project config", async () => {
    const dir = tempDir();
    const plain = await formatSource({
      source: "def demo( name ):\n    return name+1\n",
      filePath: path.join(dir, "demo.py"),
      languageId: "python",
      cwd: dir,
      root: dir,
    });
    assert.equal(plain.kind, "formatted");
    if (plain.kind !== "formatted") return;
    assert.match(plain.text, /def demo\(name\):/);
    assert.match(plain.text, /return name \+ 1/);

    fs.writeFileSync(path.join(dir, "ruff.toml"), 'line-length = 40\n\n[format]\nquote-style = "single"\n');
    const configured = await formatSource({
      source: 'def demo():\n    return "hello hello hello hello"\n',
      filePath: path.join(dir, "demo.py"),
      languageId: "python",
      cwd: dir,
      root: dir,
    });
    assert.equal(configured.kind, "formatted");
    if (configured.kind !== "formatted") return;
    assert.match(configured.text, /'hello hello hello hello'/);
  });

  it("does not throw when Python has a syntax error", async () => {
    const dir = tempDir();
    const outcome = await formatSource({
      source: "def (\n",
      filePath: path.join(dir, "bad.py"),
      languageId: "python",
      cwd: dir,
      root: dir,
    });
    assert.equal(outcome.kind, "error");
  });
});

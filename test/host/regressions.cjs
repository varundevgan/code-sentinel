// From the repo root, build the VSIX and run this test in a disposable VS Code profile.
// npm run package
// profile=$(mktemp -d)
// code --user-data-dir "$profile" --extensions-dir "$profile/extensions" --install-extension code-sentinel-0.2.1.vsix
// mkdir "$profile/driver"
// printf '%s\n' '{"name":"regression-driver","version":"0.0.0","publisher":"local","engines":{"vscode":"^1.85.0"}}' > "$profile/driver/package.json"
// code --user-data-dir "$profile" --extensions-dir "$profile/extensions" --extensionDevelopmentPath="$profile/driver" --extensionTestsPath="$PWD/test/host/regressions.cjs"
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const vscode = require("vscode");

const title = "codeSentinel.addJsDocToAll";
const execute = (command, ...args) => vscode.commands.executeCommand(command, ...args);
const code = (diagnostic) => diagnostic.code?.value ?? diagnostic.code;

async function waitForDiagnostics(doc, expected) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const diagnostics = vscode.languages.getDiagnostics(doc.uri).filter((item) => item.source === "Code Sentinel");
    if (expected.every((id) => diagnostics.some((item) => code(item) === id))) return diagnostics;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const found = vscode.languages.getDiagnostics(doc.uri).map((item) => `${item.source}: ${item.message}`);
  assert.fail(`Missing diagnostics for ${doc.fileName}: ${expected.join(", ")}. Found: ${found.join(" | ")}`);
}

exports.run = async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sentinel-regression-"));
  let fixRequests = 0;
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const { task, input } = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    let content = "[]"; // JSDoc falls back to a local template.
    if (task === "fix") {
      fixRequests++;
      content = JSON.stringify({ start: input.source.indexOf("export const registerUser"), end: input.source.length, replacement: "" });
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ content, remaining: 19, limit: 20 }));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const config = vscode.workspace.getConfiguration("codeSentinel");
  const scope = vscode.ConfigurationTarget.Global;
  const update = (key, value) => config.update(key, value, scope);
  const open = async (name, text) => {
    const file = path.join(dir, name);
    await fs.writeFile(file, text);
    const document = await vscode.workspace.openTextDocument(file);
    await vscode.window.showTextDocument(document);
    return document;
  };

  try {
    await update("ai.freeServerUrl", `http://127.0.0.1:${server.address().port}`);
    await update("jsdoc.mode", "manual");
    await update("complexity.maxLines", 40);
    await update("lint.preset", "react");
    const extension = vscode.extensions.getExtension("varundevgan.code-sentinel");
    assert.ok(extension, "Install the packaged Code Sentinel extension in the test profile");
    await extension.activate();
    assert.ok((await vscode.commands.getCommands()).includes(title));
    const doc = await open("docs.js", "export function greet(name){ debugger; return 'Hello '+name }\n");
    await waitForDiagnostics(doc, ["no-debugger"]);
    await execute(title, doc.uri); // The title bar passes a vscode.Uri.
    assert.match(doc.getText(), /@param.*name/);
    await execute("codeSentinel.formatDocument");
    assert.match(doc.getText(), /function greet\(name\) \{/);

    const python = await open("format.py", "import os\n\nx=1\n");
    await waitForDiagnostics(python, ["F401"]);
    await execute("codeSentinel.formatDocument");
    assert.match(python.getText(), /x = 1/);

    const source = [
      "export const userRefreshToken = ({ name, email }) => name + email;",
      "export const registerUser = async (response) => {",
      ...Array.from({ length: 55 }, (_, index) => `  // Registration step ${index}`),
      "  const userRefreshToken = userRefreshToken({ name: response.name, email: response.email });",
      "  return userRefreshToken;",
      "};",
    ].join("\n");
    const target = await open("shadow.js", source);
    const diagnostics = await waitForDiagnostics(target, ["complexity-length", "TS2448"]);
    const complexity = diagnostics.find((item) => code(item) === "complexity-length");
    const shadow = diagnostics.find((item) => code(item) === "TS2448");
    const getActions = (diagnostic) => execute("vscode.executeCodeActionProvider", target.uri, diagnostic.range, "quickfix", 100);
    const complexityActions = await getActions(complexity);
    assert.ok(complexityActions.some((action) => action.command?.command === "codeSentinel.explainError"));
    assert.ok(complexityActions.every((action) => !/codeSentinel\.fix(?:All)?WithAi/.test(action.command?.command ?? "")));
    const shadowActions = await getActions(shadow);
    const ai = shadowActions.find((action) => action.command?.command === "codeSentinel.fixWithAi");
    assert.ok(ai);
    assert.ok([...complexityActions, ...shadowActions].every((action) =>
      !action.edit?.get(target.uri).some((edit) => target.getText(edit.range).includes("export const registerUser"))));
    await execute(ai.command.command, ...ai.command.arguments);
    assert.equal(fixRequests, 1);
    assert.equal(target.getText(), source);
    await execute("codeSentinel.fixAll", target.uri.toString());
    assert.equal(target.getText(), source);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  }
};

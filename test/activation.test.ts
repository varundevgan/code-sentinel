import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { it } from "node:test";

it("registers every contributed command before optional activation can fail", async (t) => {
  const id = "codeSentinel.addJsDocToAll";
  const manifest = JSON.parse(readFileSync(join(__dirname, "../package.json"), "utf8"));
  const contributed: string[] = manifest.contributes.commands.map((item: { command: string }) => item.command);
  assert.ok(manifest.contributes.menus["editor/title"].some((item: { command: string }) => item.command === id));
  assert.ok(manifest.activationEvents.includes(`onCommand:${id}`));

  const handlers = new Map<string, () => unknown>();
  const log: string[] = [];
  const output = { appendLine: (message: string) => log.push(message), show() {}, dispose() {} };
  const failure = () => { throw new Error("fixture setup failed"); };
  const vscode = {
    CodeActionKind: { Source: { append() {} }, SourceFixAll: { append() {} } },
    EventEmitter: class { event() {} },
    window: {
      createOutputChannel: () => output,
      createStatusBarItem: failure,
      showInformationMessage: (message: string) => { log.push(message); },
    },
    commands: { registerCommand: (name: string, handler: () => unknown) => {
      handlers.set(name, handler);
      return { dispose() {} };
    } },
    languages: { createDiagnosticCollection: failure, registerDocumentFormattingEditProvider: failure },
    workspace: { getConfiguration: () => ({ get: () => undefined }) },
  };
  const Module = require("node:module");
  const load = Module._load;
  t.mock.method(Module, "_load", (request: string, ...args: unknown[]) =>
    request === "vscode" ? vscode : Reflect.apply(load, Module, [request, ...args]));
  const { activate } = require("../dist/extension.js");
  await activate({
    globalState: {
      get: () => undefined,
      update: async () => {
        for (const command of contributed) assert.ok(handlers.has(command), command);
        throw new Error("fixture storage failure");
      },
    },
    subscriptions: [],
    extensionPath: join(__dirname, ".."),
  });

  assert.match(log.join("\n"), /Could not initialize AI: fixture storage failure/);
  assert.match(log.join("\n"), /Could not initialize analysis \(ESLint and Ruff\)/);
  assert.match(log.join("\n"), /Could not initialize formatting \(Prettier and Ruff\): fixture setup failed/);
  for (const command of contributed) assert.ok(handlers.has(command), command);
  await handlers.get(id)!();
  assert.ok(log.includes("Open a JavaScript, TypeScript, or Python file first."));
});

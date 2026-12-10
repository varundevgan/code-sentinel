import * as vscode from "vscode";
import { testAiConnection } from "./ai/connection";
import { modelSettingSource } from "./ai/chat";
import { isFreeTierError, postFreeTask } from "./ai/freeClient";
import { GEMINI_API_KEY_URL, GEMINI_OPENAI_BASE_URL, GEMINI_PRESET_MODEL, OPENAI_BASE_URL, OPENAI_PRESET_MODEL, usesFreeTier } from "./ai/route";
import { bindInstallStore, resolveAiSettings } from "./ai/session";
import { AI_SECRET_KEY, readConfig } from "./config";
import { isSupportedDocument, SUPPORTED_SELECTOR } from "./documents";
import { forgetFixes } from "./lint/fixes";
import type { AnalysisController } from "./ui/analysis";
import { HealthModel } from "./ui/health";
import { applyAiFix, fixAllInFile, fixAllWithAi, FixAllCodeLensProvider, SentinelCodeActionProvider, showFileProblems } from "./ui/codeActions";
import { addJsDocToAll, generateJsDoc, JsdocCodeActionProvider, JsdocCodeLensProvider } from "./ui/jsdoc";
import { readAnchor } from "./hover/tabs";
import type { SentinelHoverProvider, TestCodeLensProvider } from "./ui/providers";
import type { FormatController } from "./ui/format";
import type { TestRunner } from "./ui/testRunner";
import { errorMessage } from "./util";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = vscode.window.createOutputChannel("Code Sentinel");
  const subscriptions = context.subscriptions;
  let analysis: AnalysisController | undefined;
  let lenses: TestCodeLensProvider | undefined;
  let tests: TestRunner | undefined;
  let hoverProvider: SentinelHoverProvider | undefined;
  let formatting: FormatController | undefined;
  let aiReady: true | undefined;

  subscriptions.push(output);
  subscriptions.push(
    vscode.commands.registerCommand("codeSentinel.generateAndRunTests", () => withFeature("quick tests", tests, (runner) => runner.runAtCursor())),
    vscode.commands.registerCommand("codeSentinel.runTestsAt", (uri: string, start: number) => withFeature("quick tests", tests, (runner) => runner.runAt(uri, start))),
    vscode.commands.registerCommand("codeSentinel.saveTests", (uri?: string, start?: number) => withFeature("quick tests", tests, (runner) => runner.saveTests(uri, start))),
    vscode.commands.registerCommand("codeSentinel.analyzeFile", () => withFeature("analysis", analysis, (controller) => {
      const editor = vscode.window.activeTextEditor;
      if (editor) controller.run(editor.document);
    })),
    vscode.commands.registerCommand("codeSentinel.showOutput", () => output.show(true)),
    vscode.commands.registerCommand("codeSentinel.setApiKey", () => setApiKey(context)),
    vscode.commands.registerCommand("codeSentinel.clearApiKey", () => clearApiKey(context)),
    vscode.commands.registerCommand("codeSentinel.testAiConnection", () => withFeature("AI", aiReady, () => testConnection(context, output))),
    vscode.commands.registerCommand("codeSentinel.fixWithAi", (uri: string, diagnostic, version?: number) => withFeature("AI", aiReady, () => applyAiFix(context.secrets, output, uri, diagnostic, version))),
    vscode.commands.registerCommand("codeSentinel.fixAll", (uri?: string) => fixAllInFile(uri)),
    vscode.commands.registerCommand("codeSentinel.fixAllWithAi", (uri?: string) => withFeature("AI", aiReady, () => fixAllWithAi(context.secrets, output, uri))),
    vscode.commands.registerCommand("codeSentinel.showFileProblems", (uri?: string) => showFileProblems(output, uri)),
    vscode.commands.registerCommand("codeSentinel.generateJsDoc", (uri?: string, insertAt?: number) => generateJsDoc(context.secrets, uri, insertAt)),
    vscode.commands.registerCommand("codeSentinel.addJsDocToAll", (uri?: string | vscode.Uri) => addJsDocToAll(context.secrets, uri)),
    vscode.commands.registerCommand("codeSentinel.hover.showAi", (argument: unknown) => {
      return withFeature("hover", hoverProvider, (provider) => {
        const anchor = readAnchor(argument);
        if (anchor) return withFeature("AI", aiReady, () => provider.showAi(anchor));
        return undefined;
      });
    }),
    vscode.commands.registerCommand("codeSentinel.explainError", (uri?: string, problem?: unknown) =>
      withFeature("hover", hoverProvider, (provider) =>
        withFeature("AI", aiReady, () => provider.explainError(uri, problem)))),
    vscode.commands.registerCommand("codeSentinel.formatDocument", () =>
      withFeature("formatting", formatting, (controller) => controller.formatActiveEditor())),
  );

  const health = new HealthModel();
  subscriptions.push(health);
  await initializeFeature(output, "AI", async () => {
    const { registerFreeTierNotices } = await import("./ai/notify");
    registerFreeTierNotices();
    await bindInstallStore(context.globalState);
    aiReady = true;
  });
  await initializeFeature(output, "file status", async () => {
    const { FileActionsController } = await import("./ui/fileActions");
    const { StatusBarController } = await import("./ui/health");
    subscriptions.push(new StatusBarController(health), new FileActionsController());
  });
  await initializeFeature(output, "analysis (ESLint and Ruff)", async () => {
    const { AnalysisController } = await import("./ui/analysis");
    const diagnostics = vscode.languages.createDiagnosticCollection("codeSentinel");
    subscriptions.push(diagnostics);
    const controller = new AnalysisController(diagnostics, health, output);
    subscriptions.push(controller);

    const syncActive = (editor: vscode.TextEditor | undefined): void => {
      if (!editor || !isSupportedDocument(editor.document)) {
        health.setActive(undefined);
        return;
      }
      health.setActive(editor.document.uri.toString());
      controller.schedule(editor.document);
    };
    health.setFlags({
      analysisEnabled: readConfig().analysisEnabled,
      statusBarEnabled: readConfig().statusBarEnabled,
    });
    subscriptions.push(
      vscode.workspace.onDidOpenTextDocument((document) => controller.schedule(document)),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.contentChanges.length === 0) return;
        tests?.clearResults(event.document.uri.toString());
        controller.schedule(event.document);
      }),
      vscode.workspace.onDidSaveTextDocument((document) => controller.run(document)),
      vscode.window.onDidChangeActiveTextEditor(syncActive),
      vscode.workspace.onDidCloseTextDocument((document) => {
        diagnostics.delete(document.uri);
        forgetFixes(document.uri.toString());
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("codeSentinel")) {
          controller.reconfigure();
          lenses?.refresh();
        }
      }),
    );
    for (const document of vscode.workspace.textDocuments) controller.schedule(document);
    syncActive(vscode.window.activeTextEditor);
    analysis = controller;
  });
  await initializeFeature(output, "quick tests", async () => {
    const { TestCodeLensProvider } = await import("./ui/providers");
    const { TestRunner } = await import("./ui/testRunner");
    lenses = new TestCodeLensProvider();
    subscriptions.push(lenses);
    const runner = new TestRunner(context, output, health, lenses);
    subscriptions.push(runner);
    subscriptions.push(vscode.languages.registerCodeLensProvider(SUPPORTED_SELECTOR, lenses));
    tests = runner;
  });
  await initializeFeature(output, "hover", async () => {
    const { SentinelHoverProvider } = await import("./ui/providers");
    const provider = new SentinelHoverProvider(context.secrets, output);
    subscriptions.push(provider);
    subscriptions.push(vscode.languages.registerHoverProvider(SUPPORTED_SELECTOR, provider));
    hoverProvider = provider;
  });
  await initializeFeature(output, "quick fixes", () => {
    const fixAllLenses = new FixAllCodeLensProvider();
    subscriptions.push(fixAllLenses, vscode.languages.registerCodeLensProvider(SUPPORTED_SELECTOR, fixAllLenses));
    subscriptions.push(vscode.languages.registerCodeActionsProvider(SUPPORTED_SELECTOR, new SentinelCodeActionProvider(), {
      providedCodeActionKinds: [
        vscode.CodeActionKind.QuickFix,
        vscode.CodeActionKind.Source,
        vscode.CodeActionKind.SourceFixAll,
        vscode.CodeActionKind.SourceFixAll.append("codeSentinel"),
      ],
    }));
  });
  await initializeFeature(output, "JSDoc providers", async () => {
    const { JsdocAutoController } = await import("./ui/jsdocAuto");
    const jsdocLenses = new JsdocCodeLensProvider();
    subscriptions.push(new JsdocAutoController(context.secrets, output), jsdocLenses);
    subscriptions.push(
      vscode.languages.registerCodeLensProvider(SUPPORTED_SELECTOR, jsdocLenses),
      vscode.languages.registerCodeActionsProvider(SUPPORTED_SELECTOR, new JsdocCodeActionProvider(), {
        providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, vscode.CodeActionKind.Source, vscode.CodeActionKind.Source.append("codeSentinel")],
      }),
    );
  });
  await initializeFeature(output, "formatting (Prettier and Ruff)", async () => {
    const { FormatController } = await import("./ui/format");
    formatting = new FormatController(output, context.extensionPath);
    subscriptions.push(formatting);
  });
}

function withFeature<T, R>(label: string, feature: T | undefined, run: (feature: T) => R): R | undefined {
  if (feature !== undefined) return run(feature);
  void vscode.window.showErrorMessage(`Code Sentinel couldn't start ${label}. See Output.`);
  return undefined;
}

async function initializeFeature(output: vscode.OutputChannel, label: string, initialize: () => void | Promise<void>): Promise<void> {
  try {
    await initialize();
  } catch (error) {
    output.appendLine(`Could not initialize ${label}: ${errorMessage(error)}`);
  }
}

export function deactivate(): void {}

async function setApiKey(context: vscode.ExtensionContext): Promise<void> {
  const choice = await vscode.window.showQuickPick(
    [
      {
        label: "Gemini",
        description: "Google AI Studio",
        detail: "Free key at aistudio.google.com/apikey",
        preset: "gemini" as const,
      },
      {
        label: "OpenAI",
        description: "api.openai.com",
        detail: `Uses ${OPENAI_PRESET_MODEL}`,
        preset: "openai" as const,
      },
      {
        label: "Other OpenAI-compatible API",
        description: "Custom base URL and model",
        preset: "custom" as const,
      },
    ],
    { title: "Code Sentinel AI provider", placeHolder: "Gemini is the easiest free key", ignoreFocusOut: true },
  );
  if (!choice) return;
  if (choice.preset === "gemini") {
    const next = await vscode.window.showInformationMessage(
      "Create a free Gemini key, then paste it into Code Sentinel.",
      "Open Google AI Studio",
      "Paste key",
    );
    if (!next) return;
    if (next === "Open Google AI Studio") await vscode.env.openExternal(vscode.Uri.parse(GEMINI_API_KEY_URL));
  }

  let baseUrl = GEMINI_OPENAI_BASE_URL;
  let model = GEMINI_PRESET_MODEL;
  let placeholder = "AIza...";
  if (choice.preset === "openai") {
    baseUrl = OPENAI_BASE_URL;
    model = OPENAI_PRESET_MODEL;
    placeholder = "sk-...";
  } else if (choice.preset === "custom") {
    const current = readConfig();
    const customUrl = await vscode.window.showInputBox({
      title: "API base URL",
      prompt: "OpenAI-compatible origin, without /chat/completions.",
      placeHolder: OPENAI_BASE_URL,
      ignoreFocusOut: true,
      value: current.aiBaseUrl,
    });
    if (!customUrl?.trim()) return;
    const customModel = await vscode.window.showInputBox({
      title: "Model name",
      prompt: "Sent as the model field. For Gemini, use gemini-3.5-flash-lite without a models/ prefix.",
      placeHolder: GEMINI_PRESET_MODEL,
      ignoreFocusOut: true,
      value: current.aiModel,
    });
    if (!customModel?.trim()) return;
    baseUrl = customUrl.trim();
    model = customModel.trim();
    placeholder = "API key";
  }

  const value = await vscode.window.showInputBox({
    title: "Code Sentinel AI API key",
    prompt: "Stored in VS Code Secret Storage for this extension. It is not written to settings.json. Leave the field empty to forget the saved key and use the free tier.",
    password: true,
    ignoreFocusOut: true,
    placeHolder: placeholder,
  });
  if (value === undefined) return;
  if (!value.trim()) {
    await context.secrets.delete(AI_SECRET_KEY);
    void vscode.window.showInformationMessage("Code Sentinel forgot the AI API key. AI features will use the free tier.");
    return;
  }
  await context.secrets.store(AI_SECRET_KEY, value.trim());
  const config = vscode.workspace.getConfiguration("codeSentinel");
  await config.update("ai.baseUrl", baseUrl, vscode.ConfigurationTarget.Global);
  await config.update("ai.model", model, vscode.ConfigurationTarget.Global);
  void vscode.window.showInformationMessage("Code Sentinel saved the AI API key. Your key is used directly and is not part of the free daily cap.");
}

async function clearApiKey(context: vscode.ExtensionContext): Promise<void> {
  await context.secrets.delete(AI_SECRET_KEY);
  void vscode.window.showInformationMessage("Code Sentinel forgot the AI API key. AI features will use the free tier.");
}

async function testConnection(context: vscode.ExtensionContext, output: vscode.OutputChannel): Promise<void> {
  const config = readConfig();
  const settings = await resolveAiSettings(context.secrets);
  if (usesFreeTier(settings) && settings.free) {
    output.appendLine("Testing the free AI tier...");
    try {
      const result = await postFreeTask({
        serverUrl: settings.free.serverUrl,
        installId: settings.free.installId,
        task: "ping",
        payload: {},
        timeoutMs: config.aiTimeoutMs,
        log: (line) => output.appendLine(line),
      });
      const message = `Free AI tier responded. ${result.remaining} of ${result.limit} requests left today.`;
      output.appendLine(message);
      void vscode.window.showInformationMessage(`Code Sentinel: ${message}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "The free AI request failed.";
      output.appendLine(message);
      if (!isFreeTierError(error)) void vscode.window.showErrorMessage(`Code Sentinel: ${message}`);
    }
    return;
  }
  const scope = modelSettingSource(vscode.workspace.getConfiguration("codeSentinel").inspect("ai.model"));
  output.appendLine(`Testing AI connection for ${config.aiModel} from ${scope} settings...`);
  const report = await testAiConnection({
    settings,
    timeoutMs: config.aiTimeoutMs,
    modelScope: scope,
    log: (line) => output.appendLine(line),
  });
  output.appendLine(report.message);
  if (report.ok) void vscode.window.showInformationMessage(`Code Sentinel: ${report.message}`);
  else void vscode.window.showErrorMessage(`Code Sentinel: ${report.message}`);
}

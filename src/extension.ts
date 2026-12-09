import * as vscode from "vscode";
import { testAiConnection } from "./ai/connection";
import { modelSettingSource } from "./ai/chat";
import { isFreeTierError, postFreeTask } from "./ai/freeClient";
import { registerFreeTierNotices } from "./ai/notify";
import { GEMINI_API_KEY_URL, GEMINI_OPENAI_BASE_URL, GEMINI_PRESET_MODEL, OPENAI_BASE_URL, OPENAI_PRESET_MODEL, usesFreeTier } from "./ai/route";
import { bindInstallStore, resolveAiSettings } from "./ai/session";
import { AI_SECRET_KEY, readConfig } from "./config";
import { isSupportedDocument, SUPPORTED_SELECTOR } from "./documents";
import { forgetFixes } from "./lint/fixes";
import { AnalysisController } from "./ui/analysis";
import { FileActionsController } from "./ui/fileActions";
import { HealthModel, StatusBarController } from "./ui/health";
import { applyAiFix, fixAllInFile, fixAllWithAi, FixAllCodeLensProvider, SentinelCodeActionProvider, showFileProblems } from "./ui/codeActions";
import { JsdocAutoController } from "./ui/jsdocAuto";
import { addJsDocToAll, generateJsDoc, JsdocCodeActionProvider, JsdocCodeLensProvider } from "./ui/jsdoc";
import { readAnchor } from "./hover/tabs";
import { SentinelHoverProvider, TestCodeLensProvider } from "./ui/providers";
import { FormatController } from "./ui/format";
import { TestRunner } from "./ui/testRunner";

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  await bindInstallStore(context.globalState);
  registerFreeTierNotices();
  const output = vscode.window.createOutputChannel("Code Sentinel");
  const diagnostics = vscode.languages.createDiagnosticCollection("codeSentinel");
  const health = new HealthModel();
  const statusBar = new StatusBarController(health);
  const fileActions = new FileActionsController();
  const analysis = new AnalysisController(diagnostics, health);
  const lenses = new TestCodeLensProvider();
  const tests = new TestRunner(context, output, health, lenses);
  const hoverProvider = new SentinelHoverProvider(context.secrets, output);
  const hover = vscode.languages.registerHoverProvider(SUPPORTED_SELECTOR, hoverProvider);
  const codeLens = vscode.languages.registerCodeLensProvider(SUPPORTED_SELECTOR, lenses);
  const fixAllLenses = new FixAllCodeLensProvider();
  const jsdocLenses = new JsdocCodeLensProvider();
  const jsdocAuto = new JsdocAutoController(context.secrets, output);
  const codeActions = vscode.languages.registerCodeActionsProvider(SUPPORTED_SELECTOR, new SentinelCodeActionProvider(), {
    providedCodeActionKinds: [
      vscode.CodeActionKind.QuickFix,
      vscode.CodeActionKind.Source,
      vscode.CodeActionKind.SourceFixAll,
      vscode.CodeActionKind.SourceFixAll.append("codeSentinel"),
    ],
  });
  const fixAllCodeLens = vscode.languages.registerCodeLensProvider(SUPPORTED_SELECTOR, fixAllLenses);
  const jsdocActions = vscode.languages.registerCodeActionsProvider(SUPPORTED_SELECTOR, new JsdocCodeActionProvider(), {
    providedCodeActionKinds: [vscode.CodeActionKind.QuickFix, vscode.CodeActionKind.Source, vscode.CodeActionKind.Source.append("codeSentinel")],
  });
  const jsdocCodeLens = vscode.languages.registerCodeLensProvider(SUPPORTED_SELECTOR, jsdocLenses);
  const formatting = new FormatController(output, context.extensionPath);

  health.setFlags({
    analysisEnabled: readConfig().analysisEnabled,
    statusBarEnabled: readConfig().statusBarEnabled,
  });

  const syncActive = (editor: vscode.TextEditor | undefined): void => {
    if (!editor || !isSupportedDocument(editor.document)) {
      health.setActive(undefined);
      return;
    }
    health.setActive(editor.document.uri.toString());
    analysis.schedule(editor.document);
  };

  context.subscriptions.push(
    output,
    diagnostics,
    health,
    statusBar,
    fileActions,
    analysis,
    lenses,
    tests,
    hover,
    hoverProvider,
    codeLens,
    fixAllLenses,
    fixAllCodeLens,
    jsdocLenses,
    jsdocCodeLens,
    jsdocAuto,
    codeActions,
    jsdocActions,
    formatting,
    vscode.workspace.onDidOpenTextDocument((document) => analysis.schedule(document)),
    vscode.workspace.onDidChangeTextDocument((event) => {
      if (event.contentChanges.length === 0) return;
      const uri = event.document.uri.toString();
      tests.clearResults(uri);
      analysis.schedule(event.document);
    }),
    vscode.workspace.onDidSaveTextDocument((document) => analysis.run(document)),
    vscode.window.onDidChangeActiveTextEditor(syncActive),
    vscode.workspace.onDidCloseTextDocument((document) => {
      diagnostics.delete(document.uri);
      forgetFixes(document.uri.toString());
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("codeSentinel")) {
        analysis.reconfigure();
        lenses.refresh();
      }
    }),
    vscode.commands.registerCommand("codeSentinel.generateAndRunTests", () => tests.runAtCursor()),
    vscode.commands.registerCommand("codeSentinel.runTestsAt", (uri: string, start: number) => tests.runAt(uri, start)),
    vscode.commands.registerCommand("codeSentinel.saveTests", (uri?: string, start?: number) => tests.saveTests(uri, start)),
    vscode.commands.registerCommand("codeSentinel.analyzeFile", () => {
      const editor = vscode.window.activeTextEditor;
      if (editor) analysis.run(editor.document);
    }),
    vscode.commands.registerCommand("codeSentinel.showOutput", () => output.show(true)),
    vscode.commands.registerCommand("codeSentinel.setApiKey", () => setApiKey(context)),
    vscode.commands.registerCommand("codeSentinel.clearApiKey", () => clearApiKey(context)),
    vscode.commands.registerCommand("codeSentinel.testAiConnection", () => testConnection(context, output)),
    vscode.commands.registerCommand("codeSentinel.fixWithAi", (uri: string, diagnostic) => applyAiFix(context.secrets, output, uri, diagnostic)),
    vscode.commands.registerCommand("codeSentinel.fixAll", (uri?: string) => fixAllInFile(uri)),
    vscode.commands.registerCommand("codeSentinel.fixAllWithAi", (uri?: string) => fixAllWithAi(context.secrets, output, uri)),
    vscode.commands.registerCommand("codeSentinel.showFileProblems", (uri?: string) => showFileProblems(output, uri)),
    vscode.commands.registerCommand("codeSentinel.generateJsDoc", (uri?: string, insertAt?: number) => generateJsDoc(context.secrets, uri, insertAt)),
    vscode.commands.registerCommand("codeSentinel.addJsDocToAll", (uri?: string) => addJsDocToAll(context.secrets, uri)),
    vscode.commands.registerCommand("codeSentinel.hover.showAi", (argument: unknown) => {
      const anchor = readAnchor(argument);
      if (!anchor) return;
      return hoverProvider.showAi(anchor);
    }),
    vscode.commands.registerCommand("codeSentinel.explainError", (uri?: string, problem?: unknown) => hoverProvider.explainError(uri, problem)),
    vscode.commands.registerCommand("codeSentinel.formatDocument", () => formatting.formatActiveEditor()),
  );

  for (const document of vscode.workspace.textDocuments) analysis.schedule(document);
  syncActive(vscode.window.activeTextEditor);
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

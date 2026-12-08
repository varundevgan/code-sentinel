import * as vscode from "vscode";
import { testAiConnection } from "./ai/connection";
import { modelSettingSource } from "./ai/chat";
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

export function activate(context: vscode.ExtensionContext): void {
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
  const codeActions = vscode.languages.registerCodeActionsProvider(SUPPORTED_SELECTOR, new SentinelCodeActionProvider(context.secrets), {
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
    vscode.commands.registerCommand("codeSentinel.showFileProblems", (uri?: string) => showFileProblems(context.secrets, output, uri)),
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
  const value = await vscode.window.showInputBox({
    title: "Code Sentinel AI API key",
    prompt: "Stored in VS Code Secret Storage for this extension. It is not written to settings.json. Leave the field empty to forget the saved key.",
    password: true,
    ignoreFocusOut: true,
    placeHolder: "sk-...",
  });
  if (value === undefined) return;
  if (!value.trim()) {
    await context.secrets.delete(AI_SECRET_KEY);
    void vscode.window.showInformationMessage("Code Sentinel forgot the AI API key. Test generation will use heuristics.");
    return;
  }
  await context.secrets.store(AI_SECRET_KEY, value.trim());
  void vscode.window.showInformationMessage("Code Sentinel saved the AI API key.");
}

async function clearApiKey(context: vscode.ExtensionContext): Promise<void> {
  await context.secrets.delete(AI_SECRET_KEY);
  void vscode.window.showInformationMessage("Code Sentinel forgot the AI API key.");
}

async function testConnection(context: vscode.ExtensionContext, output: vscode.OutputChannel): Promise<void> {
  const config = readConfig();
  const scope = modelSettingSource(vscode.workspace.getConfiguration("codeSentinel").inspect("ai.model"));
  const apiKey = (await context.secrets.get(AI_SECRET_KEY))?.trim();
  if (!apiKey) {
    void vscode.window.showErrorMessage("Code Sentinel has no AI API key. Run Code Sentinel: Set AI API Key.");
    return;
  }
  output.appendLine(`Testing AI connection for ${config.aiModel} from ${scope} settings...`);
  const report = await testAiConnection({
    settings: { apiKey, baseUrl: config.aiBaseUrl, model: config.aiModel },
    timeoutMs: config.aiTimeoutMs,
    modelScope: scope,
    log: (line) => output.appendLine(line),
  });
  output.appendLine(report.message);
  if (report.ok) void vscode.window.showInformationMessage(`Code Sentinel: ${report.message}`);
  else void vscode.window.showErrorMessage(`Code Sentinel: ${report.message}`);
}

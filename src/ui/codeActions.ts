import * as vscode from "vscode";
import { AI_SECRET_KEY, readConfig } from "../config";
import { isSupportedDocument, virtualFileName } from "../documents";
import { requestAiFix } from "../fixes/ai";
import { quickFixesFor, type FixDiagnostic, type SourceEdit } from "../fixes/edits";
import { errorMessage } from "../util";

export class SentinelCodeActionProvider implements vscode.CodeActionProvider {
  constructor(private readonly secrets: vscode.SecretStorage) {}

  async provideCodeActions(document: vscode.TextDocument, _range: vscode.Range | vscode.Selection, context: vscode.CodeActionContext): Promise<vscode.CodeAction[]> {
    const config = readConfig();
    if (!config.fixesEnabled || !isSupportedDocument(document)) return [];
    const actions: vscode.CodeAction[] = [];
    const source = document.getText();
    const fileName = virtualFileName(document);
    const ours = context.diagnostics.filter((diagnostic) => diagnostic.source === "Code Sentinel");

    for (const diagnostic of ours) {
      const described = describe(document, diagnostic);
      for (const fix of quickFixesFor(source, fileName, described)) {
        const action = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
        action.edit = workspaceEdit(document, fix.edits);
        action.diagnostics = [diagnostic];
        action.isPreferred = true;
        actions.push(action);
      }
    }

    if (config.fixesAi && ours.length > 0) {
      const key = await this.secrets.get(AI_SECRET_KEY);
      const diagnostic = ours[0];
      if (key && diagnostic) {
        const action = new vscode.CodeAction("Fix with AI", vscode.CodeActionKind.QuickFix);
        action.command = {
          title: "Fix with AI",
          command: "codeSentinel.fixWithAi",
          arguments: [document.uri.toString(), describe(document, diagnostic)],
        };
        action.diagnostics = [diagnostic];
        actions.push(action);
      }
    }
    return actions;
  }
}

export async function applyAiFix(secrets: vscode.SecretStorage, output: vscode.OutputChannel, uriString: string, diagnostic: FixDiagnostic | undefined): Promise<void> {
  if (!uriString || !diagnostic) {
    void vscode.window.showInformationMessage("Put the cursor on a Code Sentinel warning and choose Fix with AI from the lightbulb.");
    return;
  }
  if (!readConfig().fixesEnabled || !readConfig().fixesAi) {
    void vscode.window.showInformationMessage("Code Sentinel quick fixes are turned off in settings.");
    return;
  }
  const apiKey = await secrets.get(AI_SECRET_KEY);
  if (!apiKey) {
    void vscode.window.showInformationMessage("Code Sentinel has no AI API key. Run Code Sentinel: Set AI API Key first.");
    return;
  }
  let document: vscode.TextDocument;
  try {
    document = await vscode.workspace.openTextDocument(vscode.Uri.parse(uriString));
  } catch (error) {
    void vscode.window.showErrorMessage(`Code Sentinel could not open the file: ${errorMessage(error)}`);
    return;
  }
  const config = readConfig();
  output.show(true);
  try {
    const edit = await requestAiFix({
      source: document.getText(),
      diagnostic,
      settings: { apiKey, baseUrl: config.aiBaseUrl, model: config.aiModel },
    });
    const start = document.positionAt(edit.start);
    const end = document.positionAt(edit.end);
    const before = document.getText(new vscode.Range(start, end));
    const workspaceEdit = new vscode.WorkspaceEdit();
    workspaceEdit.replace(document.uri, new vscode.Range(start, end), edit.newText);
    const applied = await vscode.workspace.applyEdit(workspaceEdit);
    if (!applied) {
      output.appendLine("Code Sentinel could not apply the AI fix.");
      return;
    }
    output.appendLine(`AI fix for ${diagnostic.code}`);
    output.appendLine("--- before");
    output.appendLine(before);
    output.appendLine("--- after");
    output.appendLine(edit.newText);
    void vscode.window.showInformationMessage("Code Sentinel applied an AI fix. Undo to revert it.");
  } catch (error) {
    const message = errorMessage(error);
    output.appendLine(`AI fix failed: ${message}`);
    void vscode.window.showErrorMessage(`Code Sentinel could not fix this with AI: ${message}`);
  }
}

function describe(document: vscode.TextDocument, diagnostic: vscode.Diagnostic): FixDiagnostic {
  const code = typeof diagnostic.code === "string" ? diagnostic.code : typeof diagnostic.code === "object" && diagnostic.code ? String(diagnostic.code.value) : "";
  return {
    code,
    message: diagnostic.message,
    start: document.offsetAt(diagnostic.range.start),
    length: document.offsetAt(diagnostic.range.end) - document.offsetAt(diagnostic.range.start),
  };
}

function workspaceEdit(document: vscode.TextDocument, edits: readonly SourceEdit[]): vscode.WorkspaceEdit {
  const edit = new vscode.WorkspaceEdit();
  for (const change of edits) {
    const start = document.positionAt(change.start);
    const end = document.positionAt(change.end);
    edit.replace(document.uri, new vscode.Range(start, end), change.newText);
  }
  return edit;
}

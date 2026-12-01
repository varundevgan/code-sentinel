import * as vscode from "vscode";
import { AI_SECRET_KEY, readConfig } from "../config";
import { isSupportedDocument, virtualFileName } from "../documents";
import { describeWithAi, findJsDocTargets, findPythonDocTargets, renderDoc, type DocTarget } from "../jsdoc/generate";
import { errorMessage } from "../util";

const SOURCE_KIND = vscode.CodeActionKind.Source.append("codeSentinel");

export class JsdocCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;
  private readonly listener: vscode.Disposable;

  constructor() {
    this.listener = vscode.Disposable.from(
      vscode.workspace.onDidChangeTextDocument(() => this.emitter.fire()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("codeSentinel")) this.emitter.fire();
      }),
    );
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (!readConfig().jsdocEnabled || !isSupportedDocument(document)) return [];
    let targets: DocTarget[] = [];
    try {
      targets = targetsIn(document);
    } catch {
      return [];
    }
    if (targets.length === 0) return [];
    const noun = document.languageId === "python" ? "docstring" : "JSDoc";
    const lenses: vscode.CodeLens[] = [];
    if (readConfig().topCodeLens) {
      lenses.push(
        new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
          title: `$(book) Generate ${noun} for ${targets.length} function${targets.length === 1 ? "" : "s"}`,
          command: "codeSentinel.generateJsDoc",
          arguments: [document.uri.toString()],
          tooltip: "Write a comment above every function that does not have one",
        }),
      );
    }
    for (const target of targets) {
      const line = Math.min(target.line, Math.max(0, document.lineCount - 1));
      lenses.push(
        new vscode.CodeLens(new vscode.Range(line, 0, line, 0), {
          title: `$(book) Add ${noun}`,
          command: "codeSentinel.generateJsDoc",
          arguments: [document.uri.toString(), target.insertAt],
          tooltip: `Write a ${noun} for ${target.name}`,
        }),
      );
    }
    return lenses;
  }

  dispose(): void {
    this.listener.dispose();
    this.emitter.dispose();
  }
}

export class JsdocCodeActionProvider implements vscode.CodeActionProvider {
  provideCodeActions(document: vscode.TextDocument, range: vscode.Range, context: vscode.CodeActionContext): vscode.CodeAction[] {
    const config = readConfig();
    if (!config.jsdocEnabled || !isSupportedDocument(document)) return [];
    let targets: DocTarget[] = [];
    try {
      targets = targetsIn(document);
    } catch {
      return [];
    }
    if (targets.length === 0) return [];
    const actions: vscode.CodeAction[] = [];
    const noun = document.languageId === "python" ? "docstrings" : "JSDoc";
    if (wantsSource(context.only)) {
      const action = new vscode.CodeAction(`Generate ${noun} for ${targets.length} function${targets.length === 1 ? "" : "s"}`, SOURCE_KIND);
      action.command = { title: action.title, command: "codeSentinel.generateJsDoc", arguments: [document.uri.toString()] };
      actions.push(action);
    }
    if (wantsQuickFix(context.only)) {
      const target = targets.find((item) => range.start.line === item.line || (range.start.line >= item.line && range.start.line <= item.line + 2));
      if (target) {
        const action = new vscode.CodeAction(document.languageId === "python" ? "Add docstring" : "Add JSDoc", vscode.CodeActionKind.QuickFix);
        action.command = {
          title: action.title,
          command: "codeSentinel.generateJsDoc",
          arguments: [document.uri.toString(), target.insertAt],
        };
        actions.push(action);
      }
    }
    return actions;
  }
}

export async function generateJsDoc(secrets: vscode.SecretStorage, uriString?: string, insertAt?: number): Promise<void> {
  if (!readConfig().jsdocEnabled) {
    void vscode.window.showInformationMessage("Code Sentinel JSDoc generation is turned off. Enable codeSentinel.jsdoc.enabled.");
    return;
  }
  const document = await resolveDocument(uriString);
  if (!document) return;
  const all = targetsIn(document);
  const targets = typeof insertAt === "number" ? all.filter((target) => target.insertAt === insertAt) : all;
  if (targets.length === 0) {
    void vscode.window.showInformationMessage("Every function in this file already has a comment.");
    return;
  }
  const version = document.version;
  const source = document.getText();
  let described = new Map<string, { summary: string; params: Record<string, string>; returns?: string }>();
  const config = readConfig();
  let apiKey: string | undefined;
  try {
    apiKey = await secrets.get(AI_SECRET_KEY);
  } catch {
    apiKey = undefined;
  }
  if (apiKey) {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Code Sentinel is writing comments" }, async () => {
      described = await describeWithAi({
        targets,
        settings: { apiKey, baseUrl: config.aiBaseUrl, model: config.aiModel },
      });
    });
  }
  if (document.version !== version || document.getText() !== source) {
    void vscode.window.showInformationMessage("The file changed. Run Generate JSDoc again.");
    return;
  }
  const edit = new vscode.WorkspaceEdit();
  for (const target of targets) {
    const text = renderDoc(target, described.get(target.name));
    const position = document.positionAt(target.insertAt);
    edit.insert(document.uri, position, text);
  }
  const applied = await vscode.workspace.applyEdit(edit);
  if (!applied) {
    void vscode.window.showErrorMessage("Code Sentinel could not insert the comments.");
    return;
  }
  const fromAi = targets.filter((target) => described.has(target.name)).length;
  const templates = targets.length - fromAi;
  const noun = document.languageId === "python" ? "docstring" : "JSDoc comment";
  const detail = apiKey && templates > 0 ? ` ${templates} used a template because the AI response was not usable.` : "";
  void vscode.window.showInformationMessage(`Added a ${noun} to ${targets.length} function${targets.length === 1 ? "" : "s"}.${fromAi ? ` ${fromAi} written by the AI.` : ""}${detail} Undo removes them together.`);
}

function targetsIn(document: vscode.TextDocument): DocTarget[] {
  const source = document.getText();
  if (document.languageId === "python") return findPythonDocTargets(source);
  return findJsDocTargets(source, virtualFileName(document));
}

function wantsSource(only: vscode.CodeActionKind | undefined): boolean {
  if (!only) return true;
  return only.contains(SOURCE_KIND) || only.contains(vscode.CodeActionKind.Source);
}

function wantsQuickFix(only: vscode.CodeActionKind | undefined): boolean {
  if (!only) return true;
  return only.contains(vscode.CodeActionKind.QuickFix) || vscode.CodeActionKind.QuickFix.contains(only);
}

async function resolveDocument(uriString?: string): Promise<vscode.TextDocument | undefined> {
  if (uriString) {
    try {
      return await vscode.workspace.openTextDocument(vscode.Uri.parse(uriString));
    } catch (error) {
      void vscode.window.showErrorMessage(`Code Sentinel could not open the file: ${errorMessage(error)}`);
      return undefined;
    }
  }
  const editor = vscode.window.activeTextEditor;
  if (!editor || !isSupportedDocument(editor.document)) {
    void vscode.window.showInformationMessage("Open a JavaScript, TypeScript, or Python file first.");
    return undefined;
  }
  return editor.document;
}

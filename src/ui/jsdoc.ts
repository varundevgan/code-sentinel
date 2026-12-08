import * as vscode from "vscode";
import { AI_SECRET_KEY, readConfig } from "../config";
import { isSupportedDocument, virtualFileName } from "../documents";
import {
  describeWithAi,
  docProgressMessage,
  fileDocResultMessage,
  findJsDocTargets,
  findPythonDocTargets,
  planFileDocs,
  renderDoc,
  shouldShowDocProgress,
  type DocDescription,
  type DocTarget,
} from "../jsdoc/generate";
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
  if (!jsdocIsEnabled()) return;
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
  const apiKey = await readApiKey(secrets);
  let described = new Map<string, DocDescription>();
  if (apiKey) {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Code Sentinel is writing comments" }, async () => {
      described = await describeTargets(targets, apiKey);
    });
  }
  if (document.version !== version || document.getText() !== source) {
    void vscode.window.showInformationMessage("The file changed. Run Generate JSDoc again.");
    return;
  }
  const applied = await applyRenderedDocs(document, targets, described);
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

/** Writes a comment for every function in the file that does not already have one. One undo removes them all. */
export async function addJsDocToAll(secrets: vscode.SecretStorage, uriString?: string): Promise<void> {
  if (!jsdocIsEnabled()) return;
  const document = await resolveDocument(uriString);
  if (!document) return;
  const version = document.version;
  const source = document.getText();
  const plan = planFileDocs(source, virtualFileName(document));
  if (plan.targets.length === 0) {
    void vscode.window.showInformationMessage(fileDocResultMessage({ added: 0, skipped: plan.skipped, kind: plan.kind }));
    return;
  }
  const apiKey = await readApiKey(secrets);
  let described = new Map<string, DocDescription>();
  if (apiKey || shouldShowDocProgress(plan.targets.length, false)) {
    try {
      described = await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: "Code Sentinel",
          cancellable: Boolean(apiKey),
        },
        async (progress, token) => {
          const functions = `${plan.targets.length} function${plan.targets.length === 1 ? "" : "s"}`;
          if (!apiKey) {
            progress.report({ message: plan.kind === "python" ? `Adding docstrings to ${functions}` : `Adding JSDoc to ${functions}` });
            return new Map<string, DocDescription>();
          }
          const found = await describeTargets(plan.targets, apiKey, (index, total) => {
            if (token.isCancellationRequested) throw new JsdocCancelled();
            progress.report({ message: docProgressMessage(index, total, plan.kind), increment: 100 / total });
          });
          if (token.isCancellationRequested) throw new JsdocCancelled();
          return found;
        },
      );
    } catch (error) {
      if (error instanceof JsdocCancelled) {
        void vscode.window.showInformationMessage("Code Sentinel did not add JSDoc.");
        return;
      }
      throw error;
    }
  }
  if (document.version !== version || document.getText() !== source) {
    void vscode.window.showInformationMessage("The file changed. Run Add JSDoc to All Functions again.");
    return;
  }
  const applied = await applyRenderedDocs(document, plan.targets, described);
  if (!applied) {
    void vscode.window.showErrorMessage("Code Sentinel could not insert the comments.");
    return;
  }
  const fromAi = plan.targets.filter((target) => described.has(target.name)).length;
  void vscode.window.showInformationMessage(
    fileDocResultMessage({
      added: plan.targets.length,
      skipped: plan.skipped,
      kind: plan.kind,
      fromAi,
      hadKey: Boolean(apiKey),
    }),
  );
}

class JsdocCancelled extends Error {
  constructor() {
    super("cancelled");
    this.name = "JsdocCancelled";
  }
}

function jsdocIsEnabled(): boolean {
  if (readConfig().jsdocEnabled) return true;
  void vscode.window.showInformationMessage("Code Sentinel JSDoc is turned off. Set codeSentinel.jsdoc.mode to auto or manual.");
  return false;
}

async function readApiKey(secrets: Pick<vscode.SecretStorage, "get">): Promise<string | undefined> {
  try {
    return await secrets.get(AI_SECRET_KEY);
  } catch {
    return undefined;
  }
}

async function describeTargets(
  targets: readonly DocTarget[],
  apiKey: string,
  onBatch?: (index: number, total: number) => void,
): Promise<Map<string, DocDescription>> {
  const config = readConfig();
  return describeWithAi({
    targets,
    settings: { apiKey, baseUrl: config.aiBaseUrl, model: config.aiModel },
    onBatch,
  });
}

/** Every insert is one WorkspaceEdit, so a single undo removes the whole batch. */
async function applyRenderedDocs(
  document: vscode.TextDocument,
  targets: readonly DocTarget[],
  described: ReadonlyMap<string, DocDescription>,
): Promise<boolean> {
  const edit = new vscode.WorkspaceEdit();
  for (const target of targets) {
    edit.insert(document.uri, document.positionAt(target.insertAt), renderDoc(target, described.get(target.name)));
  }
  return vscode.workspace.applyEdit(edit);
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

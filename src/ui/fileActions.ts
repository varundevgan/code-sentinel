import * as vscode from "vscode";
import { actionState, countSentinelProblems } from "../actions/visibility";
import { readConfig } from "../config";
import { isSupportedDocument } from "../documents";

/** Title-bar context key and the Fix all status item that stay visible while the file scrolls. */
export class FileActionsController implements vscode.Disposable {
  private readonly fixableItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 99);
  private readonly listener: vscode.Disposable;

  constructor() {
    this.fixableItem.name = "Code Sentinel Fix all";
    this.fixableItem.command = "codeSentinel.fixAll";
    this.fixableItem.tooltip = "Fix all safe Code Sentinel, ESLint, and Ruff problems in this file";
    this.listener = vscode.Disposable.from(
      vscode.window.onDidChangeActiveTextEditor(() => this.refresh()),
      vscode.languages.onDidChangeDiagnostics((event) => {
        const active = vscode.window.activeTextEditor?.document;
        if (!active) return;
        if (event.uris.some((uri) => uri.toString() === active.uri.toString())) this.refresh();
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("codeSentinel")) this.refresh();
      }),
    );
    this.refresh();
  }

  private refresh(): void {
    const document = vscode.window.activeTextEditor?.document;
    const supported = document && isSupportedDocument(document) ? document : undefined;
    const config = readConfig();
    const problems = supported ? countSentinelProblems(vscode.languages.getDiagnostics(supported.uri)) : 0;
    const state = actionState({
      languageId: supported?.languageId,
      problems,
      fixesEnabled: config.fixesEnabled,
      fixAll: config.fixAll,
      statusItems: config.statusItems,
    });
    void vscode.commands.executeCommand("setContext", "codeSentinel.hasFixable", state.hasFixable);
    show(this.fixableItem, state.fixableText);
  }

  dispose(): void {
    this.listener.dispose();
    this.fixableItem.dispose();
    void vscode.commands.executeCommand("setContext", "codeSentinel.hasFixable", false);
  }
}

function show(item: vscode.StatusBarItem, text: string | undefined): void {
  if (!text) {
    item.hide();
    return;
  }
  item.text = text;
  item.show();
}

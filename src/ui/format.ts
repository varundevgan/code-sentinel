import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { readConfig } from "../config";
import { isSupportedDocument, SUPPORTED_SELECTOR, virtualFileName } from "../documents";
import { formatSource } from "../format/format";
import { shouldFormatOnSave } from "../format/policy";

/** Format Document, and an optional save hook that stays off unless the setting is on. */
export class FormatController implements vscode.Disposable {
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(private readonly output: vscode.OutputChannel) {
    this.subscriptions.push(
      vscode.languages.registerDocumentFormattingEditProvider(SUPPORTED_SELECTOR, {
        provideDocumentFormattingEdits: (document) => this.edits(document),
      }),
      vscode.workspace.onWillSaveTextDocument((event) => {
        if (!this.wantsSave(event.document)) return;
        event.waitUntil(this.edits(event.document));
      }),
    );
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
  }

  private wantsSave(document: vscode.TextDocument): boolean {
    if (!isSupportedDocument(document)) return false;
    const config = readConfig();
    const editor = vscode.workspace.getConfiguration("editor", document);
    const formatter = editor.get<unknown>("defaultFormatter");
    return shouldFormatOnSave({
      enabled: config.formatEnabled,
      onSave: config.formatOnSave,
      languageId: document.languageId,
      editorFormatOnSave: editor.get<boolean>("formatOnSave") === true,
      defaultFormatter: typeof formatter === "string" ? formatter : undefined,
    });
  }

  private async edits(document: vscode.TextDocument): Promise<vscode.TextEdit[]> {
    if (!readConfig().formatEnabled || !isSupportedDocument(document)) return [];
    const version = document.version;
    const source = document.getText();
    const place = placeFor(document);
    const filePath = document.uri.scheme === "file" ? document.uri.fsPath : path.join(place.root, path.basename(virtualFileName(document)));
    const outcome = await formatSource({
      source,
      filePath,
      languageId: document.languageId,
      cwd: place.cwd,
      root: place.root,
    });
    if (document.version !== version || document.isClosed) return [];
    if (outcome.kind === "error") {
      this.output.appendLine(`Format skipped for ${path.basename(filePath)}: ${outcome.message}`);
      return [];
    }
    if (outcome.kind !== "formatted") return [];
    const start = document.positionAt(0);
    const end = document.positionAt(source.length);
    return [vscode.TextEdit.replace(new vscode.Range(start, end), outcome.text)];
  }
}

function placeFor(document: vscode.TextDocument): { cwd: string; root: string } {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri) ?? vscode.workspace.workspaceFolders?.[0];
  const root = folder?.uri.fsPath ?? (document.uri.scheme === "file" ? path.dirname(document.uri.fsPath) : os.tmpdir());
  const cwd = document.uri.scheme === "file" ? path.dirname(document.uri.fsPath) : root;
  return { cwd, root };
}

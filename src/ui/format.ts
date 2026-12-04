import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { readConfig } from "../config";
import { isSupportedDocument, SUPPORTED_SELECTOR, virtualFileName } from "../documents";
import { formatSource, formatStatus, type FormatOutcome } from "../format/format";
import { isFormatLanguage, otherDefaultFormatter, shouldFormatOnSave } from "../format/policy";
import { setFormattingExtensionRoot } from "../format/prettier";

/** Format Document, the Code Sentinel command, and an optional save hook. */
export class FormatController implements vscode.Disposable {
  private readonly subscriptions: vscode.Disposable[] = [];
  private warnedOtherFormatter = false;

  constructor(
    private readonly output: vscode.OutputChannel,
    extensionRoot: string,
  ) {
    setFormattingExtensionRoot(extensionRoot);
    this.subscriptions.push(
      vscode.languages.registerDocumentFormattingEditProvider(SUPPORTED_SELECTOR, {
        provideDocumentFormattingEdits: (document) => this.edits(document, "errors"),
      }),
      vscode.workspace.onWillSaveTextDocument((event) => this.onWillSave(event)),
    );
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
  }

  /** Always uses Prettier or Ruff, including when another formatter is the editor default. */
  async formatActiveEditor(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isSupportedDocument(editor.document)) {
      void vscode.window.showInformationMessage("Open a JavaScript, TypeScript, or Python file, then run Code Sentinel: Format Document.");
      return;
    }
    if (!readConfig().formatEnabled) {
      void vscode.window.showInformationMessage("Code Sentinel formatting is turned off. Enable codeSentinel.format.enabled.");
      return;
    }
    const document = editor.document;
    const outcome = await this.outcome(document);
    const status = formatStatus(outcome);
    if (status) this.report(status.level, status.text);
    if (outcome.kind !== "formatted") return;
    const applied = await vscode.workspace.applyEdit(toWorkspaceEdit(document, outcome.text));
    if (!applied) this.report("error", "Code Sentinel could not apply the formatting edit.");
  }

  private onWillSave(event: vscode.TextDocumentWillSaveEvent): void {
    const document = event.document;
    if (!isSupportedDocument(document)) return;
    const decision = this.saveDecision(document);
    if (decision === "format") {
      event.waitUntil(this.edits(document, "errors"));
      return;
    }
    if (decision === "other-formatter" && !this.warnedOtherFormatter) {
      this.warnedOtherFormatter = true;
      const formatter = otherDefaultFormatter(this.defaultFormatter(document));
      this.report(
        "info",
        `Code Sentinel did not format on save because ${formatter} is the default formatter for this language. Run Code Sentinel: Format Document to format this file.`,
      );
    }
  }

  private saveDecision(document: vscode.TextDocument): "format" | "other-formatter" | "skip" {
    const config = readConfig();
    const formatter = this.defaultFormatter(document);
    const editorFormatOnSave = vscode.workspace.getConfiguration("editor", document).get<boolean>("formatOnSave") === true;
    if (
      shouldFormatOnSave({
        enabled: config.formatEnabled,
        onSave: config.formatOnSave,
        languageId: document.languageId,
        editorFormatOnSave,
        defaultFormatter: formatter,
      })
    ) {
      return "format";
    }
    if (config.formatEnabled && config.formatOnSave && isFormatLanguage(document.languageId) && otherDefaultFormatter(formatter)) return "other-formatter";
    return "skip";
  }

  private async edits(document: vscode.TextDocument, notify: "errors" | "always"): Promise<vscode.TextEdit[]> {
    const outcome = await this.outcome(document);
    if (notify === "errors" && outcome.kind === "error") {
      const status = formatStatus(outcome);
      if (status) this.report(status.level, status.text);
    }
    if (outcome.kind !== "formatted") return [];
    return [vscode.TextEdit.replace(fullRange(document), outcome.text)];
  }

  private async outcome(document: vscode.TextDocument): Promise<FormatOutcome> {
    if (!readConfig().formatEnabled) return { kind: "skipped", reason: "disabled" };
    if (!isSupportedDocument(document)) return { kind: "skipped", reason: "unsupported" };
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
    if (document.isClosed) return { kind: "skipped", reason: "unsupported" };
    if (document.version !== version) return { kind: "skipped", reason: "changed" };
    return outcome;
  }

  private report(level: "error" | "info", text: string): void {
    this.output.appendLine(text);
    if (level === "error") {
      this.output.show(true);
      void vscode.window.showErrorMessage(text);
      return;
    }
    void vscode.window.showInformationMessage(text);
  }

  private defaultFormatter(document: vscode.TextDocument): string | undefined {
    const formatter = vscode.workspace.getConfiguration("editor", document).get<unknown>("defaultFormatter");
    return typeof formatter === "string" ? formatter : undefined;
  }
}

function toWorkspaceEdit(document: vscode.TextDocument, next: string): vscode.WorkspaceEdit {
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, fullRange(document), next);
  return edit;
}

function fullRange(document: vscode.TextDocument): vscode.Range {
  const source = document.getText();
  return new vscode.Range(document.positionAt(0), document.positionAt(source.length));
}

function placeFor(document: vscode.TextDocument): { cwd: string; root: string } {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri) ?? vscode.workspace.workspaceFolders?.[0];
  const root = folder?.uri.fsPath ?? (document.uri.scheme === "file" ? path.dirname(document.uri.fsPath) : os.tmpdir());
  const cwd = document.uri.scheme === "file" ? path.dirname(document.uri.fsPath) : root;
  return { cwd, root };
}

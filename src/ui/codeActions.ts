import * as vscode from "vscode";
import { analyze } from "../analyze/analyze";
import { isFreeTierError } from "../ai/freeClient";
import { resolveAiSettings } from "../ai/session";
import { readConfig } from "../config";
import { isSupportedDocument, virtualFileName } from "../documents";
import { canFixWithAi, requestAiFix } from "../fixes/ai";
import { applyEdits, quickFixesFor, type FixDiagnostic, type SourceEdit } from "../fixes/edits";
import { removesFunction } from "../fixes/preserveFunctions";
import { lookupFixes } from "../lint/fixes";
import { chosenSafeFix } from "../lint/safeFixes";
import { combineSourceEdits, fixAllSummary, resolveFixAllWithLint, type FixAllResolution } from "../fixes/fixAll";
import { errorMessage } from "../util";

const SOURCE_FIX_ALL = vscode.CodeActionKind.SourceFixAll.append("codeSentinel");
const AI_LIMIT = 6;

export class SentinelCodeActionProvider implements vscode.CodeActionProvider {
  async provideCodeActions(document: vscode.TextDocument, range: vscode.Range | vscode.Selection, context: vscode.CodeActionContext): Promise<vscode.CodeAction[]> {
    const config = readConfig();
    if (!isSupportedDocument(document)) return [];
    const actions: vscode.CodeAction[] = [];
    const relevant = diagnosticsForRequest(document, range, context);
    const source = document.getText();
    const fileName = virtualFileName(document);

    if (config.fixesEnabled && wantsQuickFixes(context.only)) {
      for (const diagnostic of relevant) {
        const described = describe(document, diagnostic);
        const native = quickFixesFor(source, fileName, described);
        const external = lookupFixes(document.uri.toString(), described);
        const fixes = [
          ...native.map((fix) => ({ ...fix, preferred: true })),
          ...external.filter((fix) => !removesFunction(source, applyEdits(source, fix.edits), fileName)),
        ];
        fixes.forEach((fix, index) => {
          const action = new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix);
          action.edit = toWorkspaceEdit(document, fix.edits);
          action.diagnostics = [diagnostic];
          action.isPreferred = index === 0 && (native.length > 0 || Boolean(fix.preferred));
          actions.push(action);
        });
      }
    }

    if (config.explainEnabled && wantsQuickFixes(context.only)) {
      for (const diagnostic of relevant) {
        const described = describe(document, diagnostic);
        const action = new vscode.CodeAction("Explain this error", vscode.CodeActionKind.QuickFix);
        action.command = {
          title: "Explain this error",
          command: "codeSentinel.explainError",
          arguments: [document.uri.toString(), described],
        };
        action.diagnostics = [diagnostic];
        actions.push(action);
      }
    }

    if (!config.fixesEnabled) return actions;

    const fixAllKind = kindForFixAll(context.only);
    if (config.fixAll && fixAllKind) {
      const problems = sentinelDiagnostics(document);
      const resolution = resolveForDocument(document, problems);
      if (resolution.fixed > 0) {
        const title = resolution.fixed === problems.length
          ? `Fix all ${problems.length} Code Sentinel problems in this file`
          : `Fix all ${resolution.fixed} of ${problems.length} Code Sentinel problems in this file`;
        const action = new vscode.CodeAction(title, fixAllKind);
        action.edit = toWorkspaceEdit(document, resolution.edits);
        if (relevant.length > 0) action.diagnostics = relevant;
        actions.push(action);
      }
    }

    if (wantsQuickFixes(context.only) && config.fixesAi && relevant.length > 0) {
      const diagnostic = relevant.find((item) => canFixWithAi(codeLabel(item)));
      if (diagnostic) {
        const action = new vscode.CodeAction("Fix with AI", vscode.CodeActionKind.QuickFix);
        action.command = {
          title: "Fix with AI",
          command: "codeSentinel.fixWithAi",
          arguments: [document.uri.toString(), describe(document, diagnostic), document.version],
        };
        action.diagnostics = [diagnostic];
        actions.push(action);
        if (config.fixAll) {
          const all = new vscode.CodeAction("Fix all with AI…", vscode.CodeActionKind.QuickFix);
          all.command = {
            title: "Fix all with AI",
            command: "codeSentinel.fixAllWithAi",
            arguments: [document.uri.toString()],
          };
          all.diagnostics = relevant;
          actions.push(all);
        }
      }
    }
    return actions;
  }
}

export class FixAllCodeLensProvider implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;
  private readonly diagnosticsListener: vscode.Disposable;

  constructor() {
    this.diagnosticsListener = vscode.Disposable.from(
      vscode.languages.onDidChangeDiagnostics(() => this.emitter.fire()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration("codeSentinel")) this.emitter.fire();
      }),
    );
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    const config = readConfig();
    if (!config.fixesEnabled || !config.fixAll || !config.topCodeLens || !isSupportedDocument(document)) return [];
    const problems = sentinelDiagnostics(document);
    if (problems.length === 0) return [];
    const title = `$(wrench) ${problems.length} Code Sentinel problem${problems.length === 1 ? "" : "s"} — Fix all`;
    return [
      new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
        title,
        command: "codeSentinel.showFileProblems",
        arguments: [document.uri.toString()],
        tooltip: "List every Code Sentinel problem in this file",
      }),
    ];
  }

  dispose(): void {
    this.diagnosticsListener.dispose();
    this.emitter.dispose();
  }
}

export async function fixAllInFile(uriString?: string): Promise<void> {
  const config = readConfig();
  if (!config.fixesEnabled || !config.fixAll) {
    void vscode.window.showInformationMessage("Code Sentinel Fix all is turned off. Enable codeSentinel.fixes.fixAll.");
    return;
  }
  const document = await resolveDocument(uriString);
  if (!document) return;
  const version = document.version;
  const problems = sentinelDiagnostics(document);
  const resolution = resolveForDocument(document, problems);
  if (document.version !== version) {
    void vscode.window.showInformationMessage("The file changed. Run Fix all again.");
    return;
  }
  if (resolution.edits.length === 0) {
    void vscode.window.showInformationMessage(fixAllSummary(0, resolution.manual));
    return;
  }
  const applied = await vscode.workspace.applyEdit(toWorkspaceEdit(document, resolution.edits));
  if (!applied) {
    void vscode.window.showErrorMessage("Code Sentinel could not apply Fix all.");
    return;
  }
  void vscode.window.showInformationMessage(fixAllSummary(resolution.fixed, resolution.manual));
}

export async function showFileProblems(output: vscode.OutputChannel, uriString?: string): Promise<void> {
  const document = await resolveDocument(uriString);
  if (!document || !isSupportedDocument(document)) {
    void vscode.window.showInformationMessage("Open a JavaScript, TypeScript, or Python file first.");
    return;
  }
  const problems = sentinelDiagnostics(document).sort((left, right) => left.range.start.compareTo(right.range.start));
  const config = readConfig();
  const resolution = config.fixesEnabled && config.fixAll ? resolveForDocument(document, problems) : undefined;
  const items: Array<vscode.QuickPickItem & { run: () => Promise<void> }> = [];
  if (resolution && resolution.fixed > 0) {
    items.push({
      label: `$(wrench) Fix all (${resolution.fixed} automatic)`,
      description: resolution.manual > 0 ? `${resolution.manual} still need a manual edit` : "One undo reverts every fix",
      run: () => fixAllInFile(document.uri.toString()),
    });
  }
  if (config.fixesAi && problems.some((item) => canFixWithAi(codeLabel(item)))) {
    items.push({
      label: "$(sparkle) Fix all with AI…",
      description: "Separate from the automatic fixes. You confirm before anything changes.",
      run: async () => {
        await vscode.commands.executeCommand("codeSentinel.fixAllWithAi", document.uri.toString());
      },
    });
  }
  for (const diagnostic of problems) {
    const line = diagnostic.range.start.line + 1;
    items.push({
      label: diagnostic.message,
      description: `${codeLabel(diagnostic)} · line ${line}`,
      run: async () => {
        const editor = await vscode.window.showTextDocument(document, { preview: false });
        editor.selection = new vscode.Selection(diagnostic.range.start, diagnostic.range.end);
        editor.revealRange(diagnostic.range, vscode.TextEditorRevealType.InCenter);
      },
    });
  }
  items.push({
    label: "$(output) Show Code Sentinel output",
    run: async () => {
      output.show(true);
    },
  });
  if (problems.length === 0) {
    items.unshift({ label: "No Code Sentinel problems in this file", run: async () => {} });
  }
  const picked = await vscode.window.showQuickPick(items, {
    title: "Code Sentinel problems",
    placeHolder: "Fix all, or jump to one problem",
  });
  if (picked) await picked.run();
}

export async function fixAllWithAi(secrets: vscode.SecretStorage, output: vscode.OutputChannel, uriString?: string): Promise<void> {
  const config = readConfig();
  if (!config.fixesEnabled || !config.fixesAi) {
    void vscode.window.showInformationMessage("Code Sentinel AI fixes are turned off in settings.");
    return;
  }
  const settings = await resolveAiSettings(secrets);
  const document = await resolveDocument(uriString);
  if (!document) return;
  const problems = sentinelDiagnostics(document).map((diagnostic) => describe(document, diagnostic));
  const eligible = problems.filter((diagnostic) => canFixWithAi(diagnostic.code));
  if (eligible.length === 0) {
    void vscode.window.showInformationMessage(problems.length > 0
      ? "Complexity warnings need a manual refactor. Use Explain this error for guidance."
      : "Code Sentinel found nothing to fix in this file.");
    return;
  }
  const batch = eligible.slice(0, AI_LIMIT);
  const source = document.getText();
  const fileName = virtualFileName(document);
  const version = document.version;
  const collected: SourceEdit[] = [];
  const notes: string[] = [];
  await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Code Sentinel is asking the AI" }, async () => {
    for (const described of batch) {
      try {
        const edit = await requestAiFix({
          source,
          fileName,
          diagnostic: described,
          settings,
        });
        collected.push(edit);
        const before = source.slice(edit.start, edit.end);
        notes.push(`${described.code}: ${JSON.stringify(before)} → ${JSON.stringify(edit.newText)}`);
      } catch (error) {
        notes.push(`${described.code}: skipped (${errorMessage(error)})`);
        if (isFreeTierError(error)) break;
      }
    }
  });
  const edits = combineSourceEdits(collected);
  output.show(true);
  output.appendLine("Fix all with AI preview");
  for (const note of notes) output.appendLine(note);
  if (eligible.length > batch.length) {
    output.appendLine(`Only the first ${AI_LIMIT} problems were sent. The rest need a manual edit.`);
  }
  if (edits.length === 0) {
    void vscode.window.showInformationMessage("The AI did not return a usable edit. The output has the details.");
    return;
  }
  if (removesFunction(source, applyEdits(source, edits), fileName)) {
    const message = "Combined AI fixes were rejected because they would remove or rename an existing function.";
    output.appendLine(message);
    void vscode.window.showErrorMessage(message);
    return;
  }
  const choice = await vscode.window.showInformationMessage(
    `AI suggests ${edits.length} edit${edits.length === 1 ? "" : "s"}. Review them in the Code Sentinel output, then apply. One undo reverts them.`,
    "Apply",
    "Cancel",
  );
  if (choice !== "Apply") return;
  if (document.isClosed || document.version !== version) {
    void vscode.window.showInformationMessage("The file changed. Run Fix all with AI again.");
    return;
  }
  const applied = await vscode.workspace.applyEdit(toWorkspaceEdit(document, edits));
  if (!applied) {
    void vscode.window.showErrorMessage("Code Sentinel could not apply the AI edits.");
    return;
  }
  void vscode.window.showInformationMessage(`Applied ${edits.length} AI edit${edits.length === 1 ? "" : "s"}. Undo to revert.`);
}

export async function applyAiFix(secrets: vscode.SecretStorage, output: vscode.OutputChannel, uriString: string, diagnostic: FixDiagnostic | undefined, expectedVersion?: number): Promise<void> {
  if (!uriString || !diagnostic) {
    void vscode.window.showInformationMessage("Put the cursor on a Code Sentinel warning and choose Fix with AI from the lightbulb.");
    return;
  }
  if (!readConfig().fixesEnabled || !readConfig().fixesAi) {
    void vscode.window.showInformationMessage("Code Sentinel quick fixes are turned off in settings.");
    return;
  }
  const settings = await resolveAiSettings(secrets);
  let document: vscode.TextDocument;
  try {
    document = await vscode.workspace.openTextDocument(vscode.Uri.parse(uriString));
  } catch (error) {
    void vscode.window.showErrorMessage(`Code Sentinel could not open the file: ${errorMessage(error)}`);
    return;
  }
  const source = document.getText();
  const version = document.version;
  if (expectedVersion !== undefined && version !== expectedVersion) {
    void vscode.window.showInformationMessage("The file changed. Open the lightbulb again for an up-to-date AI fix.");
    return;
  }
  output.show(true);
  try {
    const edit = await requestAiFix({
      source,
      fileName: virtualFileName(document),
      diagnostic,
      settings,
    });
    if (document.isClosed || document.version !== version) {
      void vscode.window.showInformationMessage("The file changed while the AI was working. Run Fix with AI again.");
      return;
    }
    const before = source.slice(edit.start, edit.end);
    const applied = await vscode.workspace.applyEdit(toWorkspaceEdit(document, [edit]));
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
    if (!isFreeTierError(error) || (error.status !== 429 && error.status !== 503)) {
      void vscode.window.showErrorMessage(`Code Sentinel could not fix this with AI: ${message}`);
    }
  }
}

function resolveForDocument(document: vscode.TextDocument, diagnostics: readonly vscode.Diagnostic[]): FixAllResolution {
  const source = document.getText();
  const fileName = virtualFileName(document);
  const described = diagnostics.map((diagnostic) => describe(document, diagnostic));
  const uri = document.uri.toString();
  const lintFixes = described.flatMap((diagnostic) => {
    const chosen = chosenSafeFix(lookupFixes(uri, diagnostic));
    if (!chosen) return [];
    return [
      {
        code: diagnostic.code,
        message: diagnostic.message,
        start: diagnostic.start,
        length: diagnostic.length,
        edits: chosen.edits.map((edit) => ({ ...edit })),
      },
    ];
  });
  return resolveFixAllWithLint({
    source,
    fileName,
    diagnostics: described,
    lintFixes,
    reanalyze: document.languageId === "python" ? undefined : (updated) => analyze(updated, fileName).diagnostics,
  });
}

function diagnosticsForRequest(document: vscode.TextDocument, range: vscode.Range, context: vscode.CodeActionContext): vscode.Diagnostic[] {
  const fromContext = context.diagnostics.filter((diagnostic) => diagnostic.source === "Code Sentinel");
  if (fromContext.length > 0) return fromContext;
  return sentinelDiagnostics(document).filter((diagnostic) => Boolean(range.intersection(diagnostic.range)));
}

function sentinelDiagnostics(document: vscode.TextDocument): vscode.Diagnostic[] {
  return vscode.languages.getDiagnostics(document.uri).filter((diagnostic) => diagnostic.source === "Code Sentinel");
}

function wantsQuickFixes(only: vscode.CodeActionKind | undefined): boolean {
  if (!only) return true;
  return only.contains(vscode.CodeActionKind.QuickFix) || vscode.CodeActionKind.QuickFix.contains(only);
}

function kindForFixAll(only: vscode.CodeActionKind | undefined): vscode.CodeActionKind | undefined {
  if (!only || wantsQuickFixes(only)) return vscode.CodeActionKind.QuickFix;
  if (only.contains(SOURCE_FIX_ALL) || only.contains(vscode.CodeActionKind.SourceFixAll) || only.contains(vscode.CodeActionKind.Source)) {
    return SOURCE_FIX_ALL;
  }
  return undefined;
}

function describe(document: vscode.TextDocument, diagnostic: vscode.Diagnostic): FixDiagnostic {
  return {
    code: codeLabel(diagnostic),
    message: diagnostic.message,
    start: document.offsetAt(diagnostic.range.start),
    length: document.offsetAt(diagnostic.range.end) - document.offsetAt(diagnostic.range.start),
  };
}

function codeLabel(diagnostic: vscode.Diagnostic): string {
  if (typeof diagnostic.code === "string") return diagnostic.code;
  if (diagnostic.code && typeof diagnostic.code === "object") return String(diagnostic.code.value);
  return "";
}

function toWorkspaceEdit(document: vscode.TextDocument, edits: readonly SourceEdit[]): vscode.WorkspaceEdit {
  const edit = new vscode.WorkspaceEdit();
  for (const change of edits) {
    const start = document.positionAt(change.start);
    const end = document.positionAt(change.end);
    edit.replace(document.uri, new vscode.Range(start, end), change.newText);
  }
  return edit;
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

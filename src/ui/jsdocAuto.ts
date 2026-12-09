import * as vscode from "vscode";
import { isFreeTierError } from "../ai/freeClient";
import { aiConfigured } from "../ai/route";
import { resolveAiSettings } from "../ai/session";
import { readConfig } from "../config";
import { isSupportedDocument, virtualFileName } from "../documents";
import { candidatesFrom, commentFor, decideAutoDoc, noteWatch, proseFromComment, type AutoCandidate, type Watch } from "../jsdoc/auto";
import { describeWithAi, findTrackedDocTargets, type DocDescription } from "../jsdoc/generate";
import { MAX_SOURCE_CHARS } from "../limits";
import { errorMessage } from "../util";

/** Writes a JSDoc after a function has been left unchanged, and refreshes only comments this extension generated. */
export class JsdocAutoController implements vscode.Disposable {
  private readonly watches = new Map<string, Map<string, Watch>>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly cache = new Map<string, DocDescription>();
  private busy = false;
  private readonly listener: vscode.Disposable;

  constructor(
    private readonly secrets: Pick<vscode.SecretStorage, "get">,
    private readonly output: Pick<vscode.OutputChannel, "appendLine">,
  ) {
    this.listener = vscode.Disposable.from(
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.contentChanges.length === 0) return;
        this.note(event.document);
      }),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (!event.affectsConfiguration("codeSentinel.jsdoc")) return;
        for (const timer of this.timers.values()) clearTimeout(timer);
        this.timers.clear();
      }),
    );
  }

  private note(document: vscode.TextDocument): void {
    if (readConfig().jsdocMode !== "auto" || !isSupportedDocument(document)) return;
    if (document.getText().length > MAX_SOURCE_CHARS) return;
    const uri = document.uri.toString();
    const watches = this.watches.get(uri) ?? new Map<string, Watch>();
    const now = Date.now();
    const live = new Set<string>();
    let becameDirty = false;
    for (const candidate of this.candidates(document)) {
      live.add(candidate.key);
      const next = noteWatch(watches.get(candidate.key), candidate.bodyHash, candidate.signatureHash, now);
      if (next.dirtyAt !== undefined && next.dirtyAt !== watches.get(candidate.key)?.dirtyAt) becameDirty = true;
      watches.set(candidate.key, next);
    }
    for (const key of [...watches.keys()]) {
      if (!live.has(key)) watches.delete(key);
    }
    this.watches.set(uri, watches);
    if (becameDirty) this.arm(document);
  }

  private arm(document: vscode.TextDocument): void {
    const uri = document.uri.toString();
    const pending = this.timers.get(uri);
    if (pending) clearTimeout(pending);
    this.timers.set(
      uri,
      setTimeout(() => void this.apply(document), readConfig().jsdocAutoDelayMs),
    );
  }

  private async apply(document: vscode.TextDocument): Promise<void> {
    this.timers.delete(document.uri.toString());
    if (this.busy || readConfig().jsdocMode !== "auto" || !isSupportedDocument(document)) return;
    const editor = vscode.window.activeTextEditor;
    if (!editor || editor.document.uri.toString() !== document.uri.toString()) return;
    const text = document.getText();
    if (text.length > MAX_SOURCE_CHARS) return;
    const watches = this.watches.get(document.uri.toString());
    const now = Date.now();
    const delayMs = readConfig().jsdocAutoDelayMs;
    const errors = syntaxRanges(document);
    const active = document.offsetAt(editor.selection.active);
    const anchor = document.offsetAt(editor.selection.anchor);
    const due = this.candidates(document)
      .map((candidate) =>
        decideAutoDoc({
          candidate,
          watch: watches?.get(candidate.key),
          now,
          delayMs,
          cursor: cursorInside(active, anchor, candidate) ? candidate.target.insertAt : undefined,
          hasSyntaxError: errors.some((range) => candidate.target.insertAt < range.end && candidate.target.end > range.start),
          sourceLength: text.length,
        }),
      )
      .find((decision) => decision.action === "insert" || decision.action === "update");
    if (!due || (due.action !== "insert" && due.action !== "update")) return;
    this.busy = true;
    try {
      const description = await this.description(due);
      const comment = commentFor(due.candidate, description);
      const version = document.version;
      const applied = await editor.edit(
        (edit) => {
          const existing = due.action === "update" ? due.candidate.target.comment : undefined;
          if (existing) edit.replace(new vscode.Range(document.positionAt(existing.start), document.positionAt(existing.end)), comment);
          else edit.insert(document.positionAt(due.candidate.target.insertAt), comment);
        },
        { undoStopBefore: true, undoStopAfter: true },
      );
      if (applied && editor.document.version !== version) {
        watches?.set(due.candidate.key, { bodyHash: due.candidate.bodyHash, signatureHash: due.candidate.signatureHash });
      }
    } catch (error) {
      this.output.appendLine(`Automatic JSDoc skipped ${due.candidate.target.name}: ${errorMessage(error)}`);
    } finally {
      this.busy = false;
      const stillDirty = [...(this.watches.get(document.uri.toString())?.values() ?? [])].some((watch) => watch.dirtyAt !== undefined);
      if (stillDirty) this.arm(document);
    }
  }

  private candidates(document: vscode.TextDocument): AutoCandidate[] {
    const fileName = document.languageId === "python" ? "file.py" : virtualFileName(document);
    return candidatesFrom(findTrackedDocTargets(document.getText(), fileName));
  }

  private async description(due: { action: "insert" | "update"; candidate: AutoCandidate; keepProse?: boolean }): Promise<DocDescription | undefined> {
    const previous = due.candidate.target.comment ? proseFromComment(due.candidate.target.comment.text) : undefined;
    if (due.action === "update" && due.keepProse) return previous;
    const cached = this.cache.get(due.candidate.bodyHash);
    if (cached) return cached;
    const settings = await resolveAiSettings(this.secrets);
    if (!aiConfigured(settings)) return previous;
    this.output.appendLine(`Writing JSDoc for ${due.candidate.target.name}...`);
    let described: Map<string, DocDescription>;
    try {
      described = await describeWithAi({
        targets: [due.candidate.target],
        settings,
      });
    } catch (error) {
      if (!isFreeTierError(error)) this.output.appendLine(`JSDoc AI failed: ${error instanceof Error ? error.message : "unknown error"}`);
      return previous;
    }
    const found = described.get(due.candidate.target.name);
    if (found) {
      this.cache.set(due.candidate.bodyHash, found);
      return found;
    }
    return previous;
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.listener.dispose();
  }
}

function cursorInside(active: number, anchor: number, candidate: AutoCandidate): boolean {
  const start = candidate.target.comment?.start ?? candidate.target.insertAt;
  const end = candidate.target.end;
  return (active >= start && active < end) || (anchor >= start && anchor < end);
}

function syntaxRanges(document: vscode.TextDocument): Array<{ start: number; end: number }> {
  return vscode.languages.getDiagnostics(document.uri).flatMap((diagnostic) => {
    if (diagnostic.severity !== vscode.DiagnosticSeverity.Error) return [];
    if (typeof diagnostic.code !== "number" || diagnostic.code >= 2000) return [];
    return [{ start: document.offsetAt(diagnostic.range.start), end: document.offsetAt(diagnostic.range.end) }];
  });
}

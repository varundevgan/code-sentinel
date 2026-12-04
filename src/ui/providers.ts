import * as vscode from "vscode";
import { readConfig } from "../config";
import { readExplainErrorArgument, snippetAround } from "../lint/explainError";
import { isSupportedDocument, virtualFileName } from "../documents";
import { ExplainCache, findExplainTarget, findPythonExplainTarget, type ExplainTarget } from "../hover/explain";
import { getHover, SIGNATURE_HINT, type HoverInfo } from "../hover/hover";
import { HOVER_COMMANDS, renderFunctionHover, type HoverAnchor } from "../hover/tabs";
import { AiHoverPanel } from "./aiHoverPanel";
import { getPythonHover } from "../python/hover";
import { collectPythonFunctions } from "../python/scan";
import { functionByStart, prepareFile } from "../testgen/extract";
import type { FunctionTarget } from "../types";
import type { PyFunction } from "../python/scan";

export class SentinelHoverProvider implements vscode.HoverProvider, vscode.Disposable {
  private readonly explanations = new ExplainCache();
  private readonly panel: AiHoverPanel;

  constructor(
    secrets: Pick<vscode.SecretStorage, "get">,
    output?: Pick<vscode.OutputChannel, "appendLine">,
  ) {
    this.panel = new AiHoverPanel(secrets, output, this.explanations);
  }

  async explainError(uri: string | undefined, argument: unknown): Promise<void> {
    const parsed = readExplainErrorArgument(argument);
    if (!uri || !parsed) {
      this.panel.showMessage("Put the cursor on an underlined problem and choose Explain this error.");
      return;
    }
    let document: vscode.TextDocument;
    try {
      document = await vscode.workspace.openTextDocument(vscode.Uri.parse(uri));
    } catch (error) {
      this.panel.showMessage(`Could not open the file (${error instanceof Error ? error.message : "unknown error"}).`);
      return;
    }
    const language = document.languageId === "python" ? "Python" : document.languageId.startsWith("typescript") ? "TypeScript" : "JavaScript";
    this.panel.explainProblem({
      code: parsed.code,
      message: parsed.message,
      language,
      snippet: snippetAround(document.getText(), parsed.start, parsed.length),
    });
  }

  async showAi(anchor: HoverAnchor): Promise<void> {
    let document: vscode.TextDocument;
    try {
      document = await vscode.workspace.openTextDocument(vscode.Uri.parse(anchor.uri));
    } catch (error) {
      this.panel.showMessage(`Could not open the file (${error instanceof Error ? error.message : "unknown error"}).`);
      return;
    }
    const target = targetAt(document, document.offsetAt(new vscode.Position(anchor.line, anchor.character)));
    if (!target) {
      this.panel.showMessage("Put the pointer on a function name, then choose Open AI Explanation.");
      return;
    }
    this.panel.show(target);
  }

  provideHover(document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken): vscode.Hover | undefined {
    const config = readConfig();
    if (!config.hoverEnabled || !isSupportedDocument(document)) return undefined;
    if (token.isCancellationRequested) return undefined;
    if (document.languageId === "python" && !config.pythonHover) return undefined;

    const source = document.getText();
    const offset = document.offsetAt(position);
    const base = document.languageId === "python" ? getPythonHover(source, offset) : getHover(source, virtualFileName(document), offset, { strict: config.strict });
    const target = targetAt(document, offset);
    if (!target) return toHover(document, base);

    const at = document.positionAt(target.start);
    const anchor: HoverAnchor = { uri: document.uri.toString(), line: at.line, character: at.character };
    const markdown = renderFunctionHover({
      defaultTab: config.hoverDefaultTab,
      explanation: base?.markdown?.trim() || SIGNATURE_HINT,
      cached: config.hoverExplain ? this.explanations.get(target.body) : undefined,
      explainEnabled: config.hoverExplain,
      anchor,
    });
    return trustedHover(document, target, markdown);
  }

  dispose(): void {
    this.panel.dispose();
  }
}

function targetAt(document: vscode.TextDocument, offset: number): ExplainTarget | undefined {
  const source = document.getText();
  return document.languageId === "python" ? findPythonExplainTarget(source, offset) : findExplainTarget(source, virtualFileName(document), offset);
}

function trustedHover(document: vscode.TextDocument, target: ExplainTarget, markdownText: string): vscode.Hover {
  const start = document.positionAt(target.start);
  const end = document.positionAt(target.start + target.length);
  const markdown = new vscode.MarkdownString(markdownText, true);
  markdown.isTrusted = { enabledCommands: [...HOVER_COMMANDS] };
  return new vscode.Hover(markdown, new vscode.Range(start, end));
}

function toHover(document: vscode.TextDocument, info: HoverInfo | { markdown: string; start: number; length: number } | undefined): vscode.Hover | undefined {
  if (!info) return undefined;
  const start = document.positionAt(info.start);
  const end = document.positionAt(info.start + info.length);
  const markdown = new vscode.MarkdownString(info.markdown, true);
  markdown.isTrusted = false;
  return new vscode.Hover(markdown, new vscode.Range(start, end));
}

export class TestCodeLensProvider implements vscode.CodeLensProvider {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.emitter.event;
  private readonly summaries = new Map<string, string>();
  private readonly saveable = new Set<string>();

  setSummary(uri: string, start: number, summary: string): void {
    this.summaries.set(keyOf(uri, start), summary);
    this.emitter.fire();
  }

  refresh(): void {
    this.emitter.fire();
  }

  setSaveable(uri: string, start: number, saveable: boolean): void {
    const key = keyOf(uri, start);
    if (saveable) this.saveable.add(key);
    else this.saveable.delete(key);
    this.emitter.fire();
  }

  clearSummaries(uri: string): void {
    let changed = false;
    for (const key of this.summaries.keys()) {
      if (key.startsWith(`${uri}::`)) {
        this.summaries.delete(key);
        changed = true;
      }
    }
    for (const key of this.saveable) {
      if (key.startsWith(`${uri}::`)) {
        this.saveable.delete(key);
        changed = true;
      }
    }
    if (changed) this.emitter.fire();
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (!readConfig().testingEnabled || !isSupportedDocument(document)) return [];
    let functions: FunctionTarget[] = [];
    try {
      functions = document.languageId === "python" ? pythonTargets(document.getText()) : prepareFile(document.getText(), virtualFileName(document)).functions;
    } catch {
      return [];
    }
    if (document.languageId === "python" && !readConfig().pythonTesting) return [];
    const config = readConfig();
    const lenses: vscode.CodeLens[] = [];
    for (const fn of functions) {
      const key = keyOf(document.uri.toString(), fn.start);
      const summary = this.summaries.get(key);
      const line = Math.min(fn.lensLine, Math.max(0, document.lineCount - 1));
      const range = new vscode.Range(line, 0, line, 0);
      lenses.push(
        new vscode.CodeLens(range, {
          title: summary ?? "$(beaker) Run quick tests",
          command: "codeSentinel.runTestsAt",
          arguments: [document.uri.toString(), fn.start],
          tooltip: "Generate a handful of cases and run them in a sandbox",
        }),
      );
      if (document.languageId !== "python" && config.saveTests && this.saveable.has(key)) {
        lenses.push(
          new vscode.CodeLens(range, {
            title: "$(save) Save as test file",
            command: "codeSentinel.saveTests",
            arguments: [document.uri.toString(), fn.start],
            tooltip: "Write the passing cases to a test file next to this one",
          }),
        );
      }
    }
    return lenses;
  }

  dispose(): void {
    this.emitter.dispose();
  }
}

export function locateFunction(source: string, fileName: string, start: number | undefined, offset: number): FunctionTarget | undefined {
  const prepared = prepareFile(source, fileName);
  if (start !== undefined) return functionByStart(prepared.functions, start);
  return functionByStart(prepared.functions, offset);
}

function pythonTargets(source: string): FunctionTarget[] {
  return collectPythonFunctions(source).filter((fn) => fn.indent === 0).map(toTarget);
}

function toTarget(fn: PyFunction): FunctionTarget {
  return {
    name: fn.name,
    start: fn.start,
    end: fn.end,
    fullStart: fn.start,
    lensLine: fn.line,
    nameStart: fn.nameStart,
    nameLength: fn.name.length,
    params: fn.params.map((name) => ({ name, optional: false, rest: false })),
    isAsync: fn.async,
    jsdoc: fn.docstring,
    sourceText: fn.source,
    examples: fn.examples,
    exampleNotes: fn.exampleNotes,
    invoke: { kind: "function", name: fn.name },
  };
}

function keyOf(uri: string, start: number): string {
  return `${uri}::${start}`;
}

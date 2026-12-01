import * as vscode from "vscode";
import { AI_SECRET_KEY, readConfig } from "../config";
import { isSupportedDocument, virtualFileName } from "../documents";
import { ExplainCache, explainFunction, findExplainTarget } from "../hover/explain";
import { getHover, type HoverInfo } from "../hover/hover";
import { getPythonHover } from "../python/hover";
import { collectPythonFunctions } from "../python/scan";
import { functionByStart, prepareFile } from "../testgen/extract";
import type { FunctionTarget } from "../types";
import type { PyFunction } from "../python/scan";

export class SentinelHoverProvider implements vscode.HoverProvider {
  private readonly explanations = new ExplainCache();

  constructor(private readonly secrets: Pick<vscode.SecretStorage, "get">) {}

  async provideHover(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Hover | undefined> {
    const config = readConfig();
    if (!config.hoverEnabled || !isSupportedDocument(document)) return undefined;
    if (document.languageId === "python") {
      if (!config.pythonHover) return undefined;
      const info = getPythonHover(document.getText(), document.offsetAt(position));
      if (!info) return undefined;
      return toHover(document, info);
    }
    const source = document.getText();
    const fileName = virtualFileName(document);
    const offset = document.offsetAt(position);
    const base = getHover(source, fileName, offset, { strict: config.strict });
    if (!config.hoverExplain) return toHover(document, base);

    let apiKey: string | undefined;
    try {
      apiKey = await this.secrets.get(AI_SECRET_KEY);
    } catch {
      apiKey = undefined;
    }
    if (!apiKey) return toHover(document, base);

    const target = findExplainTarget(source, fileName, offset);
    if (!target) return toHover(document, base);
    try {
      const summary = await explainFunction({
        target,
        settings: { apiKey, baseUrl: config.aiBaseUrl, model: config.aiModel },
        cache: this.explanations,
      });
      const extra = base && !base.hintOnly ? base.markdown : "";
      const markdown = [`**What it does**`, "", summary, extra].filter(Boolean).join("\n\n");
      return toHover(document, {
        markdown,
        start: base?.start ?? target.start,
        length: base?.length ?? target.length,
      });
    } catch {
      return toHover(document, base);
    }
  }
}

function toHover(document: vscode.TextDocument, info: HoverInfo | undefined): vscode.Hover | undefined {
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

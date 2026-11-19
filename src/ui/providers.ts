import * as vscode from "vscode";
import { AI_SECRET_KEY, readConfig } from "../config";
import { isSupportedDocument, virtualFileName } from "../documents";
import { ExplainCache, explainFunction, findExplainTarget } from "../hover/explain";
import { getHover, type HoverInfo } from "../hover/hover";
import { functionByStart, prepareFile } from "../testgen/extract";
import type { FunctionTarget } from "../types";

export class SentinelHoverProvider implements vscode.HoverProvider {
  private readonly explanations = new ExplainCache();

  constructor(private readonly secrets: Pick<vscode.SecretStorage, "get">) {}

  async provideHover(document: vscode.TextDocument, position: vscode.Position): Promise<vscode.Hover | undefined> {
    const config = readConfig();
    if (!config.hoverEnabled || !isSupportedDocument(document)) return undefined;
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
      const markdown = [`**What it does**`, "", summary, base?.markdown].filter(Boolean).join("\n\n");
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

  setSummary(uri: string, start: number, summary: string): void {
    this.summaries.set(keyOf(uri, start), summary);
    this.emitter.fire();
  }

  refresh(): void {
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
    if (changed) this.emitter.fire();
  }

  provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
    if (!readConfig().testingEnabled || !isSupportedDocument(document)) return [];
    let functions: FunctionTarget[] = [];
    try {
      functions = prepareFile(document.getText(), virtualFileName(document)).functions;
    } catch {
      return [];
    }
    return functions.map((fn) => {
      const summary = this.summaries.get(keyOf(document.uri.toString(), fn.start));
      const line = Math.min(fn.lensLine, Math.max(0, document.lineCount - 1));
      return new vscode.CodeLens(new vscode.Range(line, 0, line, 0), {
        title: summary ?? "$(beaker) Run quick tests",
        command: "codeSentinel.runTestsAt",
        arguments: [document.uri.toString(), fn.start],
        tooltip: "Generate a handful of cases and run them in a sandbox",
      });
    });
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

function keyOf(uri: string, start: number): string {
  return `${uri}::${start}`;
}

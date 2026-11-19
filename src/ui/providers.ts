import * as vscode from "vscode";
import { readConfig } from "../config";
import { isSupportedDocument, virtualFileName } from "../documents";
import { getHover } from "../hover/hover";
import { functionByStart, prepareFile } from "../testgen/extract";
import type { FunctionTarget } from "../types";

export class SentinelHoverProvider implements vscode.HoverProvider {
  provideHover(document: vscode.TextDocument, position: vscode.Position): vscode.Hover | undefined {
    if (!readConfig().hoverEnabled || !isSupportedDocument(document)) return undefined;
    const info = getHover(document.getText(), virtualFileName(document), document.offsetAt(position), {
      strict: readConfig().strict,
    });
    if (!info) return undefined;
    const start = document.positionAt(info.start);
    const end = document.positionAt(info.start + info.length);
    const markdown = new vscode.MarkdownString(info.markdown, true);
    markdown.isTrusted = false;
    return new vscode.Hover(markdown, new vscode.Range(start, end));
  }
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

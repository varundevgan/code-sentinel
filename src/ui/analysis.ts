import * as vscode from "vscode";
import { analyze } from "../analyze/analyze";
import { readConfig } from "../config";
import { isPythonDocument, isSupportedDocument, virtualFileName } from "../documents";
import { analyzePython } from "../python/analyze";
import type { AnalysisDiagnostic, Severity } from "../types";
import { errorMessage } from "../util";
import type { HealthModel } from "./health";

export class AnalysisController implements vscode.Disposable {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly versions = new Map<string, number>();

  constructor(
    private readonly collection: vscode.DiagnosticCollection,
    private readonly health: HealthModel,
  ) {}

  schedule(document: vscode.TextDocument): void {
    const key = document.uri.toString();
    const pending = this.timers.get(key);
    if (pending) clearTimeout(pending);
    if (!this.canAnalyze(document)) {
      this.clear(document);
      return;
    }
    const delay = readConfig().debounceMs;
    this.timers.set(
      key,
      setTimeout(() => {
        this.timers.delete(key);
        this.run(document);
      }, delay),
    );
  }

  run(document: vscode.TextDocument): void {
    if (!this.canAnalyze(document)) {
      this.clear(document);
      return;
    }
    const key = document.uri.toString();
    const version = document.version;
    const generation = (this.versions.get(key) ?? 0) + 1;
    this.versions.set(key, generation);
    const source = document.getText();
    const fileName = virtualFileName(document);
    const config = readConfig();
    if (isPythonDocument(document)) {
      if (!config.pythonEnabled) {
        this.clear(document);
        return;
      }
      void this.finishPython(document, key, version, generation, source, config);
      return;
    }
    const strict = config.strict;

    let diagnostics: AnalysisDiagnostic[] = [];
    let skipped: string | undefined;
    try {
      const result = analyze(source, fileName, {
        strict,
        security: config.securityEnabled,
        complexity: config.complexityEnabled
          ? {
              maxLines: config.complexityMaxLines,
              maxCyclomatic: config.complexityMaxCyclomatic,
              maxDepth: config.complexityMaxDepth,
            }
          : false,
      });
      diagnostics = result.diagnostics;
      skipped = result.skipped;
    } catch (error) {
      diagnostics = [
        {
          message: `Code Sentinel could not analyse this file: ${errorMessage(error)}`,
          severity: "error",
          code: "internal",
          start: 0,
          length: 1,
        },
      ];
    }

    if (document.isClosed || document.version !== version || this.versions.get(key) !== generation) return;
    if (skipped) {
      this.collection.delete(document.uri);
      this.health.setProblems(key, { errors: 0, warnings: 0, skipped });
      return;
    }
    this.collection.set(document.uri, diagnostics.map((diagnostic) => toVsCode(document, diagnostic)));
    this.health.setProblems(key, {
      errors: diagnostics.filter((diagnostic) => diagnostic.severity === "error").length,
      warnings: diagnostics.filter((diagnostic) => diagnostic.severity === "warning").length,
      skipped: undefined,
    });
  }

  private async finishPython(
    document: vscode.TextDocument,
    key: string,
    version: number,
    generation: number,
    source: string,
    config: ReturnType<typeof readConfig>,
  ): Promise<void> {
    let diagnostics: AnalysisDiagnostic[] = [];
    let skipped: string | undefined;
    try {
      const result = await analyzePython(source, {
        command: config.pythonCommand,
        complexity: config.pythonComplexity
          ? { maxLines: config.pythonMaxLines, maxCyclomatic: config.pythonMaxCyclomatic, maxDepth: config.pythonMaxDepth }
          : false,
        security: config.pythonSecurity,
      });
      diagnostics = result.diagnostics;
      skipped = result.skipped;
    } catch (error) {
      diagnostics = [
        {
          message: `Code Sentinel could not analyse this file: ${errorMessage(error)}`,
          severity: "error",
          code: "internal",
          start: 0,
          length: 1,
        },
      ];
    }
    this.publish(document, key, version, generation, diagnostics, skipped);
  }

  private publish(
    document: vscode.TextDocument,
    key: string,
    version: number,
    generation: number,
    diagnostics: AnalysisDiagnostic[],
    skipped: string | undefined,
  ): void {
    if (document.isClosed || document.version !== version || this.versions.get(key) !== generation) return;
    if (skipped) {
      this.collection.delete(document.uri);
      this.health.setProblems(key, { errors: 0, warnings: 0, skipped });
      return;
    }
    this.collection.set(document.uri, diagnostics.map((diagnostic) => toVsCode(document, diagnostic)));
    this.health.setProblems(key, {
      errors: diagnostics.filter((diagnostic) => diagnostic.severity === "error").length,
      warnings: diagnostics.filter((diagnostic) => diagnostic.severity === "warning").length,
      skipped: undefined,
    });
  }

  clear(document: vscode.TextDocument): void {
    this.collection.delete(document.uri);
    this.health.setProblems(document.uri.toString(), { errors: 0, warnings: 0 });
  }

  reconfigure(): void {
    this.health.setFlags({
      analysisEnabled: readConfig().analysisEnabled,
      statusBarEnabled: readConfig().statusBarEnabled,
    });
    for (const document of vscode.workspace.textDocuments) this.schedule(document);
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private canAnalyze(document: vscode.TextDocument): boolean {
    return readConfig().analysisEnabled && isSupportedDocument(document);
  }
}

function toVsCode(document: vscode.TextDocument, diagnostic: AnalysisDiagnostic): vscode.Diagnostic {
  const textLength = document.getText().length;
  const start = document.positionAt(Math.max(0, Math.min(diagnostic.start, textLength)));
  const end = document.positionAt(Math.max(0, Math.min(diagnostic.start + diagnostic.length, textLength)));
  const created = new vscode.Diagnostic(new vscode.Range(start, end), diagnostic.message, severityOf(diagnostic.severity));
  created.source = "Code Sentinel";
  created.code = diagnostic.codeTarget
    ? { value: diagnostic.code, target: vscode.Uri.parse(diagnostic.codeTarget) }
    : diagnostic.code;
  const tags: vscode.DiagnosticTag[] = [];
  if (diagnostic.tags?.includes("unnecessary")) tags.push(vscode.DiagnosticTag.Unnecessary);
  if (diagnostic.tags?.includes("deprecated")) tags.push(vscode.DiagnosticTag.Deprecated);
  if (tags.length > 0) created.tags = tags;
  return created;
}

function severityOf(severity: Severity): vscode.DiagnosticSeverity {
  switch (severity) {
    case "warning":
      return vscode.DiagnosticSeverity.Warning;
    case "information":
      return vscode.DiagnosticSeverity.Information;
    case "hint":
      return vscode.DiagnosticSeverity.Hint;
    default:
      return vscode.DiagnosticSeverity.Error;
  }
}

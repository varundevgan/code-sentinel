import * as os from "node:os";
import * as path from "node:path";
import * as vscode from "vscode";
import { analyze } from "../analyze/analyze";
import { readConfig, type SentinelConfig } from "../config";
import { isPythonDocument, isSupportedDocument, virtualFileName } from "../documents";
import { lintWithEslint } from "../lint/eslintRun";
import { rememberFixes } from "../lint/fixes";
import { mergeLintDiagnostics } from "../lint/overlap";
import { lintWithRuff } from "../lint/ruffRun";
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
    private readonly output: Pick<vscode.OutputChannel, "appendLine">,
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
      void this.finishPython(document, key, version, generation, source, fileName, config);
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
      this.publish(document, key, version, generation, diagnostics, skipped);
      return;
    }
    this.publish(document, key, version, generation, diagnostics, undefined);
    rememberFixes(key, diagnostics);
    if (!config.eslintEnabled) return;
    void this.finishEslint(document, key, version, generation, source, fileName, diagnostics, config);
  }

  private async finishPython(
    document: vscode.TextDocument,
    key: string,
    version: number,
    generation: number,
    source: string,
    fileName: string,
    config: SentinelConfig,
  ): Promise<void> {
    let diagnostics: AnalysisDiagnostic[] = [];
    let skipped: string | undefined;
    if (!config.pythonEnabled && !config.ruffEnabled) {
      this.clear(document);
      return;
    }
    if (config.pythonEnabled) {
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
    }
    if (document.isClosed || document.version !== version || this.versions.get(key) !== generation) return;
    if (skipped) {
      this.publish(document, key, version, generation, diagnostics, skipped);
      return;
    }
    if (config.pythonEnabled) this.publish(document, key, version, generation, diagnostics, undefined);
    rememberFixes(key, diagnostics);
    if (!config.ruffEnabled) return;
    const place = lintPlace(document);
    let ruff: AnalysisDiagnostic[] = [];
    try {
      ruff = await lintWithRuff({ source, fileName, cwd: place.cwd, root: place.root });
    } catch (error) {
      ruff = [{ message: `Ruff could not lint this file: ${errorMessage(error)}`, severity: "warning", code: "ruff", start: 0, length: 1 }];
    }
    if (document.isClosed || document.version !== version || this.versions.get(key) !== generation) return;
    for (const problem of ruff) {
      if (problem.code === "ruff") this.output.appendLine(problem.message);
    }
    const merged = mergeLintDiagnostics(diagnostics, ruff);
    this.publish(document, key, version, generation, merged, undefined);
    rememberFixes(key, merged);
  }

  private async finishEslint(
    document: vscode.TextDocument,
    key: string,
    version: number,
    generation: number,
    source: string,
    fileName: string,
    native: AnalysisDiagnostic[],
    config: SentinelConfig,
  ): Promise<void> {
    const place = lintPlace(document);
    let external: AnalysisDiagnostic[] = [];
    try {
      external = await lintWithEslint({
        source,
        fileName,
        cwd: place.cwd,
        root: place.root,
        preset: config.lintPreset,
      });
    } catch (error) {
      external = [{ message: `ESLint could not lint this file: ${errorMessage(error)}`, severity: "warning", code: "eslint", start: 0, length: 1 }];
    }
    if (document.isClosed || document.version !== version || this.versions.get(key) !== generation) return;
    for (const problem of external) {
      if (problem.code === "eslint") this.output.appendLine(problem.message);
    }
    const merged = mergeLintDiagnostics(native, external);
    this.publish(document, key, version, generation, merged, undefined);
    rememberFixes(key, merged);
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
      rememberFixes(key, []);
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
    const key = document.uri.toString();
    this.collection.delete(document.uri);
    rememberFixes(key, []);
    this.health.setProblems(key, { errors: 0, warnings: 0 });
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

function lintPlace(document: vscode.TextDocument): { cwd: string; root: string } {
  const folder = vscode.workspace.getWorkspaceFolder(document.uri) ?? vscode.workspace.workspaceFolders?.[0];
  const root = folder?.uri.fsPath ?? (document.uri.scheme === "file" ? path.dirname(document.uri.fsPath) : os.tmpdir());
  const cwd = document.uri.scheme === "file" ? path.dirname(document.uri.fsPath) : root;
  return { cwd, root };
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

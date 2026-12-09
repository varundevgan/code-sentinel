import * as path from "node:path";
import * as vscode from "vscode";
import { aiConfigured } from "../ai/route";
import { resolveAiSettings } from "../ai/session";
import { readConfig } from "../config";
import { isSupportedDocument, virtualFileName } from "../documents";
import { formatRunReport, summaryLabel } from "../runner/format";
import { executeCases } from "../runner/run";
import { buildPythonPlan } from "../python/plan";
import { executePython } from "../python/runner";
import { collectPythonFunctions, type PyFunction } from "../python/scan";
import { prepareFile } from "../testgen/extract";
import { pickExpression } from "../testgen/invoke";
import { buildTestPlan } from "../testgen/plan";
import { mergeTestFile, renderSavedTests, testFileName, type SavedCase } from "../testgen/save";
import type { FunctionTarget, RunReport, TestCase } from "../types";
import { errorMessage } from "../util";
import type { HealthModel } from "./health";
import { locateFunction, type TestCodeLensProvider } from "./providers";

export class TestRunner implements vscode.Disposable {
  private running = false;
  private readonly saved = new Map<string, { target: FunctionTarget; passing: SavedCase[] }>();
  private readonly passDecoration: vscode.TextEditorDecorationType;
  private readonly failDecoration: vscode.TextEditorDecorationType;
  private readonly marks = new Map<string, DecorationMark[]>();

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly output: vscode.OutputChannel,
    private readonly health: HealthModel,
    private readonly lenses: TestCodeLensProvider,
  ) {
    this.passDecoration = vscode.window.createTextEditorDecorationType({
      after: { margin: "0 0 0 1.2em" },
      overviewRulerLane: vscode.OverviewRulerLane.Right,
      overviewRulerColor: new vscode.ThemeColor("testing.iconPassed"),
    });
    this.failDecoration = vscode.window.createTextEditorDecorationType({
      after: { margin: "0 0 0 1.2em" },
      overviewRulerLane: vscode.OverviewRulerLane.Right,
      overviewRulerColor: new vscode.ThemeColor("testing.iconFailed"),
    });
    context.subscriptions.push(
      vscode.window.onDidChangeVisibleTextEditors(() => this.applyAll()),
      this.passDecoration,
      this.failDecoration,
    );
  }

  async runAtCursor(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor || !isSupportedDocument(editor.document)) {
      void vscode.window.showInformationMessage("Open a JavaScript, TypeScript, or Python file first.");
      return;
    }
    await this.run(editor.document, undefined, editor.document.offsetAt(editor.selection.active));
  }

  async runAt(uriString: string, start: number): Promise<void> {
    const document = await openDocument(uriString);
    if (!document) return;
    await this.run(document, start, start);
  }

  async saveTests(uriString?: string, start?: number): Promise<void> {
    if (!readConfig().saveTests) {
      void vscode.window.showInformationMessage("Code Sentinel is not saving test files. Turn on codeSentinel.testing.saveToFile.");
      return;
    }
    const document = uriString ? await openDocument(uriString) : vscode.window.activeTextEditor?.document;
    if (!document || !isSupportedDocument(document)) {
      void vscode.window.showInformationMessage("Open a JavaScript or TypeScript file first.");
      return;
    }
    if (document.uri.scheme !== "file") {
      void vscode.window.showInformationMessage("Save the source file before writing a test file next to it.");
      return;
    }
    const offset = start ?? document.offsetAt(vscode.window.activeTextEditor?.selection.active ?? new vscode.Position(0, 0));
    const target = locateFunction(document.getText(), virtualFileName(document), start, offset);
    if (!target) {
      void vscode.window.showInformationMessage("Put the cursor inside a function that has quick-test results.");
      return;
    }
    const run = this.saved.get(`${document.uri.toString()}::${target.start}`);
    if (!run || run.passing.length === 0) {
      void vscode.window.showInformationMessage("Run quick tests first. Save as test file writes the cases that passed.");
      return;
    }
    await this.writeTestFile(document, run.target, run.passing);
  }

  clearResults(uri: string): void {
    for (const key of this.saved.keys()) {
      if (key.startsWith(`${uri}::`)) this.saved.delete(key);
    }
    this.marks.delete(uri);
    this.lenses.clearSummaries(uri);
    this.health.clearTests(uri);
    this.applyAll();
  }

  dispose(): void {
    this.passDecoration.dispose();
    this.failDecoration.dispose();
  }

  private async run(document: vscode.TextDocument, start: number | undefined, offset: number): Promise<void> {
    if (document.languageId === "python") {
      await this.runPython(document, start, offset);
      return;
    }
    if (!readConfig().testingEnabled) {
      void vscode.window.showInformationMessage("Code Sentinel testing is turned off in settings.");
      return;
    }
    if (this.running) {
      void vscode.window.showInformationMessage("Code Sentinel is already running tests.");
      return;
    }

    let prepared;
    let target: FunctionTarget | undefined;
    try {
      const fileName = virtualFileName(document);
      prepared = prepareFile(document.getText(), fileName);
      target = locateFunction(document.getText(), fileName, start, offset);
    } catch (error) {
      void vscode.window.showErrorMessage(`Code Sentinel could not read this function: ${errorMessage(error)}`);
      return;
    }
    if (!prepared || !target) {
      void vscode.window.showInformationMessage("Put the cursor inside a function, or click Run quick tests above one.");
      return;
    }

    this.running = true;
    this.health.setBusy(target.name);
    this.output.show(true);
    try {
      const config = readConfig();
      const settings = await resolveAiSettings(this.context.secrets);
      const plan = await buildTestPlan({
        target,
        fileNotes: prepared.notes,
        maxCases: config.maxCases,
        ai: aiConfigured(settings) ? settings : null,
      });
      const report = await executeCases({
        code: prepared.bundle,
        pick: pickExpression(target.invoke),
        cases: plan.cases,
        perCaseTimeoutMs: config.timeoutMs,
        functionName: target.name,
        fileName: document.fileName,
        line: target.lensLine,
        notes: plan.notes,
      });
      this.publish(document, target, report, plan.cases);
    } catch (error) {
      this.output.appendLine(`Code Sentinel could not run ${target.name}: ${errorMessage(error)}`);
      void vscode.window.showErrorMessage(`Code Sentinel could not run ${target.name}: ${errorMessage(error)}`);
    } finally {
      this.running = false;
      this.health.setBusy(undefined);
    }
  }

  private async runPython(document: vscode.TextDocument, start: number | undefined, offset: number): Promise<void> {
    const config = readConfig();
    if (!config.testingEnabled || !config.pythonTesting) {
      void vscode.window.showInformationMessage("Code Sentinel Python tests are turned off in settings.");
      return;
    }
    if (this.running) {
      void vscode.window.showInformationMessage("Code Sentinel is already running tests.");
      return;
    }
    const found = collectPythonFunctions(document.getText()).filter((fn) => fn.indent === 0);
    const fn = (start !== undefined ? found.find((item) => item.start === start) : undefined) ?? found.find((item) => offset >= item.start && offset < item.end);
    if (!fn) {
      void vscode.window.showInformationMessage("Put the cursor inside a top-level Python function, or click Run quick tests above one.");
      return;
    }
    this.running = true;
    this.health.setBusy(fn.name);
    this.output.show(true);
    try {
      const settings = await resolveAiSettings(this.context.secrets);
      const plan = await buildPythonPlan({
        fn,
        maxCases: config.maxCases,
        ai: aiConfigured(settings) ? settings : null,
      });
      const report = await executePython({
        code: document.getText(),
        functionName: fn.name,
        cases: plan.cases,
        perCaseTimeoutMs: config.timeoutMs,
        fileName: document.fileName,
        line: fn.line,
        notes: plan.notes,
        command: config.pythonCommand,
      });
      this.publish(document, pythonAsTarget(fn), report, plan.cases);
    } catch (error) {
      this.output.appendLine(`Code Sentinel could not run ${fn.name}: ${errorMessage(error)}`);
      void vscode.window.showErrorMessage(`Code Sentinel could not run ${fn.name}: ${errorMessage(error)}`);
    } finally {
      this.running = false;
      this.health.setBusy(undefined);
    }
  }

  private publish(document: vscode.TextDocument, target: FunctionTarget, report: RunReport, planned: readonly TestCase[]): void {
    const uri = document.uri.toString();
    const summary = summaryLabel(report);
    this.output.clear();
    this.output.appendLine(formatRunReport(report));
    this.lenses.setSummary(uri, target.start, report.failed === 0 ? `$(check) ${summary}` : `$(x) ${summary}`);
    const passing = report.cases.flatMap((testCase) => {
      if (testCase.status !== "pass") return [];
      const plannedCase = planned[Number(testCase.id.slice(1))];
      if (!plannedCase) return [];
      return [{ description: testCase.description, args: testCase.args, assertion: plannedCase.assertion }];
    });
    const saveKey = `${uri}::${target.start}`;
    const canSave = document.languageId !== "python" && passing.length > 0;
    if (canSave) this.saved.set(saveKey, { target, passing });
    else this.saved.delete(saveKey);
    this.lenses.setSaveable(uri, target.start, canSave);
    this.health.setTests(uri, summary);
    const text = report.failed === 0 ? `  ✓ ${report.passed}/${report.cases.length}` : `  ✗ ${report.passed}/${report.cases.length}`;
    const color = new vscode.ThemeColor(report.failed === 0 ? "testing.iconPassed" : "testing.iconFailed");
    const existing = (this.marks.get(uri) ?? []).filter((mark) => mark.start !== target.nameStart);
    existing.push({
      start: target.nameStart,
      length: target.nameLength,
      text,
      passed: report.failed === 0,
      color,
    });
    this.marks.set(uri, existing);
    this.applyAll();
    if (report.cases.length > 0 && report.cases.every((testCase) => testCase.status === "error")) {
      void vscode.window.showErrorMessage(`Code Sentinel could not run ${target.name}. The output has the error.`);
    }
  }

  private async writeTestFile(document: vscode.TextDocument, target: FunctionTarget, passing: SavedCase[]): Promise<void> {
    const config = readConfig();
    const extension = path.extname(document.fileName);
    const saved = { name: target.name, invoke: target.invoke, cases: passing };
    let rendered;
    try {
      rendered = renderSavedTests({
        framework: config.testFramework,
        sourceFileName: document.fileName,
        typescript: extension === ".ts" || extension === ".tsx",
        fn: saved,
      });
    } catch (error) {
      void vscode.window.showErrorMessage(`Code Sentinel could not write the test file: ${errorMessage(error)}`);
      return;
    }
    const destination = vscode.Uri.file(path.join(path.dirname(document.uri.fsPath), testFileName(document.fileName)));
    let existing: string | undefined;
    try {
      existing = Buffer.from(await vscode.workspace.fs.readFile(destination)).toString("utf8");
    } catch {
      existing = undefined;
    }
    const contents = mergeTestFile(existing, rendered);
    await vscode.workspace.fs.writeFile(destination, Buffer.from(contents, "utf8"));
    const opened = await vscode.workspace.openTextDocument(destination);
    await vscode.window.showTextDocument(opened, { preview: false });
    this.output.appendLine(`Saved ${passing.length} passing case${passing.length === 1 ? "" : "s"} for ${target.name} to ${destination.fsPath}.`);
  }

  private applyAll(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      const marks = this.marks.get(editor.document.uri.toString()) ?? [];
      editor.setDecorations(
        this.passDecoration,
        marks.filter((mark) => mark.passed).map((mark) => decoration(editor.document, mark)),
      );
      editor.setDecorations(
        this.failDecoration,
        marks.filter((mark) => !mark.passed).map((mark) => decoration(editor.document, mark)),
      );
    }
  }
}

function pythonAsTarget(fn: PyFunction): FunctionTarget {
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

interface DecorationMark {
  start: number;
  length: number;
  text: string;
  passed: boolean;
  color: vscode.ThemeColor;
}

function decoration(document: vscode.TextDocument, mark: DecorationMark): vscode.DecorationOptions {
  const start = document.positionAt(Math.min(mark.start, document.getText().length));
  const end = document.positionAt(Math.min(mark.start + mark.length, document.getText().length));
  return {
    range: new vscode.Range(start, end),
    renderOptions: { after: { contentText: mark.text, color: mark.color, fontStyle: "italic" } },
  };
}

async function openDocument(uriString: string): Promise<vscode.TextDocument | undefined> {
  try {
    return await vscode.workspace.openTextDocument(vscode.Uri.parse(uriString));
  } catch (error) {
    void vscode.window.showErrorMessage(`Code Sentinel could not open the file: ${errorMessage(error)}`);
    return undefined;
  }
}

import * as vscode from "vscode";
import { AI_SECRET_KEY, readConfig } from "../config";
import { isSupportedDocument, virtualFileName } from "../documents";
import { ExplainCache, EXPLAIN_TIMEOUT_MS, explainFunction, findExplainTarget, findPythonExplainTarget, hashFunctionBody, type ExplainTarget } from "../hover/explain";
import { getHover, SIGNATURE_HINT, type HoverInfo } from "../hover/hover";
import {
  HOVER_COMMANDS,
  HoverTabSession,
  NO_API_KEY,
  planAiView,
  reopenHover,
  renderHoverTabs,
  shouldRefreshHover,
  type HoverAnchor,
  type HoverTab,
} from "../hover/tabs";
import { errorMessage } from "../util";
import { getPythonHover } from "../python/hover";
import { collectPythonFunctions } from "../python/scan";
import { functionByStart, prepareFile } from "../testgen/extract";
import type { FunctionTarget } from "../types";
import type { PyFunction } from "../python/scan";

const SECRET_TIMEOUT_MS = 2_000;

export class SentinelHoverProvider implements vscode.HoverProvider {
  private readonly explanations = new ExplainCache();
  private readonly aiErrors = new Map<string, string>();
  private readonly inflight = new Set<string>();
  private readonly tabs = new HoverTabSession();
  private requestId = 0;
  private epoch = 0;

  constructor(
    private readonly secrets: Pick<vscode.SecretStorage, "get">,
    private readonly output?: Pick<vscode.OutputChannel, "appendLine">,
  ) {}

  currentTab(): HoverTab {
    return this.tabs.current(readConfig().hoverDefaultTab);
  }

  async selectTab(tab: HoverTab, anchor: HoverAnchor): Promise<void> {
    this.tabs.select(tab);
    this.epoch += 1;
    await revealHover(anchor);
  }

  async retryAi(anchor: HoverAnchor): Promise<void> {
    this.tabs.select("ai");
    this.epoch += 1;
    const editor = vscode.window.activeTextEditor;
    if (editor && editor.document.uri.toString() === anchor.uri) {
      const offset = editor.document.offsetAt(new vscode.Position(anchor.line, anchor.character));
      const target = targetAt(editor.document, offset);
      if (target) this.aiErrors.delete(hashFunctionBody(target.body));
    }
    await revealHover(anchor);
  }

  async provideHover(document: vscode.TextDocument, position: vscode.Position, token: vscode.CancellationToken): Promise<vscode.Hover | undefined> {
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
    const tab = this.currentTab();
    const hash = hashFunctionBody(target.body);
    const view = planAiView({
      tab,
      explainEnabled: config.hoverExplain,
      cached: this.explanations.get(target.body),
      error: this.aiErrors.get(hash),
    });
    if (view.fetch) this.startAi(target, hash, anchor);
    const explanation = base?.markdown?.trim() || SIGNATURE_HINT;
    return trustedHover(document, target, `${renderHoverTabs({ tab, explanation, ai: view, anchor })}\n\n<!-- cs-hover:${this.epoch} -->`);
  }

  private startAi(target: ExplainTarget, hash: string, anchor: HoverAnchor): void {
    if (this.inflight.has(hash)) return;
    this.inflight.add(hash);
    const requestId = ++this.requestId;
    void this.loadAi(target, hash, anchor, requestId).finally(() => this.inflight.delete(hash));
  }

  private async loadAi(target: ExplainTarget, hash: string, anchor: HoverAnchor, requestId: number): Promise<void> {
    try {
      const apiKey = await readApiKey(this.secrets);
      if (!apiKey) {
        this.aiErrors.set(hash, NO_API_KEY);
      } else {
        this.output?.appendLine(`Generating explanation for ${target.name}...`);
        const config = readConfig();
        const summary = await explainFunction({
          target,
          settings: { apiKey, baseUrl: config.aiBaseUrl, model: config.aiModel },
          cache: this.explanations,
          timeoutMs: EXPLAIN_TIMEOUT_MS,
        });
        this.aiErrors.delete(hash);
        void summary;
      }
    } catch (error) {
      const reason = errorMessage(error);
      this.aiErrors.set(hash, reason);
      this.output?.appendLine(`AI explanation unavailable for ${target.name}: ${reason}`);
    }
    if (!shouldRefreshHover({ requestId, latestId: this.requestId, tab: this.currentTab() })) return;
    this.epoch += 1;
    await revealHover(anchor);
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

async function readApiKey(secrets: Pick<vscode.SecretStorage, "get">): Promise<string | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), SECRET_TIMEOUT_MS);
  });
  const read = Promise.resolve(secrets.get(AI_SECRET_KEY)).then(
    (value) => value,
    () => undefined,
  );
  const value = await Promise.race([read, deadline]);
  clearTimeout(timer);
  return value?.trim() || undefined;
}

async function revealHover(anchor: HoverAnchor): Promise<void> {
  const editor = editorFor(anchor.uri);
  await reopenHover({
    anchor,
    editor: editor
      ? {
          uri: editor.document.uri.toString(),
          setSelection(line, character) {
            const position = new vscode.Position(line, character);
            editor.selection = new vscode.Selection(position, position);
          },
        }
      : undefined,
    hide: async () => {
      try {
        await vscode.commands.executeCommand("editor.action.hideHover");
      } catch {
        // Moving the caret below also dismisses a hover when this command is missing.
      }
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    show: async () => {
      await vscode.commands.executeCommand("workbench.action.focusActiveEditorGroup");
      await vscode.commands.executeCommand("editor.action.showHover", { focus: "noAutoFocus" });
    },
  });
}

function editorFor(uri: string): vscode.TextEditor | undefined {
  const active = vscode.window.activeTextEditor;
  if (active && active.document.uri.toString() === uri) return active;
  return vscode.window.visibleTextEditors.find((editor) => editor.document.uri.toString() === uri);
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

import * as vscode from "vscode";
import { modelSettingSource } from "../ai/chat";
import { AI_SECRET_KEY, readConfig } from "../config";
import { AiHttpError } from "../ai/endpoint";
import { ExplainCache, explainFunction, PartialExplanationError, type ExplainTarget } from "../hover/explain";
import { explainDiagnostic, type ProblemExplainRequest } from "../lint/explainError";
import { WORD_REVEAL_MS, paceStep } from "../hover/pace";
import { renderAiPanel, type AiPanelStatus } from "../hover/tabs";
import { errorMessage } from "../util";

const SECRET_TIMEOUT_MS = 2_000;

/** One side panel. New requests replace its contents; the hover is never asked to reopen. */
export class AiHoverPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private current: ExplainTarget | undefined;
  private problem: ProblemExplainRequest | undefined;
  private request = 0;
  private paceTimer: ReturnType<typeof setInterval> | undefined;
  private targetText = "";
  private shownWords = 0;
  private pendingShown = "";
  private viewNonce = "";
  private streamReady = false;
  private phase: "idle" | "generating" | "done" | "error" = "idle";
  private errorText = "";

  constructor(
    private readonly secrets: Pick<vscode.SecretStorage, "get">,
    private readonly output: Pick<vscode.OutputChannel, "appendLine"> | undefined,
    private readonly cache: ExplainCache,
  ) {}

  show(target: ExplainTarget, force = false): void {
    this.problem = undefined;
    this.current = target;
    const request = ++this.request;
    this.stopPace();
    const panel = this.ensure();
    panel.reveal(vscode.ViewColumn.Beside, true);
    const cached = force ? undefined : this.cache.get(target.body);
    if (cached) {
      this.phase = "idle";
      this.render(target.name, "ready", cached);
      return;
    }
    void this.load(target, request, force);
  }

  retry(): void {
    if (this.problem) {
      this.explainProblem(this.problem, true);
      return;
    }
    if (this.current) this.show(this.current, true);
  }

  explainProblem(problem: ProblemExplainRequest, force = false): void {
    this.problem = problem;
    this.current = undefined;
    const request = ++this.request;
    this.stopPace();
    const panel = this.ensure();
    panel.reveal(vscode.ViewColumn.Beside, true);
    void this.loadProblem(problem, request, force);
  }

  showMessage(message: string): void {
    this.problem = undefined;
    this.current = undefined;
    this.request += 1;
    const panel = this.ensure();
    panel.reveal(vscode.ViewColumn.Beside, true);
    panel.webview.html = renderAiPanel({ name: "AI Explanation", status: "error", error: message, nonce: `${Date.now()}` });
  }

  private ensure(): vscode.WebviewPanel {
    if (this.panel) return this.panel;
    const panel = vscode.window.createWebviewPanel("codeSentinel.aiHover", "AI Explanation", vscode.ViewColumn.Beside, {
      enableScripts: true,
      retainContextWhenHidden: true,
    });
    panel.webview.onDidReceiveMessage((message: unknown) => {
      if (!message || typeof message !== "object") return;
      const type = (message as { type?: string }).type;
      if (type === "retry") this.retry();
      const nonce = (message as { nonce?: unknown }).nonce;
      if (type === "ready" && nonce === this.viewNonce && this.phase !== "idle") {
        this.streamReady = true;
        if (this.pendingShown) void panel.webview.postMessage({ type: "delta", text: this.pendingShown });
      }
    });
    panel.onDidDispose(() => {
      this.panel = undefined;
    });
    this.panel = panel;
    return panel;
  }

  private async load(target: ExplainTarget, request: number, force: boolean): Promise<void> {
    this.targetText = "";
    this.shownWords = 0;
    this.pendingShown = "";
    this.errorText = "";
    this.phase = "generating";
    this.streamReady = false;
    this.render(target.name, "streaming", "");
    this.paceTimer = setInterval(() => this.tickPace(target.name, request), WORD_REVEAL_MS);
    if (!readConfig().hoverExplain) {
      this.stopPace();
      this.phase = "idle";
      this.render(target.name, "off");
      return;
    }
    try {
      const apiKey = await readApiKey(this.secrets);
      if (request !== this.request) return;
      if (!apiKey) {
        this.stopPace();
        this.phase = "idle";
        this.render(target.name, "no-key");
        return;
      }
      this.output?.appendLine(`Generating explanation for ${target.name}...`);
      const config = readConfig();
      const modelScope = modelSettingSource(vscode.workspace.getConfiguration("codeSentinel").inspect("ai.model"));
      const summary = await explainFunction({
        target,
        settings: { apiKey, baseUrl: config.aiBaseUrl, model: config.aiModel },
        cache: this.cache,
        timeoutMs: config.aiTimeoutMs,
        bypassCache: force,
        modelScope,
        log: (line) => this.output?.appendLine(line),
        onDelta: (text) => this.noteText(request, text),
      });
      if (request !== this.request) return;
      this.noteText(request, summary);
      this.phase = "done";
      this.tickPace(target.name, request);
    } catch (error) {
      if (request !== this.request) return;
      this.logFailure(target.name, error);
      const partial = error instanceof PartialExplanationError ? error.partial : "";
      if (partial) this.noteText(request, partial);
      this.errorText = errorMessage(error);
      this.phase = "error";
      this.tickPace(target.name, request);
    }
  }

  private async loadProblem(problem: ProblemExplainRequest, request: number, force: boolean): Promise<void> {
    const name = problem.code || "Error";
    this.targetText = "";
    this.shownWords = 0;
    this.pendingShown = "";
    this.errorText = "";
    this.phase = "generating";
    this.streamReady = false;
    this.render(name, "streaming", "");
    this.paceTimer = setInterval(() => this.tickPace(name, request), WORD_REVEAL_MS);
    if (!readConfig().explainEnabled) {
      this.stopPace();
      this.phase = "idle";
      this.render(name, "off");
      return;
    }
    try {
      const apiKey = await readApiKey(this.secrets);
      if (request !== this.request) return;
      if (!apiKey) {
        this.stopPace();
        this.phase = "idle";
        this.render(name, "no-key");
        return;
      }
      this.output?.appendLine(`Explaining ${name}...`);
      const config = readConfig();
      const summary = await explainDiagnostic({
        problem,
        settings: { apiKey, baseUrl: config.aiBaseUrl, model: config.aiModel },
        timeoutMs: config.aiTimeoutMs,
        bypassCache: force,
        log: (line) => this.output?.appendLine(line),
      });
      if (request !== this.request) return;
      this.noteText(request, summary);
      this.phase = "done";
      this.tickPace(name, request);
    } catch (error) {
      if (request !== this.request) return;
      this.logFailure(name, error);
      this.errorText = errorMessage(error);
      this.phase = "error";
      this.tickPace(name, request);
    }
  }

  /** Remember the latest full text. The timer reveals it one word at a time. */
  private noteText(request: number, text: string): void {
    if (request !== this.request) return;
    this.targetText = text;
  }

  private tickPace(name: string, request: number): void {
    if (request !== this.request) return;
    const step = paceStep(this.targetText, this.shownWords);
    if (step.shownWords !== this.shownWords) {
      this.shownWords = step.shownWords;
      this.pendingShown = step.text;
      if (this.streamReady) void this.panel?.webview.postMessage({ type: "delta", text: step.text });
    }
    if (!step.caughtUp || this.phase === "generating") return;
    if (this.phase === "done") this.finish(name, request, "ready");
    else if (this.phase === "error") this.finish(name, request, "error");
  }

  private finish(name: string, request: number, status: "ready" | "error"): void {
    if (request !== this.request) return;
    this.stopPace();
    this.phase = "idle";
    if (status === "ready") this.render(name, "ready", this.targetText);
    else this.render(name, "error", this.targetText || undefined, this.errorText);
  }

  private logFailure(name: string, error: unknown): void {
    if (error instanceof AiHttpError) {
      this.output?.appendLine(`AI explanation failed for ${name}: HTTP ${error.status} ${error.url} model ${error.model}`);
      this.output?.appendLine(error.body.slice(0, 800));
      return;
    }
    this.output?.appendLine(`AI explanation unavailable for ${name}: ${errorMessage(error)}`);
  }

  private render(name: string, status: AiPanelStatus, summary?: string, error?: string): void {
    const panel = this.panel;
    if (!panel) return;
    this.viewNonce = `${Date.now()}`;
    this.streamReady = false;
    panel.webview.html = renderAiPanel({ name, status, summary, error, nonce: this.viewNonce });
  }

  private stopPace(): void {
    if (this.paceTimer) clearInterval(this.paceTimer);
    this.paceTimer = undefined;
  }

  dispose(): void {
    this.stopPace();
    this.panel?.dispose();
    this.panel = undefined;
  }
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

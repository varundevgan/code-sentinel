import * as vscode from "vscode";
import { modelSettingSource } from "../ai/chat";
import { AI_SECRET_KEY, readConfig } from "../config";
import { AiHttpError } from "../ai/endpoint";
import { ExplainCache, explainFunction, PartialExplanationError, type ExplainTarget } from "../hover/explain";
import { renderAiPanel, type AiPanelStatus } from "../hover/tabs";
import { errorMessage } from "../util";

const SECRET_TIMEOUT_MS = 2_000;

/** One side panel. New requests replace its contents; the hover is never asked to reopen. */
export class AiHoverPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private current: ExplainTarget | undefined;
  private request = 0;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private partial = "";
  private streamMounted = false;
  private streamReady = false;

  constructor(
    private readonly secrets: Pick<vscode.SecretStorage, "get">,
    private readonly output: Pick<vscode.OutputChannel, "appendLine"> | undefined,
    private readonly cache: ExplainCache,
  ) {}

  show(target: ExplainTarget, force = false): void {
    this.current = target;
    const request = ++this.request;
    const panel = this.ensure();
    panel.reveal(vscode.ViewColumn.Beside, true);
    const cached = force ? undefined : this.cache.get(target.body);
    if (cached) {
      this.stopTicker();
      this.render(target.name, "ready", cached);
      return;
    }
    void this.load(target, request, force);
  }

  retry(): void {
    if (this.current) this.show(this.current, true);
  }

  showMessage(message: string): void {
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
      if (type === "ready" && this.streamMounted) {
        this.streamReady = true;
        if (this.partial) void panel.webview.postMessage({ type: "delta", text: this.partial });
      }
    });
    panel.onDidDispose(() => {
      this.panel = undefined;
    });
    this.panel = panel;
    return panel;
  }

  private async load(target: ExplainTarget, request: number, force: boolean): Promise<void> {
    const started = Date.now();
    this.partial = "";
    this.streamMounted = false;
    this.streamReady = false;
    this.stopTicker();
    this.render(target.name, "loading", undefined, undefined, 0);
    this.ticker = setInterval(() => {
      if (request !== this.request) return;
      const elapsed = Math.floor((Date.now() - started) / 1000);
      this.render(target.name, "loading", undefined, undefined, elapsed);
    }, 1000);
    if (!readConfig().hoverExplain) {
      this.stopTicker();
      this.render(target.name, "off");
      return;
    }
    try {
      const apiKey = await readApiKey(this.secrets);
      if (request !== this.request) return;
      if (!apiKey) {
        this.stopTicker();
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
        onDelta: (text) => this.showDelta(target.name, request, text),
      });
      if (request !== this.request) return;
      this.stopTicker();
      this.render(target.name, "ready", summary);
    } catch (error) {
      if (request !== this.request) return;
      this.stopTicker();
      this.logFailure(target.name, error);
      const partial = error instanceof PartialExplanationError ? error.partial : "";
      this.render(target.name, "error", partial || undefined, errorMessage(error));
    }
  }

  private showDelta(name: string, request: number, text: string): void {
    if (request !== this.request) return;
    this.partial = text;
    if (!this.streamMounted) {
      this.streamMounted = true;
      this.streamReady = false;
      this.stopTicker();
      this.render(name, "streaming", text);
      return;
    }
    if (this.streamReady) void this.panel?.webview.postMessage({ type: "delta", text });
  }

  private logFailure(name: string, error: unknown): void {
    if (error instanceof AiHttpError) {
      this.output?.appendLine(`AI explanation failed for ${name}: HTTP ${error.status} ${error.url} model ${error.model}`);
      this.output?.appendLine(error.body.slice(0, 800));
      return;
    }
    this.output?.appendLine(`AI explanation unavailable for ${name}: ${errorMessage(error)}`);
  }

  private render(name: string, status: AiPanelStatus, summary?: string, error?: string, elapsedSeconds?: number): void {
    const panel = this.panel;
    if (!panel) return;
    panel.webview.html = renderAiPanel({ name, status, summary, error, nonce: `${Date.now()}`, elapsedSeconds });
  }

  private stopTicker(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = undefined;
  }

  dispose(): void {
    this.stopTicker();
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

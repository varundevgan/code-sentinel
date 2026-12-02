import * as vscode from "vscode";
import { AI_SECRET_KEY, readConfig } from "../config";
import { ExplainCache, EXPLAIN_TIMEOUT_MS, explainFunction, type ExplainTarget } from "../hover/explain";
import { renderAiPanel, type AiPanelStatus } from "../hover/tabs";
import { errorMessage } from "../util";

const SECRET_TIMEOUT_MS = 2_000;

/** One side panel. New requests replace its contents; the hover is never asked to reopen. */
export class AiHoverPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private current: ExplainTarget | undefined;
  private request = 0;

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
      if (message && typeof message === "object" && (message as { type?: string }).type === "retry") this.retry();
    });
    panel.onDidDispose(() => {
      this.panel = undefined;
    });
    this.panel = panel;
    return panel;
  }

  private async load(target: ExplainTarget, request: number, force: boolean): Promise<void> {
    this.render(target.name, "loading");
    if (!readConfig().hoverExplain) {
      this.render(target.name, "off");
      return;
    }
    try {
      const apiKey = await readApiKey(this.secrets);
      if (request !== this.request) return;
      if (!apiKey) {
        this.render(target.name, "no-key");
        return;
      }
      this.output?.appendLine(`Generating explanation for ${target.name}...`);
      const config = readConfig();
      const summary = await explainFunction({
        target,
        settings: { apiKey, baseUrl: config.aiBaseUrl, model: config.aiModel },
        cache: this.cache,
        timeoutMs: EXPLAIN_TIMEOUT_MS,
        bypassCache: force,
      });
      if (request !== this.request) return;
      this.render(target.name, "ready", summary);
    } catch (error) {
      if (request !== this.request) return;
      const reason = errorMessage(error);
      this.output?.appendLine(`AI explanation unavailable for ${target.name}: ${reason}`);
      this.render(target.name, "error", undefined, reason);
    }
  }

  private render(name: string, status: AiPanelStatus, summary?: string, error?: string): void {
    const panel = this.panel;
    if (!panel) return;
    panel.webview.html = renderAiPanel({ name, status, summary, error, nonce: `${Date.now()}` });
  }

  dispose(): void {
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

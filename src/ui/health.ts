import * as vscode from "vscode";

export interface FileHealth {
  errors: number;
  warnings: number;
  skipped?: string;
  testSummary?: string;
}

/**
 * Shared status for the status bar. Analysis and the test runner both write
 * here so the summary stays consistent when the active editor changes.
 */
export class HealthModel implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;
  private readonly files = new Map<string, FileHealth>();
  private activeUri: string | undefined;
  private busy: string | undefined;
  private analysisEnabled = true;
  private statusBarEnabled = true;

  setActive(uri: string | undefined): void {
    this.activeUri = uri;
    this.emitter.fire();
  }

  setFlags(flags: { analysisEnabled: boolean; statusBarEnabled: boolean }): void {
    this.analysisEnabled = flags.analysisEnabled;
    this.statusBarEnabled = flags.statusBarEnabled;
    this.emitter.fire();
  }

  setProblems(uri: string, health: { errors: number; warnings: number; skipped?: string }): void {
    const current = this.files.get(uri) ?? { errors: 0, warnings: 0 };
    this.files.set(uri, { ...current, ...health });
    this.emitter.fire();
  }

  setTests(uri: string, testSummary: string | undefined): void {
    const current = this.files.get(uri) ?? { errors: 0, warnings: 0 };
    this.files.set(uri, { ...current, testSummary });
    this.emitter.fire();
  }

  clearTests(uri: string): void {
    const current = this.files.get(uri);
    if (!current?.testSummary) return;
    this.files.set(uri, { ...current, testSummary: undefined });
    this.emitter.fire();
  }

  setBusy(label: string | undefined): void {
    this.busy = label;
    this.emitter.fire();
  }

  snapshot(): {
    supported: boolean;
    analysisEnabled: boolean;
    statusBarEnabled: boolean;
    busy?: string;
    health?: FileHealth;
  } {
    return {
      supported: this.activeUri !== undefined,
      analysisEnabled: this.analysisEnabled,
      statusBarEnabled: this.statusBarEnabled,
      busy: this.busy,
      health: this.activeUri ? this.files.get(this.activeUri) : undefined,
    };
  }

  dispose(): void {
    this.emitter.dispose();
  }
}

export class StatusBarController implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);

  constructor(private readonly health: HealthModel) {
    this.item.name = "Code Sentinel";
    this.item.command = "codeSentinel.showFileProblems";
    this.item.tooltip = "Code Sentinel problems in this file. Click to fix them or jump to one.";
    this.health.onDidChange(() => this.render());
    this.render();
  }

  private render(): void {
    const snapshot = this.health.snapshot();
    if (!snapshot.statusBarEnabled || !snapshot.supported) {
      this.item.hide();
      return;
    }
    if (snapshot.busy) {
      this.item.text = `$(sync~spin) Code Sentinel: testing ${snapshot.busy}`;
    } else if (!snapshot.analysisEnabled) {
      const tests = snapshot.health?.testSummary;
      this.item.text = tests ? `$(shield) analysis off · ${tests}` : "$(shield) analysis off";
    } else if (snapshot.health?.skipped) {
      this.item.text = `$(shield) ${snapshot.health.skipped}`;
    } else {
      const errors = snapshot.health?.errors ?? 0;
      const warnings = snapshot.health?.warnings ?? 0;
      const parts = ["$(shield)"];
      if (errors === 0 && warnings === 0) parts.push("clean");
      else {
        const bits: string[] = [];
        if (errors > 0) bits.push(`${errors} error${errors === 1 ? "" : "s"}`);
        if (warnings > 0) bits.push(`${warnings} warning${warnings === 1 ? "" : "s"}`);
        parts.push(bits.join(", "));
      }
      if (snapshot.health?.testSummary) parts.push(snapshot.health.testSummary);
      this.item.text = parts.join("  ");
    }
    this.item.show();
  }

  dispose(): void {
    this.item.dispose();
  }
}

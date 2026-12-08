import * as vscode from "vscode";
import { setFreeTierListeners, type FreeQuota, type FreeTierError } from "./freeClient";
import { GEMINI_API_KEY_URL, takeLowRemainingNotice } from "./route";

const seen = new Set<string>();
let lastProblemAt = 0;

export function reportLowRemaining(quota: FreeQuota): void {
  const message = takeLowRemainingNotice(quota, { seen });
  if (!message) return;
  void vscode.window.showInformationMessage(message, "Add API key").then((choice) => {
    if (choice === "Add API key") void vscode.commands.executeCommand("codeSentinel.setApiKey");
  });
}

export function reportFreeTierProblem(error: FreeTierError): void {
  if (error.status !== 429 && error.status !== 503) return;
  const now = Date.now();
  if (now - lastProblemAt < 10_000) return;
  lastProblemAt = now;
  void vscode.window.showErrorMessage(error.message, "Add API key", "Get a Gemini key").then((choice) => {
    if (choice === "Add API key") void vscode.commands.executeCommand("codeSentinel.setApiKey");
    if (choice === "Get a Gemini key") void vscode.env.openExternal(vscode.Uri.parse(GEMINI_API_KEY_URL));
  });
}

export function registerFreeTierNotices(): void {
  setFreeTierListeners({
    quota: reportLowRemaining,
    problem: reportFreeTierProblem,
  });
}

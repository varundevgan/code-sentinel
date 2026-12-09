import { randomUUID } from "node:crypto";
import { AI_SECRET_KEY, readConfig } from "../config";
import type { AiSettings } from "../testgen/ai";
import { aiSettingsFromRoute, chooseAiRoute, ensureInstallId, isInstallId, type InstallStore } from "./route";

let installId = "";

export async function bindInstallStore(store: InstallStore): Promise<string> {
  installId = await ensureInstallId(store, randomUUID);
  return installId;
}

export function peekInstallId(): string {
  if (!isInstallId(installId)) installId = randomUUID();
  return installId;
}

export async function resolveAiSettings(
  secrets: { get(key: string): Thenable<string | undefined> | Promise<string | undefined> },
): Promise<AiSettings> {
  let apiKey: string | undefined;
  try {
    apiKey = (await secrets.get(AI_SECRET_KEY))?.trim();
  } catch {
    apiKey = undefined;
  }
  const config = readConfig();
  return aiSettingsFromRoute(chooseAiRoute({
    apiKey,
    baseUrl: config.aiBaseUrl,
    model: config.aiModel,
    freeServerUrl: config.aiFreeServerUrl,
    installId: peekInstallId(),
  }));
}

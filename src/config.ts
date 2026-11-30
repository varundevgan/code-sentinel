import * as vscode from "vscode";
import { testFramework } from "./testgen/save";
import { asBoolean, asNonEmptyString, clampNumber } from "./util";

export interface SentinelConfig {
  analysisEnabled: boolean;
  hoverEnabled: boolean;
  hoverExplain: boolean;
  testingEnabled: boolean;
  statusBarEnabled: boolean;
  debounceMs: number;
  strict: boolean;
  complexityEnabled: boolean;
  complexityMaxLines: number;
  complexityMaxCyclomatic: number;
  complexityMaxDepth: number;
  securityEnabled: boolean;
  fixesEnabled: boolean;
  fixesAi: boolean;
  timeoutMs: number;
  maxCases: number;
  saveTests: boolean;
  testFramework: "node" | "jest" | "vitest";
  aiBaseUrl: string;
  aiModel: string;
}

export function readConfig(): SentinelConfig {
  const config = vscode.workspace.getConfiguration("codeSentinel");
  return {
    analysisEnabled: asBoolean(config.get("analysis.enabled"), true),
    hoverEnabled: asBoolean(config.get("hover.enabled"), true),
    hoverExplain: asBoolean(config.get("hover.explain"), true),
    testingEnabled: asBoolean(config.get("testing.enabled"), true),
    statusBarEnabled: asBoolean(config.get("statusBar.enabled"), true),
    debounceMs: clampNumber(config.get("analysis.debounceMs"), 400, 50, 5000),
    strict: asBoolean(config.get("analysis.strict"), false),
    complexityEnabled: asBoolean(config.get("complexity.enabled"), true),
    complexityMaxLines: clampNumber(config.get("complexity.maxLines"), 40, 5, 500),
    complexityMaxCyclomatic: clampNumber(config.get("complexity.maxCyclomatic"), 10, 2, 100),
    complexityMaxDepth: clampNumber(config.get("complexity.maxDepth"), 4, 1, 20),
    securityEnabled: asBoolean(config.get("security.enabled"), true),
    fixesEnabled: asBoolean(config.get("fixes.enabled"), true),
    fixesAi: asBoolean(config.get("fixes.ai"), true),
    timeoutMs: clampNumber(config.get("testing.timeoutMs"), 2000, 200, 30_000),
    maxCases: clampNumber(config.get("testing.maxCases"), 6, 1, 20),
    saveTests: asBoolean(config.get("testing.saveToFile"), true),
    testFramework: testFramework(config.get("testing.framework")),
    aiBaseUrl: asNonEmptyString(config.get("ai.baseUrl"), "https://api.openai.com/v1"),
    aiModel: asNonEmptyString(config.get("ai.model"), "gpt-4o-mini"),
  };
}

export const AI_SECRET_KEY = "codeSentinel.ai.apiKey";

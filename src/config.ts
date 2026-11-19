import * as vscode from "vscode";
import { asBoolean, asNonEmptyString, clampNumber } from "./util";

export interface SentinelConfig {
  analysisEnabled: boolean;
  hoverEnabled: boolean;
  testingEnabled: boolean;
  statusBarEnabled: boolean;
  debounceMs: number;
  strict: boolean;
  timeoutMs: number;
  maxCases: number;
  aiBaseUrl: string;
  aiModel: string;
  pythonEnabled: boolean;
  pythonHover: boolean;
  pythonTesting: boolean;
  pythonComplexity: boolean;
  pythonSecurity: boolean;
  pythonMaxLines: number;
  pythonMaxCyclomatic: number;
  pythonMaxDepth: number;
  pythonCommand: string;
}

export function readConfig(): SentinelConfig {
  const config = vscode.workspace.getConfiguration("codeSentinel");
  return {
    analysisEnabled: asBoolean(config.get("analysis.enabled"), true),
    hoverEnabled: asBoolean(config.get("hover.enabled"), true),
    testingEnabled: asBoolean(config.get("testing.enabled"), true),
    statusBarEnabled: asBoolean(config.get("statusBar.enabled"), true),
    debounceMs: clampNumber(config.get("analysis.debounceMs"), 400, 50, 5000),
    strict: asBoolean(config.get("analysis.strict"), false),
    timeoutMs: clampNumber(config.get("testing.timeoutMs"), 2000, 200, 30_000),
    maxCases: clampNumber(config.get("testing.maxCases"), 6, 1, 20),
    aiBaseUrl: asNonEmptyString(config.get("ai.baseUrl"), "https://api.openai.com/v1"),
    aiModel: asNonEmptyString(config.get("ai.model"), "gpt-4o-mini"),
    pythonEnabled: asBoolean(config.get("python.enabled"), true),
    pythonHover: asBoolean(config.get("python.hover"), true),
    pythonTesting: asBoolean(config.get("python.testing"), true),
    pythonComplexity: asBoolean(config.get("python.complexity"), true),
    pythonSecurity: asBoolean(config.get("python.security"), true),
    pythonMaxLines: clampNumber(config.get("python.maxLines"), 40, 5, 500),
    pythonMaxCyclomatic: clampNumber(config.get("python.maxCyclomatic"), 10, 2, 100),
    pythonMaxDepth: clampNumber(config.get("python.maxDepth"), 4, 1, 20),
    pythonCommand: asNonEmptyString(config.get("python.command"), "python3"),
  };
}

export const AI_SECRET_KEY = "codeSentinel.ai.apiKey";

import * as vscode from "vscode";
import { lintPreset, type LintPreset } from "./lint/presets";
import { testFramework } from "./testgen/save";
import { DEFAULT_FREE_SERVER_URL } from "./ai/route";
import { asBoolean, asNonEmptyString, clampNumber } from "./util";

export interface SentinelConfig {
  analysisEnabled: boolean;
  hoverEnabled: boolean;
  hoverExplain: boolean;
  hoverDefaultTab: "explanation" | "ai";
  testingEnabled: boolean;
  statusBarEnabled: boolean;
  debounceMs: number;
  strict: boolean;
  lintPreset: LintPreset;
  eslintEnabled: boolean;
  ruffEnabled: boolean;
  explainEnabled: boolean;
  formatEnabled: boolean;
  formatOnSave: boolean;
  complexityEnabled: boolean;
  complexityMaxLines: number;
  complexityMaxCyclomatic: number;
  complexityMaxDepth: number;
  securityEnabled: boolean;
  fixesEnabled: boolean;
  fixesAi: boolean;
  fixAll: boolean;
  jsdocEnabled: boolean;
  jsdocMode: "auto" | "manual" | "off";
  jsdocAutoDelayMs: number;
  titleButtons: boolean;
  statusItems: boolean;
  topCodeLens: boolean;
  timeoutMs: number;
  maxCases: number;
  saveTests: boolean;
  testFramework: "node" | "jest" | "vitest";
  aiBaseUrl: string;
  aiModel: string;
  aiTimeoutMs: number;
  aiFreeServerUrl: string;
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
    hoverExplain: asBoolean(config.get("hover.explain"), true),
    hoverDefaultTab: config.get("hover.defaultTab") === "ai" ? "ai" : "explanation",
    testingEnabled: asBoolean(config.get("testing.enabled"), true),
    statusBarEnabled: asBoolean(config.get("statusBar.enabled"), true),
    debounceMs: clampNumber(config.get("analysis.debounceMs"), 400, 50, 5000),
    strict: asBoolean(config.get("analysis.strict"), false),
    lintPreset: lintPreset(config.get("lint.preset")),
    eslintEnabled: asBoolean(config.get("eslint.enabled"), true),
    ruffEnabled: asBoolean(config.get("ruff.enabled"), true),
    explainEnabled: asBoolean(config.get("explain.enabled"), true),
    formatEnabled: asBoolean(config.get("format.enabled"), true),
    formatOnSave: asBoolean(config.get("format.onSave"), false),
    complexityEnabled: asBoolean(config.get("complexity.enabled"), true),
    complexityMaxLines: clampNumber(config.get("complexity.maxLines"), 40, 5, 500),
    complexityMaxCyclomatic: clampNumber(config.get("complexity.maxCyclomatic"), 10, 2, 100),
    complexityMaxDepth: clampNumber(config.get("complexity.maxDepth"), 4, 1, 20),
    securityEnabled: asBoolean(config.get("security.enabled"), true),
    fixesEnabled: asBoolean(config.get("fixes.enabled"), true),
    fixesAi: asBoolean(config.get("fixes.ai"), true),
    fixAll: asBoolean(config.get("fixes.fixAll"), true),
    ...readJsdoc(config),
    titleButtons: asBoolean(config.get("actions.titleButtons"), true),
    statusItems: asBoolean(config.get("actions.statusItems"), true),
    topCodeLens: asBoolean(config.get("actions.topCodeLens"), true),
    timeoutMs: clampNumber(config.get("testing.timeoutMs"), 2000, 200, 30_000),
    maxCases: clampNumber(config.get("testing.maxCases"), 6, 1, 20),
    saveTests: asBoolean(config.get("testing.saveToFile"), true),
    testFramework: testFramework(config.get("testing.framework")),
    aiBaseUrl: asNonEmptyString(config.get("ai.baseUrl"), "https://api.openai.com/v1"),
    aiModel: asNonEmptyString(config.get("ai.model"), "gpt-4o-mini"),
    aiTimeoutMs: clampNumber(config.get("ai.timeoutMs"), 30_000, 1_000, 180_000),
    aiFreeServerUrl: asNonEmptyString(config.get("ai.freeServerUrl"), DEFAULT_FREE_SERVER_URL),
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

function readJsdoc(config: vscode.WorkspaceConfiguration): { jsdocEnabled: boolean; jsdocMode: "auto" | "manual" | "off"; jsdocAutoDelayMs: number } {
  const requested = config.get("jsdoc.mode");
  let jsdocMode: "auto" | "manual" | "off" = requested === "manual" || requested === "off" || requested === "auto" ? requested : "auto";
  if (config.get("jsdoc.enabled") === false) jsdocMode = "off";
  return {
    jsdocMode,
    jsdocEnabled: jsdocMode !== "off",
    jsdocAutoDelayMs: clampNumber(config.get("jsdoc.autoDelayMs"), 5000, 500, 60_000),
  };
}

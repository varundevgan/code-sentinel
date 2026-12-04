export type Severity = "error" | "warning" | "information" | "hint";

export interface LintFix {
  title: string;
  edits: Array<{ start: number; end: number; newText: string }>;
  /** The lightbulb marks this edit as the one to run on Enter. */
  preferred?: boolean;
  /**
   * Fix all may apply this edit. ESLint suggestions and unsafe Ruff fixes are false.
   * The lightbulb still offers them.
   */
  safe?: boolean;
}

export interface AnalysisDiagnostic {
  message: string;
  severity: Severity;
  code: string;
  codeTarget?: string;
  start: number;
  length: number;
  tags?: Array<"unnecessary" | "deprecated">;
  /** ESLint or Ruff edits. The editor stores these beside the diagnostic. */
  fixes?: LintFix[];
}

export interface AnalysisResult {
  diagnostics: AnalysisDiagnostic[];
  skipped?: string;
}

export interface ParamInfo {
  name: string;
  typeText?: string;
  optional: boolean;
  rest: boolean;
}

export type InvokeSpec =
  | { kind: "function"; name: string }
  | { kind: "static-method"; className: string; methodName: string }
  | { kind: "instance-method"; className: string; methodName: string }
  | { kind: "object-method"; objectName: string; methodName: string };

export type TestAssertion =
  | { kind: "no-throw" }
  | { kind: "throws" }
  | { kind: "equals"; expected: unknown };

export interface ExampleCase {
  args: unknown[];
  assertion: TestAssertion;
  raw: string;
  description: string;
}

export interface TestCase {
  args: unknown[];
  assertion: TestAssertion;
  description: string;
  origin: "example" | "heuristic" | "ai";
}

export interface FunctionTarget {
  /** Display name, for example `add` or `Calculator.add`. */
  name: string;
  /** Declaration start, excluding JSDoc. Used as the CodeLens identity. */
  start: number;
  end: number;
  /** JSDoc start when present, otherwise `start`. */
  fullStart: number;
  /** 0-based line where the CodeLens is anchored. */
  lensLine: number;
  nameStart: number;
  nameLength: number;
  params: ParamInfo[];
  isAsync: boolean;
  jsdoc: string;
  /** Function text, including the JSDoc comment when there is one. */
  sourceText: string;
  examples: ExampleCase[];
  exampleNotes: string[];
  invoke: InvokeSpec;
}

export interface PreparedFile {
  bundle: string;
  functions: FunctionTarget[];
  notes: string[];
}

export type CaseStatus = "pass" | "fail" | "timeout" | "error";

export interface CaseResult {
  id: string;
  status: CaseStatus;
  origin: TestCase["origin"];
  description: string;
  args: unknown[];
  callText: string;
  expectedText: string;
  actualText?: string;
  errorText?: string;
  durationMs: number;
}

export interface RunReport {
  functionName: string;
  fileName: string;
  line: number;
  notes: string[];
  cases: CaseResult[];
  passed: number;
  failed: number;
  durationMs: number;
}

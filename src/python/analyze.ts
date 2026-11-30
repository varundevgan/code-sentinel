import type { AnalysisDiagnostic, AnalysisResult } from "../types";
import { collectPythonComplexity, collectPythonSecurity, type ComplexityThresholds } from "./scan";
import { checkPythonSyntax, type SyntaxReport } from "./syntax";

export interface PythonAnalyzeOptions {
  command?: string;
  complexity?: false | ComplexityThresholds;
  security?: boolean;
  probe?: (source: string, command: string) => Promise<SyntaxReport>;
}

export async function analyzePython(source: string, options: PythonAnalyzeOptions = {}): Promise<AnalysisResult> {
  if (source.includes("\0")) return { diagnostics: [], skipped: "Binary files are skipped." };
  if (source.length > 200_000) return { diagnostics: [], skipped: "This file is larger than 200 KB, so Code Sentinel skipped it." };

  const diagnostics: AnalysisDiagnostic[] = [];
  const command = options.command?.trim() || "python3";
  const probe = options.probe ?? checkPythonSyntax;
  try {
    const syntax = await probe(source, command);
    if (syntax.unavailable) {
      diagnostics.push({
        message: syntax.message ?? `Python was not found (${command}).`,
        severity: "information",
        code: "python-missing",
        start: 0,
        length: 1,
      });
    } else if (!syntax.ok) {
      const start = offsetAt(source, syntax.line ?? 1, syntax.column ?? 1);
      diagnostics.push({
        message: syntax.message ? `Syntax error: ${syntax.message}` : "Python could not parse this file.",
        severity: "error",
        code: "python-syntax",
        start,
        length: 1,
      });
    }
  } catch (error) {
    diagnostics.push({
      message: `Python syntax check failed: ${error instanceof Error ? error.message : String(error)}`,
      severity: "information",
      code: "python-missing",
      start: 0,
      length: 1,
    });
  }

  if (options.complexity !== false) {
    diagnostics.push(...collectPythonComplexity(source, options.complexity ?? { maxLines: 40, maxCyclomatic: 10, maxDepth: 4 }));
  }
  if (options.security !== false) diagnostics.push(...collectPythonSecurity(source));
  return { diagnostics: diagnostics.slice(0, 80) };
}

function offsetAt(source: string, line: number, column: number): number {
  let current = 1;
  let index = 0;
  while (current < line && index < source.length) {
    if (source[index] === "\n") current += 1;
    index += 1;
  }
  return Math.min(source.length, index + Math.max(0, column - 1));
}

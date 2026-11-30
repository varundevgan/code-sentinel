import * as ts from "typescript";
import { MAX_SOURCE_CHARS } from "../limits";
import type { AnalysisDiagnostic, AnalysisResult, Severity } from "../types";
import { errorMessage } from "../util";
import { collectComplexityDiagnostics, DEFAULT_COMPLEXITY, type ComplexityThresholds } from "./complexity";
import { collectRuleDiagnostics } from "./rules";
import { collectSecurityDiagnostics } from "./security";
import { withService, type ServiceOptions } from "./service";

/** Module-resolution noise is expected: this pass sees one file and no node_modules. */
const SUPPRESSED_CODES = new Set<number>([
  2307, // Cannot find module
  2792, // Cannot find module (moduleResolution hint)
  7016, // Could not find a declaration file
  2688, // Cannot find type definition file
  2306, // File is not a module
  2305, // Module has no exported member
  2614, // Module has no exported member (namespace)
  1259, // Can only be default-imported with esModuleInterop
  1479, // Use esModuleInterop
  2580, // Cannot find name, install @types/node
  2834, // Relative import path
  2835, // Relative import needs an extension
  2875, // JSX runtime module was not found
  2874, // Import uses a .ts extension
  2801, // This import path is relative
]);

const DOWNGRADE_TO_WARNING = new Set<number>([
  6133, // declared but its value is never read
  6192, // all imports in import declaration are unused
  6196, // declared but never used
  6198, // all destructured elements are unused
  6199, // all variables are unused
  7027, // unreachable code
  7028, // unused label
]);

export interface AnalyzeOptions extends ServiceOptions {
  /** `false` turns complexity warnings off. Omitted uses the default thresholds. */
  complexity?: false | ComplexityThresholds;
  /** `false` turns the security checks off. Omitted leaves them on. */
  security?: boolean;
}

/**
 * Analyse one JavaScript or TypeScript file without a project tsconfig.
 * Syntax, unresolved names, unused locals, and unreachable code come from the
 * TypeScript compiler. Loose equality, floating promises, complexity, and security checks are extra rules.
 */
export function analyze(source: string, fileName: string, options: AnalyzeOptions = {}): AnalysisResult {
  if (fileName.endsWith(".d.ts")) {
    return { diagnostics: [], skipped: "Declaration files are skipped." };
  }
  if (source.includes("\0")) {
    return { diagnostics: [], skipped: "Binary files are skipped." };
  }
  if (source.length > MAX_SOURCE_CHARS) {
    return { diagnostics: [], skipped: "This file is larger than 200 KB, so Code Sentinel skipped it." };
  }

  try {
    return withService(source, fileName, options, ({ service, sourceFile, checker, fileName: loadedName }) => {
      const fromCompiler = [
        ...service.getSyntacticDiagnostics(loadedName),
        ...service.getSemanticDiagnostics(loadedName),
      ];
      const diagnostics = fromCompiler
        .filter((diagnostic) => diagnostic.file?.fileName === sourceFile.fileName)
        .map((diagnostic) => toDiagnostic(diagnostic))
        .filter((diagnostic): diagnostic is AnalysisDiagnostic => diagnostic !== undefined);

      diagnostics.push(...collectRuleDiagnostics(sourceFile, checker));
      const complexity = options.complexity === undefined ? DEFAULT_COMPLEXITY : options.complexity;
      if (complexity) diagnostics.push(...collectComplexityDiagnostics(sourceFile, complexity));
      if (options.security !== false) diagnostics.push(...collectSecurityDiagnostics(sourceFile));
      return { diagnostics: dedupe(diagnostics).slice(0, 80) };
    });
  } catch (error) {
    return {
      diagnostics: [
        {
          message: `Code Sentinel could not analyse this file: ${errorMessage(error)}`,
          severity: "error",
          code: "internal",
          start: 0,
          length: 1,
        },
      ],
    };
  }
}

function toDiagnostic(diagnostic: ts.Diagnostic): AnalysisDiagnostic | undefined {
  if (diagnostic.start === undefined || diagnostic.length === undefined) return undefined;
  if (typeof diagnostic.code === "number" && SUPPRESSED_CODES.has(diagnostic.code)) return undefined;
  if (diagnostic.category === ts.DiagnosticCategory.Suggestion || diagnostic.category === ts.DiagnosticCategory.Message) {
    return undefined;
  }

  const codeNumber = typeof diagnostic.code === "number" ? diagnostic.code : undefined;
  let severity = categoryToSeverity(diagnostic.category);
  if (codeNumber !== undefined && DOWNGRADE_TO_WARNING.has(codeNumber)) severity = "warning";

  const tags: Array<"unnecessary" | "deprecated"> = [];
  if (diagnostic.reportsUnnecessary || (codeNumber !== undefined && DOWNGRADE_TO_WARNING.has(codeNumber))) {
    tags.push("unnecessary");
  }
  if (diagnostic.reportsDeprecated) tags.push("deprecated");

  return {
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"),
    severity,
    code: codeNumber !== undefined ? `TS${codeNumber}` : String(diagnostic.code),
    start: diagnostic.start,
    length: Math.max(1, diagnostic.length),
    tags: tags.length > 0 ? tags : undefined,
  };
}

function categoryToSeverity(category: ts.DiagnosticCategory): Severity {
  switch (category) {
    case ts.DiagnosticCategory.Warning:
      return "warning";
    case ts.DiagnosticCategory.Suggestion:
      return "hint";
    case ts.DiagnosticCategory.Message:
      return "information";
    default:
      return "error";
  }
}

function dedupe(diagnostics: AnalysisDiagnostic[]): AnalysisDiagnostic[] {
  const seen = new Set<string>();
  const unique: AnalysisDiagnostic[] = [];
  for (const diagnostic of diagnostics) {
    const key = `${diagnostic.start}:${diagnostic.length}:${diagnostic.code}:${diagnostic.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(diagnostic);
  }
  unique.sort((a, b) => a.start - b.start || a.code.localeCompare(b.code));
  return unique;
}

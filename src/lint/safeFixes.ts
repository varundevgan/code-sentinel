import type { SourceEdit } from "../fixes/edits";
import type { AnalysisDiagnostic, LintFix } from "../types";

export interface ExternalAutoFix {
  code: string;
  message: string;
  start: number;
  length: number;
  edits: SourceEdit[];
}

/** The one safe autofix Fix all should apply for this diagnostic. Suggestions are omitted. */
export function chosenSafeFix(fixes: readonly LintFix[]): LintFix | undefined {
  const safe = fixes.filter((fix) => fix.safe === true && fix.edits.length > 0);
  return safe.find((fix) => fix.preferred) ?? safe[0];
}

export function lintFixesForFixAll(diagnostics: readonly AnalysisDiagnostic[]): ExternalAutoFix[] {
  const chosen: ExternalAutoFix[] = [];
  for (const diagnostic of diagnostics) {
    const fix = chosenSafeFix(diagnostic.fixes ?? []);
    if (!fix) continue;
    chosen.push({
      code: diagnostic.code,
      message: diagnostic.message,
      start: diagnostic.start,
      length: diagnostic.length,
      edits: fix.edits.map((edit) => ({ ...edit })),
    });
  }
  return chosen;
}

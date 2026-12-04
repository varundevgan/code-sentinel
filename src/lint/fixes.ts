import type { AnalysisDiagnostic, LintFix } from "../types";

const byUri = new Map<string, Map<string, LintFix[]>>();

export function fixKey(diagnostic: { code: string; message: string; start: number }): string {
  return `${diagnostic.start}:${diagnostic.code}:${diagnostic.message}`;
}

/** Replace the quick fixes remembered for one file. Diagnostics without edits clear the previous list. */
export function rememberFixes(uri: string, diagnostics: readonly AnalysisDiagnostic[]): void {
  const fixes = new Map<string, LintFix[]>();
  for (const diagnostic of diagnostics) {
    if (!diagnostic.fixes?.length) continue;
    fixes.set(fixKey(diagnostic), diagnostic.fixes);
  }
  if (fixes.size === 0) byUri.delete(uri);
  else byUri.set(uri, fixes);
}

export function forgetFixes(uri: string): void {
  byUri.delete(uri);
}

export function lookupFixes(uri: string, diagnostic: { code: string; message: string; start: number }): LintFix[] {
  return byUri.get(uri)?.get(fixKey(diagnostic)) ?? [];
}

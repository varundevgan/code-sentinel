import type { AnalysisDiagnostic } from "../types";

/**
 * Rule families that Code Sentinel already reports on its own.
 * When an ESLint or Ruff diagnostic lands on the same span, it is dropped
 * and the existing diagnostic stays, so the current quick fixes still apply.
 */
const FAMILIES: ReadonlyArray<{ id: string; codes: readonly string[] }> = [
  { id: "eqeqeq", codes: ["eqeqeq"] },
  { id: "unused", codes: ["TS6133", "TS6192", "TS6196", "TS6198", "TS6199", "no-unused-vars", "@typescript-eslint/no-unused-vars", "F401", "F841"] },
  { id: "unreachable", codes: ["TS7027", "no-unreachable"] },
  { id: "undefined", codes: ["TS2304", "TS2552", "no-undef", "F821", "F822", "F823"] },
  { id: "floating", codes: ["floating-promise", "no-floating-promises", "@typescript-eslint/no-floating-promises"] },
  { id: "complexity", codes: ["complexity-cyclomatic", "complexity", "C901", "PLR0912"] },
  { id: "length", codes: ["complexity-length", "max-lines", "max-lines-per-function", "PLR0915"] },
  { id: "depth", codes: ["complexity-depth", "max-depth", "PLR1702"] },
  { id: "eval", codes: ["security-eval", "no-eval", "no-implied-eval", "no-new-func", "S307", "S102"] },
  { id: "html", codes: ["security-html"] },
  { id: "exec", codes: ["security-exec", "S602", "S605", "S607"] },
  { id: "secret", codes: ["security-secret", "S105", "S106"] },
];

const CODE_TO_FAMILY = new Map<string, string>();
for (const family of FAMILIES) {
  for (const code of family.codes) CODE_TO_FAMILY.set(code, family.id);
}

const MERGED_LIMIT = 120;

export function issueFamily(code: string): string | undefined {
  const normalized = code.startsWith("eslint/") ? code.slice("eslint/".length) : code;
  const known = CODE_TO_FAMILY.get(normalized);
  if (known) return known;
  if (/^TS1\d{3}$/.test(normalized) || normalized === "eslint-parse" || normalized === "invalid-syntax" || normalized === "python-syntax") {
    return "syntax";
  }
  return undefined;
}

/** Keep every existing diagnostic. Drop an ESLint or Ruff diagnostic only when it repeats one of those. */
export function mergeLintDiagnostics(native: readonly AnalysisDiagnostic[], external: readonly AnalysisDiagnostic[]): AnalysisDiagnostic[] {
  const kept = external.filter((item) => !native.some((existing) => sameIssue(existing, item)));
  return dedupe([...native, ...kept]).slice(0, MERGED_LIMIT);
}

function sameIssue(left: AnalysisDiagnostic, right: AnalysisDiagnostic): boolean {
  const family = issueFamily(left.code);
  if (!family || family !== issueFamily(right.code)) return false;
  return rangesOverlap(left, right);
}

function rangesOverlap(left: { start: number; length: number }, right: { start: number; length: number }): boolean {
  const leftEnd = left.start + Math.max(left.length, 1);
  const rightEnd = right.start + Math.max(right.length, 1);
  return left.start < rightEnd && right.start < leftEnd;
}

function dedupe(diagnostics: readonly AnalysisDiagnostic[]): AnalysisDiagnostic[] {
  const seen = new Set<string>();
  const unique: AnalysisDiagnostic[] = [];
  for (const diagnostic of diagnostics) {
    const key = `${diagnostic.start}:${diagnostic.length}:${diagnostic.code}:${diagnostic.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(diagnostic);
  }
  unique.sort((left, right) => left.start - right.start || left.code.localeCompare(right.code));
  return unique;
}

import { analyze } from "../analyze/analyze";
import type { ExternalAutoFix } from "../lint/safeFixes";
import { fixKey } from "../lint/fixes";
import type { AnalysisDiagnostic } from "../types";
import { applyEdits, quickFixesFor, type FixDiagnostic, type SourceEdit } from "./edits";
import { removesFunction } from "./preserveFunctions";

export interface FixAllPlan {
  /** Non-overlapping edits against the source this plan was built from. */
  edits: SourceEdit[];
  /** Diagnostics that received a safe automatic edit. */
  fixed: FixDiagnostic[];
  /** Automatic fixes dropped because they overlapped one that was kept. */
  skippedOverlap: FixDiagnostic[];
  /** Diagnostics with no safe automatic edit. */
  manual: FixDiagnostic[];
}

export interface FixAllResolution {
  /** Edits against the original source. One undo applies all of them. */
  edits: SourceEdit[];
  fixed: number;
  manual: number;
  preview: string;
}

const MAX_PASSES = 4;

/**
 * Pick one safe automatic fix per diagnostic and drop edits that would
 * collide. Identical inserts (two `async` keywords at the same spot) count
 * once. A later pass can fix what this pass skipped.
 */
export function planFixAll(source: string, fileName: string, diagnostics: readonly FixDiagnostic[]): FixAllPlan {
  if (isPythonPath(fileName)) {
    return { edits: [], fixed: [], skippedOverlap: [], manual: [...diagnostics] };
  }

  const manual: FixDiagnostic[] = [];
  const candidates: Array<{ diagnostic: FixDiagnostic; edits: SourceEdit[] }> = [];
  for (const diagnostic of diagnostics) {
    const fix = quickFixesFor(source, fileName, diagnostic)[0];
    if (!fix || fix.edits.length === 0) {
      manual.push(diagnostic);
      continue;
    }
    candidates.push({ diagnostic, edits: fix.edits.map((edit) => ({ ...edit })) });
  }

  candidates.sort((left, right) => earliest(left.edits) - earliest(right.edits) || latest(right.edits) - latest(left.edits));

  const accepted: SourceEdit[] = [];
  const fixed: FixDiagnostic[] = [];
  const skippedOverlap: FixDiagnostic[] = [];
  for (const candidate of candidates) {
    if (candidate.edits.every((edit) => accepted.some((existing) => sameEdit(existing, edit)))) {
      fixed.push(candidate.diagnostic);
      continue;
    }
    if (candidate.edits.some((edit) => accepted.some((existing) => overlaps(existing, edit)))) {
      skippedOverlap.push(candidate.diagnostic);
      continue;
    }
    for (const edit of candidate.edits) {
      if (!accepted.some((existing) => sameEdit(existing, edit))) accepted.push(edit);
    }
    fixed.push(candidate.diagnostic);
  }

  return { edits: accepted, fixed, skippedOverlap, manual };
}

/**
 * Apply safe fixes, then look at the file again so a fix that was skipped
 * because it overlapped another can run on the updated text. The returned
 * edits are positions in the original source.
 */
export function resolveFixAll(input: {
  source: string;
  fileName: string;
  diagnostics: readonly FixDiagnostic[];
  reanalyze?: (source: string) => readonly FixDiagnostic[];
}): FixAllResolution {
  let text = input.source;
  let diagnostics = input.diagnostics;
  let originalEdits: SourceEdit[] = [];
  let fixed = 0;

  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const plan = planFixAll(text, input.fileName, diagnostics);
    if (plan.edits.length === 0) break;
    const next = applyEdits(text, plan.edits);
    if (next === text) break;
    originalEdits = appendEdits(originalEdits, plan.edits);
    text = next;
    fixed += plan.fixed.length;
    if (!input.reanalyze) break;
    diagnostics = input.reanalyze(text);
  }

  const remaining = input.reanalyze ? input.reanalyze(text) : planFixAll(text, input.fileName, diagnostics).manual;
  return {
    edits: originalEdits,
    fixed,
    manual: remaining.length,
    preview: text,
  };
}

export function resolveJavaScriptFixAll(source: string, fileName: string): FixAllResolution {
  const first = analyze(source, fileName).diagnostics;
  return resolveFixAll({
    source,
    fileName,
    diagnostics: first,
    reanalyze: (updated) => analyze(updated, fileName).diagnostics,
  });
}

/**
 * Native Code Sentinel fixes, then safe ESLint and Ruff fixes, as one edit list
 * in the original source. A lint edit that overlaps a native edit, or an earlier
 * lint edit, is left out. Unsafe lint edits are not passed in.
 */
export function resolveFixAllWithLint(input: {
  source: string;
  fileName: string;
  diagnostics: readonly FixDiagnostic[];
  lintFixes?: readonly ExternalAutoFix[];
  reanalyze?: (source: string) => readonly FixDiagnostic[];
}): FixAllResolution {
  const native = resolveFixAll(input);
  const lintFixes = input.lintFixes ?? [];
  const nativeKeys = new Set((input.reanalyze ? input.reanalyze(input.source) : []).map((diagnostic) => fixKey(diagnostic)));
  const externalKeys = new Set(input.diagnostics.filter((diagnostic) => !nativeKeys.has(fixKey(diagnostic))).map((diagnostic) => fixKey(diagnostic)));
  if (lintFixes.length === 0 && externalKeys.size === 0) return native;

  const accepted = native.edits.map((edit) => ({ ...edit }));
  const applied = new Set<string>();
  const groups = lintFixes.map((fix, index) => ({ fix, index }));
  groups.sort((left, right) => earliest(left.fix.edits) - earliest(right.fix.edits) || left.index - right.index);
  for (const group of groups) {
    if (group.fix.edits.length === 0) continue;
    if (group.fix.edits.some((edit) => accepted.some((existing) => overlaps(existing, edit)))) continue;
    const added = group.fix.edits.filter((edit) => !accepted.some((existing) => sameEdit(existing, edit)));
    if (removesFunction(native.preview, applyEdits(input.source, [...accepted, ...added]), input.fileName)) continue;
    accepted.push(...added.map((edit) => ({ ...edit })));
    const key = fixKey(group.fix);
    if (externalKeys.has(key)) applied.add(key);
  }

  const preview = applyEdits(input.source, accepted);
  const nativeLeft = input.reanalyze ? input.reanalyze(preview).length : 0;
  return {
    edits: accepted,
    fixed: native.fixed + applied.size,
    manual: nativeLeft + (externalKeys.size - applied.size),
    preview,
  };
}

export function fixAllSummary(fixed: number, manual: number): string {
  if (fixed === 0 && manual === 0) return "Code Sentinel found nothing to fix in this file.";
  const fixedText = `${fixed} problem${fixed === 1 ? "" : "s"}`;
  if (fixed === 0) return `No automatic fix is available. ${manual === 1 ? "1 problem needs" : `${manual} problems need`} a manual edit.`;
  if (manual === 0) return `Fixed ${fixedText}. Undo puts the whole file back.`;
  const still = manual === 1 ? "1 problem still needs a manual edit." : `${manual} problems still need a manual edit.`;
  return `Fixed ${fixedText}. ${still} Undo puts the automatic fixes back.`;
}

/** Drop overlapping edits, keeping the earlier one. Identical edits are kept once. */
export function combineSourceEdits(edits: readonly SourceEdit[]): SourceEdit[] {
  const accepted: SourceEdit[] = [];
  const ordered = [...edits].sort((left, right) => left.start - right.start || right.end - left.end);
  for (const edit of ordered) {
    if (accepted.some((existing) => sameEdit(existing, edit) || overlaps(existing, edit))) continue;
    accepted.push(edit);
  }
  return accepted;
}

export function asFixDiagnostic(diagnostic: Pick<AnalysisDiagnostic, "code" | "message" | "start" | "length">): FixDiagnostic {
  return {
    code: diagnostic.code,
    message: diagnostic.message,
    start: diagnostic.start,
    length: diagnostic.length,
  };
}

/** Map edits that apply to already-patched text back onto the original source. */
export function appendEdits(originalEdits: readonly SourceEdit[], nextEdits: readonly SourceEdit[]): SourceEdit[] {
  const base = [...originalEdits].sort((left, right) => left.start - right.start || left.end - right.end);
  const mapped: SourceEdit[] = [];
  for (const edit of nextEdits) {
    const start = mapNewOffsetToOld(edit.start, base);
    const end = mapNewOffsetToOld(edit.end, base);
    if (start === undefined || end === undefined || start > end) continue;
    mapped.push({ start, end, newText: edit.newText });
  }
  return [...base, ...mapped];
}

function mapNewOffsetToOld(offset: number, edits: readonly SourceEdit[]): number | undefined {
  let oldCursor = 0;
  let newCursor = 0;
  for (const edit of edits) {
    const unchanged = edit.start - oldCursor;
    if (unchanged < 0) return undefined;
    if (offset < newCursor + unchanged) return oldCursor + (offset - newCursor);
    const inserted = edit.newText.length;
    const newEnd = newCursor + unchanged + inserted;
    if (offset === newCursor + unchanged) return edit.start;
    if (offset === newEnd) return edit.end;
    if (offset < newEnd) return undefined;
    newCursor = newEnd;
    oldCursor = edit.end;
  }
  return oldCursor + (offset - newCursor);
}

function overlaps(left: SourceEdit, right: SourceEdit): boolean {
  if (sameEdit(left, right)) return false;
  if (left.start === left.end && right.start === right.end) return left.start === right.start;
  if (left.start === left.end) return left.start > right.start && left.start < right.end;
  if (right.start === right.end) return right.start > left.start && right.start < left.end;
  return left.start < right.end && right.start < left.end;
}

function sameEdit(left: SourceEdit, right: SourceEdit): boolean {
  return left.start === right.start && left.end === right.end && left.newText === right.newText;
}

function earliest(edits: readonly SourceEdit[]): number {
  return edits.reduce((min, edit) => Math.min(min, edit.start), Number.POSITIVE_INFINITY);
}

function latest(edits: readonly SourceEdit[]): number {
  return edits.reduce((max, edit) => Math.max(max, edit.end), 0);
}

function isPythonPath(fileName: string): boolean {
  return fileName.endsWith(".py");
}

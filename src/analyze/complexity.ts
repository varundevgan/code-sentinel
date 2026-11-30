import * as ts from "typescript";
import type { AnalysisDiagnostic } from "../types";

export interface ComplexityThresholds {
  maxLines: number;
  maxCyclomatic: number;
  maxDepth: number;
}

export const DEFAULT_COMPLEXITY: ComplexityThresholds = {
  maxLines: 40,
  maxCyclomatic: 10,
  maxDepth: 4,
};

/**
 * Flags functions that are long, highly branched, or deeply nested.
 * Nested functions are measured on their own and are not folded into the parent.
 */
export function collectComplexityDiagnostics(sourceFile: ts.SourceFile, thresholds: ComplexityThresholds): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  const visit = (node: ts.Node): void => {
    if (isFunctionWithBody(node)) diagnostics.push(...measure(node, sourceFile, thresholds));
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return diagnostics;
}

function measure(fn: ts.FunctionLikeDeclaration, sourceFile: ts.SourceFile, thresholds: ComplexityThresholds): AnalysisDiagnostic[] {
  const body = fn.body;
  if (!body) return [];

  const name = functionLabel(fn, sourceFile);
  const lines = lineSpan(fn, sourceFile);
  let cyclomatic = 1;
  let depth = 0;
  let maxDepth = 0;

  const walk = (node: ts.Node): void => {
    if (node !== body && isFunctionWithBody(node)) return;
    cyclomatic += decisionPoints(node);
    const delta = nestingDelta(node);
    depth += delta;
    if (depth > maxDepth) maxDepth = depth;
    ts.forEachChild(node, walk);
    depth -= delta;
  };
  walk(body);

  const anchor = nameSpan(fn, sourceFile);
  const found: AnalysisDiagnostic[] = [];
  if (lines > thresholds.maxLines) {
    found.push(
      diagnostic(
        anchor,
        "complexity-length",
        `${name} is ${lines} lines long (limit ${thresholds.maxLines}). Split it into smaller functions that each do one thing.`,
      ),
    );
  }
  if (cyclomatic > thresholds.maxCyclomatic) {
    found.push(
      diagnostic(
        anchor,
        "complexity-cyclomatic",
        `${name} has cyclomatic complexity ${cyclomatic} (limit ${thresholds.maxCyclomatic}). Extract each branch into its own function so this one reads as a sequence of steps.`,
      ),
    );
  }
  if (maxDepth > thresholds.maxDepth) {
    found.push(
      diagnostic(
        anchor,
        "complexity-depth",
        `${name} nests ${maxDepth} levels deep (limit ${thresholds.maxDepth}). Return early, or move the inner block into a helper, so the nesting stays shallow.`,
      ),
    );
  }
  return found;
}

function diagnostic(anchor: { start: number; length: number }, code: string, message: string): AnalysisDiagnostic {
  return {
    message,
    severity: "warning",
    code,
    start: anchor.start,
    length: anchor.length,
  };
}

function isFunctionWithBody(node: ts.Node): node is ts.FunctionLikeDeclaration & { body: ts.ConciseBody } {
  if (!ts.isFunctionLike(node)) return false;
  return Boolean((node as { body?: ts.Node }).body);
}

function decisionPoints(node: ts.Node): number {
  if (ts.isIfStatement(node) || ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node) || ts.isCatchClause(node) || ts.isConditionalExpression(node)) {
    return 1;
  }
  if (ts.isCaseClause(node)) return 1;
  if (ts.isBinaryExpression(node)) {
    const kind = node.operatorToken.kind;
    if (kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.BarBarToken || kind === ts.SyntaxKind.QuestionQuestionToken) {
      return 1;
    }
  }
  return 0;
}

function nestingDelta(node: ts.Node): number {
  if (
    ts.isIfStatement(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node) ||
    ts.isSwitchStatement(node) ||
    ts.isTryStatement(node) ||
    ts.isCatchClause(node)
  ) {
    return 1;
  }
  return 0;
}

function lineSpan(fn: ts.Node, sourceFile: ts.SourceFile): number {
  const start = sourceFile.getLineAndCharacterOfPosition(fn.getStart(sourceFile)).line;
  const end = sourceFile.getLineAndCharacterOfPosition(Math.max(fn.getStart(sourceFile), fn.getEnd() - 1)).line;
  return end - start + 1;
}

function functionLabel(fn: ts.FunctionLikeDeclaration, sourceFile: ts.SourceFile): string {
  const own = identifierText(fn.name);
  if (own && fn.parent && ts.isClassLike(fn.parent) && fn.parent.name) return `${fn.parent.name.text}.${own}`;
  if (own) return own;
  const parent = fn.parent;
  if (parent && ts.isVariableDeclaration(parent) && parent.initializer === fn) {
    const declared = identifierText(parent.name);
    if (declared) return declared;
  }
  if (parent && ts.isPropertyAssignment(parent) && parent.initializer === fn) return parent.name.getText(sourceFile);
  if (parent && ts.isExportAssignment(parent)) return "default";
  return "This function";
}

function identifierText(name: ts.Node | undefined): string | undefined {
  if (!name) return undefined;
  if (ts.isIdentifier(name)) return name.text;
  if (ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return undefined;
}

function nameSpan(fn: ts.FunctionLikeDeclaration, sourceFile: ts.SourceFile): { start: number; length: number } {
  if (fn.name) return { start: fn.name.getStart(sourceFile), length: Math.max(1, fn.name.getWidth(sourceFile)) };
  const parent = fn.parent;
  if (parent && ts.isVariableDeclaration(parent) && parent.initializer === fn) {
    return { start: parent.name.getStart(sourceFile), length: Math.max(1, parent.name.getWidth(sourceFile)) };
  }
  if (parent && ts.isPropertyAssignment(parent) && parent.initializer === fn) {
    return { start: parent.name.getStart(sourceFile), length: Math.max(1, parent.name.getWidth(sourceFile)) };
  }
  const start = fn.getStart(sourceFile);
  return { start, length: Math.max(1, Math.min(12, fn.getEnd() - start)) };
}

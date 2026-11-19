import * as ts from "typescript";
import type { AnalysisDiagnostic } from "../types";

const EQUALITY_URL = "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Operators/Equality";
const ASYNC_URL = "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/async_function";

export function collectRuleDiagnostics(sourceFile: ts.SourceFile, checker: ts.TypeChecker): AnalysisDiagnostic[] {
  const diagnostics: AnalysisDiagnostic[] = [];
  walk(sourceFile, (node) => {
    collectLooseEquality(node, diagnostics);
    collectFloatingPromise(node, checker, diagnostics);
  });
  return diagnostics;
}

function walk(node: ts.Node, visit: (node: ts.Node) => void): void {
  visit(node);
  ts.forEachChild(node, (child) => walk(child, visit));
}

function collectLooseEquality(node: ts.Node, diagnostics: AnalysisDiagnostic[]): void {
  if (!ts.isBinaryExpression(node)) return;
  const operator = node.operatorToken.kind;
  if (operator !== ts.SyntaxKind.EqualsEqualsToken && operator !== ts.SyntaxKind.ExclamationEqualsToken) return;
  if (isNullish(node.left) || isNullish(node.right)) return;

  const loose = operator === ts.SyntaxKind.EqualsEqualsToken ? "==" : "!=";
  const strict = operator === ts.SyntaxKind.EqualsEqualsToken ? "===" : "!==";
  diagnostics.push({
    message: `Loose equality (${loose}) coerces values and can hide bugs. Use ${strict}.`,
    severity: "warning",
    code: "eqeqeq",
    codeTarget: EQUALITY_URL,
    start: node.operatorToken.getStart(),
    length: node.operatorToken.getWidth(),
  });
}

function isNullish(node: ts.Expression): boolean {
  if (node.kind === ts.SyntaxKind.NullKeyword) return true;
  return ts.isIdentifier(node) && node.text === "undefined";
}

function collectFloatingPromise(node: ts.Node, checker: ts.TypeChecker, diagnostics: AnalysisDiagnostic[]): void {
  if (!ts.isCallExpression(node)) return;
  if (!returnsPromise(checker, node)) return;
  if (isPromiseHandled(node)) return;

  diagnostics.push({
    message: "This promise is not awaited. If it rejects, the error may disappear. Await it, return it, or handle it with .then().",
    severity: "warning",
    code: "floating-promise",
    codeTarget: ASYNC_URL,
    start: node.getStart(),
    length: node.getWidth(),
  });
}

function returnsPromise(checker: ts.TypeChecker, node: ts.CallExpression): boolean {
  if (isSyntacticAsyncCallee(checker, node.expression)) return true;
  const signature = checker.getResolvedSignature(node);
  if (!signature) return false;
  return isPromiseLike(checker.getReturnTypeOfSignature(signature));
}

function isPromiseLike(type: ts.Type): boolean {
  if (type.isUnion()) return type.types.some((part) => isPromiseLike(part));
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never)) return false;
  if (type.getSymbol()?.getName() === "Promise") return true;
  const target = (type as ts.TypeReference).target;
  return Boolean(target && target !== type && target.getSymbol()?.getName() === "Promise");
}

function isSyntacticAsyncCallee(checker: ts.TypeChecker, expression: ts.Expression): boolean {
  if (!ts.isIdentifier(expression)) return false;
  const symbol = checker.getSymbolAtLocation(expression);
  if (!symbol) return false;
  return (symbol.getDeclarations() ?? []).some(declaresAsyncFunction);
}

function declaresAsyncFunction(node: ts.Declaration): boolean {
  if (isAsyncFunctionLike(node)) return true;
  if (ts.isVariableDeclaration(node) && node.initializer && isAsyncFunctionLike(node.initializer)) return true;
  return false;
}

function isAsyncFunctionLike(node: ts.Node): boolean {
  if (!ts.isFunctionLike(node)) return false;
  return Boolean(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword));
}

function isPromiseHandled(node: ts.Node): boolean {
  let current = node;
  let parent = node.parent;
  while (parent) {
    if (ts.isAwaitExpression(parent) || ts.isVoidExpression(parent) || ts.isReturnStatement(parent) || ts.isThrowStatement(parent)) {
      return true;
    }
    if (ts.isArrowFunction(parent) && parent.body === current) return true;
    if (ts.isPropertyAccessExpression(parent) && parent.expression === current) {
      const name = parent.name.text;
      if (name === "then" || name === "catch" || name === "finally") return true;
    }
    if (ts.isArrayLiteralExpression(parent) && parent.parent && isPromiseCombinator(parent.parent)) return true;
    if (!isTransparentParent(parent)) return false;
    current = parent;
    parent = parent.parent;
  }
  return false;
}

function isPromiseCombinator(node: ts.Node): boolean {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return false;
  const object = node.expression.expression;
  const method = node.expression.name.text;
  return ts.isIdentifier(object) && object.text === "Promise" && (method === "all" || method === "allSettled" || method === "race" || method === "any");
}

function isTransparentParent(node: ts.Node): boolean {
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isTypeAssertionExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node) ||
    ts.isConditionalExpression(node)
  ) {
    return true;
  }
  if (!ts.isBinaryExpression(node)) return false;
  const kind = node.operatorToken.kind;
  return (
    kind === ts.SyntaxKind.AmpersandAmpersandToken ||
    kind === ts.SyntaxKind.BarBarToken ||
    kind === ts.SyntaxKind.QuestionQuestionToken ||
    kind === ts.SyntaxKind.CommaToken
  );
}

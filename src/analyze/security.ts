import * as ts from "typescript";
import type { AnalysisDiagnostic } from "../types";

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}\b/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z\-_]{20,}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/,
  /-----BEGIN (?:RSA |OPENSSH |EC )?PRIVATE KEY-----/,
];

const PLACEHOLDER = /^(?:password|secret|token|changeme|change-me|your[-_ ]?api[-_ ]?key|xxx+|todo|placeholder|example|test|dummy|<[^>]+>)$/i;
const SENSITIVE_NAME = /(api[_-]?key|secret|token|password|passwd|credential)/i;

/**
 * Flags eval, hard-coded secrets, HTML injection sinks, and shell commands
 * built with string concatenation. The check is local to one file.
 */
export function collectSecurityDiagnostics(sourceFile: ts.SourceFile): AnalysisDiagnostic[] {
  const bindings = collectChildProcessBindings(sourceFile);
  const diagnostics: AnalysisDiagnostic[] = [];
  const flagged = new Set<number>();

  const flag = (node: ts.Node, code: string, message: string): void => {
    const start = node.getStart(sourceFile);
    if (flagged.has(start)) return;
    flagged.add(start);
    diagnostics.push({
      message,
      severity: "warning",
      code,
      start,
      length: Math.max(1, node.getWidth(sourceFile)),
    });
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && isEvalCall(node)) {
      flag(node.expression, "security-eval", "eval() runs a string as code. Call a real function, or parse structured data instead.");
    } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "Function") {
      flag(node.expression, "security-eval", "new Function() evaluates a string as code, the same way eval does. Call a real function instead.");
    } else if (ts.isCallExpression(node) && isDocumentWrite(node)) {
      flag(node.expression, "security-html", "document.write parses HTML into the page. Use textContent, or build elements with DOM methods.");
    } else if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind) && isHtmlSink(node.left)) {
      const name = propertyLabel(node.left);
      flag(node.left, "security-html", `Assigning to ${name} can run script from the string. Use textContent, or sanitize the markup first.`);
    } else if (ts.isCallExpression(node) && isChildProcessExec(node, bindings) && node.arguments[0] && isConcatenated(node.arguments[0])) {
      flag(
        node.expression,
        "security-exec",
        "child_process.exec is running a shell command built with string concatenation. Pass an argument array to execFile or spawn instead.",
      );
    }

    const literal = stringValue(node);
    if (literal !== undefined && !PLACEHOLDER.test(literal.text) && SECRET_PATTERNS.some((pattern) => pattern.test(literal.text))) {
      flag(node, "security-secret", "This looks like a hard-coded API key or token. Read it from the environment or a secret store.");
    }

    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  const visitAssignments = (node: ts.Node): void => {
    const assigned = sensitiveString(node);
    if (assigned && !PLACEHOLDER.test(assigned.text) && isHighEntropy(assigned.text)) {
      const start = assigned.node.getStart(sourceFile);
      if (!flagged.has(start)) {
        flagged.add(start);
        diagnostics.push({
          message: `This high-entropy string is assigned to ${assigned.name}, which looks like a key, secret, token, or password. Don't commit it.`,
          severity: "warning",
          code: "security-secret",
          start,
          length: Math.max(1, assigned.node.getWidth(sourceFile)),
        });
      }
    }
    ts.forEachChild(node, visitAssignments);
  };
  visitAssignments(sourceFile);

  return diagnostics;
}

interface Bindings {
  execNames: Set<string>;
  moduleNames: Set<string>;
}

function collectChildProcessBindings(sourceFile: ts.SourceFile): Bindings {
  const execNames = new Set<string>();
  const moduleNames = new Set<string>();
  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier) && isChildProcessModule(statement.moduleSpecifier.text) && statement.importClause) {
      const clause = statement.importClause;
      if (clause.name) moduleNames.add(clause.name.text);
      const named = clause.namedBindings;
      if (named && ts.isNamespaceImport(named)) moduleNames.add(named.name.text);
      if (named && ts.isNamedImports(named)) {
        for (const element of named.elements) noteExecImport(element.propertyName?.text ?? element.name.text, element.name.text, execNames);
      }
    }
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (!declaration.initializer || !isRequireChildProcess(declaration.initializer)) continue;
      if (ts.isIdentifier(declaration.name)) moduleNames.add(declaration.name.text);
      if (ts.isObjectBindingPattern(declaration.name)) {
        for (const element of declaration.name.elements) {
          if (!element.name || !ts.isIdentifier(element.name)) continue;
          const imported = element.propertyName && ts.isIdentifier(element.propertyName) ? element.propertyName.text : element.name.text;
          noteExecImport(imported, element.name.text, execNames);
        }
      }
    }
  }
  return { execNames, moduleNames };
}

function noteExecImport(imported: string, local: string, execNames: Set<string>): void {
  if (imported === "exec" || imported === "execSync") execNames.add(local);
}

function isChildProcessModule(specifier: string): boolean {
  return specifier === "child_process" || specifier === "node:child_process";
}

function isRequireChildProcess(expression: ts.Expression): boolean {
  if (!ts.isCallExpression(expression) || !ts.isIdentifier(expression.expression) || expression.expression.text !== "require") return false;
  const argument = expression.arguments[0];
  return Boolean(argument && ts.isStringLiteral(argument) && isChildProcessModule(argument.text));
}

function isEvalCall(node: ts.CallExpression): boolean {
  const expression = node.expression;
  if (ts.isIdentifier(expression)) return expression.text === "eval";
  if (ts.isPropertyAccessExpression(expression) && expression.name.text === "eval") {
    return ts.isIdentifier(expression.expression) && (expression.expression.text === "window" || expression.expression.text === "global" || expression.expression.text === "globalThis");
  }
  return false;
}

function isDocumentWrite(node: ts.CallExpression): boolean {
  const expression = node.expression;
  if (!ts.isPropertyAccessExpression(expression)) return false;
  if (expression.name.text !== "write" && expression.name.text !== "writeln") return false;
  return ts.isIdentifier(expression.expression) && expression.expression.text === "document";
}

function isHtmlSink(node: ts.Expression): boolean {
  const name = propertyLabel(node);
  return name === "innerHTML" || name === "outerHTML";
}

function propertyLabel(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteral(node.argumentExpression)) return node.argumentExpression.text;
  if (ts.isParenthesizedExpression(node)) return propertyLabel(node.expression);
  return undefined;
}

function isAssignment(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

function isChildProcessExec(node: ts.CallExpression, bindings: Bindings): boolean {
  const expression = node.expression;
  if (ts.isIdentifier(expression)) return bindings.execNames.has(expression.text);
  if (!ts.isPropertyAccessExpression(expression)) return false;
  if (expression.name.text !== "exec" && expression.name.text !== "execSync") return false;
  return ts.isIdentifier(expression.expression) && (bindings.moduleNames.has(expression.expression.text) || expression.expression.text === "child_process");
}

function isConcatenated(node: ts.Expression): boolean {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) {
    return isConcatenated(node.expression);
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return true;
  return ts.isTemplateExpression(node);
}

function stringValue(node: ts.Node): { text: string } | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return { text: node.text };
  return undefined;
}

function sensitiveString(node: ts.Node): { name: string; text: string; node: ts.Node } | undefined {
  if (ts.isVariableDeclaration(node) && node.initializer) {
    const text = stringValue(node.initializer)?.text;
    const name = bindingLabel(node.name);
    if (text !== undefined && name && SENSITIVE_NAME.test(name)) return { name, text, node: node.initializer };
  }
  if (ts.isPropertyAssignment(node)) {
    const text = stringValue(node.initializer)?.text;
    const name = propertyLabel(node.name) ?? (ts.isIdentifier(node.name) ? node.name.text : undefined);
    if (text !== undefined && name && SENSITIVE_NAME.test(name)) return { name, text, node: node.initializer };
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    const text = stringValue(node.right)?.text;
    const name = propertyLabel(node.left) ?? (ts.isIdentifier(node.left) ? node.left.text : undefined);
    if (text !== undefined && name && SENSITIVE_NAME.test(name)) return { name, text, node: node.right };
  }
  return undefined;
}

function bindingLabel(name: ts.BindingName): string | undefined {
  if (ts.isIdentifier(name)) return name.text;
  return undefined;
}

export function isHighEntropy(value: string): boolean {
  if (value.length < 16 || value.length > 400) return false;
  if (!/[A-Za-z]/.test(value) || !/\d/.test(value)) return false;
  const counts = new Map<string, number>();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy >= 3.5;
}

import * as ts from "typescript";
import type { FunctionTarget, InvokeSpec, ParamInfo, PreparedFile } from "../types";
import { parseExamples } from "./examples";

/**
 * Collects top-level functions and a JavaScript bundle that can run them.
 * Imports and top-level require() calls are removed. TypeScript syntax is stripped.
 * Top-level statements that would run on load (calls, loops) are skipped.
 */
export function prepareFile(source: string, fileName: string): PreparedFile {
  const scriptKind = scriptKindFor(fileName);
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, scriptKind);
  const functions = collectFunctions(sourceFile);
  const { code, notes } = toRunnableJavaScript(sourceFile, fileName);
  return { bundle: code, functions, notes };
}

export function functionByStart(functions: readonly FunctionTarget[], start: number): FunctionTarget | undefined {
  return functions.find((fn) => fn.start === start) ?? functionAtOffset(functions, start);
}

export function functionAtOffset(functions: readonly FunctionTarget[], offset: number): FunctionTarget | undefined {
  const containing = functions.filter((fn) => offset >= fn.fullStart && offset < fn.end);
  if (containing.length === 0) return undefined;
  return containing.sort((left, right) => left.end - left.fullStart - (right.end - right.fullStart))[0];
}

function collectFunctions(sourceFile: ts.SourceFile): FunctionTarget[] {
  const found: FunctionTarget[] = [];
  for (const statement of sourceFile.statements) {
    if (ts.isFunctionDeclaration(statement)) {
      if (!statement.body || hasModifier(statement, ts.SyntaxKind.DeclareKeyword)) continue;
      if (!statement.name && hasModifier(statement, ts.SyntaxKind.DefaultKeyword)) {
        found.push(targetFromSignature(sourceFile, statement, statement, "default", { kind: "function", name: "__default" }, statement.name));
      } else if (statement.name) {
        found.push(targetFromSignature(sourceFile, statement, statement, statement.name.text, { kind: "function", name: statement.name.text }, statement.name));
      }
      continue;
    }

    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
        const name = declaration.name.text;
        if (isFunctionValue(declaration.initializer)) {
          found.push(targetFromSignature(sourceFile, declaration.initializer, statement, name, { kind: "function", name }, declaration.name));
        } else if (ts.isObjectLiteralExpression(declaration.initializer)) {
          collectObjectMethods(sourceFile, name, declaration.initializer, found);
        }
      }
      continue;
    }

    if (ts.isClassDeclaration(statement) && statement.name) {
      collectClassMethods(sourceFile, statement, found);
      continue;
    }

    if (ts.isExportAssignment(statement) && !statement.isExportEquals && isFunctionValue(statement.expression)) {
      found.push(targetFromSignature(sourceFile, statement.expression, statement, "default", { kind: "function", name: "__default" }, undefined));
    }
  }
  return found;
}

function collectClassMethods(sourceFile: ts.SourceFile, statement: ts.ClassDeclaration, found: FunctionTarget[]): void {
  const className = statement.name?.text;
  if (!className) return;
  for (const member of statement.members) {
    if (ts.isConstructorDeclaration(member)) continue;
    if (ts.isMethodDeclaration(member)) {
      if (!member.body) continue;
      const methodName = propertyNameText(member.name);
      if (!methodName || ts.isPrivateIdentifier(member.name)) continue;
      const display = `${className}.${methodName}`;
      const invoke: InvokeSpec = hasModifier(member, ts.SyntaxKind.StaticKeyword)
        ? { kind: "static-method", className, methodName }
        : { kind: "instance-method", className, methodName };
      found.push(targetFromSignature(sourceFile, member, member, display, invoke, member.name));
    } else if (
      ts.isPropertyDeclaration(member) &&
      member.initializer &&
      isFunctionValue(member.initializer) &&
      hasModifier(member, ts.SyntaxKind.StaticKeyword)
    ) {
      const methodName = propertyNameText(member.name);
      if (!methodName) continue;
      found.push(
        targetFromSignature(
          sourceFile,
          member.initializer,
          member,
          `${className}.${methodName}`,
          {
            kind: "static-method",
            className,
            methodName,
          },
          member.name,
        ),
      );
    }
  }
}

function collectObjectMethods(sourceFile: ts.SourceFile, objectName: string, literal: ts.ObjectLiteralExpression, found: FunctionTarget[]): void {
  for (const property of literal.properties) {
    if (ts.isMethodDeclaration(property) && property.body) {
      const methodName = propertyNameText(property.name);
      if (!methodName) continue;
      found.push(
        targetFromSignature(
          sourceFile,
          property,
          property,
          `${objectName}.${methodName}`,
          {
            kind: "object-method",
            objectName,
            methodName,
          },
          property.name,
        ),
      );
    } else if (ts.isPropertyAssignment(property) && isFunctionValue(property.initializer)) {
      const methodName = propertyNameText(property.name);
      if (!methodName) continue;
      found.push(
        targetFromSignature(
          sourceFile,
          property.initializer,
          property,
          `${objectName}.${methodName}`,
          {
            kind: "object-method",
            objectName,
            methodName,
          },
          property.name,
        ),
      );
    }
  }
}

function targetFromSignature(
  sourceFile: ts.SourceFile,
  signature: ts.SignatureDeclarationBase,
  docOwner: ts.Node,
  name: string,
  invoke: InvokeSpec,
  nameNode: ts.Node | undefined,
): FunctionTarget {
  const doc = precedingJsDoc(sourceFile.getFullText(), docOwner.getStart(sourceFile));
  const accepted = acceptedNames(name, invoke);
  const parsed = parseExamples(accepted, doc?.text ?? "");
  const identifier = nameSpan(nameNode, signature);
  return {
    name,
    start: docOwner.getStart(sourceFile),
    end: docOwner.getEnd(),
    fullStart: doc?.pos ?? docOwner.getStart(sourceFile),
    lensLine: sourceFile.getLineAndCharacterOfPosition(doc?.pos ?? signature.getStart(sourceFile)).line,
    nameStart: identifier.start,
    nameLength: identifier.length,
    params: applyJsDocTypes(readParams(sourceFile, signature), doc?.text ?? ""),
    isAsync: isAsync(signature),
    jsdoc: doc?.text ?? "",
    sourceText: sourceFile.getFullText().slice(doc?.pos ?? signature.getStart(sourceFile), docOwner.getEnd()),
    examples: parsed.cases,
    exampleNotes: parsed.notes,
    invoke,
  };
}

function acceptedNames(name: string, invoke: InvokeSpec): string[] {
  const names = new Set<string>([name]);
  if (invoke.kind === "function") names.add(invoke.name === "__default" ? "default" : invoke.name);
  if (invoke.kind === "static-method" || invoke.kind === "instance-method") names.add(invoke.methodName);
  if (invoke.kind === "object-method") names.add(invoke.methodName);
  const short = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : name;
  names.add(short);
  return [...names];
}

function readParams(sourceFile: ts.SourceFile, signature: ts.SignatureDeclarationBase): ParamInfo[] {
  return signature.parameters.map((param) => {
    let name = "arg";
    if (ts.isIdentifier(param.name)) name = param.name.text;
    else name = param.name.getText(sourceFile);
    let typeText = param.type?.getText(sourceFile);
    if (!typeText) {
      const tags = ts.getJSDocParameterTags(param);
      const printed = tags[0]?.typeExpression?.type.getText(sourceFile);
      if (printed) typeText = printed;
    }
    return {
      name,
      typeText,
      optional: Boolean(param.questionToken || param.initializer),
      rest: Boolean(param.dotDotDotToken),
    };
  });
}

function applyJsDocTypes(params: ParamInfo[], jsdoc: string): ParamInfo[] {
  const tags = jsDocParamTags(jsdoc);
  return params.map((param) => {
    const tag = tags.get(param.name);
    if (!tag) return param;
    return {
      ...param,
      typeText: param.typeText ?? tag.typeText,
      optional: param.optional || tag.optional,
    };
  });
}

function jsDocParamTags(jsdoc: string): Map<string, { typeText?: string; optional: boolean }> {
  const tags = new Map<string, { typeText?: string; optional: boolean }>();
  for (const line of jsdoc.split(/\r?\n/)) {
    const cleaned = line.replace(/^\s*\*\s?/, "").trim();
    const match = /^@param\s+(?:\{([^}]+)\}\s*)?(\[)?\s*([A-Za-z_$][\w$]*)/.exec(cleaned);
    if (!match?.[3]) continue;
    const typeText = match[1]?.trim();
    const optional = Boolean(match[2]) || Boolean(typeText && (/\|\s*undefined\b/.test(typeText) || typeText.includes("=")));
    tags.set(match[3], { typeText, optional });
  }
  return tags;
}

function nameSpan(nameNode: ts.Node | undefined, signature: ts.SignatureDeclarationBase): { start: number; length: number } {
  if (nameNode && (ts.isIdentifier(nameNode) || ts.isStringLiteral(nameNode) || ts.isNumericLiteral(nameNode))) {
    return { start: nameNode.getStart(), length: nameNode.getWidth() };
  }
  const start = signature.getStart();
  return { start, length: Math.max(1, Math.min(signature.getWidth(), 16)) };
}

function precedingJsDoc(text: string, nodeStart: number): { text: string; pos: number } | undefined {
  let end = nodeStart;
  while (end > 0 && /\s/.test(text[end - 1] ?? "")) end -= 1;
  if (!text.slice(0, end).endsWith("*/")) return undefined;
  const open = text.lastIndexOf("/**", end);
  if (open < 0) return undefined;
  const comment = text.slice(open, end);
  if (!comment.startsWith("/**") || !comment.endsWith("*/")) return undefined;
  if (comment.slice(3, -2).includes("*/")) return undefined;
  return { text: comment, pos: open };
}

interface TransformStats {
  imports: number;
  requires: number;
  sideEffects: number;
}

function toRunnableJavaScript(sourceFile: ts.SourceFile, fileName: string): { code: string; notes: string[] } {
  const stats: TransformStats = { imports: 0, requires: 0, sideEffects: 0 };
  const transformer: ts.TransformerFactory<ts.SourceFile> = (context) => (root) => {
    const visit = (node: ts.Node): ts.Node | undefined => {
      if (ts.isImportDeclaration(node) || ts.isImportEqualsDeclaration(node)) {
        stats.imports += 1;
        return undefined;
      }
      if (ts.isExportDeclaration(node)) return undefined;
      if (ts.isExportAssignment(node)) {
        const expression = ts.visitNode(node.expression, visit) as ts.Expression | undefined;
        return constBinding("__default", expression ?? ts.factory.createVoidZero());
      }
      if (isTopLevel(node) && ts.isVariableStatement(node)) {
        const removed = node.declarationList.declarations.filter((declaration) => isRequireInit(declaration.initializer)).length;
        const kept = node.declarationList.declarations.filter((declaration) => !isRequireInit(declaration.initializer));
        stats.requires += removed;
        if (kept.length === 0) return undefined;
        if (kept.length !== node.declarationList.declarations.length) {
          node = ts.factory.updateVariableStatement(node, ts.getModifiers(node), ts.factory.createVariableDeclarationList(kept, node.declarationList.flags));
        }
      }
      if (isTopLevel(node) && ts.isExpressionStatement(node) && !keepTopLevelExpression(node)) {
        stats.sideEffects += 1;
        return undefined;
      }
      if (isTopLevel(node) && isControlStatement(node)) {
        stats.sideEffects += 1;
        return undefined;
      }
      const stripped = stripExport(node);
      return ts.visitEachChild(stripped, visit, context);
    };
    return ts.visitNode(root, visit) as ts.SourceFile;
  };

  const result = ts.transform(sourceFile, [transformer]);
  const printed = ts.createPrinter({ newLine: ts.NewLineKind.LineFeed, removeComments: true }).printFile(result.transformed[0] as ts.SourceFile);
  result.dispose();
  const transpiled = ts.transpileModule(printed, {
    fileName,
    reportDiagnostics: false,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.None,
      jsx: fileName.endsWith("sx") ? ts.JsxEmit.ReactJSX : ts.JsxEmit.None,
      isolatedModules: false,
    },
  });

  const notes: string[] = [];
  if (stats.imports > 0) {
    notes.push(`Removed ${stats.imports} import${stats.imports === 1 ? "" : "s"}. Names from other modules are not available in the sandbox.`);
  }
  if (stats.requires > 0) {
    notes.push(`Removed ${stats.requires} top-level require() call${stats.requires === 1 ? "" : "s"}.`);
  }
  if (stats.sideEffects > 0) {
    notes.push(`Skipped ${stats.sideEffects} top-level statement${stats.sideEffects === 1 ? "" : "s"} so loading the file does not run them.`);
  }
  return { code: transpiled.outputText, notes };
}

function constBinding(name: string, expression: ts.Expression): ts.VariableStatement {
  return ts.factory.createVariableStatement(
    undefined,
    ts.factory.createVariableDeclarationList([ts.factory.createVariableDeclaration(name, undefined, undefined, expression)], ts.NodeFlags.Const),
  );
}

function stripExport(node: ts.Node): ts.Node {
  if (!ts.canHaveModifiers(node)) return node;
  const modifiers = ts.getModifiers(node);
  if (!modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword || modifier.kind === ts.SyntaxKind.DefaultKeyword)) {
    return node;
  }
  const kept = modifiers.filter((modifier) => modifier.kind !== ts.SyntaxKind.ExportKeyword && modifier.kind !== ts.SyntaxKind.DefaultKeyword);
  const next = kept.length > 0 ? kept : undefined;
  if (ts.isFunctionDeclaration(node)) {
    if (!node.name) {
      return constBinding(
        "__default",
        ts.factory.createFunctionExpression(next, node.asteriskToken, undefined, node.typeParameters, node.parameters, node.type, node.body ?? ts.factory.createBlock([])),
      );
    }
    return ts.factory.updateFunctionDeclaration(node, next, node.asteriskToken, node.name, node.typeParameters, node.parameters, node.type, node.body);
  }
  if (ts.isClassDeclaration(node)) {
    if (!node.name) {
      return constBinding("__default", ts.factory.createClassExpression(next, undefined, node.typeParameters, node.heritageClauses, node.members));
    }
    return ts.factory.updateClassDeclaration(node, next, node.name, node.typeParameters, node.heritageClauses, node.members);
  }
  if (ts.isVariableStatement(node)) return ts.factory.updateVariableStatement(node, next, node.declarationList);
  if (ts.isEnumDeclaration(node)) return ts.factory.updateEnumDeclaration(node, next, node.name, node.members);
  if (ts.isTypeAliasDeclaration(node)) return ts.factory.updateTypeAliasDeclaration(node, next, node.name, node.typeParameters, node.type);
  if (ts.isInterfaceDeclaration(node)) return ts.factory.updateInterfaceDeclaration(node, next, node.name, node.typeParameters, node.heritageClauses, node.members);
  return node;
}

function isTopLevel(node: ts.Node): boolean {
  return Boolean(node.parent && ts.isSourceFile(node.parent));
}

function keepTopLevelExpression(node: ts.ExpressionStatement): boolean {
  const expression = node.expression;
  if (ts.isStringLiteral(expression) && expression.text === "use strict") return true;
  return ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.EqualsToken;
}

function isControlStatement(node: ts.Node): boolean {
  return (
    ts.isIfStatement(node) ||
    ts.isForStatement(node) ||
    ts.isForInStatement(node) ||
    ts.isForOfStatement(node) ||
    ts.isWhileStatement(node) ||
    ts.isDoStatement(node) ||
    ts.isTryStatement(node) ||
    ts.isSwitchStatement(node) ||
    ts.isThrowStatement(node) ||
    ts.isReturnStatement(node) ||
    ts.isBlock(node)
  );
}

function isRequireInit(expression: ts.Expression | undefined): boolean {
  if (!expression || !ts.isCallExpression(expression)) return false;
  if (ts.isIdentifier(expression.expression) && expression.expression.text === "require") return true;
  return expression.expression.kind === ts.SyntaxKind.ImportKeyword;
}

function isFunctionValue(node: ts.Node): node is ts.ArrowFunction | ts.FunctionExpression {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

function propertyNameText(name: ts.PropertyName | undefined): string | undefined {
  if (!name || ts.isPrivateIdentifier(name)) return undefined;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) return name.text;
  return undefined;
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  return Boolean(ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((modifier) => modifier.kind === kind));
}

function isAsync(node: ts.Node): boolean {
  return hasModifier(node, ts.SyntaxKind.AsyncKeyword);
}

function scriptKindFor(fileName: string): ts.ScriptKind {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (lower.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

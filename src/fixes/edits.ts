import * as ts from "typescript";

export interface SourceEdit {
  start: number;
  end: number;
  newText: string;
}

export interface QuickFix {
  title: string;
  edits: SourceEdit[];
}

export interface FixDiagnostic {
  code: string;
  message: string;
  start: number;
  length: number;
}

const UNUSED_CODES = new Set(["TS6133", "TS6192", "TS6196", "TS6198", "TS6199", "TS7028"]);

/** Text edits for Code Sentinel diagnostics the editor can apply and undo. */
export function quickFixesFor(source: string, fileName: string, diagnostic: FixDiagnostic): QuickFix[] {
  if (diagnostic.code === "eqeqeq") return equalityFixes(source, diagnostic);
  if (diagnostic.code === "floating-promise") return floatingPromiseFixes(source, fileName, diagnostic);
  if (UNUSED_CODES.has(diagnostic.code)) return unusedFixes(source, fileName, diagnostic);
  if (diagnostic.code === "TS7027") return unreachableFixes(source, fileName, diagnostic);
  return [];
}

export function applyEdits(source: string, edits: readonly SourceEdit[]): string {
  const ordered = [...edits].sort((left, right) => right.start - left.start || right.end - left.end);
  let text = source;
  for (const edit of ordered) {
    text = text.slice(0, edit.start) + edit.newText + text.slice(edit.end);
  }
  return text;
}

function equalityFixes(source: string, diagnostic: FixDiagnostic): QuickFix[] {
  const text = source.slice(diagnostic.start, diagnostic.start + diagnostic.length);
  if (text === "==") return [{ title: "Use ===", edits: [{ start: diagnostic.start, end: diagnostic.start + text.length, newText: "===" }] }];
  if (text === "!=") return [{ title: "Use !==", edits: [{ start: diagnostic.start, end: diagnostic.start + text.length, newText: "!==" }] }];
  return [];
}

function floatingPromiseFixes(source: string, fileName: string, diagnostic: FixDiagnostic): QuickFix[] {
  const sourceFile = parse(source, fileName);
  const call = findCallAt(sourceFile, diagnostic.start);
  if (!call) return [];
  const edits: SourceEdit[] = [{ start: call.getStart(sourceFile), end: call.getStart(sourceFile), newText: "await " }];
  const container = containingFunction(call);
  if (container && isConstructor(container)) return [];
  const asyncEdit = container ? makeAsync(container, sourceFile) : undefined;
  if (container && !asyncEdit && !isAsync(container)) return [];
  if (asyncEdit) edits.push(asyncEdit);
  const title = asyncEdit ? "Await the promise and mark the function async" : "Await the promise";
  return [{ title, edits }];
}

function unusedFixes(source: string, fileName: string, diagnostic: FixDiagnostic): QuickFix[] {
  const sourceFile = parse(source, fileName);
  const node = nodeAt(sourceFile, diagnostic.start);
  if (!node) return [];
  const edit = unusedEdit(node, sourceFile);
  if (!edit) return [];
  return [{ title: edit.title, edits: [edit.edit] }];
}

function unreachableFixes(source: string, fileName: string, diagnostic: FixDiagnostic): QuickFix[] {
  const sourceFile = parse(source, fileName);
  const node = nodeAt(sourceFile, diagnostic.start);
  const statement = removableStatement(node);
  if (!statement) return [];
  return [{ title: "Remove unreachable code", edits: [deleteNode(statement)] }];
}

function unusedEdit(node: ts.Node, sourceFile: ts.SourceFile): { title: string; edit: SourceEdit } | undefined {
  let current: ts.Node | undefined = node;
  while (current) {
    if (ts.isVariableDeclaration(current)) {
      if (current.name !== node || !ts.isIdentifier(current.name)) return undefined;
      const list = current.parent;
      if (ts.isVariableDeclarationList(list) && ts.isVariableStatement(list.parent)) {
        if (list.declarations.length === 1) return { title: "Remove unused variable", edit: deleteNode(list.parent) };
        const edit = removeListItem(sourceFile, list.declarations, current);
        if (edit) return { title: "Remove unused variable", edit };
      }
    }
    if (ts.isParameter(current)) {
      if (current.name !== node) return undefined;
      const edit = removeListItem(sourceFile, current.parent.parameters, current);
      if (edit) return { title: "Remove unused parameter", edit };
    }
    if (ts.isImportSpecifier(current)) {
      const edit = removeImportSpecifier(current, sourceFile);
      if (edit) return { title: "Remove unused import", edit };
    }
    if (ts.isImportClause(current) && current.name && (!node || current.name === node || node.parent === current)) {
      if (!current.namedBindings && ts.isImportDeclaration(current.parent)) {
        return { title: "Remove unused import", edit: deleteNode(current.parent) };
      }
    }
    if (ts.isNamespaceImport(current) && ts.isImportClause(current.parent) && ts.isImportDeclaration(current.parent.parent)) {
      return { title: "Remove unused import", edit: deleteNode(current.parent.parent) };
    }
    if (ts.isImportDeclaration(current)) return { title: "Remove unused import", edit: deleteNode(current) };
    if (ts.isFunctionLike(current)) return undefined;
    current = current.parent;
  }
  return undefined;
}

function removeImportSpecifier(specifier: ts.ImportSpecifier, sourceFile: ts.SourceFile): SourceEdit | undefined {
  const named = specifier.parent;
  if (!ts.isNamedImports(named) || !ts.isImportClause(named.parent)) return undefined;
  const clause = named.parent;
  const declaration = clause.parent;
  if (!ts.isImportDeclaration(declaration)) return undefined;
  if (named.elements.length === 1 && !clause.name) return deleteNode(declaration);
  if (named.elements.length === 1 && clause.name) {
    return { start: clause.name.getEnd(), end: named.getEnd(), newText: "" };
  }
  return removeListItem(sourceFile, named.elements, specifier);
}

function removeListItem(sourceFile: ts.SourceFile, nodes: readonly ts.Node[], target: ts.Node): SourceEdit | undefined {
  const index = nodes.indexOf(target);
  if (index < 0) return undefined;
  if (nodes.length === 1) return { start: target.getStart(sourceFile), end: target.getEnd(), newText: "" };
  if (index === 0) {
    const next = nodes[1];
    if (!next) return undefined;
    return { start: target.getStart(sourceFile), end: next.getStart(sourceFile), newText: "" };
  }
  const previous = nodes[index - 1];
  if (!previous) return undefined;
  return { start: previous.getEnd(), end: target.getEnd(), newText: "" };
}

function deleteNode(node: ts.Node): SourceEdit {
  return { start: node.getFullStart(), end: node.getEnd(), newText: "" };
}

function findCallAt(sourceFile: ts.SourceFile, start: number): ts.CallExpression | undefined {
  let found: ts.CallExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (found || start < node.getStart(sourceFile) || start >= node.getEnd()) return;
    if (ts.isCallExpression(node) && node.getStart(sourceFile) === start) {
      found = node;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function containingFunction(node: ts.Node): ts.FunctionLikeDeclaration | undefined {
  let current: ts.Node | undefined = node.parent;
  while (current) {
    if (ts.isFunctionLike(current) && hasBody(current)) return current as ts.FunctionLikeDeclaration;
    current = current.parent;
  }
  return undefined;
}

function makeAsync(fn: ts.FunctionLikeDeclaration, sourceFile: ts.SourceFile): SourceEdit | undefined {
  if (isAsync(fn) || isConstructor(fn)) return undefined;
  if ((ts.isMethodDeclaration(fn) || ts.isGetAccessorDeclaration(fn) || ts.isSetAccessorDeclaration(fn)) && fn.name) {
    const start = fn.name.getStart(sourceFile);
    return { start, end: start, newText: "async " };
  }
  if (ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn)) {
    const start = fn.getStart(sourceFile);
    const head = sourceFile.getFullText().slice(start, fn.getEnd());
    const index = /\bfunction\b/.exec(head)?.index;
    if (index === undefined) return undefined;
    return { start: start + index, end: start + index, newText: "async " };
  }
  if (ts.isArrowFunction(fn)) {
    const start = fn.getStart(sourceFile);
    return { start, end: start, newText: "async " };
  }
  return undefined;
}

function isAsync(fn: ts.FunctionLikeDeclaration): boolean {
  return Boolean(ts.canHaveModifiers(fn) && ts.getModifiers(fn)?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword));
}

function isConstructor(fn: ts.FunctionLikeDeclaration): boolean {
  return ts.isConstructorDeclaration(fn);
}

function hasBody(fn: ts.Node): boolean {
  return Boolean((fn as { body?: ts.Node }).body);
}

function removableStatement(node: ts.Node | undefined): ts.Statement | undefined {
  let current = node;
  while (current) {
    if (ts.isStatement(current) && current.parent && (ts.isBlock(current.parent) || ts.isCaseClause(current.parent) || ts.isDefaultClause(current.parent) || ts.isModuleBlock(current.parent))) {
      return current;
    }
    current = current.parent;
  }
  return undefined;
}

function nodeAt(sourceFile: ts.SourceFile, offset: number): ts.Node | undefined {
  function visit(node: ts.Node): ts.Node | undefined {
    if (offset < node.getStart(sourceFile) || offset >= node.getEnd()) return undefined;
    let best: ts.Node | undefined;
    ts.forEachChild(node, (child) => {
      const found = visit(child);
      if (found) best = found;
    });
    return best ?? node;
  }
  return visit(sourceFile);
}

function parse(source: string, fileName: string): ts.SourceFile {
  const kind = fileName.endsWith(".tsx")
    ? ts.ScriptKind.TSX
    : fileName.endsWith(".ts")
      ? ts.ScriptKind.TS
      : fileName.endsWith(".jsx")
        ? ts.ScriptKind.JSX
        : ts.ScriptKind.JS;
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind);
}

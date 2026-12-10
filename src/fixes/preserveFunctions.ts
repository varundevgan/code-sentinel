import * as ts from "typescript";
import { collectPythonFunctions } from "../python/scan";

/** A one-click edit must preserve the functions already present in the file. */
export function removesFunction(source: string, updated: string, fileName: string): boolean {
  const original = functionNames(source, fileName);
  if (original.length === 0) return false;
  const remaining = new Map<string, number>();
  for (const name of functionNames(updated, fileName)) {
    remaining.set(name, (remaining.get(name) ?? 0) + 1);
  }
  for (const name of original) {
    const count = remaining.get(name) ?? 0;
    if (count === 0) return true;
    remaining.set(name, count - 1);
  }
  return false;
}

export function introducesSyntaxErrors(source: string, updated: string, fileName: string): boolean {
  if (/\.pyw?$/i.test(fileName)) return false;
  const count = (text: string) => {
    const file = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false) as ts.SourceFile & {
      parseDiagnostics: readonly ts.Diagnostic[];
    };
    return file.parseDiagnostics.length;
  };
  return count(updated) > count(source);
}

function functionNames(source: string, fileName: string): string[] {
  if (/\.pyw?$/i.test(fileName)) return collectPythonFunctions(source).map((fn) => fn.name);

  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const names: string[] = [];
  const visit = (node: ts.Node, scope: string): void => {
    if (ts.isFunctionLike(node) && "body" in node && node.body) {
      const parent = node.parent;
      const binding = ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) ? parent.name : undefined;
      const name = (binding ?? node.name)?.getText(file) ?? "<anonymous>";
      scope = `${scope}/${name}`;
      names.push(scope);
    } else if (ts.isClassLike(node) && node.name) {
      scope = `${scope}/${node.name.text}`;
    }
    ts.forEachChild(node, (child) => visit(child, scope));
  };
  visit(file, "");
  return names;
}

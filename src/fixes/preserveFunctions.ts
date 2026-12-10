import * as ts from "typescript";
import { collectPythonFunctions } from "../python/scan";

/** A one-click edit must preserve the functions already present in the file. */
export function removesFunction(source: string, updated: string, fileName: string): boolean {
  const original = functions(source, fileName);
  if (original.length === 0) return false;
  const remaining = new Map<string, number>();
  for (const { name } of functions(updated, fileName)) {
    remaining.set(name, (remaining.get(name) ?? 0) + 1);
  }
  for (const { name } of original) {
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

export function spansFunction(source: string, fileName: string, start: number, end: number): boolean {
  return functions(source, fileName).some((fn) => start <= fn.start && fn.end <= end);
}

interface FunctionSpan {
  name: string;
  start: number;
  end: number;
}

function functions(source: string, fileName: string): FunctionSpan[] {
  if (/\.pyw?$/i.test(fileName)) return collectPythonFunctions(source);

  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const spans: FunctionSpan[] = [];
  const visit = (node: ts.Node, scope: string): void => {
    if (ts.isFunctionLike(node) && "body" in node && node.body) {
      const parent = node.parent;
      const binding = ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) ? parent.name : undefined;
      const name = (binding ?? node.name)?.getText(file) ?? "<anonymous>";
      scope = `${scope}/${name}`;
      spans.push({ name: scope, start: node.getStart(file), end: node.getEnd() });
    } else if (ts.isClassLike(node) && node.name) {
      scope = `${scope}/${node.name.text}`;
    }
    ts.forEachChild(node, (child) => visit(child, scope));
  };
  visit(file, "");
  return spans;
}

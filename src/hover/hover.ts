import * as ts from "typescript";
import { MAX_SOURCE_CHARS } from "../limits";
import { withService, type ServiceOptions } from "../analyze/service";
import { fallbackApiUrl, lookupApiDoc, normalizeOwner } from "./builtins";
import { formatPackageMarkdown, lookupPackage } from "./packages";

export interface HoverInfo {
  markdown: string;
  start: number;
  length: number;
  /** The editor already shows the signature, so this card is only a prompt. */
  hintOnly?: boolean;
}

/** Shown when a user function has no JSDoc and no AI summary. The signature is left to VS Code. */
export const SIGNATURE_HINT = "Add a `/** */` comment, or open the AI explanation, for a plain-English summary.";

export function getHover(source: string, fileName: string, offset: number, options: ServiceOptions = {}): HoverInfo | undefined {
  if (source.length > MAX_SOURCE_CHARS || offset < 0 || offset > source.length) return undefined;
  try {
    return withService(source, fileName, options, ({ service, sourceFile, checker, fileName: loadedName }) => {
      const imported = findImportedModule(sourceFile, offset);
      const quick = service.getQuickInfoAtPosition(loadedName, offset);
      const sections: string[] = [];
      let hintOnly = false;

      if (quick) {
        const signature = ts.displayPartsToString(quick.displayParts).trim();
        const documentation = ts.displayPartsToString(quick.documentation).trim();
        const symbolNode = findNodeAt(sourceFile, offset);
        const api = symbolNode ? describeApi(checker, sourceFile, symbolNode, documentation) : undefined;
        const userDocs = api?.fromLibrary ? "" : formatUserDocs(documentation, quick.tags ?? []);

        if (api?.fromLibrary && (api.summary || api.url)) {
          if (api.summary) sections.push(api.summary);
          if (api.url) sections.push(`[Read the docs](${api.url})`);
        } else if (userDocs) {
          sections.push(userDocs);
        } else if (signature && isFunctionSignature(signature, quick.kind)) {
          sections.push(SIGNATURE_HINT);
        }
      }

      if (imported) {
        const doc = lookupPackage(imported.specifier);
        if (doc) sections.push(formatPackageMarkdown(doc));
      }

      const markdown = sections.filter(Boolean).join("\n\n").trim();
      if (!markdown) return undefined;
      const span = quick?.textSpan ?? imported?.span ?? spanOf(findNodeAt(sourceFile, offset));
      if (!span) return undefined;
      hintOnly = sections.length === 1 && sections[0] === SIGNATURE_HINT;
      return { markdown, start: span.start, length: Math.max(1, span.length), hintOnly: hintOnly || undefined };
    });
  } catch {
    return undefined;
  }
}

function describeApi(
  checker: ts.TypeChecker,
  sourceFile: ts.SourceFile,
  node: ts.Node,
  libDocumentation: string,
): { summary?: string; url?: string; fromLibrary: boolean } | undefined {
  const target = ts.isIdentifier(node) ? node : undefined;
  if (!target) return undefined;
  const symbol = checker.getSymbolAtLocation(target);
  const fromLibrary = symbol ? isLibrarySymbol(symbol, sourceFile) : false;
  const qualified = qualifier(checker, target);
  const curated = lookupApiDoc(qualified.name, qualified.owner);
  const url = curated?.url ?? (fromLibrary ? fallbackApiUrl(qualified.name, qualified.owner) : undefined);
  if (!fromLibrary && !curated) return undefined;
  const summary = curated?.summary ?? (fromLibrary ? firstSentence(libDocumentation) : undefined);
  if (!summary && !url) return undefined;
  return { summary, url, fromLibrary: fromLibrary || Boolean(curated) };
}

function qualifier(checker: ts.TypeChecker, node: ts.Identifier): { name: string; owner?: string } {
  const parent = node.parent;
  if (parent && ts.isPropertyAccessExpression(parent) && parent.name === node) {
    const apparent = checker.getApparentType(checker.getTypeAtLocation(parent.expression));
    return { name: node.text, owner: ownerOf(apparent) ?? textOwner(parent.expression) };
  }
  return { name: node.text };
}

function textOwner(expression: ts.Expression): string | undefined {
  if (ts.isIdentifier(expression) && (expression.text === "document" || expression.text === "console" || expression.text === "Math" || expression.text === "JSON")) {
    return expression.text === "console" ? "Console" : expression.text;
  }
  return undefined;
}

function ownerOf(type: ts.Type): string | undefined {
  const symbol = type.getSymbol() ?? type.aliasSymbol;
  if (symbol) {
    const name = symbol.getName();
    if (name && name !== "__type" && name !== "unknown" && name !== "__object") return normalizeOwner(name);
  }
  if (type.flags & ts.TypeFlags.StringLike) return "String";
  if (type.flags & ts.TypeFlags.NumberLike) return "Number";
  if (type.flags & ts.TypeFlags.BooleanLike) return "Boolean";
  return undefined;
}

function isLibrarySymbol(symbol: ts.Symbol, userFile: ts.SourceFile): boolean {
  return (symbol.getDeclarations() ?? []).some((declaration) => {
    const file = declaration.getSourceFile();
    return file.isDeclarationFile && file !== userFile;
  });
}

function formatUserDocs(documentation: string, tags: readonly ts.JSDocTagInfo[]): string {
  const lines: string[] = [];
  if (documentation) lines.push(documentation, "");
  const params = tags.filter((tag) => tag.name === "param");
  const returns = tags.filter((tag) => tag.name === "returns" || tag.name === "return");
  const throws = tags.filter((tag) => tag.name === "throws");
  const examples = tags.filter((tag) => tag.name === "example");
  const deprecated = tags.find((tag) => tag.name === "deprecated");
  const see = tags.filter((tag) => tag.name === "see");

  if (deprecated) {
    const text = tagText(deprecated);
    lines.push(text ? `**Deprecated:** ${text}` : "**Deprecated.**", "");
  }
  if (params.length > 0) {
    lines.push("**Parameters**", "");
    for (const tag of params) lines.push(`- ${tagText(tag) || "parameter"}`);
    lines.push("");
  }
  for (const tag of returns) {
    lines.push(`**Returns** ${tagText(tag)}`.trim(), "");
  }
  for (const tag of throws) {
    lines.push(`**Throws** ${tagText(tag)}`.trim(), "");
  }
  if (examples.length > 0) {
    lines.push("**Examples**", "");
    for (const tag of examples) {
      const text = tagText(tag);
      if (text) lines.push(fence(text, "js"), "");
    }
  }
  for (const tag of see) {
    const text = tagText(tag);
    if (text) lines.push(text, "");
  }
  return lines.join("\n").trim();
}

function tagText(tag: ts.JSDocTagInfo): string {
  return tag.text ? ts.displayPartsToString(tag.text).trim() : "";
}

function firstSentence(text: string): string | undefined {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return undefined;
  const dot = cleaned.indexOf(". ");
  if (dot >= 40 && dot <= 280) return cleaned.slice(0, dot + 1);
  return cleaned.length > 220 ? `${cleaned.slice(0, 217)}...` : cleaned;
}

function isFunctionSignature(signature: string, kind: string): boolean {
  if (kind === "function" || kind === "local function" || kind === "method" || kind === "constructor" || kind === "getter" || kind === "setter") {
    return true;
  }
  return /^\s*(async\s+)?function\b/.test(signature) || signature.includes("=>");
}

function fence(code: string, language = "typescript"): string {
  const marker = code.includes("```") ? "~~~" : "```";
  return `${marker}${language}\n${code}\n${marker}`;
}

interface Span {
  start: number;
  length: number;
}

function findImportedModule(sourceFile: ts.SourceFile, offset: number): { specifier: string; span: Span } | undefined {
  let found: { specifier: string; span: Span } | undefined;
  const visit = (node: ts.Node): void => {
    if (found || offset < node.getStart(sourceFile) || offset >= node.getEnd()) return;
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
      const spec = node.moduleSpecifier;
      const inSpec = offset >= spec.getStart(sourceFile) && offset < spec.getEnd();
      const inClause = clause ? offset >= clause.getStart(sourceFile) && offset < clause.getEnd() : false;
      if (inSpec || inClause) {
        found = { specifier: spec.text, span: { start: inClause && clause ? clause.getStart(sourceFile) : spec.getStart(sourceFile), length: inClause && clause ? clause.getWidth(sourceFile) : spec.getWidth(sourceFile) } };
        return;
      }
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "require") {
      const arg = node.arguments[0];
      if (arg && ts.isStringLiteral(arg) && offset >= node.getStart(sourceFile) && offset < node.getEnd()) {
        found = { specifier: arg.text, span: { start: arg.getStart(sourceFile), length: arg.getWidth(sourceFile) } };
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}

function findNodeAt(sourceFile: ts.SourceFile, offset: number): ts.Node | undefined {
  function visit(node: ts.Node): ts.Node | undefined {
    if (offset < node.getStart(sourceFile) || offset >= node.getEnd()) return undefined;
    let best: ts.Node = node;
    ts.forEachChild(node, (child) => {
      const found = visit(child);
      if (found) best = found;
    });
    return best;
  }
  return visit(sourceFile);
}

function spanOf(node: ts.Node | undefined): Span | undefined {
  if (!node) return undefined;
  return { start: node.getStart(), length: Math.max(1, node.getWidth()) };
}

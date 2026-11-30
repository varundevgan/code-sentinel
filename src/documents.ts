import * as path from "node:path";
import * as vscode from "vscode";

const EXTENSIONS: Record<string, string> = {
  javascript: ".js",
  javascriptreact: ".jsx",
  typescript: ".ts",
  typescriptreact: ".tsx",
  python: ".py",
};

export const SUPPORTED_SELECTOR: vscode.DocumentSelector = [
  { language: "javascript" },
  { language: "typescript" },
  { language: "javascriptreact" },
  { language: "typescriptreact" },
  { language: "python" },
];

export function isPythonDocument(document: vscode.TextDocument): boolean {
  return document.languageId === "python" && isSupportedDocument(document);
}

export function isSupportedDocument(document: vscode.TextDocument): boolean {
  if (!EXTENSIONS[document.languageId]) return false;
  if (document.uri.scheme !== "file" && document.uri.scheme !== "untitled") return false;
  if (document.uri.scheme === "file") {
    if (document.uri.fsPath.endsWith(".d.ts")) return false;
    const parts = document.uri.fsPath.split(path.sep);
    if (parts.includes("node_modules") || parts.includes("site-packages")) return false;
  }
  return true;
}

export function virtualFileName(document: vscode.TextDocument): string {
  if (document.uri.scheme === "file" && path.extname(document.fileName)) return document.fileName;
  return `${document.fileName}${EXTENSIONS[document.languageId] ?? ".js"}`;
}

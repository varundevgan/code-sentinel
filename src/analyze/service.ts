import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as ts from "typescript";

const ENV_FILE = path.join(os.tmpdir(), "code-sentinel-env.d.ts");
const VIRTUAL_ROOT = path.join(os.tmpdir(), "code-sentinel-virtual");

const textCache = new Map<string, string>();

/**
 * Node and browser names that are real at runtime but are not part of the
 * ES lib we load. DOM APIs are typed as `any` so a browser snippet is not a
 * wall of "cannot find name" errors; project-aware DOM checking is future work.
 */
const ENV_SOURCE = `
declare var process: any;
declare var Buffer: { from(...args: any[]): any; isBuffer(value: any): boolean; alloc(size: number): any; concat(list: any[]): any };
declare function require(moduleName: string): any;
declare var module: { exports: any };
declare var exports: any;
declare var __dirname: string;
declare var __filename: string;
declare var global: any;
declare function setImmediate(callback: (...args: any[]) => void, ...args: any[]): any;
declare function clearImmediate(handle: any): void;
interface Console {
  log(...data: any[]): void;
  info(...data: any[]): void;
  warn(...data: any[]): void;
  error(...data: any[]): void;
  debug(...data: any[]): void;
  trace(...data: any[]): void;
  dir(item?: any, options?: any): void;
  table(tabularData?: any, properties?: readonly string[]): void;
  time(label?: string): void;
  timeEnd(label?: string): void;
  assert(condition?: boolean, ...data: any[]): void;
}
declare var console: Console;
declare function setTimeout(callback: (...args: any[]) => void, delay?: number, ...args: any[]): any;
declare function clearTimeout(handle?: any): void;
declare function setInterval(callback: (...args: any[]) => void, delay?: number, ...args: any[]): any;
declare function clearInterval(handle?: any): void;
declare function fetch(input: any, init?: any): Promise<any>;
declare class AbortController {
  signal: any;
  abort(reason?: any): void;
}
declare var document: any;
declare var window: any;
declare var navigator: any;
declare var localStorage: any;
declare var sessionStorage: any;
`;

export interface ServiceContext {
  service: ts.LanguageService;
  program: ts.Program;
  sourceFile: ts.SourceFile;
  checker: ts.TypeChecker;
  fileName: string;
}

export interface ServiceOptions {
  strict?: boolean;
  libDir?: string;
}

export function normalizeUserFileName(fileName: string): string {
  if (path.isAbsolute(fileName)) return path.normalize(fileName);
  const base = path.basename(fileName) || "file.js";
  return path.join(VIRTUAL_ROOT, base);
}

export function resolveTypeScriptLibDir(explicit?: string): string {
  const candidates: string[] = [];
  if (explicit) candidates.push(explicit);
  candidates.push(path.join(__dirname, "lib"));
  candidates.push(path.join(__dirname, "..", "dist", "lib"));
  candidates.push(path.join(__dirname, "..", "..", "dist", "lib"));
  try {
    const typescriptMain = require.resolve("typescript");
    candidates.push(path.dirname(typescriptMain));
  } catch {
    // The bundled extension resolves libs from dist/lib instead.
  }
  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, "lib.es5.d.ts"))) return candidate;
  }
  throw new Error(
    "Could not find the TypeScript lib directory. Run npm run compile so the lib files are copied next to the extension.",
  );
}

export function withService<T>(source: string, fileName: string, options: ServiceOptions, fn: (ctx: ServiceContext) => T): T {
  const userFile = normalizeUserFileName(fileName);
  const host = new SingleFileHost(source, userFile, options);
  const service = ts.createLanguageService(host);
  try {
    const program = service.getProgram();
    if (!program) throw new Error("TypeScript did not produce a program for this file.");
    const sourceFile = program.getSourceFile(userFile) ?? program.getSourceFiles().find((file) => !file.isDeclarationFile);
    if (!sourceFile) throw new Error("TypeScript did not load the source file.");
    return fn({
      service,
      program,
      sourceFile,
      checker: program.getTypeChecker(),
      fileName: sourceFile.fileName,
    });
  } finally {
    service.dispose();
  }
}

class SingleFileHost implements ts.LanguageServiceHost {
  private readonly libDir: string;
  private readonly options: ts.CompilerOptions;
  private readonly scriptKind: ts.ScriptKind;

  constructor(
    private readonly source: string,
    private readonly userFile: string,
    options: ServiceOptions,
  ) {
    this.libDir = resolveTypeScriptLibDir(options.libDir);
    this.scriptKind = scriptKindFor(userFile);
    const isJs = this.scriptKind === ts.ScriptKind.JS || this.scriptKind === ts.ScriptKind.JSX;
    const strict = Boolean(options.strict) && !isJs;
    this.options = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowJs: true,
      checkJs: true,
      noEmit: true,
      noResolve: true,
      // Passing lib names through the API makes TS 5.8 look for "es2022.d.ts".
      // The host's getDefaultLibFileName points at the real lib.es2022.d.ts instead.
      libReplacement: false,
      strict,
      noImplicitAny: strict,
      strictNullChecks: strict,
      noUnusedLocals: true,
      noImplicitReturns: !isJs,
      allowUnreachableCode: false,
      allowUnusedLabels: false,
      skipLibCheck: true,
      types: [],
      jsx: this.scriptKind === ts.ScriptKind.JSX || this.scriptKind === ts.ScriptKind.TSX ? ts.JsxEmit.ReactJSX : ts.JsxEmit.None,
      useDefineForClassFields: true,
    };
  }

  getCompilationSettings(): ts.CompilerOptions {
    return this.options;
  }

  getScriptFileNames(): string[] {
    return [this.userFile, ENV_FILE];
  }

  getScriptVersion(): string {
    return "1";
  }

  getScriptKind(fileName: string): ts.ScriptKind {
    if (this.isEnv(fileName)) return ts.ScriptKind.TS;
    if (this.isUser(fileName)) return this.scriptKind;
    return ts.ScriptKind.TS;
  }

  getScriptSnapshot(fileName: string): ts.IScriptSnapshot | undefined {
    const text = this.readText(fileName);
    return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
  }

  getCurrentDirectory(): string {
    return path.dirname(this.userFile);
  }

  getDefaultLibFileName(): string {
    return path.join(this.libDir, "lib.es2022.d.ts");
  }

  fileExists(fileName: string): boolean {
    return this.isUser(fileName) || this.isEnv(fileName) || this.isLib(fileName);
  }

  readFile(fileName: string): string | undefined {
    return this.readText(fileName);
  }

  readDirectory(): string[] {
    return [];
  }

  getDirectories(): string[] {
    return [];
  }

  directoryExists(directory: string): boolean {
    return path.normalize(directory) === path.normalize(this.libDir);
  }

  useCaseSensitiveFileNames(): boolean {
    return true;
  }

  private readText(fileName: string): string | undefined {
    if (this.isUser(fileName)) return this.source;
    if (this.isEnv(fileName)) return ENV_SOURCE;
    if (!this.isLib(fileName)) return undefined;
    const normalized = path.normalize(fileName);
    const cached = textCache.get(normalized);
    if (cached !== undefined) return cached;
    if (!fs.existsSync(normalized)) return undefined;
    const text = fs.readFileSync(normalized, "utf8");
    textCache.set(normalized, text);
    return text;
  }

  private isUser(fileName: string): boolean {
    return path.normalize(fileName) === path.normalize(this.userFile);
  }

  private isEnv(fileName: string): boolean {
    return path.normalize(fileName) === path.normalize(ENV_FILE);
  }

  private isLib(fileName: string): boolean {
    const normalized = path.normalize(fileName);
    const relative = path.relative(this.libDir, normalized);
    return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative) && relative.endsWith(".d.ts");
  }
}

function scriptKindFor(fileName: string): ts.ScriptKind {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (lower.endsWith(".ts") || lower.endsWith(".mts") || lower.endsWith(".cts")) return ts.ScriptKind.TS;
  if (lower.endsWith(".jsx")) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

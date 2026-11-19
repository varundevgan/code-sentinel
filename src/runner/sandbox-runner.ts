import * as vm from "node:vm";
import type { Encoded } from "./codec";
import { SANDBOX_PRELUDE } from "./prelude";
import type { RawOutcome, RunnerRequest } from "./protocol";

/**
 * Child process entry. The extension host spawns this file with
 * ELECTRON_RUN_AS_NODE=1 because process.execPath is Electron inside VS Code.
 * The vm is a convenience boundary for accidents (no require, no process), not
 * a security sandbox. Do not run untrusted code here.
 */
async function main(): Promise<void> {
  const raw = await readStdin();
  let request: RunnerRequest;
  try {
    request = JSON.parse(raw) as RunnerRequest;
  } catch {
    write({ type: "fatal", message: "Invalid runner request." });
    process.exit(1);
  }

  for (const testCase of request.cases) {
    const outcome = await runCase(request.code, request.pick, testCase.args, request.perCaseTimeoutMs);
    write({ type: "case", id: testCase.id, outcome });
  }
  write({ type: "done" });
  process.exit(0);
}

function runCase(code: string, pick: string, args: Encoded[], timeoutMs: number): Promise<RawOutcome> {
  const sandbox = createSandbox();
  const context = vm.createContext(sandbox);
  let script: vm.Script;
  try {
    script = new vm.Script(buildProgram(code, pick, args), { filename: "code-sentinel-sandbox.js" });
  } catch (error) {
    return Promise.resolve({ kind: "load-error", error: encodeThrown(error), durationMs: 0 });
  }

  const started = Date.now();
  try {
    script.runInContext(context, { timeout: timeoutMs });
  } catch (error) {
    const durationMs = Date.now() - started;
    if (isTimeout(error)) return Promise.resolve({ kind: "timeout", durationMs });
    return Promise.resolve({ kind: "load-error", error: encodeThrown(error), durationMs });
  }

  return new Promise((resolve) => {
    const finish = (): void => {
      const durationMs = Date.now() - started;
      const done = sandbox.__cs_done;
      if (done === "return") resolve({ kind: "return", value: sandbox.__cs_value as Encoded | undefined, durationMs });
      else if (done === "throw") resolve({ kind: "throw", error: sandbox.__cs_error as Encoded | undefined, durationMs });
      else if (done === "load") resolve({ kind: "load-error", error: sandbox.__cs_error as Encoded | undefined, durationMs });
      else resolve({ kind: "timeout", durationMs });
    };
    if (sandbox.__cs_done) {
      finish();
      return;
    }
    const timer = setInterval(() => {
      if (sandbox.__cs_done || Date.now() - started >= timeoutMs) {
        clearInterval(timer);
        finish();
      }
    }, 10);
  });
}

function buildProgram(code: string, pick: string, args: Encoded[]): string {
  const argsLiteral = JSON.stringify(JSON.stringify(args));
  return [
    '"use strict";',
    SANDBOX_PRELUDE,
    code,
    "globalThis.__cs_done = undefined;",
    "try {",
    `  globalThis.__cs_pick = (${pick});`,
    "} catch (error) {",
    "  globalThis.__cs_done = 'load';",
    "  globalThis.__cs_error = __cs_encode(error);",
    "}",
    "if (!globalThis.__cs_done) {",
    `  var __cs_args = JSON.parse(${argsLiteral}).map(__cs_decode);`,
    "  try {",
    "    if (typeof globalThis.__cs_pick !== 'function') {",
    "      throw new Error('Code Sentinel could not find a callable function for this target.');",
    "    }",
    "    var __cs_returned = globalThis.__cs_pick.apply(undefined, __cs_args);",
    "    if (__cs_returned && typeof __cs_returned.then === 'function') {",
    "      __cs_returned.then(",
    "        function (value) { globalThis.__cs_value = __cs_encode(value); globalThis.__cs_done = 'return'; },",
    "        function (error) { globalThis.__cs_error = __cs_encode(error); globalThis.__cs_done = 'throw'; }",
    "      );",
    "    } else {",
    "      globalThis.__cs_value = __cs_encode(__cs_returned);",
    "      globalThis.__cs_done = 'return';",
    "    }",
    "  } catch (error) {",
    "    globalThis.__cs_error = __cs_encode(error);",
    "    globalThis.__cs_done = 'throw';",
    "  }",
    "}",
  ].join("\n");
}

function createSandbox(): vm.Context & SandboxFields {
  const sandbox: Record<string, unknown> = {
    Object,
    Array,
    String,
    Number,
    Boolean,
    Math,
    JSON,
    Date,
    RegExp,
    Error,
    TypeError,
    RangeError,
    SyntaxError,
    ReferenceError,
    URIError,
    EvalError,
    AggregateError,
    Promise,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Symbol,
    Proxy,
    Reflect,
    BigInt,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    encodeURI,
    decodeURI,
    NaN,
    Infinity,
    undefined,
    ArrayBuffer,
    DataView,
    Uint8Array,
    Int8Array,
    Uint8ClampedArray,
    Uint16Array,
    Int16Array,
    Uint32Array,
    Int32Array,
    Float32Array,
    Float64Array,
    Intl,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    structuredClone,
    console: {
      log() {},
      info() {},
      warn() {},
      error() {},
      debug() {},
      trace() {},
      dir() {},
      table() {},
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    Buffer,
    require(name: string) {
      throw new Error(`require("${name}") is not available in the Code Sentinel sandbox.`);
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.global = sandbox;
  return sandbox as vm.Context & SandboxFields;
}

interface SandboxFields {
  __cs_done?: "return" | "throw" | "load";
  __cs_value?: Encoded;
  __cs_error?: Encoded;
  __cs_pick?: unknown;
}

function encodeThrown(error: unknown): Encoded {
  if (error instanceof Error) return { t: "err", name: error.name, message: error.message, stack: error.stack };
  return { t: "err", name: "Error", message: String(error) };
}

function isTimeout(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === "object" &&
      ((error as { code?: string }).code === "ERR_SCRIPT_EXECUTION_TIMEOUT" || /timed out/i.test(String((error as { message?: string }).message))),
  );
}

function write(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function readStdin(): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on("data", (chunk: Buffer | string) => chunks.push(Buffer.from(chunk)));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", reject);
  });
}

main().catch((error: unknown) => {
  write({ type: "fatal", message: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});

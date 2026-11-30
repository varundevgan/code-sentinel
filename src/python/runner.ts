import { spawn } from "node:child_process";
import { encode, formatValue } from "../runner/codec";
import { expectedText, judge } from "../runner/judge";
import type { RawOutcome } from "../runner/protocol";
import type { CaseResult, RunReport, TestCase } from "../types";

const RUNNER_SCRIPT = `
import json, signal, sys, time, traceback

class Timeout(Exception):
    pass

def on_alarm(signum, frame):
    raise Timeout()

signal.signal(signal.SIGALRM, on_alarm)

def jsonable(value):
    if value is None or isinstance(value, (bool, int, str)):
        return value
    if isinstance(value, float):
        if value != value:
            return "NaN"
        if value == float("inf"):
            return "Infinity"
        if value == float("-inf"):
            return "-Infinity"
        return value
    if isinstance(value, (list, tuple)):
        return [jsonable(item) for item in value]
    if isinstance(value, dict):
        return {str(key): jsonable(item) for key, item in value.items()}
    return {"__repr__": repr(value)}

request = json.loads(sys.stdin.read())
namespace = {"__name__": "__code_sentinel__"}
try:
    exec(request["code"], namespace)
except Exception:
    print(json.dumps({"id": "*", "load": traceback.format_exc(limit=2)}))
    sys.exit(0)

fn = namespace.get(request["function"])
timeout = max(0.05, float(request.get("timeoutMs", 2000)) / 1000.0)
for case in request["cases"]:
    started = time.perf_counter()
    signal.setitimer(signal.ITIMER_REAL, timeout)
    try:
        if not callable(fn):
            raise TypeError(request["function"] + " is not a function in this file")
        value = fn(*case["args"])
        signal.setitimer(signal.ITIMER_REAL, 0)
        print(json.dumps({"id": case["id"], "ok": True, "value": jsonable(value), "ms": int((time.perf_counter() - started) * 1000)}))
    except Timeout:
        signal.setitimer(signal.ITIMER_REAL, 0)
        print(json.dumps({"id": case["id"], "timeout": True, "ms": int(timeout * 1000)}))
    except Exception as exc:
        signal.setitimer(signal.ITIMER_REAL, 0)
        print(json.dumps({"id": case["id"], "threw": True, "error": type(exc).__name__ + ": " + str(exc), "ms": int((time.perf_counter() - started) * 1000)}))
    sys.stdout.flush()
`;

export async function executePython(options: {
  code: string;
  functionName: string;
  cases: TestCase[];
  perCaseTimeoutMs: number;
  fileName: string;
  line: number;
  notes: string[];
  command?: string;
}): Promise<RunReport> {
  const started = Date.now();
  const command = options.command?.trim() || "python3";
  const requestCases = options.cases.map((testCase, index) => ({ id: `c${index}`, testCase }));
  const outcomes = await runPython(command, {
    code: options.code,
    function: options.functionName,
    timeoutMs: options.perCaseTimeoutMs,
    cases: requestCases.map((testCase) => ({ id: testCase.id, args: testCase.testCase.args })),
  });
  const notes = [...options.notes];
  if (outcomes.unavailable) notes.unshift(outcomes.unavailable);
  const cases: CaseResult[] = requestCases.map((testCase) => {
    const outcome = outcomes.map.get(testCase.id) ?? outcomes.map.get("*") ?? {
      kind: "timeout" as const,
      durationMs: options.perCaseTimeoutMs,
    };
    const judged = judge(testCase.testCase.assertion, outcome);
    return {
      id: testCase.id,
      status: judged.status,
      origin: testCase.testCase.origin,
      description: testCase.testCase.description,
      args: testCase.testCase.args,
      callText: `${options.functionName}(${testCase.testCase.args.map((arg) => formatValue(arg)).join(", ")})`,
      expectedText: expectedText(testCase.testCase.assertion),
      actualText: judged.actualText,
      errorText: judged.errorText,
      durationMs: outcome.durationMs,
    };
  });
  const failed = cases.filter((testCase) => testCase.status !== "pass").length;
  return {
    functionName: options.functionName,
    fileName: options.fileName,
    line: options.line,
    notes,
    cases,
    passed: cases.length - failed,
    failed,
    durationMs: Date.now() - started,
  };
}

function runPython(command: string, request: { code: string; function: string; timeoutMs: number; cases: Array<{ id: string; args: unknown[] }> }): Promise<{ map: Map<string, RawOutcome>; unavailable?: string }> {
  const total = request.timeoutMs * Math.max(1, request.cases.length) + 1500;
  return new Promise((resolve) => {
    const outcomes = new Map<string, RawOutcome>();
    let settled = false;
    const finish = (unavailable?: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ map: outcomes, unavailable });
    };
    const child = spawn(command, ["-I", "-c", RUNNER_SCRIPT], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    const timer = setTimeout(() => {
      child.kill();
      finish();
    }, total);
    child.on("error", (error: NodeJS.ErrnoException) => {
      const message = error.code === "ENOENT" ? `Python was not found (${command}). Install Python 3, or set codeSentinel.python.command.` : error.message;
      for (const testCase of request.cases) {
        outcomes.set(testCase.id, { kind: "load-error", durationMs: 0, error: encode(new Error(message)) });
      }
      finish(message);
    });
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      let newline = stdout.indexOf("\n");
      while (newline >= 0) {
        const line = stdout.slice(0, newline).trim();
        stdout = stdout.slice(newline + 1);
        if (line) consume(line, outcomes);
        newline = stdout.indexOf("\n");
      }
    });
    child.on("close", () => finish());
    child.stdin.end(JSON.stringify(request));
  });
}

function consume(line: string, outcomes: Map<string, RawOutcome>): void {
  let message: { id?: string; ok?: boolean; value?: unknown; threw?: boolean; error?: string; timeout?: boolean; load?: string; ms?: number };
  try {
    message = JSON.parse(line) as typeof message;
  } catch {
    return;
  }
  if (message.load) {
    outcomes.set("*", { kind: "load-error", durationMs: 0, error: encode(new Error(message.load)) });
    return;
  }
  if (!message.id) return;
  const durationMs = message.ms ?? 0;
  if (message.timeout) {
    outcomes.set(message.id, { kind: "timeout", durationMs });
    return;
  }
  if (message.threw) {
    outcomes.set(message.id, { kind: "throw", durationMs, error: encode(new Error(message.error ?? "error")) });
    return;
  }
  if (message.ok) {
    const value = message.value && typeof message.value === "object" && message.value !== null && "__repr__" in (message.value as object)
      ? (message.value as { __repr__: string }).__repr__
      : message.value;
    outcomes.set(message.id, { kind: "return", durationMs, value: encode(value) });
  }
}

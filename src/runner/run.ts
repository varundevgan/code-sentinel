import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import type { CaseResult, RunReport, TestCase } from "../types";
import { encode, formatValue } from "./codec";
import { expectedText, judge } from "./judge";
import type { RawOutcome, RunnerMessage } from "./protocol";

export interface ExecuteOptions {
  code: string;
  pick: string;
  cases: TestCase[];
  perCaseTimeoutMs: number;
  functionName: string;
  fileName: string;
  line: number;
  notes: string[];
}

export async function executeCases(options: ExecuteOptions): Promise<RunReport> {
  const started = Date.now();
  const requestCases = options.cases.map((testCase, index) => ({
    id: `c${index}`,
    testCase,
    args: testCase.args.map((arg) => encode(arg)),
  }));
  const outcomes = await runInChild({
    code: options.code,
    pick: options.pick,
    perCaseTimeoutMs: options.perCaseTimeoutMs,
    cases: requestCases.map((testCase) => ({ id: testCase.id, args: testCase.args })),
  });

  const cases: CaseResult[] = requestCases.map((testCase) => {
    const outcome = outcomes.get(testCase.id) ?? {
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
    notes: options.notes,
    cases,
    passed: cases.length - failed,
    failed,
    durationMs: Date.now() - started,
  };
}

function runInChild(request: { code: string; pick: string; perCaseTimeoutMs: number; cases: Array<{ id: string; args: ReturnType<typeof encode>[] }> }): Promise<Map<string, RawOutcome>> {
  const launch = resolveRunnerLaunch();
  const totalTimeout = request.perCaseTimeoutMs * Math.max(1, request.cases.length) + 1500;
  return new Promise((resolve) => {
    const child = spawn(launch.command, launch.args, {
      cwd: launch.cwd,
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? "",
        TMPDIR: process.env.TMPDIR ?? "",
      },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });

    const outcomes = new Map<string, RawOutcome>();
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const testCase of request.cases) {
        if (!outcomes.has(testCase.id)) {
          outcomes.set(testCase.id, {
            kind: "timeout",
            durationMs: request.perCaseTimeoutMs,
            error: stderr.trim() ? { t: "err", name: "Error", message: stderr.trim().slice(0, 500) } : undefined,
          });
        }
      }
      resolve(outcomes);
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      let newline = stdout.indexOf("\n");
      while (newline >= 0) {
        const line = stdout.slice(0, newline).trim();
        stdout = stdout.slice(newline + 1);
        if (line) consumeLine(line, outcomes);
        newline = stdout.indexOf("\n");
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-4000);
    });
    child.on("error", (error) => {
      stderr = error.message;
      finish();
    });
    child.on("close", () => finish());

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, totalTimeout);

    child.stdin.write(JSON.stringify(request));
    child.stdin.end();
  });
}

function consumeLine(line: string, outcomes: Map<string, RawOutcome>): void {
  try {
    const message = JSON.parse(line) as RunnerMessage;
    if (message.type === "case") outcomes.set(message.id, message.outcome);
  } catch {
    // Ignore non-JSON lines. The final close handler covers a crashed child.
  }
}

function resolveRunnerLaunch(): { command: string; args: string[]; cwd: string } {
  const candidates = [
    path.join(__dirname, "sandbox-runner.js"),
    path.join(__dirname, "..", "..", "dist", "sandbox-runner.js"),
    path.join(__dirname, "..", "dist", "sandbox-runner.js"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return { command: process.execPath, args: [candidate], cwd: path.dirname(candidate) };
    }
  }
  throw new Error("Could not find dist/sandbox-runner.js. Run npm run compile or npm test first.");
}

import { spawn } from "node:child_process";

export interface SyntaxReport {
  ok: boolean;
  unavailable?: boolean;
  message?: string;
  line?: number;
  column?: number;
}

const SYNTAX_SCRIPT = `
import ast, json, sys
source = sys.stdin.read()
try:
    ast.parse(source)
except SyntaxError as exc:
    print(json.dumps({"ok": False, "message": exc.msg or "Syntax error", "line": exc.lineno or 1, "column": exc.offset or 1}))
else:
    print(json.dumps({"ok": True}))
`;

export function checkPythonSyntax(source: string, command = "python3"): Promise<SyntaxReport> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (report: SyntaxReport): void => {
      if (settled) return;
      settled = true;
      resolve(report);
    };
    const child = spawn(command, ["-I", "-c", SYNTAX_SCRIPT], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      finish({ ok: false, message: "The Python syntax check timed out." });
    }, 5_000);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = `${stderr}${chunk}`.slice(-1000);
    });
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      if (error.code === "ENOENT") {
        finish({
          ok: false,
          unavailable: true,
          message: `Python was not found (${command}). Install Python 3, or set codeSentinel.python.command. Complexity and security checks still ran.`,
        });
        return;
      }
      finish({ ok: false, message: error.message });
    });
    child.on("close", () => {
      clearTimeout(timer);
      const line = stdout.trim().split("\n").at(-1) ?? "";
      try {
        const parsed = JSON.parse(line) as { ok?: boolean; message?: string; line?: number; column?: number };
        finish({
          ok: Boolean(parsed.ok),
          message: parsed.message,
          line: parsed.line,
          column: parsed.column,
        });
      } catch {
        finish({ ok: false, message: stderr.trim() || "Python did not return a syntax result." });
      }
    });
    child.stdin.end(source);
  });
}

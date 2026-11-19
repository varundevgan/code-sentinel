import * as path from "node:path";
import type { RunReport } from "../types";

export function formatRunReport(report: RunReport): string {
  const file = path.basename(report.fileName);
  const lines = [`Code Sentinel — ${report.functionName} (${file}:${report.line + 1})`, ""];
  if (report.notes.length > 0) {
    for (const note of report.notes) lines.push(`- ${note}`);
    lines.push("");
  }
  if (report.cases.length === 0) {
    lines.push("No test cases were produced.");
    return lines.join("\n");
  }

  for (const testCase of report.cases) {
    lines.push(`${label(testCase.status)}  ${testCase.origin}  ${testCase.callText}`);
    if (testCase.description && testCase.description !== testCase.callText) {
      lines.push(`      ${testCase.description}`);
    }
    lines.push(`      expected  ${testCase.expectedText}`);
    if (testCase.actualText !== undefined) lines.push(`      actual    ${testCase.actualText}`);
    if (testCase.errorText !== undefined) lines.push(`      error     ${testCase.errorText}`);
    lines.push(`      ${testCase.durationMs}ms`);
    lines.push("");
  }

  const verb = report.failed === 0 ? "passed" : "finished";
  lines.push(
    `${report.passed} passed, ${report.failed} failed — ${verb} in ${report.durationMs}ms`,
  );
  return lines.join("\n");
}

function label(status: RunReport["cases"][number]["status"]): string {
  switch (status) {
    case "pass":
      return "PASS";
    case "fail":
      return "FAIL";
    case "timeout":
      return "TIME";
    case "error":
      return "ERR ";
  }
}

export function summaryLabel(report: Pick<RunReport, "passed" | "failed" | "cases">): string {
  const total = report.cases.length;
  if (total === 0) return "tests —";
  if (report.failed === 0) return `tests ${report.passed}/${total}`;
  return `tests ${report.passed}/${total}`;
}

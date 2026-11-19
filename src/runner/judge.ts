import type { CaseStatus, TestAssertion } from "../types";
import { decode, encode, formatEncoded } from "./codec";
import { valuesEqual } from "./compare";
import type { RawOutcome } from "./protocol";

export function judge(assertion: TestAssertion, outcome: RawOutcome): {
  status: CaseStatus;
  actualText?: string;
  errorText?: string;
} {
  if (outcome.kind === "timeout") {
    return { status: "timeout", errorText: "Timed out" };
  }
  if (outcome.kind === "load-error") {
    return {
      status: "error",
      errorText: outcome.error ? formatEncoded(outcome.error) : "The function could not be loaded in the sandbox.",
    };
  }
  if (outcome.kind === "throw") {
    const errorText = outcome.error ? formatEncoded(outcome.error) : "Thrown";
    if (assertion.kind === "throws") return { status: "pass", errorText };
    return { status: "fail", errorText };
  }
  const actualText = outcome.value ? formatEncoded(outcome.value) : "undefined";
  if (assertion.kind === "throws") {
    return { status: "fail", actualText, errorText: "Expected the function to throw" };
  }
  if (assertion.kind === "no-throw") return { status: "pass", actualText };
  const actual = outcome.value ? decode(outcome.value) : undefined;
  if (valuesEqual(actual, assertion.expected)) return { status: "pass", actualText };
  return { status: "fail", actualText };
}

export function expectedText(assertion: TestAssertion): string {
  if (assertion.kind === "throws") return "throws";
  if (assertion.kind === "no-throw") return "does not throw";
  return formatEncoded(encode(assertion.expected));
}

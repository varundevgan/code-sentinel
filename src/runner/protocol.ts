import type { Encoded } from "./codec";

export interface RunnerRequest {
  code: string;
  pick: string;
  perCaseTimeoutMs: number;
  cases: Array<{ id: string; args: Encoded[] }>;
}

export interface RawOutcome {
  kind: "return" | "throw" | "timeout" | "load-error";
  value?: Encoded;
  error?: Encoded;
  durationMs: number;
}

export interface RunnerCaseMessage {
  type: "case";
  id: string;
  outcome: RawOutcome;
}

export interface RunnerDoneMessage {
  type: "done";
}

export interface RunnerFatalMessage {
  type: "fatal";
  message: string;
}

export type RunnerMessage = RunnerCaseMessage | RunnerDoneMessage | RunnerFatalMessage;

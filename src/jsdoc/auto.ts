import { createHash } from "node:crypto";
import { MAX_SOURCE_CHARS } from "../limits";
import { renderDoc, type DocDescription, type DocTarget } from "./generate";

/** Hidden tag. The hashes detect a later hand edit and a changed function. */
export const GENERATED_MARK = "@generated code-sentinel";

export interface AutoCandidate {
  key: string;
  target: DocTarget;
  bodyHash: string;
  signatureHash: string;
}

export interface Watch {
  bodyHash: string;
  signatureHash: string;
  /** Set when the signature or body changes after we have seen the function once. */
  dirtyAt?: number;
}

export type AutoDecision =
  | { action: "insert"; candidate: AutoCandidate }
  | { action: "update"; candidate: AutoCandidate; keepProse: boolean }
  | { action: "skip"; reason: "large" | "cursor" | "syntax" | "idle" | "handwritten" | "edited" | "current" };

export function hashText(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

export function candidatesFrom(targets: readonly DocTarget[]): AutoCandidate[] {
  const seen = new Map<string, number>();
  return targets.map((target) => {
    const count = (seen.get(target.name) ?? 0) + 1;
    seen.set(target.name, count);
    return {
      key: count === 1 ? target.name : `${target.name}#${count}`,
      target,
      bodyHash: implementationHash(target),
      signatureHash: signatureHashOf(target),
    };
  });
}

export function noteWatch(previous: Watch | undefined, bodyHash: string, signatureHash: string, now: number): Watch {
  if (!previous) return { bodyHash, signatureHash };
  if (previous.bodyHash === bodyHash && previous.signatureHash === signatureHash) return previous;
  return { bodyHash, signatureHash, dirtyAt: now };
}

export function decideAutoDoc(input: {
  candidate: AutoCandidate;
  watch: Watch | undefined;
  now: number;
  delayMs: number;
  cursor?: number;
  hasSyntaxError: boolean;
  sourceLength: number;
}): AutoDecision {
  if (input.sourceLength > MAX_SOURCE_CHARS) return { action: "skip", reason: "large" };
  const spanStart = input.candidate.target.comment?.start ?? input.candidate.target.insertAt;
  if (input.cursor !== undefined && input.cursor >= spanStart && input.cursor < input.candidate.target.end) {
    return { action: "skip", reason: "cursor" };
  }
  if (input.hasSyntaxError) return { action: "skip", reason: "syntax" };
  if (input.watch?.dirtyAt === undefined || input.now - input.watch.dirtyAt < input.delayMs) {
    return { action: "skip", reason: "idle" };
  }
  const comment = input.candidate.target.comment?.text;
  if (!comment) return { action: "insert", candidate: input.candidate };
  const stamp = readStamp(comment);
  if (!stamp) return { action: "skip", reason: "handwritten" };
  if (stamp.coreHash !== hashText(coreOf(comment))) return { action: "skip", reason: "edited" };
  if (stamp.bodyHash === input.candidate.bodyHash && stamp.signatureHash === input.candidate.signatureHash) {
    return { action: "skip", reason: "current" };
  }
  return { action: "update", candidate: input.candidate, keepProse: stamp.bodyHash === input.candidate.bodyHash };
}

export function commentFor(candidate: AutoCandidate, description?: DocDescription): string {
  return stampComment(renderDoc(candidate.target, description), candidate.bodyHash, candidate.signatureHash);
}

export function proseFromComment(comment: string): DocDescription {
  return comment.includes('"""') || comment.includes("'''") ? pythonProse(coreOf(comment)) : jsdocProse(coreOf(comment));
}

export function stampComment(comment: string, bodyHash: string, signatureHash: string): string {
  const core = `${coreOf(comment).replace(/\s*$/, "")}\n`;
  const mark = `${GENERATED_MARK} c=${hashText(core)} b=${bodyHash} s=${signatureHash}`;
  const python = /\n([ \t]*)("""|''')\s*$/.exec(core);
  if (python?.[1] !== undefined && python[2]) {
    return core.replace(/\n([ \t]*)("""|''')\s*$/, `\n${python[1]}${mark}\n${python[1]}${python[2]}\n`);
  }
  const javascript = /\n([ \t]*)\*\/\s*$/.exec(core);
  const indent = javascript?.[1] ?? "";
  return core.replace(/\n([ \t]*)\*\/\s*$/, `\n${indent}* ${mark}\n${indent}*/\n`);
}

export function readStamp(comment: string): { coreHash: string; bodyHash: string; signatureHash: string } | undefined {
  const match = /@generated code-sentinel c=([0-9a-f]+) b=([0-9a-f]+) s=([0-9a-f]+)/.exec(comment);
  if (!match?.[1] || !match[2] || !match[3]) return undefined;
  return { coreHash: match[1], bodyHash: match[2], signatureHash: match[3] };
}

export function coreOf(comment: string): string {
  return comment.replace(/^[ \t]*\*?[ \t]*@generated code-sentinel c=[0-9a-f]+ b=[0-9a-f]+ s=[0-9a-f]+[ \t]*\r?\n?/m, "");
}

export function overlaps(start: number, end: number, rangeStart: number, rangeEnd: number): boolean {
  return start < rangeEnd && end > rangeStart;
}

function implementationHash(target: DocTarget): string {
  if (target.kind === "python") {
    const newline = target.source.indexOf("\n");
    return hashText(newline < 0 ? "" : target.source.slice(newline));
  }
  const brace = target.source.indexOf("{");
  return hashText(brace < 0 ? target.source : target.source.slice(brace));
}

function signatureHashOf(target: DocTarget): string {
  const params = target.params.map((param) => `${param.rest ? "..." : ""}${param.name}:${param.typeText}${param.optional ? "?" : ""}`).join(",");
  return hashText(`${target.name}|${target.isAsync ? "async" : "sync"}|${target.returnType}|${params}`);
}

function jsdocProse(comment: string): DocDescription {
  const params: Record<string, string> = {};
  let summary = "";
  let returns: string | undefined;
  for (const raw of comment.split(/\r?\n/)) {
    const line = raw.replace(/^\s*\*\s?/, "").replace(/^\s*\/\*\*?/, "").replace(/\*\/\s*$/, "").trim();
    if (!line) continue;
    const param = /^@param\s+(?:\{[^}]*\}\s*)?\[?([A-Za-z_$][\w$]*)\]?\s*(.*)$/.exec(line);
    if (param?.[1]) {
      if (param[2]?.trim()) params[param[1]] = param[2].trim();
      continue;
    }
    const returned = /^@returns?\s+(?:\{[^}]*\}\s*)?(.*)$/.exec(line);
    if (returned) {
      if (returned[1]?.trim()) returns = returned[1].trim();
      continue;
    }
    if (line.startsWith("@")) continue;
    if (!summary) summary = line;
  }
  return { summary: summary || "TODO.", params, returns };
}

function pythonProse(comment: string): DocDescription {
  const params: Record<string, string> = {};
  const lines = comment
    .replace(/"""|'''/g, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith(GENERATED_MARK));
  const summary = lines.find((line) => line !== "Args:" && !line.startsWith("Raises:") && !line.includes(": ")) ?? "TODO.";
  let args = false;
  for (const line of lines) {
    if (line === "Args:") {
      args = true;
      continue;
    }
    if (line.startsWith("Raises:")) args = false;
    if (!args) continue;
    const match = /^([A-Za-z_][\w]*)\s*:\s*(.*)$/.exec(line);
    if (match?.[1] && match[2]) params[match[1]] = match[2];
  }
  return { summary, params };
}

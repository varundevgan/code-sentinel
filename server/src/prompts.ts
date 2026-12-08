/** Server-owned prompts. The client sends a task and fields, never a chat transcript. */

export const TASKS = ["ping", "explain-function", "explain-error", "fix", "tests", "jsdoc"] as const;
export type TaskName = (typeof TASKS)[number];

export class PromptError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 413,
    readonly error: "bad_request" | "payload_too_large" | "unsupported_task",
  ) {
    super(message);
    this.name = "PromptError";
  }
}

export interface BuiltPrompt {
  task: TaskName;
  temperature: number;
  maxTokens: number;
  messages: Array<{ role: "system" | "user"; content: string }>;
}

const TASK_TOKENS: Record<TaskName, number> = {
  ping: 16,
  "explain-function": 800,
  "explain-error": 400,
  fix: 1200,
  tests: 800,
  jsdoc: 1200,
};

const EXPLAIN_FUNCTION = `You explain one function in one or two plain sentences for a developer hovering its name.
Return JSON only: {"summary":"..."}
Do not repeat the source. Do not mention that you are a model.`;

const EXPLAIN_ERROR = `You explain one underlined error or warning to a programmer who may not know the rule name.
Use simple words. Say why the code is wrong, then how to fix it.
Write at most four short sentences.
Return JSON only: {"summary":"..."}
Do not mention that you are a model.`;

const FIX = `You fix one diagnostic in a source file.
Return JSON only: {"start":0,"end":0,"replacement":"new text"}
start and end are absolute character offsets in the full file. replacement is the text that replaces source.slice(start, end).
Change only what the diagnostic requires. Keep the rest of the file untouched.
Do not include markdown fences.`;

const TESTS_JS = `You write executable test cases for one JavaScript function.
Return JSON only, with this shape:
{"cases":[{"args":[...],"expected":0,"expectThrow":false,"description":"short reason"}]}
Rules:
- Produce 4 to 6 cases.
- args is an array of JSON values (numbers, strings, booleans, null, arrays, objects).
- Cover typical inputs and edges such as 0, negatives, and empty strings or arrays when those match the parameters.
- Include "expected" only when the source makes the return value obvious. JSON null is a real expected value, so omit the key when you do not know.
- Set expectThrow to true when the function should throw, and omit expected in that case.
- Keep descriptions short.`;

const TESTS_PY = `You write test cases for one Python function. Return JSON only: {"cases":[{"args":[],"expected":0,"expectThrow":false,"description":"why"}]}. args are JSON values. Omit expected when the return value is not obvious.`;

const JSDOC = `You write short documentation for functions.
Return JSON only, with this shape:
{"functions":[{"name":"exact name","summary":"One sentence.","params":[{"name":"param","description":"short"}],"returns":"short"}]}
Use the exact function names. Describe only the parameters you are given. Keep every description to one sentence.`;

const PING = "Reply with the single word ok.";

export function buildPrompt(task: string, input: unknown, maxInputChars: number, maxOutputTokens: number): BuiltPrompt {
  if (!isTask(task)) throw new PromptError("That task is not one of Code Sentinel's AI features.", 400, "unsupported_task");
  const built = render(task, input);
  const combined = built.system.length + built.user.length;
  if (combined > maxInputChars) throw new PromptError("That code is too long for the free AI tier.", 413, "payload_too_large");
  return {
    task,
    temperature: task === "explain-error" ? 0.2 : 0,
    maxTokens: Math.min(TASK_TOKENS[task], maxOutputTokens),
    messages: [
      { role: "system", content: built.system },
      { role: "user", content: built.user },
    ],
  };
}

function render(task: TaskName, input: unknown): { system: string; user: string } {
  const record = asRecord(input);
  if (task === "ping") {
    if (record && Object.keys(record).length > 0) throw new PromptError("Ping does not take any input.", 400, "bad_request");
    return { system: PING, user: "Reply with ok" };
  }
  if (!record) throw new PromptError("The task input must be an object.", 400, "bad_request");
  if (task === "explain-function") return { system: EXPLAIN_FUNCTION, user: explainFunction(record) };
  if (task === "explain-error") return { system: EXPLAIN_ERROR, user: explainError(record) };
  if (task === "fix") return { system: FIX, user: fix(record) };
  if (task === "jsdoc") return { system: JSDOC, user: jsdoc(record) };
  const cases = tests(record);
  return { system: cases.language === "python" ? TESTS_PY : TESTS_JS, user: cases.user };
}

function explainFunction(record: Record<string, unknown>): string {
  requireKeys(record, ["name", "body", "hasBody"]);
  const name = shortText(record.name, 200, "name");
  const body = longText(record.body, 12_000, "body");
  if (record.hasBody === false) {
    return `The body of ${name} is not in this file. Explain what a call to it is generally for.\n\n${body}`;
  }
  if (record.hasBody !== true) throw new PromptError("hasBody must be true or false.", 400, "bad_request");
  return `Function ${name}\n\n${body}`;
}

function explainError(record: Record<string, unknown>): string {
  requireKeys(record, ["code", "message", "language", "snippet"]);
  const language = shortText(record.language, 40, "language");
  const code = longText(record.code, 80, "code");
  const message = shortText(record.message, 500, "message");
  const snippet = longText(record.snippet, 2_000, "snippet");
  return [`Language: ${language}`, `Rule: ${code.trim() || "unknown"}`, `Message: ${message}`, "", "Code:", snippet.trim() ? snippet : "(no code)"].join("\n");
}

function fix(record: Record<string, unknown>): string {
  requireKeys(record, ["code", "message", "start", "length", "source", "sliceStart"]);
  const code = shortText(record.code, 80, "code");
  const message = shortText(record.message, 500, "message");
  const start = integer(record.start, "start");
  const length = integer(record.length, "length");
  const sliceStart = integer(record.sliceStart, "sliceStart");
  const source = longText(record.source, 12_000, "source");
  if (start < 0 || length < 0 || sliceStart < 0) throw new PromptError("Offsets must be zero or positive.", 400, "bad_request");
  const localStart = start - sliceStart;
  if (localStart < 0 || localStart + length > source.length) {
    throw new PromptError("The diagnostic is outside the source window.", 400, "bad_request");
  }
  const snippet = source.slice(localStart, localStart + length);
  const note = sliceStart === 0
    ? "The source below is the full file. Offsets are positions in it."
    : `The source below is a slice of a longer file. The slice starts at offset ${sliceStart}. Return absolute offsets in the full file.`;
  return [
    `Diagnostic ${code}: ${message}`,
    `The diagnostic covers offsets [${start}, ${start + length}) and the text ${JSON.stringify(snippet)}.`,
    note,
    "",
    source,
  ].join("\n");
}

function tests(record: Record<string, unknown>): { language: "javascript" | "python"; user: string } {
  requireKeys(record, ["language", "name", "signature", "source", "docs"]);
  const language = record.language === "python" ? "python" : record.language === "javascript" ? "javascript" : "";
  if (!language) throw new PromptError("language must be javascript or python.", 400, "bad_request");
  const name = shortText(record.name, 200, "name");
  const signature = optionalText(record.signature, 500, "signature");
  const docs = optionalText(record.docs, 4_000, "docs");
  const source = longText(record.source, 12_000, "source");
  if (language === "python") {
    return { language, user: [signature, "", docs, "", source].filter((part) => part !== "").join("\n") };
  }
  return { language, user: [`Function ${name}(${signature})`, "", docs, "", source].filter((part) => part !== "").join("\n") };
}

function jsdoc(record: Record<string, unknown>): string {
  requireKeys(record, ["functions"]);
  if (!Array.isArray(record.functions) || record.functions.length < 1 || record.functions.length > 6) {
    throw new PromptError("JSDoc takes 1 to 6 functions.", 400, "bad_request");
  }
  return record.functions
    .map((item) => {
      const fn = asRecord(item);
      if (!fn) throw new PromptError("Each function must be an object.", 400, "bad_request");
      requireKeys(fn, ["name", "params", "source"]);
      const name = shortText(fn.name, 200, "name");
      if (!Array.isArray(fn.params) || fn.params.length > 16) throw new PromptError("A function has too many parameters.", 400, "bad_request");
      const params = fn.params.map((param) => shortText(param, 80, "param"));
      const source = longText(fn.source, 8_000, "source");
      return `${name}(${params.join(", ")})\n${source}`;
    })
    .join("\n\n");
}

function isTask(task: string): task is TaskName {
  return (TASKS as readonly string[]).includes(task);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

function requireKeys(record: Record<string, unknown>, keys: string[]): void {
  const extra = Object.keys(record).filter((key) => !keys.includes(key));
  if (extra.length > 0) throw new PromptError(`Unexpected field: ${extra[0]}.`, 400, "bad_request");
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(record, key)) throw new PromptError(`Missing field: ${key}.`, 400, "bad_request");
  }
}

function shortText(value: unknown, max: number, field: string): string {
  if (typeof value !== "string") throw new PromptError(`${field} must be a string.`, 400, "bad_request");
  const trimmed = value.trim();
  if (!trimmed) throw new PromptError(`${field} is empty.`, 400, "bad_request");
  if (trimmed.length > max) throw new PromptError(`${field} is too long.`, 413, "payload_too_large");
  return trimmed;
}

function optionalText(value: unknown, max: number, field: string): string {
  if (typeof value !== "string") throw new PromptError(`${field} must be a string.`, 400, "bad_request");
  if (value.length > max) throw new PromptError(`${field} is too long.`, 413, "payload_too_large");
  return value.trim();
}

function longText(value: unknown, max: number, field: string): string {
  if (typeof value !== "string") throw new PromptError(`${field} must be a string.`, 400, "bad_request");
  if (value.length > max) throw new PromptError(`${field} is too long.`, 413, "payload_too_large");
  return value;
}

function integer(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value)) throw new PromptError(`${field} must be an integer.`, 400, "bad_request");
  return value;
}

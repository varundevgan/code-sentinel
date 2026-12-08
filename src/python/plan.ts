import { chatCompletionsUrl, chatModelName } from "../ai/endpoint";
import { postFreeTask } from "../ai/freeClient";
import { aiConfigured, aiSourceLabel, usesFreeTier } from "../ai/route";
import type { ExampleCase, TestCase } from "../types";
import type { AiSettings } from "../testgen/ai";
import { errorMessage } from "../util";
import type { PyFunction } from "./scan";

export interface PythonPlan {
  cases: TestCase[];
  notes: string[];
}

export function pythonHeuristic(params: readonly string[], maxCases: number): TestCase[] {
  const limit = Math.max(0, Math.min(20, maxCases));
  if (limit === 0) return [];
  if (params.length === 0) return [{ args: [], assertion: { kind: "no-throw" }, description: "calls the function with no arguments", origin: "heuristic" }];
  const slots = params.map(profile);
  const cases: TestCase[] = [];
  const push = (args: unknown[], description: string): void => {
    if (cases.length >= limit) return;
    const key = JSON.stringify(args);
    if (cases.some((testCase) => JSON.stringify(testCase.args) === key)) return;
    cases.push({ args, assertion: { kind: "no-throw" }, description, origin: "heuristic" });
  };
  push(slots.map((slot) => slot.typical), "typical values");
  push(slots.map((slot) => slot.empty), "empty or zero values");
  slots.forEach((slot, index) => {
    for (const edge of slot.edges) {
      const args = slots.map((item) => item.typical);
      args[index] = edge;
      push(args, `edge: ${params[index]} = ${JSON.stringify(edge)}`);
    }
  });
  return cases;
}

export async function buildPythonPlan(input: {
  fn: PyFunction;
  maxCases: number;
  ai?: AiSettings | null;
  fetchImpl?: typeof fetch;
}): Promise<PythonPlan> {
  const notes = [...input.fn.exampleNotes];
  const examples: TestCase[] = input.fn.examples.map((example: ExampleCase) => ({
    args: example.args,
    assertion: example.assertion,
    description: example.description,
    origin: "example",
  }));
  let generated: TestCase[] = [];
  if (aiConfigured(input.ai)) {
    try {
      generated = await generatePythonCases({
        fn: input.fn,
        settings: input.ai,
        maxCases: input.maxCases,
        fetchImpl: input.fetchImpl,
      });
      notes.push(`Generated ${generated.length} case${generated.length === 1 ? "" : "s"} with ${aiSourceLabel(input.ai)}.`);
    } catch (error) {
      notes.push(`AI generation failed (${errorMessage(error)}). Fell back to heuristic cases.`);
      generated = pythonHeuristic(input.fn.params, input.maxCases);
    }
  } else {
    generated = pythonHeuristic(input.fn.params, input.maxCases);
    notes.push("No AI API key is set, so generated cases only check that the function does not throw.");
  }
  const extra = generated.slice(0, input.maxCases);
  return { cases: [...examples, ...extra].slice(0, 20), notes };
}

async function generatePythonCases(input: { fn: PyFunction; settings: AiSettings; maxCases: number; fetchImpl?: typeof fetch }): Promise<TestCase[]> {
  const fetchImpl = input.fetchImpl ?? fetch;
  if (usesFreeTier(input.settings) && input.settings.free) {
    const result = await postFreeTask({
      serverUrl: input.settings.free.serverUrl,
      installId: input.settings.free.installId,
      task: "tests",
      payload: {
        language: "python",
        name: input.fn.name,
        signature: input.fn.signature,
        source: input.fn.source,
        docs: input.fn.docstring,
      },
      fetchImpl,
      timeoutMs: 20_000,
    });
    return casesFromModelText(result.text, input.maxCases);
  }
  const response = await fetchImpl(chatCompletionsUrl(input.settings.baseUrl), {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${input.settings.apiKey}` },
    body: JSON.stringify({
      model: chatModelName(input.settings.model),
      temperature: 0,
      max_tokens: 800,
      messages: [
        {
          role: "system",
          content: 'You write test cases for one Python function. Return JSON only: {"cases":[{"args":[],"expected":0,"expectThrow":false,"description":"why"}]}. args are JSON values. Omit expected when the return value is not obvious.',
        },
        { role: "user", content: `${input.fn.signature}\n\n${input.fn.docstring}\n\n${input.fn.source}` },
      ],
    }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`AI request failed (${response.status}).`);
  const payload = JSON.parse(body) as { choices?: Array<{ message?: { content?: string } }> };
  const text = payload.choices?.[0]?.message?.content ?? "";
  return casesFromModelText(text, input.maxCases);
}

function casesFromModelText(text: string, maxCases: number): TestCase[] {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const jsonText = fenced?.[1] ?? text;
  const start = jsonText.indexOf("{");
  const end = jsonText.lastIndexOf("}");
  const parsed = JSON.parse(jsonText.slice(start, end + 1)) as { cases?: Array<{ args?: unknown; expected?: unknown; expectThrow?: boolean; description?: string }> };
  const cases: TestCase[] = [];
  for (const item of parsed.cases ?? []) {
    if (!item || !Array.isArray(item.args)) continue;
    const assertion = item.expectThrow ? { kind: "throws" as const } : Object.prototype.hasOwnProperty.call(item, "expected") ? { kind: "equals" as const, expected: item.expected } : { kind: "no-throw" as const };
    cases.push({ args: item.args, assertion, description: item.description?.slice(0, 160) || "generated case", origin: "ai" });
    if (cases.length >= maxCases) break;
  }
  if (cases.length === 0) throw new Error("AI response did not include any usable cases.");
  return cases;
}

function profile(name: string): { typical: unknown; empty: unknown; edges: unknown[] } {
  if (/count|index|num|value|min|max|low|high|size|length|^n$|^i$/i.test(name)) return { typical: 1, empty: 0, edges: [0, -1, 1] };
  if (/flag|enabled|debug/i.test(name)) return { typical: true, empty: false, edges: [true, false] };
  if (/items|values|rows|list|arr/i.test(name)) return { typical: [1], empty: [], edges: [[], [1]] };
  return { typical: "a", empty: "", edges: ["", "a"] };
}

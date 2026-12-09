import type { FunctionTarget, TestCase } from "../types";
import { errorMessage } from "../util";
import { aiConfigured, aiSourceLabel } from "../ai/route";
import { generateAiCases, type AiSettings } from "./ai";
import { generateHeuristicCases } from "./heuristic";
import { encode } from "../runner/codec";

export interface TestPlan {
  cases: TestCase[];
  notes: string[];
}

export async function buildTestPlan(input: {
  target: FunctionTarget;
  fileNotes?: string[];
  maxCases: number;
  ai?: AiSettings | null;
  fetchImpl?: typeof fetch;
}): Promise<TestPlan> {
  const notes = [...(input.fileNotes ?? []), ...input.target.exampleNotes];
  const examples = input.target.examples.map<TestCase>((example) => ({
    args: example.args,
    assertion: example.assertion,
    description: example.description,
    origin: "example",
  }));

  let generated: TestCase[] = [];
  if (aiConfigured(input.ai)) {
    try {
      const ai = await generateAiCases({
        functionName: input.target.name,
        source: input.target.sourceText,
        params: input.target.params,
        jsdoc: input.target.jsdoc,
        settings: input.ai,
        maxCases: input.maxCases,
        fetchImpl: input.fetchImpl,
      });
      generated = ai.cases;
      notes.push(`Generated ${generated.length} case${generated.length === 1 ? "" : "s"} with ${aiSourceLabel(input.ai)}.`);
    } catch (error) {
      notes.push(`AI generation failed (${errorMessage(error)}). Fell back to heuristic cases.`);
      generated = generateHeuristicCases(input.target.params, input.maxCases);
    }
  } else {
    generated = generateHeuristicCases(input.target.params, input.maxCases);
    notes.push("No AI API key is set, so generated cases only check that the function does not throw. Add @example lines, or run Code Sentinel: Set AI API Key, to assert return values.");
  }

  const merged = dedupe([...examples, ...generated]);
  const exampleCases = merged.filter((testCase) => testCase.origin === "example");
  const others = merged.filter((testCase) => testCase.origin !== "example").slice(0, input.maxCases);
  const cases = [...exampleCases, ...others].slice(0, 20);
  if (cases.length === 0) notes.push("No test cases could be generated for this function.");
  return { cases, notes };
}

function dedupe(cases: TestCase[]): TestCase[] {
  const seen = new Set<string>();
  const unique: TestCase[] = [];
  for (const testCase of cases) {
    const key = JSON.stringify({
      args: testCase.args.map((arg) => encode(arg)),
      kind: testCase.assertion.kind,
      expected: testCase.assertion.kind === "equals" ? encode(testCase.assertion.expected) : null,
    });
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(testCase);
  }
  return unique;
}

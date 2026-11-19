import type { ParamInfo, TestCase } from "../types";

/**
 * Builds a small set of edge-case inputs from parameter names and types.
 * The cases only check that the function does not throw. Return values are
 * checked when an @example or an AI provider supplies an expected value.
 */
export function generateHeuristicCases(params: readonly ParamInfo[], maxCases: number): TestCase[] {
  const limit = Math.max(0, Math.min(20, maxCases));
  if (limit === 0) return [];
  if (params.length === 0) {
    return [makeCase([], "calls the function with no arguments")];
  }

  const slots = params.map(profileParam);
  const cases: TestCase[] = [];
  const seen = new Set<string>();
  const push = (args: unknown[], description: string): void => {
    if (cases.length >= limit) return;
    const key = stableKey(args);
    if (seen.has(key)) return;
    seen.add(key);
    cases.push(makeCase(args, description));
  };

  push(combine(slots, "typical"), "typical values");
  push(combine(slots, "empty"), "empty or zero values");

  const required = lastRequiredIndex(params);
  if (required < params.length - 1) {
    push(combine(slots.slice(0, required + 1), "typical"), "omits optional arguments");
  }

  slots.forEach((slot, index) => {
    for (const edge of slot.edges) {
      if (cases.length >= limit) return;
      const args = combine(slots, "typical");
      replaceSlot(args, slots, index, edge);
      const label = slots[index]?.spread ? `${params[index]?.name ?? "args"} spread ${preview(edge)}` : `${params[index]?.name ?? "arg"} = ${preview(edge)}`;
      push(args, `edge: ${label}`);
    }
  });

  return cases;
}

interface Slot {
  spread: boolean;
  typical: unknown;
  empty: unknown;
  edges: unknown[];
}

function profileParam(param: ParamInfo): Slot {
  const kinds = inferKinds(param);
  const edges: unknown[] = [];
  const add = (value: unknown): void => {
    if (!edges.some((existing) => same(existing, value))) edges.push(value);
  };

  if (kinds.has("number")) {
    add(0);
    add(-1);
    add(1);
  }
  if (kinds.has("string")) {
    add("");
    add("a");
    add("hello");
  }
  if (kinds.has("boolean")) {
    add(true);
    add(false);
  }
  if (kinds.has("array")) {
    add([]);
    if (kinds.has("array:number")) {
      add([1]);
      add([0, -1]);
    } else if (kinds.has("array:string")) {
      add(["a"]);
      add(["", "a"]);
    } else {
      add([1]);
    }
  }
  if (kinds.has("object")) add({});
  if (kinds.has("null")) add(null);
  if (param.optional || kinds.has("undefined")) add(undefined);
  if (edges.length === 0) {
    add(0);
    add("");
    add(null);
  }

  if (param.rest) {
    const lists = edges.map((edge) => (Array.isArray(edge) ? edge : edge === undefined ? [] : [edge]));
    return {
      spread: true,
      typical: pick(lists, [1], ["hello"], [true], [1], [{}]) ?? lists[0] ?? [],
      empty: pick(lists, [], [0], [""], [false]) ?? [],
      edges: lists,
    };
  }

  return {
    spread: false,
    typical: pick(edges, 1, "hello", true, [1], {}, "a", 42, false, 0, "", [], null) ?? edges[0],
    empty: pick(edges, 0, "", false, [], {}, null, undefined, -1) ?? edges[0],
    edges,
  };
}

function inferKinds(param: ParamInfo): Set<string> {
  const kinds = new Set<string>();
  const typeText = param.typeText?.trim() ?? "";
  if (typeText) {
    for (const rawPart of splitTopLevel(typeText.toLowerCase(), "|")) {
      const part = rawPart.replace(/^readonly\s+/, "").trim();
      const element = arrayElement(part);
      if (element !== undefined) {
        kinds.add("array");
        if (element.includes("number")) kinds.add("array:number");
        if (element.includes("string")) kinds.add("array:string");
        continue;
      }
      if (/^(?:number|int|float|double|decimal)$/.test(part)) kinds.add("number");
      else if (part.includes("string")) kinds.add("string");
      if (/^(?:boolean|bool)$/.test(part)) kinds.add("boolean");
      if (part === "object" || part.startsWith("record<") || part.includes("{")) kinds.add("object");
      if (part === "null") kinds.add("null");
      if (part === "undefined" || part === "void") kinds.add("undefined");
    }
  }

  if (kinds.size === 0) {
    const lower = param.name.toLowerCase();
    if (/^(is|has|should|can|with)[A-Z0-9_]/.test(param.name) || /^(ok|flag|enabled|disabled)$/.test(lower)) kinds.add("boolean");
    else if (/^(n|i|j|k|x|y|num|count|index|idx|len|length|size|total|amount|age|year|price|qty|quantity|width|height|min|max|limit|offset)$/.test(lower) || /(count|index|length|size|amount|total)$/.test(lower)) {
      kinds.add("number");
    } else if (/^(s|str|text|name|title|msg|message|path|url|id|key|label|email|word|query)$/.test(lower) || /(name|text|message|title|label|string|word)$/.test(lower)) {
      kinds.add("string");
    } else if (/^(arr|array|list|items|values|nums|numbers|entries)$/.test(lower) || /(list|items|array)$/.test(lower)) kinds.add("array");
    else if (/^(obj|object|options|opts|config|props|data|params|settings)$/.test(lower)) kinds.add("object");
  }

  if (param.optional) kinds.add("undefined");
  if (param.rest && !kinds.has("array")) kinds.add("array");
  return kinds;
}

function combine(slots: readonly Slot[], field: "typical" | "empty"): unknown[] {
  const args: unknown[] = [];
  for (const slot of slots) {
    const value = slot[field];
    if (slot.spread) {
      if (Array.isArray(value)) args.push(...value);
    } else {
      args.push(value);
    }
  }
  return args;
}

function replaceSlot(args: unknown[], slots: readonly Slot[], index: number, edge: unknown): void {
  const next = combine(
    slots.map((slot, slotIndex) => (slotIndex === index ? { ...slot, typical: edge } : slot)),
    "typical",
  );
  args.splice(0, args.length, ...next);
}

function lastRequiredIndex(params: readonly ParamInfo[]): number {
  let last = params.length - 1;
  while (last >= 0 && params[last]?.optional && !params[last]?.rest) last -= 1;
  return last;
}

function makeCase(args: unknown[], description: string): TestCase {
  return {
    args,
    assertion: { kind: "no-throw" },
    description,
    origin: "heuristic",
  };
}

function arrayElement(part: string): string | undefined {
  const generic = /^array<\s*([^>]+)\s*>$/.exec(part);
  if (generic?.[1]) return generic[1];
  const suffix = /^(.*)\[\]$/.exec(part);
  if (suffix?.[1] !== undefined) return suffix[1] || "unknown";
  return undefined;
}

function splitTopLevel(input: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of input) {
    if (ch === "<" || ch === "(" || ch === "{" || ch === "[") depth += 1;
    else if (ch === ">" || ch === ")" || ch === "}" || ch === "]") depth = Math.max(0, depth - 1);
    if (ch === separator && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function pick<T>(values: readonly T[], ...preferred: unknown[]): T | undefined {
  for (const candidate of preferred) {
    const found = values.find((value) => same(value, candidate));
    if (found !== undefined || values.some((value) => same(value, candidate))) {
      return values.find((value) => same(value, candidate));
    }
  }
  return values[0];
}

function same(left: unknown, right: unknown): boolean {
  return stableKey([left]) === stableKey([right]);
}

function stableKey(values: unknown[]): string {
  return JSON.stringify(values, (_key, value: unknown) => (value === undefined ? "__undefined__" : value));
}

function preview(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (value === undefined) return "undefined";
  try {
    const text = JSON.stringify(value);
    return text ?? "undefined";
  } catch {
    return String(value);
  }
}

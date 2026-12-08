import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  applyInserts,
  describeWithAi,
  docProgressMessage,
  fileDocResultMessage,
  fileDocSummary,
  planFileDocs,
  renderDoc,
  shouldShowDocProgress,
  type DocDescription,
} from "../src/jsdoc/generate";

const sample = `function classify(count: number, label = "ok"): string {
  if (count === 0) return "empty";
  return label;
}

const loadCount = async () => {
  throw new Error("nope");
};

const format = function (count: number) {
  return count + 1;
};

export function greet(name: string): string {
  return name.trim();
}

export const shout = (name: string) => {
  return name.toUpperCase();
};

export async function loadUser(id: string): Promise<string> {
  return id;
}

export default function main(flag: boolean): void {
  if (!flag) return;
}

class Box {
  id(value: string): string {
    return value;
  }
}

const api = {
  /**
   * Keep this.
   * @returns {number}
   */
  kept(value: number): number {
    return value;
  },
  added(value: string): string {
    return value;
  },
  arrow: (value: string) => value.trim(),
};

/**
 * Already documented.
 * @param {number} value
 * @returns {number}
 */
function already(value: number): number {
  return value + 1;
}

function outer() {
  function inner(value: number) {
    return value + 1;
  }
  return inner(1);
}

function mapNames(items: string[]) {
  return items.map((item) => item.trim());
}
`;

describe("JSDoc for every function", () => {
  it("documents declarations, arrows, expressions, methods, and exports, and skips existing JSDoc", () => {
    const plan = planFileDocs(sample, "sample.ts");
    assert.equal(plan.kind, "javascript");
    assert.equal(plan.skipped, 2);
    assert.deepEqual(
      plan.targets.map((target) => target.name),
      ["classify", "loadCount", "format", "greet", "shout", "loadUser", "main", "Box.id", "added", "arrow", "outer", "inner", "mapNames"],
    );

    const classify = plan.targets[0];
    assert.ok(classify);
    const classifyDoc = renderDoc(classify);
    assert.match(classifyDoc, /@param \{number\} count/);
    assert.match(classifyDoc, /@param \{string\} \[label\]/);
    assert.match(classifyDoc, /@returns \{string\}/);

    const format = plan.targets.find((target) => target.name === "format");
    assert.ok(format);
    assert.match(renderDoc(format), /@param \{number\} count/);
    assert.match(renderDoc(format), /@returns \{number\}/);

    const shout = plan.targets.find((target) => target.name === "shout");
    assert.ok(shout);
    assert.match(renderDoc(shout), /@param \{string\} name/);
    assert.match(renderDoc(shout), /@returns \{string\}/);

    const loader = plan.targets.find((target) => target.name === "loadUser");
    assert.ok(loader);
    const loaderDoc = renderDoc(loader);
    assert.match(loaderDoc, /@async/);
    assert.match(loaderDoc, /@returns \{Promise<string>\}/);

    const method = plan.targets.find((target) => target.name === "Box.id");
    assert.ok(method);
    assert.equal(method.indent, "  ");

    const nested = plan.targets.find((target) => target.name === "inner");
    assert.ok(nested);
    assert.equal(nested.indent, "  ");

    const descriptions = new Map<string, DocDescription>([
      ["greet", { summary: "Say hello.", params: { name: "Who is greeted." }, returns: "The greeting." }],
    ]);
    const edited = applyInserts(
      sample,
      plan.targets.map((target) => ({ at: target.insertAt, text: renderDoc(target, descriptions.get(target.name)) })),
    );
    assert.match(edited, /\/\*\*\n \* Say hello\./);
    assert.match(edited, /Who is greeted\./);
    assert.match(edited, /\/\*\*\n \* Classify\./);
    assert.match(edited, / {2}\/\*\*\n {2} \* Id\./);
    assert.match(edited, / {2}\/\*\*\n {2} \* Inner\./);
    assert.match(edited, / {2}\/\*\*\n {2} \* Arrow\./);
    assert.equal(edited.match(/Keep this/g)?.length, 1);
    assert.equal(edited.match(/Already documented/g)?.length, 1);
    assert.equal(edited.includes("item.trim"), true);
    assert.equal((edited.match(/@param \{string\} item/g) ?? []).length, 0);

    const again = planFileDocs(edited, "sample.ts");
    assert.equal(again.targets.length, 0);
    assert.equal(again.skipped, plan.targets.length + plan.skipped);
  });

  it("puts the comment above an exported default arrow, using only the line indent", () => {
    const source = "export default (id: string) => {\n  return id.trim();\n};\n";
    const plan = planFileDocs(source, "sample.ts");
    assert.deepEqual(plan.targets.map((target) => target.name), ["default"]);
    assert.equal(plan.targets[0]?.indent, "");
    const edited = applyInserts(source, plan.targets.map((target) => ({ at: target.insertAt, text: renderDoc(target) })));
    assert.match(edited, /^\/\*\*\n \* TODO\.\n(?: \*\n)? \* @param \{string\} id\n \* @returns \{string\}\n \*\/\n\nexport default \(id: string\)/);
    assert.equal(edited.includes("export default /**"), false);
    assert.equal(planFileDocs(edited, "sample.ts").targets.length, 0);
  });

  it("documents a JSX component and leaves a commented one alone", () => {
    const source = "export function Hello(name: string) {\n  return <b>{name}</b>;\n}\n\n/**\n * Already documented.\n */\nexport const Bye = (name: string) => {\n  return <i>{name}</i>;\n};\n";
    const plan = planFileDocs(source, "Hello.tsx");
    assert.deepEqual(plan.targets.map((target) => target.name), ["Hello"]);
    assert.equal(plan.skipped, 1);
    const edited = applyInserts(source, [{ at: plan.targets[0]!.insertAt, text: renderDoc(plan.targets[0]!) }]);
    assert.match(edited, /@param \{string\} name/);
    assert.equal(edited.match(/Already documented/g)?.length, 1);
    assert.equal(planFileDocs(edited, "Hello.tsx").targets.length, 0);
  });

  it("plans a Python docstring with the same skip count", () => {
    const source = "def classify(count, label):\n    return label\n\ndef done(value):\n    \"\"\"Already documented.\"\"\"\n    return value\n";
    const plan = planFileDocs(source, "sample.py");
    assert.equal(plan.kind, "python");
    assert.deepEqual(plan.targets.map((target) => target.name), ["classify"]);
    assert.equal(plan.skipped, 1);
    const edited = applyInserts(source, plan.targets.map((target) => ({ at: target.insertAt, text: renderDoc(target) })));
    assert.match(edited, /def classify\(count, label\):\n    """Classify\./);
    assert.equal(planFileDocs(edited, "sample.py").targets.length, 0);
    assert.equal(planFileDocs(edited, "sample.py").skipped, 2);
  });

  it("summarizes added and skipped functions, and falls back when the AI text is missing", () => {
    assert.equal(fileDocSummary(7, 3, "javascript"), "Added JSDoc to 7 functions, skipped 3 that already had docs.");
    assert.equal(fileDocSummary(1, 0, "javascript"), "Added JSDoc to 1 function, skipped 0 that already had docs.");
    assert.equal(fileDocSummary(2, 1, "python"), "Added docstrings to 2 functions, skipped 1 that already had docs.");
    assert.equal(fileDocSummary(1, 1, "python"), "Added docstring to 1 function, skipped 1 that already had docs.");
    assert.equal(fileDocResultMessage({ added: 0, skipped: 0, kind: "javascript" }), "No functions found in this file.");
    assert.equal(
      fileDocResultMessage({ added: 0, skipped: 3, kind: "javascript" }),
      "Every function in this file already has a JSDoc comment.",
    );
    assert.equal(
      fileDocResultMessage({ added: 7, skipped: 3, kind: "javascript", fromAi: 5, hadKey: true }),
      "Added JSDoc to 7 functions, skipped 3 that already had docs. 2 used a template because the AI response was not usable.",
    );
    assert.equal(
      fileDocResultMessage({ added: 7, skipped: 3, kind: "javascript", fromAi: 7, hadKey: true }),
      "Added JSDoc to 7 functions, skipped 3 that already had docs.",
    );
    assert.equal(docProgressMessage(2, 5, "javascript"), "Writing JSDoc (2 of 5)");
    assert.equal(docProgressMessage(1, 2, "python"), "Writing docstrings (1 of 2)");
    assert.equal(shouldShowDocProgress(1, false), false);
    assert.equal(shouldShowDocProgress(6, false), false);
    assert.equal(shouldShowDocProgress(7, false), true);
    assert.equal(shouldShowDocProgress(1, true), true);
    assert.equal(shouldShowDocProgress(0, true), false);
  });

  it("reports one progress step per batch when a file has many functions", async () => {
    const source = Array.from({ length: 7 }, (_, index) => `function fn${index}(value) {\n  return value;\n}\n`).join("\n");
    const targets = planFileDocs(source, "many.js").targets;
    assert.equal(targets.length, 7);
    const batches: Array<[number, number]> = [];
    const fetchImpl: typeof fetch = async () => new Response("{}", { status: 200 });
    const described = await describeWithAi({
      targets,
      settings: { apiKey: "secret", baseUrl: "https://example.test/v1", model: "demo" },
      fetchImpl,
      onBatch: (index, total) => batches.push([index, total]),
    });
    assert.deepEqual(batches, [
      [1, 2],
      [2, 2],
    ]);
    assert.equal(described.size, 0);
    const edited = applyInserts(
      source,
      targets.map((target) => ({ at: target.insertAt, text: renderDoc(target, described.get(target.name)) })),
    );
    assert.equal(planFileDocs(edited, "many.js").targets.length, 0);
    assert.equal(edited.match(/\/\*\*/g)?.length, 7);
  });

  it("contributes the title-bar command for JS, TS, JSX, and TSX", () => {
    const manifest = JSON.parse(readFileSync(path.join(__dirname, "..", "package.json"), "utf8")) as {
      version: string;
      activationEvents: string[];
      contributes: {
        commands: Array<{ command: string; title: string; category?: string; icon?: string }>;
        menus: {
          "editor/title": Array<{ command: string; when: string; group: string }>;
          "editor/context": Array<{ command: string; when: string; group: string }>;
          commandPalette?: Array<{ command: string; when?: string }>;
        };
      };
    };
    assert.equal(manifest.activationEvents.includes("onCommand:codeSentinel.addJsDocToAll"), true);
    const command = manifest.contributes.commands.find((item) => item.command === "codeSentinel.addJsDocToAll");
    assert.ok(command);
    assert.equal(command.title, "Add JSDoc to All Functions");
    assert.equal(command.category, "Code Sentinel");
    assert.equal(command.icon, "$(book)");
    const hidden = manifest.contributes.menus.commandPalette?.find((item) => item.command === "codeSentinel.addJsDocToAll");
    assert.equal(hidden, undefined);

    const title = manifest.contributes.menus["editor/title"].find((item) => item.command === "codeSentinel.addJsDocToAll");
    assert.ok(title);
    assert.match(title.group, /^navigation/);
    for (const language of ["javascript", "typescript", "javascriptreact", "typescriptreact"]) {
      assert.equal(title.when.includes(`resourceLangId == ${language}`), true);
    }

    const context = manifest.contributes.menus["editor/context"].find((item) => item.command === "codeSentinel.addJsDocToAll");
    assert.ok(context);
    assert.match(context.group, /^codeSentinel/);
    for (const language of ["javascript", "typescript", "javascriptreact", "typescriptreact"]) {
      assert.equal(context.when.includes(`editorLangId == ${language}`), true);
    }
  });
});

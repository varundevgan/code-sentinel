import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { applyInserts, describeWithAi, findJsDocTargets, findPythonDocTargets, parseDocBatch, renderDoc, summaryFromName } from "../src/jsdoc/generate";

const sample = `function classify(count, label = "", enabled = false) {
  if (!enabled || count === 0) return "empty";
  return label;
}

const loadCount = async () => {
  throw new Error("nope");
};

class Box {
  id(value) {
    return value;
  }
}

/**
 * Already documented.
 * @returns {number}
 */
function already(value) {
  return value + 1;
}
`;

describe("JSDoc generation", () => {
  it("turns a camel-case name into a sentence", () => {
    assert.equal(summaryFromName("classify"), "Classify.");
    assert.equal(summaryFromName("loadCount"), "Load count.");
    assert.equal(summaryFromName("Box.id"), "Id.");
  });

  it("writes a template above functions that have no comment and skips the rest", () => {
    const targets = findJsDocTargets(sample, "sample.js");
    const names = targets.map((target) => target.name);
    assert.deepEqual(names, ["classify", "loadCount", "Box.id"]);
    const classify = targets[0];
    assert.ok(classify);
    const comment = renderDoc(classify);
    assert.match(comment, /Classify\./);
    assert.match(comment, /@param \{number\} count/);
    assert.match(comment, /@param \{string\} \[label\]/);
    assert.match(comment, /@param \{boolean\} \[enabled\]/);
    assert.match(comment, /@returns \{string\}/);
    assert.equal(comment.includes("@async"), false);
    assert.equal(comment.includes("@throws"), false);

    const loader = targets.find((target) => target.name === "loadCount");
    assert.ok(loader);
    const loaderComment = renderDoc(loader);
    assert.match(loaderComment, /@async/);
    assert.match(loaderComment, /@throws \{Error\}/);
    assert.match(loaderComment, /Promise</);

    const method = targets.find((target) => target.name === "Box.id");
    assert.ok(method);
    assert.match(method.indent, /^ {2}$/);
    const edited = applyInserts(sample, targets.map((target) => ({ at: target.insertAt, text: renderDoc(target) })));
    assert.match(edited, /\/\*\*\n \* Classify\./);
    assert.match(edited, / {2}\/\*\*\n {2} \* Id\./);
    assert.equal(edited.match(/Already documented/g)?.length, 1);
  });

  it("uses an AI description when the batch is valid and the template when it is not", async () => {
    const targets = findJsDocTargets("function classify(count) {\n  return count;\n}\n", "sample.js");
    assert.equal(targets.length, 1);
    const good = parseDocBatch(
      '```json\n{"functions":[{"name":"classify","summary":"Group a count.","params":[{"name":"count","description":"How many."}],"returns":"The count."}]}\n```',
      ["classify"],
    );
    const comment = renderDoc(targets[0]!, good.get("classify"));
    assert.match(comment, /Group a count\./);
    assert.match(comment, /How many\./);
    assert.match(comment, /The count\./);
    assert.throws(() => parseDocBatch('{"functions":[]}', ["classify"]), /usable function/);

    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      return new Response("nope", { status: 500, statusText: "Error" });
    };
    const described = await describeWithAi({
      targets,
      settings: { apiKey: "secret", baseUrl: "https://example.test/v1", model: "demo" },
      fetchImpl,
    });
    assert.equal(calls, 1);
    assert.equal(described.size, 0);
    assert.match(renderDoc(targets[0]!, described.get("classify")), /Classify\./);
  });

  it("writes a Python docstring above a function that has none", () => {
    const source = "def classify(count, label):\n    return label\n\ndef done(value):\n    \"\"\"Already documented.\"\"\"\n    return value\n";
    const targets = findPythonDocTargets(source);
    assert.deepEqual(targets.map((target) => target.name), ["classify"]);
    const edited = applyInserts(source, targets.map((target) => ({ at: target.insertAt, text: renderDoc(target) })));
    assert.match(edited, /def classify\(count, label\):\n    """Classify\./);
    assert.match(edited, /count: The count\./);
    assert.equal(edited.match(/Already documented/g)?.length, 1);
  });
});

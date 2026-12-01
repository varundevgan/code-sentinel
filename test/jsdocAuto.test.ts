import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { candidatesFrom, commentFor, coreOf, decideAutoDoc, hashText, noteWatch, proseFromComment, readStamp, type Watch } from "../src/jsdoc/auto";
import { findTrackedDocTargets } from "../src/jsdoc/generate";

const source = `function classify(count) {
  return count == 0 ? "empty" : "full";
}

/**
 * Hand written.
 * @param {number} count
 * @returns {string}
 */
function labeled(count) {
  return String(count);
}
`;

function candidate(name: string, text = source) {
  const found = candidatesFrom(findTrackedDocTargets(text, "sample.js")).find((item) => item.key === name);
  assert.ok(found, name);
  return found;
}

function idleWatch(item: { bodyHash: string; signatureHash: string }, at = 1_000): Watch {
  return noteWatch(noteWatch(undefined, "old", "old", 0), item.bodyHash, item.signatureHash, at);
}

describe("automatic JSDoc", () => {
  it("does not treat the first sight of a function as an edit", () => {
    const item = candidate("classify");
    const seen = noteWatch(undefined, item.bodyHash, item.signatureHash, 5_000);
    assert.equal(seen.dirtyAt, undefined);
    const decision = decideAutoDoc({
      candidate: item,
      watch: seen,
      now: 20_000,
      delayMs: 5_000,
      hasSyntaxError: false,
      sourceLength: source.length,
    });
    assert.equal(decision.action, "skip");
    if (decision.action === "skip") assert.equal(decision.reason, "idle");
  });

  it("inserts only after the function has been idle, and not while the cursor is inside it", () => {
    const item = candidate("classify");
    const watch = idleWatch(item, 1_000);
    const early = decideAutoDoc({
      candidate: item,
      watch,
      now: 2_000,
      delayMs: 5_000,
      hasSyntaxError: false,
      sourceLength: source.length,
    });
    assert.equal(early.action, "skip");
    const ready = decideAutoDoc({
      candidate: item,
      watch,
      now: 7_000,
      delayMs: 5_000,
      hasSyntaxError: false,
      sourceLength: source.length,
    });
    assert.equal(ready.action, "insert");
    const inside = decideAutoDoc({
      candidate: item,
      watch,
      now: 7_000,
      delayMs: 5_000,
      cursor: item.target.insertAt + 2,
      hasSyntaxError: false,
      sourceLength: source.length,
    });
    assert.equal(inside.action, "skip");
    if (inside.action === "skip") assert.equal(inside.reason, "cursor");
    const broken = decideAutoDoc({
      candidate: item,
      watch,
      now: 7_000,
      delayMs: 5_000,
      hasSyntaxError: true,
      sourceLength: source.length,
    });
    assert.equal(broken.action, "skip");
    if (broken.action === "skip") assert.equal(broken.reason, "syntax");
  });

  it("stamps a generated comment and refuses a handwritten or hand-edited one", () => {
    const item = candidate("classify");
    const stamped = commentFor(item);
    const stamp = readStamp(stamped);
    assert.ok(stamp);
    assert.equal(stamp.coreHash, hashText(`${coreOf(stamped).replace(/\s*$/, "")}\n`));
    assert.match(stamped, /@generated code-sentinel/);

    const handwritten = candidate("labeled");
    const leave = decideAutoDoc({
      candidate: handwritten,
      watch: idleWatch(handwritten),
      now: 10_000,
      delayMs: 5_000,
      hasSyntaxError: false,
      sourceLength: source.length,
    });
    assert.equal(leave.action, "skip");
    if (leave.action === "skip") assert.equal(leave.reason, "handwritten");

    const edited = stamped.replace("Classify.", "My own summary.");
    const owned = candidateFromComment(item, edited);
    const rejected = decideAutoDoc({
      candidate: owned,
      watch: idleWatch(owned),
      now: 10_000,
      delayMs: 5_000,
      hasSyntaxError: false,
      sourceLength: edited.length,
    });
    assert.equal(rejected.action, "skip");
    if (rejected.action === "skip") assert.equal(rejected.reason, "edited");
  });

  it("keeps the old summary and syncs the parameter list when only the signature changes", () => {
    const originalSource = "function classify(count) {\n  return count;\n}\n";
    const item = candidate("classify", originalSource);
    const original = commentFor(item, { summary: "Group the count.", params: { count: "How many." }, returns: "The count." });
    const changed = "function classify(count, label) {\n  return count;\n}\n";
    const next = candidate("classify", changed);
    const owned = candidateFromComment(next, original);
    const decision = decideAutoDoc({
      candidate: owned,
      watch: idleWatch(owned),
      now: 10_000,
      delayMs: 5_000,
      hasSyntaxError: false,
      sourceLength: changed.length,
    });
    assert.equal(decision.action, "update");
    if (decision.action !== "update") return;
    assert.equal(decision.keepProse, true);
    const kept = commentFor(next, proseFromComment(original));
    assert.match(kept, /Group the count\./);
    assert.match(kept, /How many\./);
    assert.match(kept, /@param \{any\} label/);
    assert.equal(readStamp(kept)?.coreHash, hashText(`${coreOf(kept).replace(/\s*$/, "")}\n`));
  });

  it("stamps a Python docstring the same way", () => {
    const py = "def classify(count):\n    return count\n";
    const item = candidatesFrom(findTrackedDocTargets(py, "sample.py")).find((entry) => entry.key === "classify");
    assert.ok(item);
    const stamped = commentFor(item, { summary: "Group the count.", params: { count: "How many." } });
    assert.match(stamped, /@generated code-sentinel/);
    assert.equal(readStamp(stamped)?.coreHash, hashText(`${coreOf(stamped).replace(/\s*$/, "")}\n`));
    const edited = stamped.replace("Group the count.", "Mine.");
    const owned = { ...item, target: { ...item.target, comment: { start: 0, end: edited.length, text: edited } } };
    const decision = decideAutoDoc({
      candidate: owned,
      watch: idleWatch(owned),
      now: 10_000,
      delayMs: 5_000,
      hasSyntaxError: false,
      sourceLength: py.length,
    });
    assert.equal(decision.action, "skip");
    if (decision.action === "skip") assert.equal(decision.reason, "edited");
  });
});

function candidateFromComment(item: ReturnType<typeof candidate>, comment: string) {
  return {
    ...item,
    target: {
      ...item.target,
      comment: { start: 0, end: comment.length, text: comment },
    },
  };
}

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { countWords, paceStep, revealWords, WORD_REVEAL_MS } from "../src/hover/pace";
import { renderAiPanel } from "../src/hover/tabs";

const sentence = "Keeps a number in range.";

describe("word by word reveal", () => {
  it("reveals one word per step even when the whole sentence arrives at once", () => {
    const steps: string[] = [];
    let shown = 0;
    while (true) {
      const step = paceStep(sentence, shown);
      if (step.shownWords === shown) break;
      steps.push(step.text);
      shown = step.shownWords;
      if (step.caughtUp) break;
    }
    assert.deepEqual(steps, ["Keeps", "Keeps a", "Keeps a number", "Keeps a number in", sentence]);
    assert.equal(countWords(sentence), 5);
    assert.equal(revealWords(sentence, 1), "Keeps");
    assert.ok(WORD_REVEAL_MS >= 80);
  });

  it("does not jump ahead when more words arrive before the next step", () => {
    const first = paceStep("Keeps a number in range.", 0);
    assert.equal(first.text, "Keeps");
    assert.equal(first.caughtUp, false);
    const second = paceStep("Keeps a number in range.", first.shownWords);
    assert.equal(second.text, "Keeps a");
  });

  it("waits with a cursor and does not show Loading or a seconds counter", () => {
    const waiting = renderAiPanel({ name: "clamp", status: "streaming", summary: "", nonce: "n" });
    assert.match(waiting, /class="caret"/);
    assert.match(waiting, /id="stream"/);
    assert.equal(waiting.includes("Loading"), false);
    assert.equal(/explanation for[\s\S]*\d+s/.test(waiting), false);
    assert.equal(waiting.includes("<button"), false);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { actionState, countSentinelProblems } from "../src/actions/visibility";

describe("file action visibility", () => {
  it("counts only Code Sentinel diagnostics", () => {
    assert.equal(
      countSentinelProblems([
        { source: "Code Sentinel" },
        { source: "Code Sentinel" },
        { source: "eslint" },
        {},
      ]),
      2,
    );
  });

  it("shows the Fix all status text and context key only when there is something to fix", () => {
    const shown = actionState({
      languageId: "javascript",
      problems: 6,
      fixesEnabled: true,
      fixAll: true,
      statusItems: true,
    });
    assert.equal(shown.hasFixable, true);
    assert.equal(shown.fixableText, "$(lightbulb-autofix) 6 fixable");

    const idle = actionState({ ...shownInput(), problems: 0 });
    assert.equal(idle.hasFixable, false);
    assert.equal(idle.fixableText, undefined);
  });

  it("hides Fix all when the feature or the language does not apply", () => {
    assert.equal(actionState({ ...shownInput(), fixesEnabled: false }).hasFixable, false);
    assert.equal(actionState({ ...shownInput(), fixAll: false }).hasFixable, false);
    assert.equal(actionState({ ...shownInput(), languageId: "markdown" }).hasFixable, false);

    const statusOff = actionState({ ...shownInput(), statusItems: false });
    assert.equal(statusOff.hasFixable, true);
    assert.equal(statusOff.fixableText, undefined);
  });
});

function shownInput(): {
  languageId: string;
  problems: number;
  fixesEnabled: boolean;
  fixAll: boolean;
  statusItems: boolean;
} {
  return {
    languageId: "typescript",
    problems: 6,
    fixesEnabled: true,
    fixAll: true,
    statusItems: true,
  };
}

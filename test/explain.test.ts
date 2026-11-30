import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ExplainCache, explainFunction, findExplainTarget, hashFunctionBody, parseExplanation } from "../src/hover/explain";

const source = `function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
const label = "ok";
function run() { return clamp(1, 0, 2); }
`;

function at(name: string): number {
  return source.indexOf(name);
}

describe("AI explain", () => {
  it("finds a declared function and a call to it, and skips plain values", () => {
    const declared = findExplainTarget(source, "sample.js", at("clamp"));
    const called = findExplainTarget(source, "sample.js", source.indexOf("clamp(1"));
    assert.ok(declared);
    assert.ok(called);
    assert.equal(declared.hasBody, true);
    assert.equal(called.hasBody, true);
    assert.equal(declared.body, called.body);
    assert.match(declared.body, /function clamp/);
    assert.equal(findExplainTarget(source, "sample.js", at("label")), undefined);

    const math = findExplainTarget(source, "sample.js", source.indexOf("Math.max") + "Math.".length);
    assert.ok(math);
    assert.equal(math.hasBody, false);
    assert.equal(math.body, "Math.max");
    assert.equal(hashFunctionBody(math.body), hashFunctionBody("Math.max"));
  });

  it("caches a summary by function body and does not send the key again", async () => {
    const secret = "super-secret-key";
    let calls = 0;
    const fetchImpl: typeof fetch = async (_input, init) => {
      calls += 1;
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      assert.equal(auth, `Bearer ${secret}`);
      assert.equal(JSON.stringify(init?.body).includes(secret), false);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"summary":"Keeps a number inside a range."}' } }] }), { status: 200 });
    };
    const target = findExplainTarget(source, "sample.js", at("clamp"));
    assert.ok(target);
    const cache = new ExplainCache();
    const settings = { apiKey: secret, baseUrl: "https://example.test/v1/", model: "demo" };
    const first = await explainFunction({ target, settings, cache, fetchImpl });
    const second = await explainFunction({ target, settings, cache, fetchImpl });
    assert.equal(first, "Keeps a number inside a range.");
    assert.equal(second, first);
    assert.equal(calls, 1);

    const other = findExplainTarget(source, "sample.js", at("run"));
    assert.ok(other);
    await explainFunction({ target: other, settings, cache, fetchImpl });
    assert.equal(calls, 2);
  });

  it("rejects an empty summary and a summary that contains the key", () => {
    assert.equal(parseExplanation('```json\n{"summary":"Adds the numbers."}\n```'), "Adds the numbers.");
    assert.throws(() => parseExplanation('{"summary":"  "}'), /missing a summary/);
    assert.throws(() => parseExplanation('{"summary":"key is super-secret-key"}', "super-secret-key"), /API key/);
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { prepareFile } from "../src/testgen/extract";

describe("prepareFile", () => {
  it("strips types and exports so a TypeScript function can run", () => {
    const source = "export function add(a: number, b: number): number { return a + b; }\n";
    const prepared = prepareFile(source, "math.ts");
    assert.equal(prepared.functions[0]?.name, "add");
    assert.match(prepared.bundle, /function add/);
    assert.doesNotMatch(prepared.bundle, /export /);
    assert.doesNotMatch(prepared.bundle, /: number/);
  });

  it("keeps helper functions and drops imports", () => {
    const source = 'import fs from "fs";\nconst base = 1;\nfunction add(n) { return n + base; }\nconsole.log("boot");\n';
    const prepared = prepareFile(source, "math.js");
    assert.match(prepared.bundle, /function add/);
    assert.match(prepared.bundle, /const base = 1/);
    assert.doesNotMatch(prepared.bundle, /import /);
    assert.doesNotMatch(prepared.bundle, /console\.log/);
    assert.ok(prepared.notes.some((note) => note.includes("import")));
  });

  it("finds class methods and object methods", () => {
    const source = "class Box {\n  add(n) { return n; }\n  static make() { return 1; }\n}\nconst math = {\n  double(n) { return n * 2; }\n};\n";
    const names = prepareFile(source, "box.js").functions.map((fn) => fn.name);
    assert.deepEqual(names.sort(), ["Box.add", "Box.make", "math.double"]);
  });

  it("reads an example attached to a const arrow function", () => {
    const source = "/**\n * @example add(2, 3) // => 5\n */\nconst add = (a, b) => a + b;\n";
    const fn = prepareFile(source, "math.js").functions[0];
    assert.equal(fn?.name, "add");
    assert.equal(fn?.examples.length, 1);
    assert.equal(fn?.lensLine, 0);
  });
});

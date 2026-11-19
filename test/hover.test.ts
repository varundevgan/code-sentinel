import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getHover } from "../src/hover/hover";

describe("hover docs", () => {
  it("shows JSDoc for a user function", () => {
    const source = "/** Add two numbers. */\nfunction add(a, b) { return a + b; }\n";
    const offset = source.indexOf("function add") + "function ".length;
    const hover = getHover(source, "math.js", offset);
    assert.ok(hover);
    assert.match(hover.markdown, /Add two numbers/);
    assert.match(hover.markdown, /add/);
  });

  it("links Array.prototype.map to MDN", () => {
    const source = "const values = [1, 2, 3];\nvalues.map((value) => value + 1);\n";
    const offset = source.lastIndexOf("map");
    const hover = getHover(source, "lists.js", offset);
    assert.ok(hover, "expected a hover for map");
    assert.match(hover.markdown, /new array/i);
    assert.match(hover.markdown, /developer\.mozilla\.org/);
  });

  it("links an npm import to the package", () => {
    const source = 'import express from "express";\n';
    const offset = source.lastIndexOf("express");
    const hover = getHover(source, "server.js", offset);
    assert.ok(hover);
    assert.match(hover.markdown, /express/);
    assert.match(hover.markdown, /npmjs\.com\/package\/express|expressjs\.com/);
  });

  it("links a Node built-in import to the Node docs", () => {
    const source = 'import fs from "node:fs";\n';
    const offset = source.lastIndexOf("fs");
    const hover = getHover(source, "io.js", offset);
    assert.ok(hover);
    assert.match(hover.markdown, /nodejs\.org/);
  });
});

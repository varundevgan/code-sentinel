import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { analyze } from "../src/analyze/analyze";
import { isHighEntropy } from "../src/analyze/security";

function codes(source: string, fileName = "sample.js"): string[] {
  return analyze(source, fileName).diagnostics.map((diagnostic) => diagnostic.code);
}

function withCode(source: string, code: string): string[] {
  return analyze(source, "sample.js").diagnostics.filter((diagnostic) => diagnostic.code === code).map((diagnostic) => diagnostic.message);
}

describe("security checks", () => {
  it("flags eval and new Function", () => {
    const source = "function run(code) { eval(code); return new Function('return 1')(); }\nfunction evaluate(n) { return n; }\n";
    const messages = withCode(source, "security-eval");
    assert.equal(messages.length, 2);
    assert.match(messages[0]!, /eval\(\)/);
    assert.match(messages[1]!, /new Function/);
    assert.equal(codes("function evaluate(n) { return n; }\n").filter((code) => code === "security-eval").length, 0);
  });

  it("flags API-key patterns and high-entropy secrets, not placeholders", () => {
    const source = [
      "const apiKey = 'sk-proj-abcdefghijklmnopqrstuvwxyz0123456789';",
      "const password = 'k3P9aL2mQ8vR4tY7wX1z';",
      "const token = 'changeme';",
      "const label = 'not a secret';",
      "const fromEnv = process.env.API_KEY;",
    ].join("\n");
    const messages = withCode(source, "security-secret");
    assert.equal(messages.length, 2);
    assert.match(messages.join("\n"), /API key or token/);
    assert.match(messages.join("\n"), /high-entropy/);
    assert.equal(isHighEntropy("changeme"), false);
    assert.equal(isHighEntropy("k3P9aL2mQ8vR4tY7wX1z"), true);
  });

  it("flags innerHTML, outerHTML, and document.write", () => {
    const source = "function render(el, html) { el.innerHTML = html; el.outerHTML += html; document.write(html); el.textContent = html; }\n";
    const messages = withCode(source, "security-html");
    assert.equal(messages.length, 3);
    assert.match(messages[0]!, /innerHTML/);
    assert.match(messages[1]!, /outerHTML/);
    assert.match(messages[2]!, /document\.write/);
  });

  it("flags child_process.exec only when the command is concatenated", () => {
    const source = `
      const { exec, execSync } = require("child_process");
      const cp = require("node:child_process");
      function run(name) {
        exec("ls");
        exec("ls " + name);
        exec(\`ls \${name}\`);
        cp.execSync("echo " + name);
        execFile("ls", [name]);
      }
    `;
    const messages = withCode(source, "security-exec");
    assert.equal(messages.length, 3);
    assert.match(messages[0]!, /execFile or spawn/);
  });

  it("recognizes an import of exec and stays off when the check is disabled", () => {
    const source = `import { exec } from "node:child_process";\nexport function run(name: string) { exec("ls " + name); }\n`;
    assert.equal(analyze(source, "sample.ts").diagnostics.filter((diagnostic) => diagnostic.code === "security-exec").length, 1);
    assert.equal(analyze(source, "sample.ts", { security: false }).diagnostics.filter((diagnostic) => diagnostic.code.startsWith("security-")).length, 0);
  });
});

// This folder has its own eslint.config.mjs, so the preset is not used.
// console.log is an error. debugger is not, because the project config does not enable that rule.

function demo() {
  debugger;
  console.log("project config");
}

demo();

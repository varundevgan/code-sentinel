# Code Sentinel

Code Sentinel watches the JavaScript, TypeScript, and Python you are editing and tells you whether it is likely to work. It does not need an ESLint config, a Ruff config, or a `tsconfig.json`. When the project already has an ESLint or Ruff config, that config is used instead of the built-in one.

It adds these things on top of the editor:

- **Live diagnostics** for syntax errors, undefined names, unused locals, unreachable code, `==` where `===` was meant, promises that are never awaited, functions that are too long, too branched, or nested too deeply, and a few common security mistakes. JavaScript and TypeScript also go through ESLint. Python also goes through Ruff. Errors are red, warnings are yellow, and the Problems panel lists them under the source **Code Sentinel**.
- **Formatting** for JavaScript and TypeScript with Prettier, and for Python with Ruff. Format on save stays off until you turn it on.
- **Docs on hover** for your own JSDoc, common built-ins (with an MDN link), and imports (npm, or Node.js docs for built-in modules). The signature line is left to the editor, so it is not shown twice. Hovering a JavaScript or TypeScript function also adds a plain-English summary, using the free AI tier or your own API key. Python hover shows docstrings and docs.python.org links.
- **JSDoc for every function in the file** from the book icon at the top right of the editor, the right-click menu, or **Code Sentinel: Add JSDoc to All Functions**. Functions that already have a comment are skipped. One undo removes the new comments.
- **Quick tests** for the function under the cursor. JavaScript and TypeScript cases come from `@example` tags, an optional OpenAI-compatible model, or a small heuristic, and run in a child process. Python cases come from doctest `>>>` lines, the same kind of model, or a heuristic, and run in `python3`.

A status bar item summarizes the active file: error and warning counts, plus the last test result.

## Try it

Clone the repository, install dependencies, and build:

```bash
git clone https://github.com/varundevgan/code-sentinel.git
cd code-sentinel
npm install
npm run compile
npm test
```

Press **F5** in VS Code or Cursor and choose **Run Code Sentinel**. The Extension Development Host opens `examples/demo.js`.

You should see:

- Yellow and red squiggles, and the same items in the Problems panel under the source **Code Sentinel**. `examples/lint-preset.js` adds an ESLint `debugger` error. `examples/lint_ruff.py` adds a Ruff unused-import warning. Set `codeSentinel.lint.preset` to `react` and open `examples/lint-react.jsx` for the conditional hook. `examples/with-eslint/` and `examples/with-ruff/` use the config in that folder instead of the preset.
- A shield in the status bar, for example `2 errors, 3 warnings`.
- A **Run quick tests** CodeLens above `clamp`, `sum`, and `divide`.
- A short explanation and an MDN link when you hover `map` or `toUpperCase`. With an API key, hovering a function name also shows a one or two sentence summary of what it does.
- Package links when you hover the imports in `examples/imports.js`.

`examples/demo.ts` is the TypeScript version of the same idea.

### Install the packaged extension

From a checkout of https://github.com/varundevgan/code-sentinel:

```bash
npx @vscode/vsce package
code --install-extension code-sentinel-0.2.0.vsix
```

The package includes the ESLint preset dependencies, Prettier, and the Ruff WebAssembly build, so the `.vsix` is larger than the extension script alone. Do not pass `--no-dependencies`, or ESLint, Prettier, and Ruff will be missing from the install.

Then open any `.js`, `.jsx`, `.ts`, or `.tsx` file. The extension id is `varundevgan.code-sentinel`. After it is published, `code --install-extension varundevgan.code-sentinel` installs that release.

## Screenshots

Taken in the Extension Development Host with `examples/demo.js`.

The Problems panel is filled by Code Sentinel. `==`, the unused local, the unreachable `return`, and the floating `fetch` are all marked, and the status bar counts them.

![Diagnostics and the Problems panel](media/diagnostics.png)

`clamp` has three `@example` lines plus heuristic cases. The CodeLens, the inline mark, and the output channel agree: 9 passed.

![Quick tests for clamp](media/tests.png)

## What the checks cover

The analyser builds a TypeScript program for the current file only, with the ES2022 standard library and a small set of Node and browser globals (`process`, `console`, `fetch`, `document`, and friends). DOM APIs are typed loosely so a browser snippet is not a wall of "cannot find name" errors.

On top of the compiler it flags:

| Code | What it means |
| --- | --- |
| `eqeqeq` | `==` or `!=` between values that are not `null` or `undefined`. `value == null` is left alone. |
| `floating-promise` | A call that returns a promise is not awaited, returned, `void`ed, or passed to `.then` / `.catch` / `.finally` / `Promise.all`. |

`import` errors for packages that are not in this file's compilation are hidden. A name that really is missing, such as `notDefined` in the sample, is still reported.

## ESLint

JavaScript and TypeScript files are linted with ESLint 9, which ships with the extension. You do not need the separate VS Code ESLint extension for these diagnostics. The first lint after the editor starts loads ESLint. Later edits reuse that session. Files over 200 KB are skipped, same as the other checks.

Code Sentinel looks for a config from the file's folder up to the workspace root:

- Flat config: `eslint.config.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`
- Legacy config: `.eslintrc`, `.eslintrc.js`, `.eslintrc.cjs`, `.eslintrc.json`, `.eslintrc.yml`, `.eslintrc.yaml`
- An `eslintConfig` key in `package.json`

The nearest config wins. A flat config wins over an eslintrc in the same folder. When one of these exists, it is used as-is, including the plugins it imports. Those plugins are loaded from the project. The built-in preset is not added on top. `examples/with-eslint/sample.js` is the small case: `console.log` is an error and `debugger` is not, because that folder's config only enables `no-console`.

A config written in TypeScript (`eslint.config.ts`) needs the loader the project's ESLint already uses, usually `jiti`. `.js`, `.mjs`, and `.cjs` configs work with the ESLint copy in the extension. If the project has its own ESLint 9 or newer installed, that copy loads a flat config so the config's `eslint` imports match the version the project expects.

Turn the pass off with `codeSentinel.eslint.enabled`. A broken config becomes one warning, and the existing Code Sentinel checks still show.

### Presets

`codeSentinel.lint.preset` chooses the built-in config when the project has no ESLint config:

| Preset | What it checks |
| --- | --- |
| `recommended` (default) | ESLint's recommended rules, plus typescript-eslint recommended rules that do not need type information. |
| `strict` | Recommended, plus `no-var`, `prefer-const`, `curly`, `no-implicit-coercion`, `no-throw-literal`, and stricter `any` and non-null assertions. |
| `react` | Recommended, plus eslint-plugin-react's recommended rules for the modern JSX runtime (React 19, so a component does not need `import React`), `react-hooks/rules-of-hooks`, and `react-hooks/exhaustive-deps`. `react/prop-types` stays off. |

The preset does not turn on rules Code Sentinel already reports itself: unused names, undefined names, unreachable code, `==`, `eval`, and complexity. A project config can still enable those. See the overlap note below.

`examples/lint-preset.js` trips `no-debugger` on Recommended, and `no-var` after you switch the setting to Strict.

### Quick fixes from ESLint

When ESLint provides a fix or a suggestion, the lightbulb offers it. The edit is a normal text edit and can be undone. `codeSentinel.fixes.enabled` turns these off together with the other quick fixes. Fix all applies the automatic ESLint fix, the same edit `eslint --fix` would apply. Suggestions stay on the lightbulb. A suggestion is a choice, and some of them change behavior.

## Ruff

Python files are linted with Ruff 0.17, through the official WebAssembly build (`@astral-sh/ruff-wasm-nodejs`). The extension does not download a platform binary and does not need `ruff` on your PATH. The same package works on every OS. The WebAssembly file is about 10 MB.

Code Sentinel looks from the file's folder up to the workspace root for `ruff.toml`, `.ruff.toml`, or a `[tool.ruff]` table in `pyproject.toml`. That config is passed to Ruff. A relative `extend` is read and merged. `extend-select` and `extend-ignore` are appended. `per-file-ignores` are applied to the file name after the check, because the WebAssembly API lints a string and does not see the path. `examples/with-ruff/` selects only `F401`, so the built-in rules are not added.

When no Ruff config exists, the built-in select is `E`, `F`, `W`, `I`, `UP`, and `B` (pycodestyle, Pyflakes, warnings, isort, pyupgrade, and bugbear), with `E501` (line length) ignored. The target is Python 3.11 and the line length is 100. `examples/lint_ruff.py` has an unused `os` import. The lightbulb can remove it. Fix all applies that removal too, because it is a safe Ruff fix. A fix that can change behavior, such as `== None`, stays on the lightbulb.

Syntax errors from Ruff are red. Unused imports and most style findings are yellow. `codeSentinel.ruff.enabled` turns the pass off. The existing Python syntax, complexity, and security checks still run while `codeSentinel.python.enabled` is on. A config that cannot be parsed is one warning, and the built-in select is used for that file.

User-level Ruff config outside the workspace is not loaded. `per-file-ignores` patterns use `*` within a path segment and `**` across segments.

## Formatting

Code Sentinel formats the languages it already checks, so the separate Prettier extension is optional.

JavaScript and TypeScript, including JSX and TSX, are formatted with Prettier 3, which ships with the extension. Config is discovered the same way the Prettier CLI does it: `.prettierrc`, `.prettierrc.*`, `prettier.config.*`, and a `prettier` key in `package.json`. The nearest config wins. `.editorconfig` fills in indent and line-ending options when the Prettier config does not set them. `.prettierignore` is respected. When the project has its own Prettier 2 or newer installed, that copy is used, so the project's version and plugins stay in charge. Otherwise the copy in the extension is used.

With no Prettier config, Prettier's own defaults apply: print width 80, two-space indents, semicolons, double quotes, trailing commas where the language allows them, and LF line endings.

Python is not formatted with Prettier. Prettier has no official Python parser, and the community plugins are not accurate enough to ship. Python files are formatted with Ruff's formatter, through the same WebAssembly build that lints them. A project `ruff.toml`, `.ruff.toml`, or `[tool.ruff]` table is used, including format options and line length. With no Ruff config, the built-in settings apply: line length 100, spaces, and double quotes.

**Code Sentinel: Format Document** formats the open file with Prettier or Ruff. It does that even when another extension is the default formatter. The command is in the Command Palette, the editor right-click menu, and the editor title bar. **Shift+Alt+F** is VS Code's Format Document. It uses `editor.defaultFormatter`. Until that is set to `varundevgan.code-sentinel`, VS Code may show a formatter picker or run the built-in JavaScript formatter, and the file does not change. After you set the default formatter, Shift+Alt+F and `editor.formatOnSave` use Code Sentinel too.

`codeSentinel.format.enabled` turns formatting off. The command then tells you it is off. `codeSentinel.format.onSave` formats when the file is saved. It is off by default. It stays off while another extension is the default formatter for that language, and the first save in that situation says so. When `editor.formatOnSave` is on and Code Sentinel is already the default formatter, VS Code calls Code Sentinel and the extra save hook does not format a second time. When `editor.formatOnSave` is on but no default formatter is chosen, the Code Sentinel save setting still formats the file.

`examples/format-me.js` is indented loosely and has no Prettier config next to it. `examples/with-prettier/sample.js` picks up single quotes and no semicolons from the `.prettierrc.json` in that folder. `examples/format_me.py` is the Python case.

To try both features, press **F5** and choose **Try formatting and Fix all**. A second window opens, the Extension Development Host, on `examples/format-me.js` and `examples/format_me.py`. In that window, run **Code Sentinel: Format Document**. The spacing changes in the editor. Then run **Code Sentinel: Fix all problems in file**. One undo puts those fixes back. Open `examples/with-prettier/sample.js` in the same window to see a project Prettier config win. Turn on `codeSentinel.format.onSave` in that window and save if you want the format step on save.

Files over 200 KB are left alone. A syntax error is not formatted, and the save still completes. The failure is an error message, and the same text is in the Code Sentinel output channel. If the extension host cannot load Prettier's dynamic import, formatting uses Prettier's standalone build instead. That fallback reads JSON configs, the `prettier` key in `package.json`, and `.editorconfig`.

## One underline for one issue

ESLint, Ruff, and the checks Code Sentinel already had can describe the same problem. When the spans overlap and the codes are in the same family, the ESLint or Ruff diagnostic is dropped and the existing one stays. The families are loose equality, unused names, unreachable code, undefined names, floating promises, complexity, function length, nesting depth, `eval`, HTML sinks, shell commands, hard-coded secrets, and syntax errors. The existing quick fixes for `===`, `await`, unused names, and unreachable code keep working.

An ESLint or Ruff rule that Code Sentinel does not already report is still shown. `no-debugger`, `prefer-const`, and `F401` are examples.

## Explain this error

The lightbulb on a Code Sentinel underline (including one that came from ESLint or Ruff) includes **Explain this error**. It opens the same AI Explanation panel used for function summaries and writes the explanation one word at a time.

The explanation is a few short sentences: why the code is wrong, and how to fix it. With your own API key, the request uses `codeSentinel.ai.baseUrl` and `codeSentinel.ai.model`. The key stays in VS Code Secret Storage. It is not written to `settings.json`. Without a key, the panel uses the free tier. When that limit is reached, it tells you how to add a key. `codeSentinel.explain.enabled` hides the lightbulb item.

## Quick fixes

The lightbulb on a Code Sentinel diagnostic offers an edit you can undo.

| Diagnostic | Fix |
| --- | --- |
| `eqeqeq` | `==` becomes `===`, and `!=` becomes `!==`. `value == null` is not flagged, so it has no fix. |
| `floating-promise` | Inserts `await`. If the surrounding function is not already `async`, the fix adds that keyword too. Constructors are left alone. |
| `TS6133` and the other unused-name codes | Removes an unused variable, a spare declarator, an unused parameter, or an unused import when the shape is unambiguous. |
| `TS7027` | Removes the unreachable statement. |

`codeSentinel.fixes.enabled` turns these off. `examples/demo.js` has one of each: `==`, an unused local, an unreachable `return`, two floating promises, and a missing name. The first four get a lightbulb fix. `notDefined` does not, because guessing a name is not safe.

When `codeSentinel.fixes.ai` is on, the lightbulb also shows **Fix with AI**. Choosing it asks the same OpenAI-compatible endpoint used for test generation when you have saved a key, or the free tier otherwise, and applies the returned edit. Undo puts the code back. The before and after text is written to the Code Sentinel output channel.

### Fix all in file

**Code Sentinel: Fix all problems in file** applies every safe fix in the active file in one step. That includes the Code Sentinel fixes above and the safe ESLint and Ruff fixes. Undo puts them all back. A message says how many were fixed and how many still need a manual edit. Overlapping edits are applied from the top of the file, a Code Sentinel fix wins when a lint fix covers the same span, identical inserts (two `async` keywords on the same function) are kept once, and the file is checked again so a skipped Code Sentinel edit can run after the one that blocked it.

You can start it from any of these places:

- The lightbulb on a Code Sentinel squiggle: **Fix all N Code Sentinel problems in this file**.
- The Source Action menu, and `editor.codeActionsOnSave` with `source.fixAll.codeSentinel`.
- The command palette.
- The shield in the status bar, or the **N problems — Fix all** CodeLens on the first line. Both open a list of every problem in the file. **Fix all** is the first item. Choosing a problem jumps to it.
- The editor title bar button, and the **N fixable** status item next to the shield. Both run Fix all directly. They stay put when you scroll. Each one is hidden when the file has no Code Sentinel problems.

`codeSentinel.fixes.fixAll` turns that off. Safe Ruff fixes are included. Python security and complexity warnings are listed and are not rewritten, because they have no safe automatic edit. An ESLint suggestion is not applied. A Ruff fix that can change behavior is not applied either; the lightbulb still offers it. `examples/format-me.js` shows both: `==` and the extra `!!` cast are fixed together, and the `\a` suggestion is left alone. `examples/format_me.py` removes the unused import. `examples/fix-all.js` is still the short file for the original JavaScript fixes.

**Fix all with AI…** is a separate item. It uses your API key when one is saved, and the free tier otherwise. It writes the suggested edits to the output channel and waits for you to choose Apply. It is not part of the automatic Fix all, and it does not run on save.

## Generate JSDoc

Leave a function alone for about five seconds (`codeSentinel.jsdoc.autoDelayMs`) and Code Sentinel writes a comment above it. Change the function later, pause again, and the comment is updated. The edit is one undo step, so Undo removes the comment Code Sentinel just wrote.

A comment is added only when the function has no syntax error, the cursor is not inside it, and you are not still typing. Callbacks such as `items.map(x => x)` are skipped, and files over 200 KB are skipped. Opening a file does not document every function; a function has to change first.

The free tier, or your own API key when one is saved, writes the sentence. Results are cached by the function body, and one function is sent at a time. If the request fails or the free daily limit is reached, the comment is a template: a sentence from the name (`classify` becomes `Classify.`), `@param` for each parameter, `@returns`, plus `@async` and `@throws` when they apply. A later edit that only adds or removes a parameter keeps the sentences you already have and updates the `@param` list. A change to the function body asks the model for a new sentence through the free tier or a saved key.

Generated comments end with `@generated code-sentinel` and a hash. A handwritten `/** */` comment is never replaced. If you edit a generated comment, the hash no longer matches and Code Sentinel leaves it alone. Python functions get the same treatment, with the tag inside the docstring. A one-line `def f(): return 1` is skipped.

Each function that still has no comment keeps an **Add JSDoc** CodeLens and lightbulb item. **Code Sentinel: Generate JSDoc for all functions** is still in the command palette and the Source Action menu. There is no top-of-file CodeLens for it.

**Code Sentinel: Add JSDoc to All Functions** writes a comment for every function in the open file that does not already have one. The book icon sits in the editor title bar, at the top right, for JavaScript, TypeScript, JSX, TSX, and Python files. The same command is in the Command Palette and the editor right-click menu. It covers function declarations, arrow functions and function expressions assigned to a variable, class methods, constructors, and exported functions, including `export default`. Callbacks such as `items.map(x => x)` are left alone. A JSDoc block or Python docstring that is already there is not replaced. Every insert is applied as one edit, so a single undo removes them together, and the comment uses the function's indentation.

A progress notification runs while the model writes comments, and also for a template pass when the file has more than six undocumented functions. The notification can be cancelled while the model is working, and then the file is left unchanged. When it finishes, a message reports the result, for example `Added JSDoc to 7 functions, skipped 3 that already had docs.`

With your own API key, descriptions come from that provider and are not counted against the free daily cap. Without a key, the free tier writes them until the daily limit is reached. After that, or if a response cannot be used, the comment is a template: a sentence from the name (`classify` becomes `Classify.`), `@param` for each parameter with the name and a type when one can be read from a TypeScript annotation or from how the parameter is used, and `@returns`. `@async` and `@throws` are added when they apply. Python functions in the same command get a docstring instead. If the model response for a function cannot be used, that function keeps the template and the summary says so.

`codeSentinel.jsdoc.mode` is `auto` by default. `manual` keeps the lightbulb, the per-function command, and **Add JSDoc to All Functions**, and does not write on idle. `off` turns JSDoc generation off and hides the title-bar button. `examples/needs-jsdoc.js` is the short file for the whole-file command: `already` has a comment and stays untouched. `examples/auto-jsdoc.js` has one handwritten function, which should stay untouched, and one function with no comment.

The Fix all CodeLens on the first line still scrolls away. `codeSentinel.actions.topCodeLens` hides that lens. The title bar button and the **N fixable** status item stay. `codeSentinel.actions.titleButtons` and `codeSentinel.actions.statusItems` turn those off. The title button only appears for JavaScript, TypeScript, and Python files, and only when the file has Code Sentinel problems.

## Complexity warnings

Code Sentinel measures each function on its own. A nested function is not added to its parent's score.

| Code | What it means |
| --- | --- |
| `complexity-length` | The function spans more lines than `codeSentinel.complexity.maxLines` (default 40). Split it into smaller functions that each do one thing. |
| `complexity-cyclomatic` | Branches, loops, `case` labels, `&&`, `||`, `??`, and ternaries push the score over `codeSentinel.complexity.maxCyclomatic` (default 10). Extract each branch so the function reads as a sequence of steps. |
| `complexity-depth` | `if`, loops, `switch`, and `try` / `catch` nest deeper than `codeSentinel.complexity.maxDepth` (default 4). Return early, or move the inner block into a helper. |

Turn the whole check off with `codeSentinel.complexity.enabled`. `examples/complexity.js` is a short file that trips all three.

## Security checks

These are warnings, not a security audit. Turn them off with `codeSentinel.security.enabled`. `examples/security.js` hits each one.

| Code | What it means |
| --- | --- |
| `security-eval` | `eval` or `new Function` runs a string as code. Call a real function, or parse structured data. |
| `security-secret` | A string matches a common API-key or token shape, or a high-entropy string is assigned to a name containing `key`, `secret`, `token`, or `password`. Placeholders such as `changeme` are left alone. Read the value from the environment or a secret store. |
| `security-html` | An assignment to `innerHTML` or `outerHTML`, or a call to `document.write` / `document.writeln`. Use `textContent`, or sanitize markup before inserting it. |
| `security-exec` | `child_process.exec` or `execSync` (including a binding imported from `child_process`) builds the command with `+` or a template substitution. Pass an argument array to `execFile` or `spawn`. A fixed string such as `exec("ls")` is not flagged. |

## Quick tests

Put the cursor in a function and run **Code Sentinel: Generate & run tests for this function**, or click the CodeLens.

Supported targets are top-level functions, `const` arrow functions, methods on a top-level object, and methods of a named class. The runner strips types, drops imports, and skips top-level calls so merely loading the file does not start a server.

### Examples you write yourself

```js
/**
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 * @example clamp(5, 0, 10) // => 5
 * @example clamp(-2, 0, 10) // => 0
 * @example divide(1, 0) // throws
 */
```

Arguments and expected values must be literals: numbers, strings, booleans, `null`, `undefined`, arrays, and objects. `2 + 3` is not evaluated. `@example` cases always run, in addition to generated ones.

### When the free tier or your key is unavailable

Cases are chosen from the parameter names and from JSDoc or TypeScript types. `count` is exercised with `0`, `-1`, and `1`. `label` is exercised with `""`. `items` is exercised with `[]`. These cases only check that the function does not throw. The output shows the actual return value. This is the fallback when the free tier or your own key does not return usable cases.

### When an API key is set

**Code Sentinel: Set AI API Key** stores the key in VS Code Secret Storage. It is not written to `settings.json`. The command asks for Gemini, OpenAI, or another OpenAI-compatible provider, and can open https://aistudio.google.com/apikey for a free Gemini key. Requests then go to `{baseUrl}/chat/completions` with `Authorization: Bearer …`. The defaults before you pick a provider are `https://api.openai.com/v1` and `gpt-4o-mini`. Gemini uses `https://generativelanguage.googleapis.com/v1beta/openai` and `gemini-3.5-flash-lite`. Your key is not counted against the free daily cap.

If the request fails or the response is not usable JSON, Code Sentinel says so in the output channel and falls back to the heuristic cases. **Code Sentinel: Test AI Connection** sends a short request and reports the HTTP status, the model, and how long it took.

### Explain on hover

Hovering a function, in JavaScript, TypeScript, or Python, shows the docs in the hover and a link, **Open AI Explanation**. VS Code cannot swap the contents of an open hover, so the link does not try to. It opens one side panel, **AI Explanation**, for that function. While the model writes, the explanation appears one word at a time, with a blinking cursor at the end. There is no Loading line and no seconds counter. If the model sends a whole sentence in one chunk, or returns the full text only at the end, the panel still reveals it word by word. The request uses server-sent events (`stream: true`). If a provider rejects streaming, the same request is sent once more without it, and that finished text is still revealed word by word. A short error and a **Retry** button still show when the request fails, and any text already on screen stays there. The same panel is reused and updated in place. Nothing about that request depends on the hover opening again.

The hover itself stays on the docs. `codeSentinel.hover.defaultTab` chooses the order. `explanation` (the default) puts the JSDoc, docstring, or signature hint first. `ai` puts a cached summary first, then the same docs. After a summary has been generated, the next hover includes it inline, so you do not have to open the panel again to read it. The request runs only when you open the panel, including for functions that already have JSDoc. If no response headers arrive within 10 seconds, the panel stops and says `No response from <host> for model <model> - check codeSentinel.ai.model is valid, e.g. gemini-3.5-flash-lite`. Reading the body still waits up to `codeSentinel.ai.timeoutMs` (30 seconds by default). The hover does not wait. The panel shows a blinking cursor until the first word, then reveals the rest one word at a time. A missing API key, a rejected key, a rate limit, and a missing model are each described in the panel. A 404 that names a replacement model shows Google's message, shortened if it is long. The output channel logs the request start, then the HTTP status and duration, or `no HTTP status` when the server never answers. A hang also logs whether `codeSentinel.ai.model` came from user or workspace settings. The request URL is your base URL plus `/chat/completions`, with no extra `/v1`. The model is sent as `gemini-3.5-flash-lite`, without a `models/` prefix. The body matches a quick test: model, temperature, `max_tokens`, and messages. The explanation request also sets `stream` to true. `reasoning_effort` is not sent, because Gemini's OpenAI endpoint hangs on that field until the time limit. Turn the link off with `codeSentinel.hover.explain`.

Each case runs in a fresh `vm` context inside a child process. The parent kills the process when the time limit is hit, so `while (true) {}` cannot hang the editor. The context has the usual built-ins and a `require()` that throws. It is a guard against accidents, not a sandbox you should trust with hostile code.

Results show up in three places: the CodeLens title, an inline mark after the function name, and the **Code Sentinel** output channel. The status bar keeps the pass count for that file until you edit it.

### Save as test file

After a run with at least one passing case, a **Save as test file** CodeLens appears next to **Run quick tests**. The command palette has the same command. It writes the passing cases to `<name>.test.js` beside a JavaScript file, or `<name>.test.ts` beside a TypeScript file. Failing cases are left out. Saving again replaces that function's block and keeps blocks for other functions.

`codeSentinel.testing.framework` chooses the style. The default is `node`:

```js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { clamp } = require("./demo.js");

// code-sentinel:begin clamp
test("inside the range", () => {
  assert.equal(clamp(5, 0, 10), 5);
});
// code-sentinel:end clamp
```

`jest` uses global `expect`. `vitest` imports `expect` and `test` from `vitest`. Objects and arrays use deep equality. Turn the lens off with `codeSentinel.testing.saveToFile`. The source file has to be saved on disk first.

## AI features: free tier vs your own key

Fix with AI, Explain this error, AI hover explanations, AI test generation, and JSDoc work without an API key. Those requests go to Code Sentinel's free server (`codeSentinel.ai.freeServerUrl`, default `https://code-sentinel-api.vercel.app`). The server allows 20 requests per install per day. When 5 or fewer are left, Code Sentinel says so. When the day is used up, a message offers **Add API key** and **Get a Gemini key**.

**Code Sentinel: Set AI API Key** asks which provider you use. Gemini is the first choice and can open https://aistudio.google.com/apikey, where Google issues a free key. Choosing Gemini saves the OpenAI-compatible Gemini base URL and `gemini-3.5-flash-lite`. OpenAI and any other OpenAI-compatible API are the other presets. The key is stored in VS Code Secret Storage and is not written to `settings.json`.

A saved key is used for every AI feature and is not counted against the free daily cap. Requests go to `codeSentinel.ai.baseUrl` with that key. **Code Sentinel: Clear AI API Key** returns you to the free tier. **Code Sentinel: Test AI Connection** checks whichever route is active. On the free tier, that check uses one of the daily requests.

If a free request fails, or the daily cap is reached, test generation falls back to heuristic cases and JSDoc falls back to a template.

The server that holds the operator's Gemini key is in `server/`. Deploy steps are in `server/README.md`. The key is an environment variable on that host. It is not in this repository and it is not in the extension package.

### Privacy

The free server receives an anonymous install id and the code the feature needs:

- The install id is a random UUID created once and stored in the extension's global state. It is not your name, email, or account.
- Hover explanations and JSDoc send the function source. Explain this error sends the rule, the message, and a few lines around the underline. Fix with AI sends the diagnostic and the file text, or a window around the diagnostic when the file is long. Test generation sends that function.
- The server does not receive your API key, the file path, or the workspace name. It builds the prompt itself and only accepts these Code Sentinel tasks, so it is not a general chat endpoint.
- The server sends that prompt to Google Gemini with the operator's API key.
- Counters live in Redis, keyed by the install id and a hash of the IP address, and expire at the end of the UTC day or the rate-limit window. The IP is used only to slow down bursts.

A request made with your own key does not contact the free server. It goes to the provider in `codeSentinel.ai.baseUrl`.

## Configuration

| Setting | Default | What it does |
| --- | --- | --- |
| `codeSentinel.analysis.enabled` | `true` | Live diagnostics. |
| `codeSentinel.analysis.debounceMs` | `400` | Wait after a keystroke before analysing. |
| `codeSentinel.analysis.strict` | `false` | `strictNullChecks` and `noImplicitAny` for TypeScript files. |
| `codeSentinel.lint.preset` | `recommended` | ESLint preset when the project has no ESLint config: `recommended`, `strict`, or `react`. |
| `codeSentinel.eslint.enabled` | `true` | ESLint diagnostics for JavaScript and TypeScript. |
| `codeSentinel.ruff.enabled` | `true` | Ruff diagnostics for Python. |
| `codeSentinel.explain.enabled` | `true` | **Explain this error** on the lightbulb. Uses your key, or the free tier. |
| `codeSentinel.format.enabled` | `true` | Format JavaScript and TypeScript with Prettier, and Python with Ruff. |
| `codeSentinel.format.onSave` | `false` | Format on save with Prettier or Ruff. Off until you turn it on. Skipped when another extension is the default formatter. |
| `codeSentinel.complexity.enabled` | `true` | Length, cyclomatic complexity, and nesting warnings. |
| `codeSentinel.complexity.maxLines` | `40` | Maximum function length. |
| `codeSentinel.complexity.maxCyclomatic` | `10` | Maximum branch score. |
| `codeSentinel.complexity.maxDepth` | `4` | Maximum nesting depth. |
| `codeSentinel.security.enabled` | `true` | `eval`, hard-coded secrets, HTML sinks, and concatenated `exec`. |
| `codeSentinel.fixes.enabled` | `true` | Quick fixes for `===`, `await`, unused names, and unreachable code. |
| `codeSentinel.fixes.ai` | `true` | **Fix with AI**. Uses your key, or the free tier. The edit can be undone. |
| `codeSentinel.fixes.fixAll` | `true` | **Fix all** for safe Code Sentinel, ESLint, and Ruff fixes in the current file. |
| `codeSentinel.jsdoc.mode` | `auto` | `auto` writes JSDoc after idle time. `manual` keeps Add JSDoc and Add JSDoc to All Functions. `off` disables both, including the title-bar button. |
| `codeSentinel.jsdoc.autoDelayMs` | `5000` | How long a function must stay unchanged before automatic JSDoc runs. |
| `codeSentinel.actions.titleButtons` | `true` | Title bar button for Fix all, only when the file has problems. |
| `codeSentinel.actions.statusItems` | `true` | Status bar count, **N fixable**, hidden at zero. |
| `codeSentinel.actions.topCodeLens` | `true` | The Fix all CodeLens on the first line. Per-function Add JSDoc stays either way. |
| `codeSentinel.hover.enabled` | `true` | Hover cards. |
| `codeSentinel.hover.explain` | `true` | Allow **Open AI Explanation**. The request runs in a side panel, not by rebuilding the hover. |
| `codeSentinel.hover.defaultTab` | `explanation` | `explanation` leads with the docs. `ai` leads with a cached summary, then the docs. |
| `codeSentinel.testing.enabled` | `true` | CodeLens and test commands. |
| `codeSentinel.testing.timeoutMs` | `2000` | Per-case time limit. |
| `codeSentinel.testing.maxCases` | `6` | Generated cases. `@example` cases are extra. |
| `codeSentinel.testing.saveToFile` | `true` | **Save as test file** after a run with passing cases. |
| `codeSentinel.testing.framework` | `node` | `node` (node:test/assert), `jest`, or `vitest`. |
| `codeSentinel.statusBar.enabled` | `true` | Status bar summary. |
| `codeSentinel.ai.freeServerUrl` | `https://code-sentinel-api.vercel.app` | Free AI server used when no API key is saved. |
| `codeSentinel.ai.baseUrl` | `https://api.openai.com/v1` | OpenAI-compatible origin used with your own key. |
| `codeSentinel.ai.model` | `gpt-4o-mini` | Model name. Gemini: `gemini-3.5-flash-lite`, without `models/`. |
| `codeSentinel.ai.timeoutMs` | `30000` | How long the panel waits for the response body. Missing headers stop after 10 seconds. |
| `codeSentinel.python.enabled` | `true` | Python syntax, complexity, and security diagnostics. |
| `codeSentinel.python.hover` | `true` | Docstrings and docs.python.org links. |
| `codeSentinel.python.testing` | `true` | Quick tests for top-level Python functions. |
| `codeSentinel.python.complexity` | `true` | Length, cyclomatic complexity, and nesting. |
| `codeSentinel.python.security` | `true` | `eval`, secrets, and concatenated shell commands. |
| `codeSentinel.python.maxLines` | `40` | Maximum Python function length. |
| `codeSentinel.python.maxCyclomatic` | `10` | Maximum Python branch score. |
| `codeSentinel.python.maxDepth` | `4` | Maximum Python nesting depth. |
| `codeSentinel.python.command` | `python3` | Interpreter for syntax checks and quick tests. |

## Development

```bash
npm run compile   # esbuild bundle, copy TypeScript libs, typecheck
npm run watch     # rebuild the bundle on save
npm test          # bundle, then unit tests
npm run package   # compile and produce a .vsix
```

Unit tests cover the analyser, the `@example` parser, the heuristic generator, the AI response parser (with a fake `fetch`), and the sandboxed runner. They do not launch the Extension Development Host.

Layout:

```
src/analyze     TypeScript program host, diagnostics, extra rules
src/lint        ESLint, Ruff, presets, overlap filtering, Explain this error
src/format      Prettier for JavaScript and TypeScript, Ruff format for Python
src/hover       JSDoc formatting, MDN entries, npm and Node links
src/testgen     function extraction, literals, heuristics, AI plan
src/runner      codec, child process, vm prelude
src/ui          diagnostics, hover, CodeLens, status bar, test command
examples        files to open with F5
```

## Limitations

- Analysis is one file at a time. Path aliases, project `types`, and installed `@types` packages are not loaded, so some real type errors stay hidden and some globals are `any`.
- ESLint runs inside the extension host after the existing checks, on the same debounce. The first file can take a moment while ESLint loads. The built-in preset is not type-aware. A project config that sets `parserOptions.project` uses whatever that config already declares.
- Ruff's WebAssembly build does not read a config file by itself. Code Sentinel passes the nearest config, follows a relative `extend`, and applies `per-file-ignores` by file name. A config outside the workspace, or an `extend` Code Sentinel cannot read, is not applied.
- **Code Sentinel: Format Document** is the command that formats the open file. Shift+Alt+F uses whatever `editor.defaultFormatter` is set to.
- Formatting covers JavaScript, TypeScript, JSX, TSX, and Python. Prettier does not format Python here; Ruff does. JSON, CSS, Markdown, and HTML are left alone, because Code Sentinel does not activate for them.
- If Prettier's normal loader fails inside the extension host, the standalone build is used. That path reads JSON configs, `package.json`, and `.editorconfig`. A `prettier.config.js` or YAML config needs the full Prettier module.
- Ruff's WebAssembly diagnostics do not say whether a fix is safe. Fix all applies rules whose autofix is always safe in Ruff 0.17.6, plus unused imports (`F401`) outside `__init__.py`. Other Ruff fixes stay on the lightbulb. That includes fixes that are only sometimes safe, such as removing an `f` prefix or trailing whitespace inside a multiline string, and fixes that can change behavior, such as `== None` or deleting an unused assignment.
- Fix all applies one non-overlapping set of lint edits on top of the Code Sentinel fixes. A lint edit that overlaps another is skipped. Run Fix all again, or use the lightbulb, for the one that was left.
- ESLint suggestions are not part of Fix all. The lightbulb still lists them.
- Explain this error is a short reading of one underline. It is not a patch. Fix with AI is still the action that edits the file.
- Complexity treats `&&`, `||`, and `??` as branches and does not understand early-return refactors for you. It only points at the function that crossed a threshold.
- Security checks are pattern and syntax checks in the current file. They miss secrets that are built at runtime, and they do not model data flow into `exec`.
- A promise saved in a variable and awaited later is still reported. The check is local to the call.
- Quick fixes only cover the shapes listed above. A destructuring pattern or a binding the fixer does not recognise is left for Fix with AI, which still depends on the model returning offsets inside the file.
- The test runner cannot see imported bindings. A function that calls `fs` or `react` will fail in the sandbox even when it is correct in the app.
- Class instance fields (`count = 0`) are not initialised; method-syntax methods are called with a blank instance.
- `@example` expected values are literals only.
- Saved tests import the function by name. A function that is not exported, or that needs constructor arguments, will not run unchanged in the generated file. Only passing cases are written.
- The hover summary is one or two sentences about the function under the name. It is not a proof, and a function whose body is outside the file is explained from the callee name only.
- The child process is isolated from your files, but `vm` is not a security boundary.

## Python

Open a `.py` file. Code Sentinel checks it when `codeSentinel.python.enabled` is on.

Syntax comes from `python3 -I` parsing the file with `ast`. If that executable is missing, the Problems panel says Python was not found and names `codeSentinel.python.command`. Complexity and security checks still run, because they do not need the interpreter.

Complexity uses the same idea as the JavaScript warnings: length, cyclomatic complexity (`if`, `elif`, `for`, `while`, `except`, `case`, `and`, `or`), and indentation depth. Thresholds are `codeSentinel.python.maxLines`, `maxCyclomatic`, and `maxDepth`. A nested function is scored on its own. The message says how to split the function.

Security flags `eval` and `exec`, API-key shapes and high-entropy strings assigned to a key, secret, token, or password name, and `os.system` or `subprocess` with `shell=True` when the command is built with `+` or an f-string. `os.system("ls")` is left alone.

Hover shows the signature and docstring of a function you defined, and a short description plus a [docs.python.org](https://docs.python.org/3/library/functions.html) link for common builtins such as `len` and `range`. Turn that off with `codeSentinel.python.hover`.

**Run quick tests** above a top-level function runs doctest examples, then heuristic or AI cases, in a `python3` child process. Each case has the same timeout as JavaScript tests. A synchronous infinite loop is stopped with `SIGALRM`. If Python is not installed, the output says so instead of failing silently. Methods and nested functions are analysed, but quick tests call top-level functions only, because a nested `def` does not exist until the outer function runs. Loading the file runs its top-level statements. This process is not a sandbox: it can read the filesystem.

`examples/demo.py` has a `clamp` function with doctests.

## Roadmap

- Complexity warnings for length, cyclomatic complexity, and nesting are included. Thresholds are settings.
- The security checks above cover `eval`, hard-coded secrets, HTML sinks, and concatenated `exec`. Deeper taint tracking is still open.
- Quick fixes cover `===`, `await`, unused names, and unreachable code, plus Fix with AI when a key is set. More diagnostics can grow the same list.
- Passing quick tests can be saved as a `node:test`, Jest, or Vitest file. Running that file in the project's own test script is still up to the project.
- Hover can explain a JavaScript or TypeScript function in plain English through the free tier or your own API key, and falls back to JSDoc when that request fails.
- Python diagnostics, hover, and quick tests are included, and Ruff lints the same files. Other languages can follow the same shape. The Python runner is a `python3` process with a timeout, not a filesystem sandbox.
- Project-aware TypeScript: respect `tsconfig.json` and the packages already installed in the workspace.
- Publish 0.1.0 to the VS Code Marketplace and Open VSX. The publisher id is `varundevgan`.

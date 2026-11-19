# Code Sentinel

Code Sentinel watches the JavaScript and TypeScript you are editing and tells you whether it is likely to work. It does not need an ESLint config or a `tsconfig.json`.

It adds three things on top of the editor:

- **Live diagnostics** for syntax errors, undefined names, unused locals, unreachable code, `==` where `===` was meant, and promises that are never awaited.
- **Docs on hover** for your own JSDoc, common built-ins (with an MDN link), and imports (npm, or Node.js docs for built-in modules).
- **Quick tests** for the function under the cursor. Cases come from `@example` tags, an optional OpenAI-compatible model, or a small heuristic. They run in a child process with a timeout.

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

- Yellow and red squiggles, and the same items in the Problems panel under the source **Code Sentinel**.
- A shield in the status bar, for example `2 errors, 3 warnings`.
- A **Run quick tests** CodeLens above `clamp`, `sum`, and `divide`.
- A short explanation and an MDN link when you hover `map` or `toUpperCase`.
- Package links when you hover the imports in `examples/imports.js`.

`examples/demo.ts` is the TypeScript version of the same idea.

### Install the packaged extension

From a checkout of https://github.com/varundevgan/code-sentinel:

```bash
npx @vscode/vsce package --no-dependencies --allow-missing-repository
code --install-extension code-sentinel-0.1.0.vsix
```

Then open any `.js`, `.jsx`, `.ts`, or `.tsx` file. The publisher name `codesentinel` in `package.json` is a placeholder for a real Marketplace publisher.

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

## Quick fixes

The lightbulb on a Code Sentinel diagnostic offers an edit you can undo.

| Diagnostic | Fix |
| --- | --- |
| `eqeqeq` | `==` becomes `===`, and `!=` becomes `!==`. `value == null` is not flagged, so it has no fix. |
| `floating-promise` | Inserts `await`. If the surrounding function is not already `async`, the fix adds that keyword too. Constructors are left alone. |
| `TS6133` and the other unused-name codes | Removes an unused variable, a spare declarator, an unused parameter, or an unused import when the shape is unambiguous. |
| `TS7027` | Removes the unreachable statement. |

`codeSentinel.fixes.enabled` turns these off.

When `codeSentinel.fixes.ai` is on and an API key is saved, the lightbulb also shows **Fix with AI**. Choosing it asks the same OpenAI-compatible endpoint used for test generation and applies the returned edit. Undo puts the code back. The before and after text is written to the Code Sentinel output channel. Without a key, the action is hidden.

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

### When there is no API key

Cases are chosen from the parameter names and from JSDoc or TypeScript types. `count` is exercised with `0`, `-1`, and `1`. `label` is exercised with `""`. `items` is exercised with `[]`. These cases only check that the function does not throw. The output shows the actual return value.

### When an API key is set

**Code Sentinel: Set AI API Key** stores the key in VS Code Secret Storage. It is not written to `settings.json`. Requests go to `{baseUrl}/chat/completions` with `Authorization: Bearer …`. The defaults are `https://api.openai.com/v1` and `gpt-4o-mini`. Point the base URL at any OpenAI-compatible server.

If the request fails or the response is not usable JSON, Code Sentinel says so in the output channel and falls back to the heuristic cases.

Each case runs in a fresh `vm` context inside a child process. The parent kills the process when the time limit is hit, so `while (true) {}` cannot hang the editor. The context has the usual built-ins and a `require()` that throws. It is a guard against accidents, not a sandbox you should trust with hostile code.

Results show up in three places: the CodeLens title, an inline mark after the function name, and the **Code Sentinel** output channel. The status bar keeps the pass count for that file until you edit it.

## Configuration

| Setting | Default | What it does |
| --- | --- | --- |
| `codeSentinel.analysis.enabled` | `true` | Live diagnostics. |
| `codeSentinel.analysis.debounceMs` | `400` | Wait after a keystroke before analysing. |
| `codeSentinel.analysis.strict` | `false` | `strictNullChecks` and `noImplicitAny` for TypeScript files. |
| `codeSentinel.fixes.enabled` | `true` | Quick fixes for `===`, `await`, unused names, and unreachable code. |
| `codeSentinel.fixes.ai` | `true` | **Fix with AI** when an API key is saved. The edit can be undone. |
| `codeSentinel.hover.enabled` | `true` | Hover cards. |
| `codeSentinel.testing.enabled` | `true` | CodeLens and test commands. |
| `codeSentinel.testing.timeoutMs` | `2000` | Per-case time limit. |
| `codeSentinel.testing.maxCases` | `6` | Generated cases. `@example` cases are extra. |
| `codeSentinel.statusBar.enabled` | `true` | Status bar summary. |
| `codeSentinel.ai.baseUrl` | `https://api.openai.com/v1` | OpenAI-compatible origin. |
| `codeSentinel.ai.model` | `gpt-4o-mini` | Model name. |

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
src/hover       JSDoc formatting, MDN entries, npm and Node links
src/testgen     function extraction, literals, heuristics, AI plan
src/runner      codec, child process, vm prelude
src/ui          diagnostics, hover, CodeLens, status bar, test command
examples        files to open with F5
```

## Limitations

- Analysis is one file at a time. Path aliases, project `types`, and installed `@types` packages are not loaded, so some real type errors stay hidden and some globals are `any`.
- A promise saved in a variable and awaited later is still reported. The check is local to the call.
- Quick fixes only cover the shapes listed above. A destructuring pattern or a binding the fixer does not recognise is left for Fix with AI, which still depends on the model returning offsets inside the file.
- The test runner cannot see imported bindings. A function that calls `fs` or `react` will fail in the sandbox even when it is correct in the app.
- Class instance fields (`count = 0`) are not initialised; method-syntax methods are called with a blank instance.
- `@example` expected values are literals only.
- The child process is isolated from your files, but `vm` is not a security boundary.

## Roadmap

- Quick fixes cover `===`, `await`, unused names, and unreachable code, plus Fix with AI when a key is set. More diagnostics can grow the same list.
- Python support, then other languages, using the same diagnostics / hover / quick-test shape.
- Project-aware TypeScript: respect `tsconfig.json` and the packages already installed in the workspace.
- Publish to the Marketplace under a real publisher id, with the screenshots above.

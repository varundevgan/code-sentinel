# Changelog

## 0.2.1

- Fixed **Add JSDoc to All Functions** going missing after install. Packaging now always builds the extension before creating the VSIX.
- Prevented AI and lint quick fixes from deleting whole functions. AI can still remove code within the highlighted diagnostic when the edit preserves the function.

## 0.2.0

- **Code Sentinel: Add JSDoc to All Functions** writes a JSDoc comment for every undocumented function in the open file. The book icon is in the editor title bar for JavaScript, TypeScript, JSX, and TSX, and the command is in the Command Palette and the editor right-click menu. Python files get docstrings from the same command. Function declarations, arrow functions, function expressions, class methods, constructors, and exported functions are covered. Functions that already have a comment are skipped. All inserts are one edit, so one undo removes them. Descriptions come from your own API key or the free tier, and a progress notification reports each batch. If that request cannot be used, the comment is a template with `@param`, inferred types, and `@returns`. A summary reports how many were added and how many were skipped.
- Free AI tier for Fix with AI, Explain this error, hover explanations, test generation, and JSDoc when no API key is saved. Requests go to a Code Sentinel server that holds the Gemini key, with a per-install daily cap. A saved key still calls your provider directly and is not capped.
- **Code Sentinel: Set AI API Key** offers a Gemini preset and links to Google AI Studio for a free key.

## 0.1.0

- Live single-file JavaScript and TypeScript diagnostics, including loose equality and floating promises.
- Hover cards with JSDoc, short built-in explanations, and MDN or npm links.
- CodeLens and command to generate cases and run them in a sandboxed child process.
- Optional OpenAI-compatible test generation, with the API key kept in Secret Storage.
- Status bar health summary for the active file.
- Format JavaScript and TypeScript with Prettier, using the project config when one exists, and format Python with Ruff. **Code Sentinel: Format Document** formats the open file even when another formatter is the default. Format on save is off until `codeSentinel.format.onSave` is turned on. A formatting failure is shown in a message, not only in the output channel.
- Fix all applies safe ESLint and Ruff fixes together with the existing Code Sentinel fixes, in one undo. ESLint suggestions and unsafe Ruff fixes stay on the lightbulb.
- ESLint diagnostics for JavaScript and TypeScript, using the project config and its plugins when one exists, otherwise a Recommended, Strict, or React preset.
- Ruff diagnostics for Python, using the project config when one exists, otherwise a built-in select.
- Explain this error on the lightbulb, using the existing AI settings and the API key in Secret Storage.
- When ESLint or Ruff repeats a check Code Sentinel already reports, only the existing underline is shown.

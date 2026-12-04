# Changelog

## Unreleased

- ESLint diagnostics for JavaScript and TypeScript, using the project config and its plugins when one exists, otherwise a Recommended, Strict, or React preset.
- Ruff diagnostics for Python, using the project config when one exists, otherwise a built-in select.
- Explain this error on the lightbulb, using the existing AI settings and the API key in Secret Storage.
- When ESLint or Ruff repeats a check Code Sentinel already reports, only the existing underline is shown.

## 0.1.0

- Live single-file JavaScript and TypeScript diagnostics, including loose equality and floating promises.
- Hover cards with JSDoc, short built-in explanations, and MDN or npm links.
- CodeLens and command to generate cases and run them in a sandboxed child process.
- Optional OpenAI-compatible test generation, with the API key kept in Secret Storage.
- Status bar health summary for the active file.

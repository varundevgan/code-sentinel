/** publisher.name from package.json. User settings that name another formatter win over this. */
export const EXTENSION_ID = "codesentinel.code-sentinel";

const FORMAT_LANGUAGES = new Set(["javascript", "typescript", "javascriptreact", "typescriptreact", "python"]);

export function isFormatLanguage(languageId: string | undefined): boolean {
  return Boolean(languageId && FORMAT_LANGUAGES.has(languageId));
}

/**
 * Code Sentinel's own save hook. VS Code's editor.formatOnSave already calls the
 * default formatter, so this stays quiet then. A different default formatter also wins.
 */
export function shouldFormatOnSave(input: {
  enabled: boolean;
  onSave: boolean;
  languageId: string | undefined;
  editorFormatOnSave: boolean;
  defaultFormatter: string | undefined;
}): boolean {
  if (!input.enabled || !input.onSave || !isFormatLanguage(input.languageId)) return false;
  if (input.editorFormatOnSave) return false;
  const formatter = input.defaultFormatter?.trim();
  if (formatter && formatter !== EXTENSION_ID) return false;
  return true;
}

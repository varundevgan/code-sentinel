/** publisher.name from package.json. User settings that name another formatter win over this. */
export const EXTENSION_ID = "codesentinel.code-sentinel";

const FORMAT_LANGUAGES = new Set(["javascript", "typescript", "javascriptreact", "typescriptreact", "python"]);

export function isFormatLanguage(languageId: string | undefined): boolean {
  return Boolean(languageId && FORMAT_LANGUAGES.has(languageId));
}

/**
 * Code Sentinel's own save hook.
 * Another extension's default formatter wins, so a Prettier or Ruff extension the user
 * already chose keeps the save. When Editor: Format On Save is on and Code Sentinel is
 * the default formatter, VS Code calls the provider and this hook stays quiet.
 * When no default formatter is set, this hook still formats, because Shift+Alt+F and
 * Editor: Format On Save would otherwise wait for a formatter the user has not picked.
 */
export function shouldFormatOnSave(input: {
  enabled: boolean;
  onSave: boolean;
  languageId: string | undefined;
  editorFormatOnSave: boolean;
  defaultFormatter: string | undefined;
}): boolean {
  if (!input.enabled || !input.onSave || !isFormatLanguage(input.languageId)) return false;
  const formatter = input.defaultFormatter?.trim();
  if (formatter && formatter !== EXTENSION_ID) return false;
  if (input.editorFormatOnSave && formatter === EXTENSION_ID) return false;
  return true;
}

export function otherDefaultFormatter(formatter: string | undefined): string | undefined {
  const value = formatter?.trim();
  if (!value || value === EXTENSION_ID) return undefined;
  return value;
}

export const ACTION_LANGUAGE_IDS = ["javascript", "typescript", "javascriptreact", "typescriptreact", "python"] as const;

export function isActionLanguage(languageId: string | undefined): boolean {
  return Boolean(languageId && (ACTION_LANGUAGE_IDS as readonly string[]).includes(languageId));
}

/** Same count the top-of-file Fix all lens uses: every Code Sentinel diagnostic. */
export function countSentinelProblems(diagnostics: readonly { source?: string }[]): number {
  return diagnostics.filter((diagnostic) => diagnostic.source === "Code Sentinel").length;
}

export interface ActionState {
  hasFixable: boolean;
  /** Status bar text, absent when the item should be hidden. */
  fixableText?: string;
}

export function actionState(input: {
  languageId: string | undefined;
  problems: number;
  fixesEnabled: boolean;
  fixAll: boolean;
  statusItems: boolean;
}): ActionState {
  const supported = isActionLanguage(input.languageId);
  const fixable = supported && input.fixesEnabled && input.fixAll ? Math.max(0, input.problems) : 0;
  return {
    hasFixable: fixable > 0,
    fixableText: input.statusItems && fixable > 0 ? `$(lightbulb-autofix) ${fixable} fixable` : undefined,
  };
}

export type LintPreset = "recommended" | "strict" | "react";

export function lintPreset(value: unknown): LintPreset {
  return value === "strict" || value === "react" ? value : "recommended";
}

/**
 * Rules Code Sentinel already reports with its own messages and quick fixes.
 * They stay off in every built-in preset. A project ESLint config can turn
 * them on; overlap filtering then keeps a single underline.
 */
const ALREADY_REPORTED: Record<string, "off"> = {
  "no-unused-vars": "off",
  "@typescript-eslint/no-unused-vars": "off",
  "no-undef": "off",
  "no-unreachable": "off",
  eqeqeq: "off",
  "no-eval": "off",
  "no-implied-eval": "off",
  "no-new-func": "off",
  complexity: "off",
  "max-depth": "off",
  "max-lines": "off",
  "max-lines-per-function": "off",
  // Recommended typescript-eslint forbids require() in every file. CommonJS files still use it.
  "@typescript-eslint/no-require-imports": "off",
};

const cache = new Map<LintPreset, unknown[]>();

/** Flat config used when the workspace has no ESLint config of its own. */
export async function builtinEslintConfig(preset: LintPreset): Promise<unknown[]> {
  const cached = cache.get(preset);
  if (cached) return cached;
  const [jsMod, tsMod, globalsMod] = await Promise.all([import("@eslint/js"), import("typescript-eslint"), import("globals")]);
  const js = unwrap(jsMod) as { configs: { recommended: unknown } };
  const tseslint = unwrap(tsMod) as { configs: { recommended: unknown[] } };
  const globals = unwrap(globalsMod) as { browser: object; node: object };
  const configs: unknown[] = [
    {
      // ESLint skips jsx/tsx when no config block names them.
      files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
      languageOptions: {
        ecmaVersion: 2022,
        sourceType: "module",
        globals: { ...globals.browser, ...globals.node },
        parserOptions: { ecmaFeatures: { jsx: true } },
      },
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    { rules: { ...ALREADY_REPORTED } },
  ];
  if (preset === "strict") configs.push(strictRules());
  if (preset === "react") configs.push(...(await reactRules()));
  cache.set(preset, configs);
  return configs;
}

function strictRules(): unknown {
  return {
    rules: {
      "no-var": "error",
      "prefer-const": "error",
      curly: "error",
      "no-implicit-coercion": "error",
      "no-throw-literal": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-non-null-assertion": "warn",
    },
  };
}

async function reactRules(): Promise<unknown[]> {
  const [reactMod, hooksMod] = await Promise.all([import("eslint-plugin-react"), import("eslint-plugin-react-hooks")]);
  const react = unwrap(reactMod) as { configs: { flat: { recommended: unknown; "jsx-runtime": unknown } } };
  const hooks = unwrap(hooksMod) as { rules: object };
  return [
    react.configs.flat.recommended,
    react.configs.flat["jsx-runtime"],
    {
      plugins: { "react-hooks": hooks },
      rules: {
        "react-hooks/rules-of-hooks": "error",
        "react-hooks/exhaustive-deps": "warn",
        "react/prop-types": "off",
      },
      settings: { react: { version: "19.0" } },
    },
  ];
}

function unwrap(mod: unknown): unknown {
  if (!mod || typeof mod !== "object") return mod;
  const fallback = "default" in mod ? (mod as { default?: unknown }).default : undefined;
  if (fallback && typeof fallback === "object" && ("configs" in fallback || "rules" in fallback)) return fallback;
  return mod;
}

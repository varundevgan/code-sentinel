/**
 * Ruff 0.17.6 rules whose autofix is always `Applicability::Safe`.
 * The WebAssembly build does not include applicability on each diagnostic, so
 * Fix all uses this list. Rules that are unsafe, display-only, or only
 * sometimes safe are omitted and stay on the lightbulb.
 * Regenerate this list when `@astral-sh/ruff-wasm-nodejs` moves to a new Ruff.
 */
const ALWAYS_SAFE_RUFF_FIXES = new Set(
  `
AIR301 AIR311 COM812 COM818 COM819 D201 D202 D203 D204 D205 D206 D207 D208 D209 D210 D211 D212 D213
D214 D215 D300 D403 D405 D406 D407 D408 D409 D410 D411 D412 D413 D414 D416 D417 D420 E201 E202 E203
E204 E211 E221 E222 E223 E224 E225 E226 E227 E228 E231 E241 E242 E251 E252 E261 E262 E265 E266 E271
E272 E273 E274 E275 E301 E302 E303 E304 E305 E306 E401 E502 E701 E702 E703 E713 E714 F632 F811 F901
FURB156 FURB167 I001 I002 ISC001 ISC002 LOG009 NPY001 NPY003 PIE800 PIE807 PIE808 PLC0208 PLE2510
PLE2512 PLE2513 PLE2514 PLE2515 PLR0202 PLR0203 PLR0402 PLR1716 PLR1733 PLR1736 PLR2044 PLW0245
PYI009 PYI010 PYI011 PYI012 PYI013 PYI014 PYI015 PYI020 PYI026 PYI029 PYI032 PYI035 PYI036 PYI044
PYI052 PYI053 PYI054 PYI064 Q000 Q001 Q002 Q003 Q004 RUF021 RUF031 RUF047 RUF050 RUF072 RUF101
RUF102 RUF105 RUF201 RUF202 SIM114 SIM117 SIM300 TC005 TD001 TD002 TD003 TD004 TD005 TD006 TD007
UP001 UP003 UP005 UP009 UP011 UP012 UP015 UP019 UP021 UP023 UP024 UP025 UP026 UP032 UP034 UP048
UP051 W292 W391 W605
`
    .split(/\s+/)
    .filter(Boolean),
);

/**
 * Whether Fix all may apply this Ruff autofix.
 * F401 is safe except in `__init__.py`, where removing the import can change the module's public API.
 */
export function ruffAutofixIsSafe(code: string, fileName: string): boolean {
  if (code === "F401") return !isInitModule(fileName);
  return ALWAYS_SAFE_RUFF_FIXES.has(code);
}

function isInitModule(fileName: string): boolean {
  const base = fileName.split(/[/\\]/).pop();
  return base === "__init__.py";
}

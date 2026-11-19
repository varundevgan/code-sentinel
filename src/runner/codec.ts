export type Encoded =
  | { t: "undef" }
  | { t: "null" }
  | { t: "bool"; v: boolean }
  | { t: "num"; v: number | "NaN" | "Infinity" | "-Infinity" }
  | { t: "str"; v: string }
  | { t: "bigint"; v: string }
  | { t: "arr"; v: Encoded[] }
  | { t: "obj"; v: Array<{ k: string; v: Encoded }> }
  | { t: "fun" }
  | { t: "err"; name: string; message: string; stack?: string }
  | { t: "date"; v: string }
  | { t: "unserializable"; label: string };

const MAX_DEPTH = 8;
const MAX_ITEMS = 40;

export function encode(value: unknown, seen: WeakSet<object> = new WeakSet(), depth = 0): Encoded {
  if (value === null) return { t: "null" };
  if (value === undefined) return { t: "undef" };
  const kind = typeof value;
  if (kind === "boolean") return { t: "bool", v: value as boolean };
  if (kind === "string") return { t: "str", v: value as string };
  if (kind === "number") {
    if (Number.isNaN(value)) return { t: "num", v: "NaN" };
    if (value === Infinity) return { t: "num", v: "Infinity" };
    if (value === -Infinity) return { t: "num", v: "-Infinity" };
    return { t: "num", v: value as number };
  }
  if (kind === "bigint") return { t: "bigint", v: (value as bigint).toString() };
  if (kind === "function") return { t: "fun" };
  if (kind === "symbol") return { t: "unserializable", label: String(value) };
  if (kind !== "object") return { t: "unserializable", label: String(value) };
  if (depth >= MAX_DEPTH) return { t: "unserializable", label: "[Max depth]" };
  if (seen.has(value as object)) return { t: "unserializable", label: "[Circular]" };
  seen.add(value as object);

  const tag = Object.prototype.toString.call(value);
  if (tag === "[object Error]" || value instanceof Error) {
    const error = value as Error;
    return {
      t: "err",
      name: String(error.name || "Error"),
      message: String(error.message || ""),
      stack: typeof error.stack === "string" ? error.stack : undefined,
    };
  }
  if (tag === "[object Date]") return { t: "date", v: (value as Date).toISOString() };
  if (tag === "[object RegExp]") return { t: "str", v: String(value) };
  if (tag === "[object Map]" || tag === "[object Set]" || tag === "[object WeakMap]" || tag === "[object WeakSet]") {
    return { t: "unserializable", label: tag.slice(8, -1) };
  }
  if (Array.isArray(value)) {
    return { t: "arr", v: value.slice(0, MAX_ITEMS).map((item) => encode(item, seen, depth + 1)) };
  }
  const entries = Object.keys(value as object).slice(0, MAX_ITEMS);
  return {
    t: "obj",
    v: entries.map((key) => ({ k: key, v: encode((value as Record<string, unknown>)[key], seen, depth + 1) })),
  };
}

export function decode(encoded: Encoded): unknown {
  switch (encoded.t) {
    case "undef":
      return undefined;
    case "null":
      return null;
    case "bool":
      return encoded.v;
    case "num":
      if (encoded.v === "NaN") return Number.NaN;
      if (encoded.v === "Infinity") return Infinity;
      if (encoded.v === "-Infinity") return -Infinity;
      return encoded.v;
    case "str":
    case "date":
      return encoded.v;
    case "bigint":
      return BigInt(encoded.v);
    case "arr":
      return encoded.v.map((item) => decode(item));
    case "obj": {
      const result: Record<string, unknown> = {};
      for (const entry of encoded.v) result[entry.k] = decode(entry.v);
      return result;
    }
    case "fun":
      return "[Function]";
    case "err":
      return `${encoded.name}: ${encoded.message}`;
    case "unserializable":
      return encoded.label;
  }
}

export function formatEncoded(encoded: Encoded): string {
  const text = formatEncodedRaw(encoded);
  return text.length > 300 ? `${text.slice(0, 297)}...` : text;
}

function formatEncodedRaw(encoded: Encoded): string {
  switch (encoded.t) {
    case "undef":
      return "undefined";
    case "null":
      return "null";
    case "bool":
    case "num":
      return String(encoded.v);
    case "str":
      return JSON.stringify(encoded.v);
    case "bigint":
      return `${encoded.v}n`;
    case "date":
      return encoded.v;
    case "arr":
      return `[${encoded.v.map((item) => formatEncodedRaw(item)).join(", ")}]`;
    case "obj":
      return `{ ${encoded.v.map((entry) => `${entry.k}: ${formatEncodedRaw(entry.v)}`).join(", ")} }`;
    case "fun":
      return "[Function]";
    case "err":
      return `${encoded.name}: ${encoded.message}`;
    case "unserializable":
      return encoded.label;
  }
}

export function formatValue(value: unknown): string {
  return formatEncoded(encode(value));
}

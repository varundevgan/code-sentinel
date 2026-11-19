/**
 * Runtime pasted into the vm before user code. It mirrors src/runner/codec.ts.
 * A unit test checks that the two agree, because the vm cannot import the module.
 */
export const SANDBOX_PRELUDE = `
function __cs_decode(value) {
  if (!value || typeof value !== "object") return undefined;
  switch (value.t) {
    case "undef": return undefined;
    case "null": return null;
    case "bool": return value.v;
    case "num":
      if (value.v === "NaN") return NaN;
      if (value.v === "Infinity") return Infinity;
      if (value.v === "-Infinity") return -Infinity;
      return value.v;
    case "str":
    case "date":
      return value.v;
    case "bigint": return BigInt(value.v);
    case "arr": return value.v.map(__cs_decode);
    case "obj": {
      const result = {};
      for (const entry of value.v) result[entry.k] = __cs_decode(entry.v);
      return result;
    }
    default: return undefined;
  }
}
function __cs_encode(value, seen, depth) {
  if (value === null) return { t: "null" };
  if (value === undefined) return { t: "undef" };
  var kind = typeof value;
  if (kind === "boolean") return { t: "bool", v: value };
  if (kind === "string") return { t: "str", v: value };
  if (kind === "number") {
    if (Number.isNaN(value)) return { t: "num", v: "NaN" };
    if (value === Infinity) return { t: "num", v: "Infinity" };
    if (value === -Infinity) return { t: "num", v: "-Infinity" };
    return { t: "num", v: value };
  }
  if (kind === "bigint") return { t: "bigint", v: value.toString() };
  if (kind === "function") return { t: "fun" };
  if (kind === "symbol") return { t: "unserializable", label: String(value) };
  if (kind !== "object") return { t: "unserializable", label: String(value) };
  seen = seen || new WeakSet();
  depth = depth || 0;
  if (depth >= 8) return { t: "unserializable", label: "[Max depth]" };
  if (seen.has(value)) return { t: "unserializable", label: "[Circular]" };
  seen.add(value);
  var tag = Object.prototype.toString.call(value);
  if (tag === "[object Error]" || value instanceof Error) {
    return { t: "err", name: String(value.name || "Error"), message: String(value.message || ""), stack: typeof value.stack === "string" ? value.stack : undefined };
  }
  if (tag === "[object Date]") return { t: "date", v: value.toISOString() };
  if (tag === "[object RegExp]") return { t: "str", v: String(value) };
  if (tag === "[object Map]" || tag === "[object Set]" || tag === "[object WeakMap]" || tag === "[object WeakSet]") {
    return { t: "unserializable", label: tag.slice(8, -1) };
  }
  if (Array.isArray(value)) return { t: "arr", v: value.slice(0, 40).map(function (item) { return __cs_encode(item, seen, depth + 1); }) };
  var keys = Object.keys(value).slice(0, 40);
  return { t: "obj", v: keys.map(function (key) { return { k: key, v: __cs_encode(value[key], seen, depth + 1) }; }) };
}
`;

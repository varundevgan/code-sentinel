export interface ApiDoc {
  summary: string;
  url: string;
}

const GLOBAL_OBJECT_URL = "https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects";

const OWNERS = new Set([
  "Array",
  "String",
  "Number",
  "Boolean",
  "Object",
  "Math",
  "Date",
  "JSON",
  "Promise",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "RegExp",
  "Error",
  "Symbol",
  "Reflect",
  "Proxy",
  "Intl",
  "URL",
  "URLSearchParams",
]);

const docs = new Map<string, ApiDoc>();

function globalObject(name: string, summary: string, url = `${GLOBAL_OBJECT_URL}/${name}`): void {
  docs.set(name, { summary, url });
}

function method(owner: string, name: string, summary: string, url?: string): void {
  docs.set(`${owner}.${name}`, {
    summary,
    url: url ?? `${GLOBAL_OBJECT_URL}/${owner}/${name}`,
  });
}

globalObject("parseInt", "Parses a string and returns an integer, or NaN when the string is not numeric.");
globalObject("parseFloat", "Parses a string and returns a floating-point number.");
globalObject("isNaN", "Returns true when the value is NaN. Prefer Number.isNaN so the value is not coerced first.");
globalObject("isFinite", "Returns true when the value is a finite number. Prefer Number.isFinite.");
globalObject("encodeURIComponent", "Encodes a string so it can be used as a URI component.");
globalObject("decodeURIComponent", "Decodes a string created by encodeURIComponent.");
globalObject("structuredClone", "Returns a deep copy of a value, including most built-in objects.");
globalObject("queueMicrotask", "Queues a function to run as a microtask, before the next timer or I/O callback.");
globalObject("JSON", "Parse JSON text and serialize values back to JSON.");
globalObject("Math", "Numeric helpers such as rounding, min/max, and powers.");
globalObject("Object", "Helpers for reading, copying, and freezing objects.");
globalObject("Array", "Ordered lists and the methods that create or inspect them.");
globalObject("String", "Text values and the methods that search or slice them.");
globalObject("Number", "Numeric values plus checks such as Number.isFinite and Number.isNaN.");
globalObject("Boolean", "The true and false values.");
globalObject("Date", "A single point in time, plus formatting and parsing helpers.");
globalObject("RegExp", "A pattern used to match text.");
globalObject("Promise", "A value that may be available later, or a failure.");
globalObject("Map", "A collection of keys and values that remembers insertion order.");
globalObject("Set", "A collection of unique values.");
globalObject("WeakMap", "A map whose keys are objects and do not keep those objects alive.");
globalObject("WeakSet", "A set of objects that does not keep those objects alive.");
globalObject("Error", "The base type for thrown errors. name, message, and stack describe the failure.");
globalObject("Symbol", "Creates a unique key, often used as an object property.");
globalObject("Proxy", "Wraps an object so you can intercept reads, writes, and calls.");
globalObject("Reflect", "Functions that mirror object operations such as get, set, and apply.");
globalObject("Intl", "Language-sensitive formatting for dates, numbers, and lists.");
globalObject("URL", "Parses and builds URLs.");
globalObject("URLSearchParams", "Reads and writes the query string of a URL.");
globalObject("console", "Writes diagnostic messages. In a browser this is the devtools console; in Node it writes to the terminal.", "https://developer.mozilla.org/en-US/docs/Web/API/console");
globalObject("fetch", "Starts an HTTP request and returns a promise for the response.", "https://developer.mozilla.org/en-US/docs/Web/API/Window/fetch");
globalObject("setTimeout", "Runs a function once after a delay and returns a timer id.", "https://developer.mozilla.org/en-US/docs/Web/API/Window/setTimeout");
globalObject("setInterval", "Runs a function repeatedly with a delay between calls.", "https://developer.mozilla.org/en-US/docs/Web/API/Window/setInterval");
globalObject("clearTimeout", "Cancels a timer created by setTimeout.", "https://developer.mozilla.org/en-US/docs/Web/API/Window/clearTimeout");
globalObject("clearInterval", "Cancels a timer created by setInterval.", "https://developer.mozilla.org/en-US/docs/Web/API/Window/clearInterval");

method("Array", "map", "Builds a new array by calling a function on every element. It does not change the original array.");
method("Array", "filter", "Builds a new array containing the elements for which the predicate returns true.");
method("Array", "reduce", "Folds the array into one value by calling a function with an accumulator.");
method("Array", "forEach", "Calls a function for each element. The return value of that function is ignored.");
method("Array", "find", "Returns the first element for which the predicate returns true, or undefined.");
method("Array", "findIndex", "Returns the index of the first matching element, or -1.");
method("Array", "some", "Returns true if the predicate returns true for any element.");
method("Array", "every", "Returns true if the predicate returns true for every element. An empty array returns true.");
method("Array", "includes", "Returns true if the array contains the value, using SameValueZero comparison.");
method("Array", "slice", "Returns a shallow copy of a portion of the array. The original array is not changed.");
method("Array", "splice", "Removes or replaces elements in place and returns the removed elements.");
method("Array", "concat", "Returns a new array made by joining this array with other values.");
method("Array", "flat", "Returns a new array with nested arrays concatenated up to the given depth.");
method("Array", "flatMap", "Maps each element and then flattens the result by one level.");
method("Array", "push", "Adds elements to the end of the array and returns the new length.");
method("Array", "pop", "Removes and returns the last element, or undefined when the array is empty.");
method("Array", "shift", "Removes and returns the first element.");
method("Array", "unshift", "Adds elements to the start of the array and returns the new length.");
method("Array", "join", "Joins every element into one string, separated by the given separator.");
method("Array", "sort", "Sorts the array in place. The default comparison converts values to strings.");
method("Array", "at", "Returns the element at an index. Negative indexes count from the end.");
method("Array", "from", "Creates an array from an array-like or iterable value.");
method("Array", "isArray", "Returns true when the value is an array.");
method("Array", "of", "Creates an array from the arguments you pass.");

method("String", "includes", "Returns true when the string contains the given text.");
method("String", "indexOf", "Returns the first index of the search text, or -1.");
method("String", "slice", "Returns a section of the string. Negative indexes count from the end.");
method("String", "split", "Splits the string into an array using a separator or regular expression.");
method("String", "replace", "Returns a new string with the first match replaced, or every match when the pattern is global.");
method("String", "replaceAll", "Returns a new string with every match replaced.");
method("String", "match", "Matches the string against a regular expression and returns the result, or null.");
method("String", "trim", "Returns a new string with whitespace removed from both ends.");
method("String", "startsWith", "Returns true when the string begins with the given text.");
method("String", "endsWith", "Returns true when the string ends with the given text.");
method("String", "padStart", "Pads the start of the string until it reaches the given length.");
method("String", "padEnd", "Pads the end of the string until it reaches the given length.");
method("String", "toLowerCase", "Returns the string converted to lower case.");
method("String", "toUpperCase", "Returns the string converted to upper case.");
method("String", "charAt", "Returns the character at an index, or an empty string when the index is out of range.");
method("String", "substring", "Returns the section between two indexes.");
method("String", "repeat", "Returns a new string with this text repeated. A negative count throws.");
method("String", "at", "Returns the character at an index. Negative indexes count from the end.");

method("Object", "keys", "Returns an array of the object's own enumerable property names.");
method("Object", "values", "Returns an array of the object's own enumerable property values.");
method("Object", "entries", "Returns an array of [key, value] pairs for the object's own enumerable properties.");
method("Object", "assign", "Copies enumerable properties from sources onto a target and returns the target.");
method("Object", "freeze", "Prevents adding, removing, or changing properties of an object.");
method("Object", "fromEntries", "Builds an object from an iterable of [key, value] pairs.");
method("Object", "hasOwn", "Returns true when the object has the property as its own property.");

method("Promise", "then", "Returns a new promise that follows this one. The callback runs when it fulfills.");
method("Promise", "catch", "Returns a new promise that handles a rejection. It is shorthand for then(undefined, onRejected).");
method("Promise", "finally", "Returns a new promise that runs the callback when this promise settles, either way.");
method("Promise", "all", "Waits for every promise and returns their values. Rejects if any input rejects.");
method("Promise", "allSettled", "Waits for every promise and returns each outcome, whether fulfilled or rejected.");
method("Promise", "race", "Settles as soon as the first input promise settles.");
method("Promise", "any", "Fulfills with the first fulfillment, or rejects if every input rejects.");
method("Promise", "resolve", "Returns a promise that is already fulfilled with the value.");
method("Promise", "reject", "Returns a promise that is already rejected with the reason.");

method("JSON", "parse", "Parses a JSON string into a value. Throws a SyntaxError when the text is not JSON.");
method("JSON", "stringify", "Serializes a value to a JSON string. Functions and undefined properties are omitted.");

method("Math", "max", "Returns the largest of the arguments, or -Infinity when called with none.");
method("Math", "min", "Returns the smallest of the arguments, or Infinity when called with none.");
method("Math", "floor", "Rounds a number down to the nearest integer.");
method("Math", "ceil", "Rounds a number up to the nearest integer.");
method("Math", "round", "Rounds a number to the nearest integer.");
method("Math", "trunc", "Removes the fractional part of a number.");
method("Math", "abs", "Returns the absolute value.");
method("Math", "pow", "Returns base raised to the exponent.");
method("Math", "sqrt", "Returns the square root.");
method("Math", "random", "Returns a pseudo-random number from 0 inclusive to 1 exclusive.");

method("Date", "now", "Returns the current time as milliseconds since the Unix epoch.");
method("Date", "parse", "Parses a date string and returns milliseconds since the epoch, or NaN.");
method("Date", "toISOString", "Returns the date as an ISO 8601 string in UTC.");
method("Date", "getTime", "Returns milliseconds since the Unix epoch.");

method("Map", "get", "Returns the value for a key, or undefined when the key is missing.");
method("Map", "set", "Sets the value for a key and returns the map.");
method("Map", "has", "Returns true when the key is in the map.");
method("Map", "delete", "Removes a key and returns true when it existed.");
method("Map", "clear", "Removes every entry.");

method("Set", "add", "Adds a value and returns the set.");
method("Set", "has", "Returns true when the value is in the set.");
method("Set", "delete", "Removes a value and returns true when it existed.");
method("Set", "clear", "Removes every value.");

method("Number", "isNaN", "Returns true only when the value is the number NaN. Unlike global isNaN, it does not coerce.");
method("Number", "isFinite", "Returns true when the value is a finite number. Unlike global isFinite, it does not coerce.");
method("Number", "isInteger", "Returns true when the value is an integer.");
method("Number", "parseInt", "Parses a string and returns an integer.");
method("Number", "parseFloat", "Parses a string and returns a floating-point number.");

method("Console", "log", "Writes a message to the console.", "https://developer.mozilla.org/en-US/docs/Web/API/console/log");
method("Console", "info", "Writes an informational message.", "https://developer.mozilla.org/en-US/docs/Web/API/console/info");
method("Console", "warn", "Writes a warning.", "https://developer.mozilla.org/en-US/docs/Web/API/console/warn");
method("Console", "error", "Writes an error.", "https://developer.mozilla.org/en-US/docs/Web/API/console/error");
method("Console", "debug", "Writes a debug message.", "https://developer.mozilla.org/en-US/docs/Web/API/console/debug");

method("document", "querySelector", "Returns the first element that matches a CSS selector, or null.", "https://developer.mozilla.org/en-US/docs/Web/API/Document/querySelector");
method("document", "getElementById", "Returns the element with this id, or null.", "https://developer.mozilla.org/en-US/docs/Web/API/Document/getElementById");
method("document", "createElement", "Creates an element with the given tag name.", "https://developer.mozilla.org/en-US/docs/Web/API/Document/createElement");

export function normalizeOwner(owner: string | undefined): string | undefined {
  if (!owner) return undefined;
  const aliases: Record<string, string> = {
    ReadonlyArray: "Array",
    ArrayConstructor: "Array",
    StringConstructor: "String",
    NumberConstructor: "Number",
    ObjectConstructor: "Object",
    PromiseConstructor: "Promise",
    MapConstructor: "Map",
    SetConstructor: "Set",
    DateConstructor: "Date",
    Math: "Math",
  };
  if (aliases[owner]) return aliases[owner];
  if (owner.endsWith("Constructor")) return owner.slice(0, -"Constructor".length);
  return owner;
}

export function lookupApiDoc(name: string, owner?: string): ApiDoc | undefined {
  const normalized = normalizeOwner(owner);
  if (normalized) {
    const qualified = docs.get(`${normalized}.${name}`) ?? docs.get(`${owner}.${name}`);
    if (qualified) return qualified;
  }
  if (!normalized || normalized === name) return docs.get(name);
  return undefined;
}

export function fallbackApiUrl(name: string, owner?: string): string | undefined {
  const normalized = normalizeOwner(owner);
  if (normalized && (OWNERS.has(normalized) || normalized === "Console" || normalized === "document")) {
    if (normalized === "Console") return `https://developer.mozilla.org/en-US/docs/Web/API/console/${name}`;
    if (normalized === "document") return `https://developer.mozilla.org/en-US/docs/Web/API/Document/${name}`;
    return `${GLOBAL_OBJECT_URL}/${normalized}/${name}`;
  }
  if (OWNERS.has(name)) return `${GLOBAL_OBJECT_URL}/${name}`;
  return undefined;
}

import { collectPythonFunctions } from "./scan";

export interface PythonHover {
  markdown: string;
  start: number;
  length: number;
}

const BUILTINS: Record<string, { summary: string; url: string }> = {
  abs: { summary: "Returns the absolute value of a number.", url: "https://docs.python.org/3/library/functions.html#abs" },
  all: { summary: "True when every element is true, or the iterable is empty.", url: "https://docs.python.org/3/library/functions.html#all" },
  any: { summary: "True when at least one element is true.", url: "https://docs.python.org/3/library/functions.html#any" },
  bool: { summary: "Converts a value to True or False.", url: "https://docs.python.org/3/library/functions.html#bool" },
  dict: { summary: "Creates a dictionary.", url: "https://docs.python.org/3/library/functions.html#func-dict" },
  enumerate: { summary: "Yields index and value pairs.", url: "https://docs.python.org/3/library/functions.html#enumerate" },
  filter: { summary: "Yields the items for which a predicate is true.", url: "https://docs.python.org/3/library/functions.html#filter" },
  float: { summary: "Converts a value to a floating-point number.", url: "https://docs.python.org/3/library/functions.html#float" },
  getattr: { summary: "Reads an attribute by name.", url: "https://docs.python.org/3/library/functions.html#getattr" },
  hasattr: { summary: "True when an object has an attribute.", url: "https://docs.python.org/3/library/functions.html#hasattr" },
  int: { summary: "Converts a value to an integer.", url: "https://docs.python.org/3/library/functions.html#int" },
  isinstance: { summary: "True when an object is an instance of a class.", url: "https://docs.python.org/3/library/functions.html#isinstance" },
  len: { summary: "Returns the number of items in a container.", url: "https://docs.python.org/3/library/functions.html#len" },
  list: { summary: "Creates a list.", url: "https://docs.python.org/3/library/functions.html#func-list" },
  map: { summary: "Applies a function to every item.", url: "https://docs.python.org/3/library/functions.html#map" },
  max: { summary: "Returns the largest item.", url: "https://docs.python.org/3/library/functions.html#max" },
  min: { summary: "Returns the smallest item.", url: "https://docs.python.org/3/library/functions.html#min" },
  open: { summary: "Opens a file and returns a file object.", url: "https://docs.python.org/3/library/functions.html#open" },
  print: { summary: "Writes objects to the text stream.", url: "https://docs.python.org/3/library/functions.html#print" },
  range: { summary: "Creates an immutable sequence of numbers.", url: "https://docs.python.org/3/library/functions.html#func-range" },
  repr: { summary: "Returns a printable representation of an object.", url: "https://docs.python.org/3/library/functions.html#repr" },
  reversed: { summary: "Returns a reverse iterator.", url: "https://docs.python.org/3/library/functions.html#reversed" },
  round: { summary: "Rounds a number.", url: "https://docs.python.org/3/library/functions.html#round" },
  set: { summary: "Creates a set.", url: "https://docs.python.org/3/library/functions.html#func-set" },
  sorted: { summary: "Returns a new sorted list.", url: "https://docs.python.org/3/library/functions.html#sorted" },
  str: { summary: "Converts a value to a string.", url: "https://docs.python.org/3/library/functions.html#func-str" },
  sum: { summary: "Adds the items of an iterable.", url: "https://docs.python.org/3/library/functions.html#sum" },
  tuple: { summary: "Creates a tuple.", url: "https://docs.python.org/3/library/functions.html#func-tuple" },
  type: { summary: "Returns the type of an object.", url: "https://docs.python.org/3/library/functions.html#type" },
  zip: { summary: "Yields tuples of items from several iterables.", url: "https://docs.python.org/3/library/functions.html#zip" },
};

export function getPythonHover(source: string, offset: number): PythonHover | undefined {
  const word = wordAt(source, offset);
  if (!word) return undefined;
  const functions = collectPythonFunctions(source);
  const declared = functions.find((fn) => offset >= fn.nameStart && offset < fn.nameStart + fn.name.length);
  const called = isCallName(source, word) ? functions.find((fn) => fn.name === word.text && fn.indent === 0) ?? functions.find((fn) => fn.name === word.text) : undefined;
  const fn = declared ?? called;
  if (fn) {
    const sections = [`\`\`\`python\n${fn.signature}\n\`\`\``];
    if (fn.docstring) sections.push(fn.docstring);
    return { markdown: sections.join("\n\n"), start: word.start, length: word.text.length };
  }
  const builtin = BUILTINS[word.text];
  if (!builtin) return undefined;
  return {
    markdown: [`**${word.text}**`, "", builtin.summary, "", `[Read the docs](${builtin.url})`].join("\n"),
    start: word.start,
    length: word.text.length,
  };
}

function wordAt(source: string, offset: number): { text: string; start: number; end: number } | undefined {
  if (offset < 0 || offset > source.length) return undefined;
  let start = offset;
  let end = offset;
  while (start > 0 && /[A-Za-z0-9_]/.test(source[start - 1] ?? "")) start -= 1;
  while (end < source.length && /[A-Za-z0-9_]/.test(source[end] ?? "")) end += 1;
  if (end === start) return undefined;
  if (!/[A-Za-z_]/.test(source[start] ?? "")) return undefined;
  return { text: source.slice(start, end), start, end };
}

function isCallName(source: string, word: { end: number }): boolean {
  return /^\s*\(/.test(source.slice(word.end));
}

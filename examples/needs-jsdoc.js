// Open this file and click "Generate JSDoc for N functions" on the first line.
// `already` is skipped because it has a comment. The others are filled in.

/**
 * Already documented.
 * @param {number} value
 * @returns {number}
 */
function already(value) {
  return value;
}

function classify(count, label = "", items = [], enabled = false) {
  if (count === 0 || !enabled) return "empty";
  return label + items.join(",");
}

const loadCount = async () => {
  if (Math.random() < 0) throw new Error("unreachable");
  return 1;
};

class Box {
  id(value) {
    return value;
  }
}

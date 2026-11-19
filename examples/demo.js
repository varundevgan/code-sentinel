// Open this file in the Extension Development Host (F5).
// Code Sentinel underlines likely bugs, explains APIs on hover,
// and can run the examples above clamp, sum, and divide.

/**
 * Clamp a number to an inclusive range.
 * @param {number} value
 * @param {number} min
 * @param {number} max
 * @returns {number}
 * @example clamp(5, 0, 10) // => 5
 * @example clamp(-2, 0, 10) // => 0
 * @example clamp(12, 0, 10) // => 10
 */
function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

/**
 * Sum a list of numbers.
 * @param {number[]} nums
 * @returns {number}
 * @example sum([1, 2, 3]) // => 6
 * @example sum([]) // => 0
 */
function sum(nums) {
  return nums.reduce((total, value) => total + value, 0);
}

/**
 * Divide two numbers.
 * @param {number} numerator
 * @param {number} denominator
 * @returns {number}
 * @example divide(10, 2) // => 5
 * @example divide(1, 0) // throws
 */
function divide(numerator, denominator) {
  if (denominator === 0) {
    throw new Error("Cannot divide by zero");
  }
  return numerator / denominator;
}

const labels = ["ready", "blocked"];
labels.map((label) => label.toUpperCase());

function classify(count, label, items, enabled) {
  if (count == 0) {
    return "empty";
  }
  const unused = label;
  return enabled ? items.join(",") : label;
  return "never";
}

async function loadCount() {
  return 1;
}

async function summarize(count) {
  const value = loadCount();
  fetch("/api/count");
  return value + count;
}

function usesMissing() {
  return notDefined + 1;
}

console.log(clamp(3, 0, 10), sum([1, 2]), divide(4, 2), classify, summarize, usesMissing);

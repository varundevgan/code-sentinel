// codeSentinel.jsdoc.mode is "auto" by default.
// Edit classify, then stop typing for about five seconds.
// A JSDoc appears above it. Undo removes that comment.
// labeled already has a handwritten comment, so it is left alone.

/**
 * Hand written on purpose.
 * @param {string} label
 * @returns {string}
 */
function labeled(label) {
  return label.trim();
}

function classify(count, label) {
  if (count === 0) return "empty";
  return label;
}

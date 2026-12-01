// Open this file and run Code Sentinel: Fix all problems in file.
// Four problems can be fixed together. `notDefined` stays, because there is
// no safe automatic replacement.

async function loadCount() {
  return 1;
}

function prepare(count) {
  if (count == 0) return "empty";
  const unused = count;
  loadCount();
  return "done";
  return "never";
}

function broken() {
  return notDefined;
}

console.log(prepare, broken);

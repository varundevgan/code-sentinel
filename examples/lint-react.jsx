// Set codeSentinel.lint.preset to "react", then open this file.
// The lightbulb reports the hook that runs only on one branch.

import React from "react";

export function Counter(ready) {
  if (ready) {
    const [value] = React.useState(0);
    return value;
  }
  return 0;
}

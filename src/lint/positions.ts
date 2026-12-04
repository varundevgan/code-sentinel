/** 1-based line and column, in UTF-16 code units, to a string offset. */
export function positionToOffset(source: string, line: number, column: number): number {
  const targetLine = Math.max(1, Math.floor(line));
  let current = 1;
  let index = 0;
  while (current < targetLine && index < source.length) {
    if (source[index] === "\n") current += 1;
    index += 1;
  }
  const columnOffset = Math.max(0, Math.floor(column) - 1);
  return Math.min(source.length, index + columnOffset);
}

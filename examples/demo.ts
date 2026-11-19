/**
 * Scale a count. Hover the function to see this comment, then run quick tests.
 * @example scale(3, 2) // => 6
 */
export function scale(count: number, factor: number): number {
  return count * factor;
}

export function broken(count: number): string {
  if (count == 0) {
    return "no";
  }
  const extra = 1;
  return count.toUpperCase();
}

export async function load(): Promise<number> {
  return 1;
}

export async function run(): Promise<number> {
  load();
  return 1;
}

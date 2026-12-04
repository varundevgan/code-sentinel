/** How long the panel waits before it shows the next word. */
export const WORD_REVEAL_MS = 120;

export function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

/** The first `count` words, joined the way they will appear in the panel. */
export function revealWords(text: string, count: number): string {
  const trimmed = text.trim();
  if (!trimmed || count <= 0) return "";
  const words = trimmed.split(/\s+/);
  if (count >= words.length) return trimmed;
  return words.slice(0, count).join(" ");
}

/**
 * Advance the visible text by one word. A provider chunk that contains the
 * whole sentence still yields only the next word.
 */
export function paceStep(target: string, shownWords: number): { text: string; shownWords: number; caughtUp: boolean } {
  const total = countWords(target);
  const shown = Math.max(0, shownWords);
  if (shown >= total) return { text: target.trim(), shownWords: total, caughtUp: true };
  const next = shown + 1;
  return { text: revealWords(target, next), shownWords: next, caughtUp: next >= total };
}

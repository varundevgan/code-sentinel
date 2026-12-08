/** Join the configured free-server origin to `/api/complete` once. */
export function freeCompleteUrl(serverUrl: string): string {
  const trimmed = serverUrl.trim().replace(/\/+$/, "");
  if (/\/api\/complete$/i.test(trimmed)) return trimmed;
  return `${trimmed}/api/complete`;
}

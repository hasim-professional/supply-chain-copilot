// Server-only history gate. HISTORY_PASSWORD lives in process.env and must
// never be imported by client components — they send it as x-history-password.
export function getHistoryPassword(): string | null {
  const p = process.env.HISTORY_PASSWORD;
  return p && p.length > 0 ? p : null;
}

// Fail closed: no password configured → deny. Compare in constant time.
export function isHistoryAuthorized(req: Request): boolean {
  const expected = getHistoryPassword();
  if (!expected) return false;
  const url = new URL(req.url);
  const got =
    req.headers.get("x-history-password") ?? url.searchParams.get("password") ?? "";
  if (got.length === 0 || got.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ got.charCodeAt(i);
  }
  return diff === 0;
}

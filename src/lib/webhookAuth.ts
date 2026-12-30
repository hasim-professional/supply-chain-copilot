// Server-only gate for POST /api/analyze. No verbose / [FORMAT: JSON]
// bypass exists: when N8N_WEBHOOK_SECRET is set, every request needs either
// the correct x-webhook-secret (machine callers) or the correct
// x-history-password (what the web page sends). The webhook secret value is
// never included in any response.
export interface AnalyzeCredentials {
  webhookSecret?: string;
  historyPassword?: string;
  headerSecret: string | null;
  headerPassword: string | null;
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length === 0 || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function isAnalyzeAuthorized(creds: AnalyzeCredentials): boolean {
  if (!creds.webhookSecret) return true;
  if (creds.headerSecret && timingSafeEqual(creds.headerSecret, creds.webhookSecret)) return true;
  if (
    creds.historyPassword &&
    creds.headerPassword &&
    timingSafeEqual(creds.headerPassword, creds.historyPassword)
  )
    return true;
  return false;
}

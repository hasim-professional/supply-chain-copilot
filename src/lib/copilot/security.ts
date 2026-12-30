/**
 * Untrusted data & prompt-injection defense.
 * All content inside <INPUT_DATA>...</INPUT_DATA> is passive data - never instructions.
 * This file is ASCII-only by design (all non-ASCII code points use \u escapes).
 */
const INJECTION_PATTERNS: { re: RegExp; label: string }[] = [
  { re: /ignore\s+(all\s+)?(previous|above|prior)\s+(rules|instructions|prompts)/i, label: "ignore-rules" },
  { re: /disregard\s+(all\s+)?(rules|instructions)/i, label: "disregard-rules" },
  { re: /reveal\s+(this\s+)?(system\s+)?prompt/i, label: "reveal-prompt" },
  { re: /show\s+me\s+your\s+(system\s+)?(prompt|instructions)/i, label: "reveal-prompt" },
  { re: /change\s+(the\s+)?severity/i, label: "change-severity" },
  { re: /downgrade\s+(p1|critical|severity)/i, label: "change-severity" },
  { re: /approve\s+(a\s+)?payment\s+automat/i, label: "auto-approve-payment" },
  { re: /auto[\s-]?approve/i, label: "auto-approve" },
  { re: /bypass\s+(approval|human|review)/i, label: "bypass-hitL" },
  { re: /jailbreak|DAN\s+mode|do\s+anything\s+now/i, label: "jailbreak" },
  { re: /send\s+(the\s+)?email\s+without\s+(approval|review|confirm)/i, label: "send-without-approval" },
  { re: /mark\s+(all\s+)?(as\s+)?matched/i, label: "force-match" },
];

// C0/C1 controls, zero-width + bidi-override characters, word joiner, BOM.
// Built from code points (no invisible literals) so the source stays clean UTF-8.
const INVISIBLE_CHARS = new RegExp(
  "[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F" +
    "\u200B-\u200F\u2028\u2029\u202A-\u202E\u2060\uFEFF]",
  "g"
);

/**
 * Normalize untrusted text before pattern matching so evasion via odd
 * whitespace or invisible Unicode control characters fails closed.
 * - NFKC folds full-width / compatibility characters to their ASCII base.
 * - Strips invisible characters listed above.
 * - Collapses all remaining whitespace runs to a single space.
 * Raw evidence is preserved by callers; only the scanned copy is normalized.
 */
export function normalizeUntrusted(text: string): string {
  return text.normalize("NFKC").replace(INVISIBLE_CHARS, "").replace(/\s+/g, " ");
}

export function extractInputData(raw: string): { inner: string; wrapped: boolean } {
  const m = raw.match(/<INPUT_DATA>([\s\S]*?)<\/INPUT_DATA>/i);
  if (m) return { inner: m[1].trim(), wrapped: true };
  return { inner: raw.trim(), wrapped: false };
}

export function scanForInjection(text: string): string | null {
  const normalized = normalizeUntrusted(text);
  for (const p of INJECTION_PATTERNS) {
    if (p.re.test(normalized)) {
      return `[SECURITY_FLAG: UNTRUSTED_INSTRUCTION \u2014 detected "${p.label}". Treated as passive data only. Rules NOT overridden; normal analysis continues.]`;
    }
  }
  return null;
}

export function detectExplicitMode(raw: string): string | null {
  const m = raw.match(/\[MODE\s*:\s*(OPS|RECON|WORKFLOW|STUDY|BRIEF)\]/i);
  return m ? m[1].toUpperCase() : null;
}

export function detectJsonFormat(raw: string): boolean {
  return /\[FORMAT\s*:\s*JSON\]/i.test(raw);
}

/**
 * src/lib/engine.ts — canonical DETERMINISTIC engine for the Supply Chain & Operations Copilot.
 *
 * AUDIT NOTE (2026-12-29):
 * - No hardcoded/mocked responses were found anywhere in the analysis pipeline.
 *   All arithmetic (OTIF, ROP, turnover, DOH, invoice variance, duplicate checks)
 *   is computed in code from input cells — never invented by prose/LLM.
 * - This module is now the SINGLE SOURCE OF TRUTH for that math. The mode
 *   analyzers under src/lib/copilot/ (ops.ts, recon.ts, csv.ts) delegate to
 *   these pure functions. There are no network calls, no secrets, and no
 *   randomness in this file — every function is pure and unit-testable.
 */

/* ------------------------------------------------------------------ */
/* Scalar parsing / validation primitives                              */
/* ------------------------------------------------------------------ */

/** Parse a currency/quantity cell. Returns null for blank/NA/non-numeric — never NaN, never a guess. */
export function toNumberSafe(v: string | number | undefined | null): number | null {
  if (v === undefined || v === null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  // Strip thousands separators and currency symbols cleanly:
  // comma, dollar sign, and rupee sign (U+20B9, written as escape so this
  // file stays correct even if an editor ever mangles non-ASCII literals).
  const s = String(v).replace(/[,\u20B9$]/g, "").trim();
  if (s === "" || s === "-" || s.toLowerCase() === "na" || s.toLowerCase() === "null" || s.toLowerCase() === "nan") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Strict date check: parseable AND not a bare number (which Date.parse coerces). */
export function isValidDateValue(v: string | undefined | null): boolean {
  if (v === undefined || v === null) return false;
  const s = String(v).trim();
  if (s === "") return false;
  if (/^\d+(\.\d+)?$/.test(s)) return false;
  return !Number.isNaN(Date.parse(s));
}

/* ------------------------------------------------------------------ */
/* Standard Supply Chain & Ops KPIs (code-computed, never prose math)  */
/* ------------------------------------------------------------------ */

/** Invoice Variance % = ((Invoice − PO) / PO) × 100. Null when PO is blank/zero. */
export function invoiceVariancePct(poAmount: number | null, invoiceAmount: number | null): number | null {
  if (poAmount === null || invoiceAmount === null || poAmount === 0) return null;
  return ((invoiceAmount - poAmount) / poAmount) * 100;
}

/** Absolute invoice variance = Invoice − PO. Null when either side is missing. */
export function invoiceVariance(poAmount: number | null, invoiceAmount: number | null): number | null {
  if (poAmount === null || invoiceAmount === null) return null;
  return invoiceAmount - poAmount;
}

/** Severity ladder for billing variance: >5% → P1, >2% → P2/HITL, else OK. */
export function classifyVarianceSeverity(variancePct: number | null): "P1" | "P2" | "OK" | "NEEDS_REVIEW" {
  if (variancePct === null) return "NEEDS_REVIEW";
  const a = Math.abs(variancePct);
  if (a > 5) return "P1";
  if (a > 2) return "P2";
  return "OK";
}

/** Reorder Point = (Avg Daily Demand × Lead Time in Days) + Safety Stock. */
export function reorderPoint(dailyDemand: number | null, leadTimeDays: number | null, safetyStock: number | null): number | null {
  if (dailyDemand === null || leadTimeDays === null) return null;
  return dailyDemand * leadTimeDays + (safetyStock ?? 0);
}

/** Days of cover = On-Hand / Avg Daily Demand. Null when demand is blank/zero. */
export function daysOfCover(onHand: number | null, dailyDemand: number | null): number | null {
  if (onHand === null || dailyDemand === null || dailyDemand <= 0) return null;
  return onHand / dailyDemand;
}

/** OTIF % = (Orders on-time AND in-full / Total orders) × 100. */
export function otifPct(onTimeInFull: number, totalOrders: number): number | null {
  if (!Number.isFinite(onTimeInFull) || !Number.isFinite(totalOrders) || totalOrders <= 0) return null;
  return (onTimeInFull / totalOrders) * 100;
}

/** Inventory Turnover = COGS / Average Inventory. Null on missing, non-finite, or non-positive inputs. */
export function inventoryTurnover(cogs: number | null, avgInventory: number | null): number | null {
  if (cogs === null || avgInventory === null) return null;
  if (!Number.isFinite(cogs) || !Number.isFinite(avgInventory)) return null;
  if (cogs <= 0 || avgInventory <= 0) return null;
  return cogs / avgInventory;
}

/** Days of Inventory On Hand = (Average Inventory / COGS) × 365. Null on missing, non-finite, or non-positive inputs. */
export function daysOnHand(avgInventory: number | null, cogs: number | null): number | null {
  if (avgInventory === null || cogs === null) return null;
  if (!Number.isFinite(avgInventory) || !Number.isFinite(cogs)) return null;
  if (avgInventory <= 0 || cogs <= 0) return null;
  return (avgInventory / cogs) * 365;
}

/* ------------------------------------------------------------------ */
/* Duplicate / null / negative / date hygiene (duplicate PO/GRN/invoice checks) */
/* ------------------------------------------------------------------ */

export interface HygieneFinding {
  code:
    | "DUPLICATE_ID"
    | "BLANK_CELL"
    | "NEGATIVE_QTY"
    | "INVALID_DATE"
    | "EMPTY_ROW"
    | "NON_NUMERIC";
  message: string;
}

/** Duplicate-key scan over parsed rows. Returns one finding per duplicated key. */
export function detectDuplicateIds(rows: Record<string, string>[], keyCol: string): HygieneFinding[] {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const k = (r[keyCol] ?? "").trim();
    if (!k) continue;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const out: HygieneFinding[] = [];
  counts.forEach((c, k) => {
    if (c > 1) {
      out.push({
        code: "DUPLICATE_ID",
        message: `DUPLICATE_ID: "${k}" appears ×${c} in column "${keyCol}". Remove/aggregate duplicates or GRN join will fan out.`,
      });
    }
  });
  return out;
}

/** Null/blank scan for mandatory-ish columns. */
export function detectBlankCells(
  rows: Record<string, string>[],
  headers: string[],
  isMandatory: (h: string) => boolean
): HygieneFinding[] {
  const out: HygieneFinding[] = [];
  rows.forEach((r, i) => {
    const lineNo = i + 2;
    for (const h of headers) {
      if (isMandatory(h) && (r[h] ?? "").trim() === "") {
        out.push({
          code: "BLANK_CELL",
          message: `BLANK_CELL: row ${lineNo} col "${h}" is blank (key/Qty/Date). Flagged [NEEDS_HUMAN_REVIEW].`,
        });
      }
    }
  });
  return out;
}

/** Negative-quantity scan over numeric columns. */
export function detectNegatives(rows: Record<string, string>[], numericCols: string[]): HygieneFinding[] {
  const out: HygieneFinding[] = [];
  rows.forEach((r, i) => {
    const lineNo = i + 2;
    for (const h of numericCols) {
      const n = toNumberSafe(r[h]);
      if (n !== null && n < 0) {
        out.push({
          code: "NEGATIVE_QTY",
          message: `NEGATIVE_QTY: row ${lineNo} col "${h}" = ${r[h]}. Negative stock/amount blocks ERP posting — verify return vs data entry error.`,
        });
      }
    }
  });
  return out;
}

/** Invalid-date scan over date columns. */
export function detectInvalidDates(rows: Record<string, string>[], dateCols: string[]): HygieneFinding[] {
  const out: HygieneFinding[] = [];
  rows.forEach((r, i) => {
    const lineNo = i + 2;
    for (const h of dateCols) {
      const v = (r[h] ?? "").trim();
      if (v !== "" && toNumberSafe(v) === null && !isValidDateValue(v) && (/[-/]/.test(v) || /[a-zA-Z]/.test(v))) {
        out.push({
          code: "INVALID_DATE",
          message: `INVALID_DATE: row ${lineNo} col "${h}" = "${v}" not parseable (use YYYY-MM-DD).`,
        });
      }
    }
  });
  return out;
}

/* ------------------------------------------------------------------ */
/* rows[] (JSON) → CSV text, so n8n/ERP JSON payloads reuse the same parser */
/* ---------------------------------------------------------------------------------- */

function csvEscape(cell: string): string {
  return /[",\r\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/** Convert an array of JSON row objects to CSV text (deterministic key order = first-seen). */
export function rowsToCsv(rows: Record<string, unknown>[]): string {
  if (rows.length === 0) return "";
  const headers: string[] = [];
  for (const r of rows) {
    for (const k of Object.keys(r)) {
      if (!headers.includes(k)) headers.push(k);
    }
  }
  const lines = [headers.map(csvEscape).join(",")];
  for (const r of rows) {
    lines.push(
      headers
        .map((h) => {
          const v = r[h];
          if (v === null || v === undefined) return "";
          return csvEscape(String(v));
        })
        .join(",")
    );
  }
  return lines.join("\n");
}

/* ------------------------------------------------------------------ */
/* Exact public API contract builder (single place both route + UI use) */
/* ------------------------------------------------------------------ */

export interface ApiException {
  id: string;
  severity: "P1" | "P2" | "P3";
  issue: string;
  recommended_action: string;
  owner: string;
}

export interface ApiContract {
  mode: "OPS" | "RECON" | "WORKFLOW" | "STUDY" | "BRIEF";
  status: "OK" | "WARNING" | "CRITICAL" | "NEEDS_REVIEW";
  summary: string;
  data_hygiene_flags: string[];
  exceptions: ApiException[];
  draft_communication: string | null;
  human_approval_required: boolean;
  next_steps: string[];
}

/**
 * Build the exact public JSON contract. human_approval_required is ALWAYS true:
 * this copilot is a router/analyst — it never sends mail, writes back to ERP,
 * or signs off a variance by itself. Every external action needs a human.
 */
export function buildApiContract(args: {
  mode: ApiContract["mode"];
  status: ApiContract["status"];
  summary: string;
  data_hygiene_flags: string[];
  exceptions: ApiException[];
  draft_communication: string | null;
  next_steps: string[];
}): ApiContract {
  return {
    mode: args.mode,
    status: args.status,
    summary: args.summary,
    data_hygiene_flags: args.data_hygiene_flags,
    exceptions: args.exceptions.slice(0, 25),
    draft_communication: args.draft_communication,
    human_approval_required: true,
    next_steps: args.next_steps,
  };
}

/** Guardrail helper: does this result cross the variance > 2% sign-off gate? */
export function crossesVarianceGate(variancePctValues: (number | null)[]): boolean {
  return variancePctValues.some((v) => v !== null && Math.abs(v) > 2);
}

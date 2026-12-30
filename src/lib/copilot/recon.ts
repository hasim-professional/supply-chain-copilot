import { findCol, normKey, toNumber, type ParsedCSV } from "./csv";
import { invoiceVariance, invoiceVariancePct } from "@/lib/engine";
import type { ReconLine } from "./types";

// Exact (normalized) header match — no partial fallback. The old partial
// fallback aliased po_amount as the invoice column via generic "amount".
function findExactCol(headers: string[], candidates: string[]): string | null {
  const map = new Map(headers.map((h) => [normKey(h), h]));
  for (const c of candidates) {
    const hit = map.get(normKey(c));
    if (hit) return hit;
  }
  return null;
}

interface ReconOut {
  lines: ReconLine[];
  overall: string;
  verifiedFacts: string[];
  inferredRisks: string[];
  auditTrail: string[];
}

export function analyzeRecon(parsed: ParsedCSV, rawText: string): ReconOut {
  const verifiedFacts: string[] = [];
  const inferredRisks: string[] = [];
  const auditTrail: string[] = [];
  const lines: ReconLine[] = [];

  if (!parsed.looksLikeCsv) {
    verifiedFacts.push("No CSV table detected — 3-way PO↔GRN↔Invoice check requires structured rows.");
    inferredRisks.push("Free-text invoice note cannot be reconciled deterministically; amounts must be tabulated first.");
    return {
      lines, overall: "NEEDS_REVIEW — no rows to reconcile",
      verifiedFacts, inferredRisks,
      auditTrail: ["No CSV parsed; recon skipped."],
    };
  }

  const H = parsed.headers;
  const rows = parsed.rows;
  verifiedFacts.push(`Reconciliation scope: ${rows.length} reference(s). Columns: ${H.join(" | ")}.`);

  const refCol = findCol(H, ["ref_id", "ref", "invoice_no", "invoice_number", "po_no", "po_number", "id", "order_id", "line_id"]) ?? H[0];
  const poCol = findCol(H, ["po_amount", "po_total", "po_value", "expected", "po_amt", "order_amount"]);
  // GRN *amount* columns only — grn_qty / received_qty are quantities and must
  // never be compared against money amounts.
  const grnMoneyCol = findExactCol(H, ["grn_amount", "grn_total", "grn_value", "received_amount", "grn_amt", "grn"]);
  const grnQtyCol = findExactCol(H, ["grn_qty", "received_qty"]);
  // Invoice / tax columns use exact matching only (no bare "amount" fallback).
  let invCol = findExactCol(H, ["invoice_amount", "invoice_total", "invoice_value", "billed", "actual"]);
  const taxCol = findExactCol(H, ["tax", "gst", "gst_amount", "tax_amount", "vat"]);
  const poTaxCol = findExactCol(H, ["po_tax", "po_gst"]);
  // A column shared with PO is not a real invoice column — never MATCHED off it.
  if (invCol !== null && invCol === poCol) invCol = null;
  const datePoCol = findCol(H, ["po_date"]);
  const dateGrnCol = findCol(H, ["grn_date", "received_date"]);
  const dateInvCol = findCol(H, ["invoice_date", "billing_date"]);
  // Any other column containing "grn" (except the GRN date and GRN document
  // numbers) that we do not recognise is unmappable evidence — never MATCHED
  // off such a file. grn_no / grn_number / grn_id / grn_ref are document
  // numbers, like po_no and invoice_no — never evidence, never unknown.
  const grnDocCols: string[] = H.filter((h) =>
    ["grnno", "grnnumber", "grnid", "grnref"].includes(normKey(h))
  );
  const recognizedGrn = new Set<string>(
    [...grnDocCols, grnMoneyCol, grnQtyCol, dateGrnCol].filter((c): c is string => c !== null)
  );
  const grnUnknownCols = H.filter((h) => normKey(h).includes("grn") && !recognizedGrn.has(h));

  if (!poCol && !invCol) {
    verifiedFacts.push("[MISSING_DATA] No PO-amount / Invoice-amount columns found — variance cannot be computed. Need at least two of: po_amount, grn_amount, invoice_amount.");
  }

  rows.forEach((r, idx) => {
    const lineNo = idx + 2;
    const refId = (r[refCol] ?? "").trim() || `[MISSING_DATA: row ${lineNo} ref]`;
    const expected = poCol ? toNumber(r[poCol]) : null;
    const actual = invCol ? toNumber(r[invCol]) : null;
    // A GRN amount column that exists but is blank is missing evidence — never MATCHED.
    const grnCell = grnMoneyCol ? (r[grnMoneyCol] ?? "").trim() : "";
    const grnBlank = grnMoneyCol !== null && grnCell === "";
    const grnAmt = !grnBlank && grnCell !== "" ? toNumber(grnCell) : null;
    const grnInvalid = grnMoneyCol !== null && !grnBlank && grnAmt === null;
    const taxInv = taxCol ? toNumber(r[taxCol]) : null;
    const taxPo = poTaxCol ? toNumber(r[poTaxCol]) : null;

    // Engine-computed 3-way variance — never prose math.
    const variance: number | null = invoiceVariance(expected, actual);
    const variancePct: number | null = invoiceVariancePct(expected, actual);
    if (expected !== null && actual !== null) {
      auditTrail.push(`${refId}: Variance = ${actual} − ${expected} = ${variance?.toFixed(2)}; Variance% = ((${actual}−${expected})/${expected})×100 = ${variancePct !== null ? variancePct.toFixed(2) + "%" : "n/a (PO=0)"} [engine.invoiceVariance(Pct)]`);
    }

    let status: ReconLine["status"] = "MATCHED";
    let reasonCode = "EXACT_MATCH";
    let action = "No action — file for sign-off.";

    const blankRef = !r[refCol] || (r[refCol] ?? "").trim() === "";
    const blankExpected = poCol && ((r[poCol] ?? "").trim() === "");
    const blankActual = invCol && ((r[invCol] ?? "").trim() === "");

    if (blankRef || (poCol && blankExpected && invCol && blankActual)) {
      status = "EXCEPTION"; reasonCode = "UNMAPPED_REF";
      action = "Map reference to PO/GRN in ERP; do not post until ref is resolved.";
    } else if (expected === null || actual === null) {
      status = "EXCEPTION"; reasonCode = "MISSING_AMOUNT";
      action = `[NEEDS_HUMAN_REVIEW] Missing ${expected === null ? (poCol ?? "expected") : (invCol ?? "actual")} amount for ${refId} — pull ERP document and re-run.`;
    } else if (grnUnknownCols.length > 0) {
      status = "EXCEPTION"; reasonCode = "GRN_COL_UNRECOGNIZED";
      action = `[NEEDS_HUMAN_REVIEW] Unrecognized GRN column(s) ${grnUnknownCols.map((c) => `"${c}"`).join(", ")} for ${refId} — map to a GRN amount/date/quantity column in ERP before sign-off.`;
    } else if (grnMoneyCol === null) {
      // No recognised GRN amount column — 3-way match impossible. Never
      // MATCHED or PARTIAL_MATCH; human review required.
      status = "EXCEPTION"; reasonCode = "GRN_MISSING";
      action = grnQtyCol !== null
        ? `[NEEDS_HUMAN_REVIEW] No GRN amount column for ${refId} (only quantity "${grnQtyCol}") — attach GRN value evidence before sign-off.`
        : `[NEEDS_HUMAN_REVIEW] No GRN amount column for ${refId} — attach GRN proof before sign-off.`;
    } else if (grnBlank || grnInvalid || (grnAmt !== null && grnAmt !== expected)) {
      // GRN evidence check runs BEFORE any variance logic: a blank GRN cell, a
      // non-numeric GRN cell, or a GRN value that disagrees with PO blocks
      // MATCHED even at 0 variance.
      status = "EXCEPTION"; reasonCode = grnBlank ? "GRN_MISSING" : grnInvalid ? "GRN_INVALID" : "GRN_VALUE_MISMATCH";
      action = grnBlank
        ? `[NEEDS_HUMAN_REVIEW] GRN column "${grnMoneyCol}" is blank for ${refId} — attach GRN proof before sign-off.`
        : grnInvalid
          ? `[NEEDS_HUMAN_REVIEW] GRN column "${grnMoneyCol}" = "${grnCell}" is not a valid number for ${refId} — correct the value before sign-off.`
          : `Compare GRN value ${grnAmt} vs PO ${expected} for ${refId}; short-receipt likely — hold payment.`;
    } else if (taxCol !== null && poTaxCol !== null && taxInv !== null && taxPo !== null && Math.abs(taxInv - taxPo) > 0.01) {
      status = "EXCEPTION"; reasonCode = "TAX_GST_MISMATCH";
      action = `Verify GST rate/master for ${refId}; hold ITC claim until corrected invoice received.`;
    } else if (variance !== null && Math.abs(variance) < 0.01) {
      status = "MATCHED"; reasonCode = "EXACT_MATCH"; action = "No action — file for sign-off.";
    } else if (variance !== null && Math.abs(variance) < 1 && variancePct !== null && Math.abs(variancePct) < 0.5) {
      status = "PARTIAL_MATCH"; reasonCode = "ROUNDING_GAP";
      action = "Accept rounding per policy (≤ ₹1); document rounding ledger and approve.";
    } else if (variancePct !== null && Math.abs(variancePct) <= 2) {
      status = "PARTIAL_MATCH"; reasonCode = "TIMING_OR_MINOR_VARIANCE";
      action = "Check GRN/posting date vs invoice date (timing difference); accrue if goods received, reverse if not.";
    } else if (variancePct !== null && Math.abs(variancePct) > 2) {
      status = "EXCEPTION"; reasonCode = Math.abs(variancePct) > 5 ? "BILLING_MISMATCH_GT5PCT" : "VARIANCE_GT2PCT";
      action = `Hold payment for ${refId}; run 3-way check PO↔GRN↔Invoice and escalate to vendor + Finance Lead.`;
    }

    // duplicate ref detection
    const dupCount = rows.filter((x) => (x[refCol] ?? "").trim() === (r[refCol] ?? "").trim() && (r[refCol] ?? "").trim() !== "").length;
    if (dupCount > 1 && (status === "MATCHED" || status === "PARTIAL_MATCH")) {
      status = "EXCEPTION"; reasonCode = "DUPLICATE_ENTRY";
      action = `Duplicate ${refId} ×${dupCount} — void duplicate before payment; check ERP for double posting.`;
    }

    // timing difference via dates
    if ((dateGrnCol || datePoCol) && dateInvCol && status === "PARTIAL_MATCH") {
      const d1 = r[dateGrnCol ?? datePoCol ?? ""] ?? "";
      const d2 = r[dateInvCol] ?? "";
      if (d1 && d2) {
        const t1 = Date.parse(d1); const t2 = Date.parse(d2);
        if (!Number.isNaN(t1) && !Number.isNaN(t2)) {
          const diffDays = Math.round((t2 - t1) / 86400000);
          if (Math.abs(diffDays) > 0) {
            reasonCode = `TIMING_DIFF_${diffDays}D`;
            action = `Timing difference (${diffDays}d between documents) — accrue in current period, auto-reverse next.`;
          }
        }
      }
    }

    lines.push({ refId, expected, actual, variance, variancePct, status, reasonCode, action });
  });

  const exc = lines.filter((l) => l.status === "EXCEPTION").length;
  const part = lines.filter((l) => l.status === "PARTIAL_MATCH").length;
  const matched = lines.filter((l) => l.status === "MATCHED").length;
  const gt5 = lines.filter((l) => l.variancePct !== null && Math.abs(l.variancePct) > 5).length;

  let overall = `MATCHED — ${matched}/${lines.length} exact, ${part} partial, ${exc} exceptions. Ready for supervisor sign-off after triple-check.`;
  if (exc > 0) overall = `EXCEPTION — ${exc} exception(s) (${gt5} with variance >5%), ${part} partial, ${matched} matched. Payment HOLD on exceptions.`;
  else if (part > 0) overall = `PARTIAL_MATCH — ${part} rounding/timing item(s), ${matched} matched. Accrue partials, then sign off.`;

  if (exc > 0) inferredRisks.push(`${exc} exception(s) risk double-payment or GST ITC loss if posted without 3-way evidence. ${gt5} exceed 5% billing tolerance.`);
  if (part > 0) inferredRisks.push(`${part} partial match(es) likely timing/rounding — confirm period-cutoff before month-end close.`);
  if (!grnMoneyCol) inferredRisks.push("GRN amount column absent — 3-way check degrades to 2-way (PO↔Invoice); GRN evidence still required for audit.");
  if (matched === lines.length && lines.length > 0) inferredRisks.push("All lines matched on amounts — residual risk is duplicate posting and wrong GL mapping, not amount variance.");

  return { lines, overall, verifiedFacts, inferredRisks, auditTrail };
}

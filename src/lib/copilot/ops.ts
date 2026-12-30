import { findCol, toNumber, type ParsedCSV } from "./csv";
import { invoiceVariancePct, daysOfCover, otifPct } from "@/lib/engine";
import type { OpsException } from "./types";

interface OpsOut {
  exceptions: OpsException[];
  verifiedFacts: string[];
  inferredRisks: string[];
  kpis: { name: string; formula: string; value: string; verifyWith: string }[];
  auditTrail: string[];
}

export function analyzeOps(parsed: ParsedCSV, rawText: string): OpsOut {
  const exceptions: OpsException[] = [];
  const verifiedFacts: string[] = [];
  const inferredRisks: string[] = [];
  const kpis: OpsOut["kpis"] = [];
  const auditTrail: string[] = [];

  if (!parsed.looksLikeCsv) {
    verifiedFacts.push(`Input is free text (${rawText.slice(0, 120).length > 0 ? rawText.split(/\r?\n/).length : 0} line(s)), not a CSV — no deterministic row checks possible.`);
    inferredRisks.push("Free-text dispatch/ERP note without structured IDs — SLA and stock impact cannot be verified; request CSV export.");
    exceptions.push({
      id: "[NEEDS_HUMAN_REVIEW]",
      issue: "Unstructured input — no SKU/Order IDs or quantities to triage",
      severity: "P3",
      rootCauseHypothesis: "Input is narrative, not an ERP/CSV export. Requires structured extract before exception scoring.",
      recommendedAction: "Paste CSV export (headers + rows) or attach PO/GRN/inventory file and re-run [MODE: OPS].",
      owner: "Ops Analyst",
      verifiedFact: "No parseable header row with comma delimiter found.",
    });
    return { exceptions, verifiedFacts, inferredRisks, kpis, auditTrail };
  }

  const H = parsed.headers;
  const rows = parsed.rows;
  verifiedFacts.push(`Reviewed ${rows.length} record(s) across ${H.length} column(s): ${H.join(" | ")}.`);
  auditTrail.push(`OPS scan: ${rows.length} rows, key col = "${H[0]}".`);

  const idCol = findCol(H, ["sku", "item_code", "material", "order_id", "id", "ref", "po_no", "shipment_id"]) ?? H[0];
  const onHandCol = findCol(H, ["on_hand", "onhand", "stock", "available", "qty_on_hand", "balance"]);
  const ropCol = findCol(H, ["reorder_point", "rop", "reorder", "re_order"]);
  const demandCol = findCol(H, ["daily_demand", "avg_daily_demand", "avg_demand", "demand", "daily_usage", "consumption"]);
  const leadCol = findCol(H, ["lead_time_days", "lead_time", "leadtime", "lead_days"]);
  const safetyCol = findCol(H, ["safety_stock", "safety", "ss"]);
  const statusCol = findCol(H, ["status", "delivery_status", "shipment_status", "state"]);
  const slaCol = findCol(H, ["sla_date", "due_date", "promised_date", "required_date", "eta", "delivery_date"]);
  const delayCol = findCol(H, ["delay_hours", "delay_days", "delay", "days_late", "late_days"]);
  const qtyCol = findCol(H, ["qty", "quantity", "ordered_qty", "order_qty"]);
  const fullQtyCol = findCol(H, ["delivered_qty", "received_qty", "fulfilled_qty", "grn_qty"]);
  const invoiceCol = findCol(H, ["invoice_amount", "invoice_total", "billed"]);
  const poAmtCol = findCol(H, ["po_amount", "po_total", "po_value", "order_amount"]);

  let p1 = 0, p2 = 0;

  rows.forEach((r, idx) => {
    const lineNo = idx + 2;
    const id = (r[idCol] ?? "").trim() || `[MISSING_DATA: row ${lineNo} — no ${idCol}]`;
    const onHand = onHandCol ? toNumber(r[onHandCol]) : null;
    const rop = ropCol ? toNumber(r[ropCol]) : null;
    const demand = demandCol ? toNumber(r[demandCol]) : null;
    const lead = leadCol ? toNumber(r[leadCol]) : null;
    const safety = safetyCol ? toNumber(r[safetyCol]) : null;
    const status = statusCol ? (r[statusCol] ?? "").toLowerCase().trim() : "";
    const delayH = delayCol ? toNumber(r[delayCol]) : null;
    const qty = qtyCol ? toNumber(r[qtyCol]) : null;
    const fullQty = fullQtyCol ? toNumber(r[fullQtyCol]) : null;
    const invAmt = invoiceCol ? toNumber(r[invoiceCol]) : null;
    const poAmt = poAmtCol ? toNumber(r[poAmtCol]) : null;

    // 1) Active stockout
    if (onHand !== null && onHand <= 0) {
      p1++;
      exceptions.push({
        id, issue: `Active stockout — ${onHandCol} = ${r[onHandCol ?? ""]} (row ${lineNo})`, severity: "P1",
        rootCauseHypothesis: "Demand exceeded replenishment or inbound GRN delayed; verify open POs and last GRN date before concluding.",
        recommendedAction: `Block new promises for ${id}; expedite PO and allocate substitute. Recompute ROP in Excel: =(${demand ?? "[MISSING_DATA: daily_demand]"}*${lead ?? "[MISSING_DATA: lead_time]"})+${safety ?? "[MISSING_DATA: safety_stock]"}.`,
        owner: "Inventory Controller", verifiedFact: `${idCol}="${id}", ${onHandCol}="${r[onHandCol ?? ""]}" present in input.`,
      });
      return;
    }
    // 2) Billing mismatch >5% (engine-computed — never prose math)
    if (invAmt !== null && poAmt !== null && poAmt !== 0) {
      const varPct = invoiceVariancePct(poAmt, invAmt) ?? 0;
      auditTrail.push(`Row ${lineNo} (${id}): Invoice Variance % = ((${invAmt}-${poAmt})/${poAmt})×100 = ${varPct.toFixed(2)}% [engine.invoiceVariancePct]`);
      if (Math.abs(varPct) > 5) {
        p1++;
        exceptions.push({
          id, issue: `Billing mismatch ${varPct.toFixed(2)}% — PO ${poAmt} vs Invoice ${invAmt} (row ${lineNo})`, severity: "P1",
          rootCauseHypothesis: "Price master change, unapproved surcharge, or qty short-billed; needs 3-way PO↔GRN↔Invoice check.",
          recommendedAction: `Hold payment for ${id}; run in Excel: =((Invoice-PO)/PO)*100 and attach GRN. Escalate to Finance Lead.`,
          owner: "Finance Lead", verifiedFact: `PO="${r[poAmtCol ?? ""]}", Invoice="${r[invoiceCol ?? ""]}" present in input.`,
        });
        return;
      }
    }
    // 3) Blocked / missed SLA
    if (status && /blocked|cancelled|canceled|failed|missed|short|backorder/.test(status)) {
      p1++;
      exceptions.push({
        id, issue: `Blocked / missed SLA — status "${r[statusCol ?? ""]}" (row ${lineNo})`, severity: "P1",
        rootCauseHypothesis: "Carrier capacity, customs hold, or vendor non-performance; confirm with vendor POD/AWB.",
        recommendedAction: `Call vendor today for ${id}; re-plan dispatch and notify customer with revised ETA.`,
        owner: "Logistics Manager", verifiedFact: `status="${r[statusCol ?? ""]}" present in input.`,
      });
      return;
    }
    // SLA date in past? check
    if (slaCol && r[slaCol]) {
      const t = Date.parse(r[slaCol]);
      if (!Number.isNaN(t) && t < Date.now() - 24 * 3600 * 1000 && (!status || !/delivered|completed|closed|received/i.test(status))) {
        p1++;
        exceptions.push({
          id, issue: `Missed customer SLA — ${slaCol} ${r[slaCol]} is past due (row ${lineNo})`, severity: "P1",
          rootCauseHypothesis: "Late dispatch or partial fulfillment; verify POD vs SLA clock.",
          recommendedAction: `Prioritize ${id} for today dispatch; send proactive delay notice with new SLA.`,
          owner: "Logistics Manager", verifiedFact: `${slaCol}="${r[slaCol]}" present in input and earlier than today.`,
        });
        return;
      }
    }
    // 4) Partial fulfillment
    if (qty !== null && fullQty !== null && fullQty < qty) {
      p2++;
      exceptions.push({
        id, issue: `Partial fulfillment — ordered ${qty}, delivered/received ${fullQty} (row ${lineNo})`, severity: "P2",
        rootCauseHypothesis: "Vendor short-pick or split shipment; balance qty may be in transit.",
        recommendedAction: `Confirm balance ${qty - fullQty} ETA with vendor for ${id}; update ERP backorder.`,
        owner: "Vendor Manager", verifiedFact: `ordered="${r[qtyCol ?? ""]}", delivered="${r[fullQtyCol ?? ""]}" present in input.`,
      });
      return;
    }
    // 5) Vendor delay >48h
    if (delayH !== null) {
      let hours = delayH;
      if (delayCol && /day/i.test(delayCol)) hours = delayH * 24;
      if (hours > 48) {
        p2++;
        exceptions.push({
          id, issue: `Vendor delay ${hours.toFixed(0)}h (>${48}h threshold) — ${delayCol} = ${r[delayCol ?? ""]} (row ${lineNo})`, severity: "P2",
          rootCauseHypothesis: "Upstream delay or transport bottleneck; penalty/SLA clock may apply.",
          recommendedAction: `Escalate ${id} to vendor; log delay reason code and claim SLA credit if contracted.`,
          owner: "Vendor Manager", verifiedFact: `${delayCol}="${r[delayCol ?? ""]}" present in input.`,
        });
        return;
      }
    }
    if (status && /delayed|late|pending|in_transit|in transit|partial/i.test(status)) {
      p2++;
      exceptions.push({
        id, issue: `In-transit / delayed status "${r[statusCol ?? ""]}" (row ${lineNo})`, severity: "P2",
        rootCauseHypothesis: "Shipment moving but behind plan; track AWB for live milestone.",
        recommendedAction: `Track ${id} milestone daily; alert customer if ETA slips >24h.`,
        owner: "Logistics Manager", verifiedFact: `status="${r[statusCol ?? ""]}" present in input.`,
      });
      return;
    }
    // 6) Approaching ROP / <7 days cover (engine-computed — never prose math)
    const cover: number | null = daysOfCover(onHand, demand);
    if (rop !== null && onHand !== null && onHand <= rop && onHand > 0) {
      p2++;
      const cStr = cover !== null ? `${cover.toFixed(1)} days cover` : "cover [MISSING_DATA: daily_demand]";
      exceptions.push({
        id, issue: `At/below reorder point — on-hand ${onHand} ≤ ROP ${rop} (${cStr}, row ${lineNo})`, severity: "P2",
        rootCauseHypothesis: "Consumption outpacing replenishment; safety stock may be thin for lead-time variability.",
        recommendedAction: `Raise PO for ${id} now. Verify in Excel: ROP=(DailyDemand×LeadTime)+SafetyStock; Cover=OnHand/DailyDemand.`,
        owner: "Inventory Controller", verifiedFact: `${onHandCol}="${r[onHandCol ?? ""]}", ${ropCol}="${r[ropCol ?? ""]}" present in input.`,
      });
      return;
    }
    if (cover !== null && cover < 7 && onHand !== null && onHand > 0) {
      p2++;
      exceptions.push({
        id, issue: `Low cover ${cover.toFixed(1)} days (<7-day threshold) — on-hand ${onHand} (row ${lineNo})`, severity: "P2",
        rootCauseHypothesis: "Demand spike or late inbound; stockout risk within a week.",
        recommendedAction: `Expedite inbound for ${id}; consider transfer from alternate warehouse.`,
        owner: "Inventory Controller", verifiedFact: `computed cover = ${onHand}/${demand} = ${cover.toFixed(2)} days from input values.`,
      });
      return;
    }
    // 7) Negative qty already flagged in hygiene — surface as exception too
    const negCol: string | undefined = H.find((hh: string) => {
      const n = toNumber(rows[idx][hh]);
      return n !== null && n < 0;
    });
    if (negCol) {
      p2++;
      exceptions.push({
        id, issue: `Negative quantity in "${negCol}" = ${rows[idx][negCol]} (row ${lineNo})`, severity: "P2",
        rootCauseHypothesis: "Return/adjustment posted without reference, or sign error on manual entry.",
        recommendedAction: `Freeze posting for ${id}; reconcile ${negCol} against credit note/return GRN.`,
        owner: "ERP Ops", verifiedFact: `"${negCol}"="${rows[idx][negCol]}" present in input.`,
      });
    }
  });

  // KPIs — only where columns support deterministic calc
  if (statusCol && qtyCol && fullQtyCol) {
    const total = rows.length;
    const otif = rows.filter((r) => {
      const s = (r[statusCol] ?? "").toLowerCase();
      const q = toNumber(r[qtyCol]);
      const f = toNumber(r[fullQtyCol]);
      return /deliver|complet|clos|receiv/i.test(s) && q !== null && f !== null && f >= q;
    }).length;
    const pct = otifPct(otif, total) ?? 0;
    kpis.push({
      name: "OTIF",
      formula: "(Orders delivered on/before SLA with full qty / Total Orders) × 100",
      value: `${pct.toFixed(1)}% (${otif}/${total}) — deterministic from status + qty columns`,
      verifyWith: "Excel: =COUNTIFS(status,\"delivered\",delivered_qty,\">=\"&ordered_qty)/COUNTA(status)*100",
    });
    auditTrail.push(`OTIF = (${otif}/${total})×100 = ${pct.toFixed(2)}%`);
  } else if (statusCol) {
    kpis.push({
      name: "OTIF",
      formula: "(Orders delivered on/before SLA date with full qty / Total Orders) × 100",
      value: "[MISSING_DATA: need delivered_qty + ordered_qty columns to compute — not in input]",
      verifyWith: "Add delivered_qty & ordered_qty to export, then Excel: =COUNTIFS(...)/COUNTA(...)*100",
    });
  }
  if (onHandCol && demandCol) {
    const vals = rows.map((r) => {
      const o = toNumber(r[onHandCol]);
      const d = toNumber(r[demandCol]);
      return o !== null && d !== null && d > 0 ? o / d : null;
    }).filter((v): v is number => v !== null);
    if (vals.length) {
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      kpis.push({
        name: "Avg Days of Cover",
        formula: "On-Hand / Avg Daily Demand (per SKU); DOH = (Avg Inventory / COGS) × 365",
        value: `${avg.toFixed(1)} days avg across ${vals.length} SKU(s)`,
        verifyWith: "Excel: =AVERAGE(on_hand_range/daily_demand_range) — array: =AVERAGE(C2:C100/D2:D100)",
      });
      auditTrail.push(`Avg cover = SUM(on_hand/demand)/${vals.length} = ${avg.toFixed(2)} days`);
    }
  }
  if (ropCol && demandCol && leadCol) {
    kpis.push({
      name: "ROP check",
      formula: "ROP = (Avg Daily Demand × Lead Time) + Safety Stock",
      value: `Inputs present (${demandCol}, ${leadCol}, ${safetyCol ?? "no safety_stock col"}) — row-level ROP verified in Recommended Actions`,
      verifyWith: "Excel: =([@DailyDemand]*[@LeadTime])+IF([@SafetyStock]=\"\",0,[@SafetyStock])",
    });
  } else {
    kpis.push({
      name: "ROP",
      formula: "ROP = (Average Daily Demand × Lead Time in Days) + Safety Stock",
      value: "[MISSING_DATA: need daily_demand + lead_time + safety_stock columns]",
      verifyWith: "Excel: =(DailyDemand*LeadTime)+SafetyStock",
    });
  }

  if (exceptions.length === 0) {
    inferredRisks.push("No threshold breach detected on deterministic rules — residual risk is data completeness (missing demand/lead-time hides cover risk).");
  } else {
    inferredRisks.push(
      `${p1} critical (P1) and ${p2} high (P2) items need owner assignment today; unassigned P1s risk SLA penalty and billing leakage.`
    );
    if (!demandCol || !leadCol) inferredRisks.push("Cover/ROP risk is under-stated: daily_demand and/or lead_time columns absent, so low-cover detection was skipped for affected rows.");
  }

  return { exceptions, verifiedFacts, inferredRisks, kpis, auditTrail };
}

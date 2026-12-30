import { extractInputData, scanForInjection, detectExplicitMode, detectJsonFormat } from "./security";
import { parseCSV, hygieneCheck } from "./csv";
import { analyzeOps } from "./ops";
import { analyzeRecon } from "./recon";
import { buildWorkflow } from "./workflow";
import { studyTopic } from "./study";
import { buildBrief } from "./brief";
import type { AnalysisResult, CopilotMode, CopilotStatus, JsonContract, OpsException } from "./types";
import { buildApiContract } from "@/lib/engine";
import { HITL_GATE } from "./types";

export function detectMode(inner: string, explicit: string | null, looksLikeCsv: boolean): CopilotMode {
  if (explicit) return explicit as CopilotMode;
  const t = inner.toLowerCase();
  const scores: Record<CopilotMode, number> = { OPS: 0, RECON: 0, WORKFLOW: 0, STUDY: 0, BRIEF: 0 };
  if (looksLikeCsv) scores.OPS += 4;
  const has = (re: RegExp) => re.test(t);
  if (has(/sku|inventory|stock|dispatch|shipment|warehouse|reorder|lead time|vendor delay|on_hand|deliver/)) scores.OPS += 3;
  if (has(/invoice|billing|ledger|bank statement|gst|payment|variance|reconcile|brs|gstr/)) scores.RECON += 3;
  if (has(/po.*grn|grn.*invoice|3-way|three-way|po_amount|invoice_amount/)) scores.RECON += 2;
  if (has(/n8n|power query|powerquery|\bdax\b|power bi|automate|webhook|api integration|\bm script\b|excel formula/)) scores.WORKFLOW += 4;
  if (has(/what is|define|explain|interview|b\.?com|sap|erp|fifo|lifo|eoq|bullwhip|abc analysis|exam/)) scores.STUDY += 3;
  if (has(/tcs\.ns|reliance\.ns|nvda|github trending|youtube|market|digest|article|brief|takeaway/)) scores.BRIEF += 3;
  if (has(/^[a-z ]{3,60}\?$/) && !looksLikeCsv && t.length < 200) scores.STUDY += 2;
  let best: CopilotMode = "OPS";
  let bestScore = -1;
  (Object.keys(scores) as CopilotMode[]).forEach((m) => {
    if (scores[m] > bestScore) { bestScore = scores[m]; best = m; }
  });
  if (bestScore <= 0) return looksLikeCsv ? "OPS" : "BRIEF";
  return best;
}

function draftOpsEmail(mode: CopilotMode, exceptions: OpsException[], summary: string): string | null {
  const p1s = exceptions.filter((e) => e.severity === "P1").slice(0, 5);
  const p2s = exceptions.filter((e) => e.severity === "P2").slice(0, 3);
  if (!p1s.length && !p2s.length) return null;
  // One row per ID — repeated exceptions for the same ID collapse to the first.
  const seen = new Set<string>();
  const listed: OpsException[] = [];
  for (const e of [...p1s, ...p2s]) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    listed.push(e);
  }
  const p1Ids = [...new Set(p1s.map((e) => e.id))].join(", ");
  const p2Ids = [...new Set(p2s.map((e) => e.id))].join(", ");
  const ids = listed.map((e) => e.id).join(", ");
  const lines = listed.map((e) => `- ${e.id} — ${e.issue} → ${e.recommendedAction}`).join("\n");
  return `Subject: Action required — ${p1s.length ? `P1 exception(s) [${p1Ids}]` : `P2 follow-ups [${p2Ids}]`} — confirm by EOD\n\nDear Vendor / Ops Team,\n\n${summary}\n\nAffected ID(s): ${ids}\n\nDetails:\n${lines}\n\nPlease confirm revised ETA / corrected document by EOD today with AWB / GRN reference. If already dispatched, share POD.\n\nRegards,\nOperations (via Supply Chain Copilot — DRAFT, ${HITL_GATE})`;
}

function draftReconEmail(lines: { refId: string; variancePct: number | null; reasonCode: string }[]): string | null {
  const over = lines.filter((l) => l.variancePct !== null && Math.abs(l.variancePct) > 2);
  if (!over.length) return null;
  // One row per reference — repeated lines for the same ref collapse to the first.
  const seenRefs = new Set<string>();
  const exc: typeof over = [];
  for (const l of over) {
    if (seenRefs.has(l.refId)) continue;
    seenRefs.add(l.refId);
    exc.push(l);
    if (exc.length >= 5) break;
  }
  return `Subject: Payment on hold — invoice variance on ${exc.map((e) => e.refId).join(", ")} — corrected invoice needed\n\nDear Vendor / Finance,\n\nOn 3-way verification (PO↔GRN↔Invoice) the following reference(s) exceed tolerance:\n${exc.map((e) => `- ${e.refId}: variance ${e.variancePct?.toFixed(2)}% (${e.reasonCode})`).join("\n")}\n\nVariance formula (Excel): =((Invoice-PO)/PO)*100. Kindly share corrected invoice / credit note with GRN reference by EOD.\n\nRegards,\nFinance & Ops (via Supply Chain Copilot — DRAFT, ${HITL_GATE})`;
}

export function analyze(rawInput: string, opts?: { mode?: string; sourceLabel?: string }): AnalysisResult {
  const explicit = detectExplicitMode(rawInput) ?? (opts?.mode ? opts.mode.toUpperCase() : null);
  const jsonOnly = detectJsonFormat(rawInput);
  const { inner } = extractInputData(rawInput);
  const securityFlag = scanForInjection(inner);
  const parsed = parseCSV(inner);
  const hygiene = hygieneCheck(parsed);
  const mode = detectMode(inner, explicit, parsed.looksLikeCsv);

  let status: CopilotStatus = "OK";
  let summary = "";
  let verifiedFacts: string[] = [];
  let inferredRisks: string[] = [];
  let recommendedActions: AnalysisResult["recommendedActions"] = [];
  let exceptions: OpsException[] = [];
  let reconLines: AnalysisResult["reconLines"];
  let reconOverall: string | undefined;
  let auditNote: string | undefined;
  let draftCommunication: string | null = null;
  let nextSteps: string[] = [];
  let kpiNotes: AnalysisResult["kpiNotes"] = [];
  let workflow: AnalysisResult["workflow"];
  let study: AnalysisResult["study"];
  let brief: AnalysisResult["brief"];
  let auditTrail: string[] = [];
  let hitlRequired = false;

  if (mode === "OPS") {
    const out = analyzeOps(parsed, inner);
    exceptions = out.exceptions;
    verifiedFacts = out.verifiedFacts;
    inferredRisks = out.inferredRisks;
    kpiNotes = out.kpis;
    auditTrail = out.auditTrail;
    const p1 = exceptions.filter((e) => e.severity === "P1").length;
    const p2 = exceptions.filter((e) => e.severity === "P2").length;
    const p3 = exceptions.filter((e) => e.severity === "P3").length;
    status = p1 > 0 ? "CRITICAL" : p2 > 0 ? "WARNING" : exceptions.length ? "WARNING" : "OK";
    if (parsed.looksLikeCsv) {
      summary = `Reviewed ${parsed.rows.length} record(s): ${p1} P1-critical, ${p2} P2-high, ${p3} P3-low. ${p1 ? "Immediate priority: contain P1 stockouts / SLA misses / billing blocks today." : p2 ? "Immediate priority: clear P2 delays and ROP breaches before they become P1." : "No threshold breach — file hygiene log and proceed."}`;
    } else {
      summary = "Unstructured input — 1 P3 documentation gap. Immediate priority: resubmit as CSV export for deterministic triage.";
      status = "NEEDS_REVIEW";
    }
    draftCommunication = draftOpsEmail(mode, exceptions, summary);
    recommendedActions = exceptions.slice(0, 8).map((e) => ({ action: `${e.id}: ${e.recommendedAction}`, owner: e.owner, priority: e.severity }));
    nextSteps = [
      "Human triple-check: confirm IDs, quantities, and dates in ERP before any email send or PO raise.",
      "Recompute flagged ROP/variance in Excel (formulas in KPI panel) — do not trust prose math.",
      hygiene.some((h) => h.startsWith("DUPLICATE_ID")) ? "Dedupe duplicate IDs in Power Query (Table.Distinct) and re-import." : "Archive this run ID in audit log for SLA evidence.",
    ];
    hitlRequired = p1 > 0;
    auditNote = `OPS triage ${new Date().toISOString().slice(0, 10)} — ${parsed.rows.length} rows, ${exceptions.length} exception(s). Deterministic rules only; figures traced to input cells. ${HITL_GATE}`;
  } else if (mode === "RECON") {
    const out = analyzeRecon(parsed, inner);
    reconLines = out.lines;
    reconOverall = out.overall;
    verifiedFacts = out.verifiedFacts;
    inferredRisks = out.inferredRisks;
    auditTrail = out.auditTrail;
    const exc = out.lines.filter((l) => l.status === "EXCEPTION").length;
    const part = out.lines.filter((l) => l.status === "PARTIAL_MATCH").length;
    status = exc > 0 ? "CRITICAL" : part > 0 ? "WARNING" : out.lines.length ? "OK" : "NEEDS_REVIEW";
    summary = out.lines.length ? `Reconciliation: ${reconOverall}` : "No rows to reconcile — paste PO/GRN/Invoice table and re-run [MODE: RECON].";
    exceptions = out.lines
      .filter((l) => l.status !== "MATCHED")
      .map((l) => ({
        id: l.refId,
        issue: `${l.status} — variance ${l.variance !== null ? l.variance.toFixed(2) : "[MISSING_DATA]"} (${l.variancePct !== null ? l.variancePct.toFixed(2) + "%" : "n/a"}) — ${l.reasonCode}`,
        severity: (l.status === "EXCEPTION" ? "P1" : "P2") as "P1" | "P2",
        rootCauseHypothesis: l.reasonCode.includes("ROUNDING") ? "Sub-rupee rounding or tax-split presentation." : l.reasonCode.includes("TIMING") ? "Period-cutoff timing: GRN and invoice in different periods." : "Price/qty mismatch or duplicate/unmapped doc — verify GRN evidence.",
        recommendedAction: l.action,
        owner: l.reasonCode.includes("TAX") ? "Tax & Finance" : "Finance Lead",
        verifiedFact: `Ref "${l.refId}": expected=${l.expected ?? "[MISSING_DATA]"}, actual=${l.actual ?? "[MISSING_DATA]"} from input.`,
      }));
    kpiNotes = [
      { name: "Invoice Variance %", formula: "((Invoice Amount − PO Amount) / PO Amount) × 100", value: out.lines.length ? `${exc} exception(s), ${part} partial — see variance table` : "[MISSING_DATA: no rows]", verifyWith: "Excel: =IFERROR(((C2-B2)/B2)*100,\"[NEEDS_HUMAN_REVIEW]\")" },
    ];
    draftCommunication = draftReconEmail(out.lines);
    recommendedActions = exceptions.slice(0, 8).map((e) => ({ action: `${e.id}: ${e.recommendedAction}`, owner: e.owner, priority: e.severity }));
    nextSteps = [
      "Human triple-check: tick each variance back to PO, GRN, and invoice PDFs before sign-off.",
      "Park TIMING items as accruals; hold EXCEPTION payments until corrected docs received.",
      "Supervisor sign-off required for any variance >2% before ledger update.",
    ];
    hitlRequired = exc > 0 || out.lines.some((l) => l.variancePct !== null && Math.abs(l.variancePct) > 2);
    auditNote = `Recon sign-off memo — ${new Date().toISOString().slice(0, 10)}: ${reconOverall} Variances recomputed as (Actual−Expected)/Expected×100 in code; preparer ≠ approver. ${HITL_GATE}`;
  } else if (mode === "WORKFLOW") {
    const wf = buildWorkflow(inner);
    workflow = wf;
    verifiedFacts = [`Request type detected from keywords: ${inner.slice(0, 140)}${inner.length > 140 ? "…" : ""}`];
    inferredRisks = ["Manual copy-paste between ERP/Excel/Slack causes silent errors; unguarded AI math and missing HITL are the top automation failure modes."];
    summary = `Workflow pack ready: 5-node n8n flow + ${wf.codeArtifacts.length} copy-paste artifact(s) + 7 guardrails. Paste into n8n / Excel / Power Query and test with one vendor file first.`;
    status = "OK";
    kpiNotes = [
      { name: "OTIF", formula: "(Orders delivered on/before SLA date with full qty / Total Orders) × 100", value: "See DAX + Excel artifacts", verifyWith: "Power BI measure in pack" },
      { name: "ROP", formula: "(Average Daily Demand × Lead Time in Days) + Safety Stock", value: "See Excel + M artifacts", verifyWith: "Excel: =(Demand*LeadTime)+Safety" },
      { name: "Invoice Variance %", formula: "((Invoice Amount − PO Amount) / PO Amount) × 100", value: "See JS + SQL artifacts", verifyWith: "n8n Code node in pack" },
    ];
    recommendedActions = [
      { action: "Import n8n skeleton, replace YOUR_APP URL + CSV source, run with sample file", owner: "Automation Owner", priority: "P2" },
      { action: "Paste Excel/M/DAX snippet into a copy of the live file and reconcile one row manually", owner: "Ops Analyst", priority: "—" },
    ];
    nextSteps = ["Test end-to-end with the OPS sample CSV on this page, then enable Slack HITL gate before live send.", "Version the workflow JSON in Git; log every run ID for audit."];
    draftCommunication = null;
    auditTrail = ["Workflow pack generated from keyword-matched templates; no input math required."];
  } else if (mode === "STUDY") {
    const s = studyTopic(inner);
    study = s;
    verifiedFacts = [`Query received: "${inner.slice(0, 160)}${inner.length > 160 ? "…" : ""}"`, `Matched playbook topic: ${s.topic}`];
    inferredRisks = ["Exam answers without a live SKU/number score lower; interview answers without an ERP T-code sound theoretical."];
    summary = `${s.topic} — definition, live example, ops impact, and 1 interview question ready. Anchor with one real ID/number before the exam.`;
    status = "OK";
    kpiNotes = [
      { name: "Study formulas", formula: "EOQ=√(2DS/H) · ROP=(Demand×LeadTime)+Safety · OTIF=(Good/Total)×100 · Turnover=COGS/AvgInv", value: s.topic, verifyWith: "Excel: =SQRT((2*D*S)/H) etc. — compute, don't memorize" },
    ];
    recommendedActions = [{ action: `Rehearse 60-sec explanation of ${s.topic} using one live SKU`, owner: "Student", priority: "—" }];
    nextSteps = ["Write the formula once in Excel with your own numbers.", "Map the concept to its SAP T-code (MM/SD/FI) and one report."];
    auditTrail = [`Study match: "${s.topic}"`];
  } else {
    const b = buildBrief(inner);
    brief = b;
    verifiedFacts = [`Compressed ${inner.split(/\r?\n/).filter((l) => l.trim()).length} input line(s) into a 2-minute brief.`, ...b.takeaways.map((x, i) => `Signal ${i + 1}: ${x.slice(0, 120)}`)];
    inferredRisks = ["Brief is only as good as the input — single-source notes risk recency bias; confirm tickers/prices from broker feed."];
    summary = `2-minute brief: 3 signals + 1 weekly experiment${b.shortsScript ? " + 50-sec Shorts script" : ""}. Verify numbers at source before acting.`;
    status = "OK";
    kpiNotes = [];
    recommendedActions = [{ action: b.action, owner: "You", priority: "—" }];
    nextSteps = ["Verify each takeaway's number at its source link/doc.", "Run the 1 weekly experiment and log outcome."];
    auditTrail = ["Brief extraction: sentence scoring (finance/business keywords + numeric presence)."];
  }

  const hygieneFlagsOut = [...hygiene];
  if (securityFlag) hygieneFlagsOut.unshift(securityFlag);

  // Exact public contract is built by the canonical engine (human_approval_required: always true).
  const contract: JsonContract = buildApiContract({
    mode,
    status,
    summary,
    data_hygiene_flags: hygieneFlagsOut,
    exceptions: (mode === "RECON" && reconLines
      ? reconLines.filter((l) => l.status !== "MATCHED").map((l) => ({
          id: l.refId, severity: (l.status === "EXCEPTION" ? "P1" : "P2") as "P1" | "P2",
          issue: `${l.status} ${l.reasonCode} var=${l.variance ?? "null"}`,
          recommended_action: l.action, owner: "Finance Lead",
        }))
      : exceptions.map((e) => ({ id: e.id, severity: e.severity, issue: e.issue, recommended_action: e.recommendedAction, owner: e.owner }))
    ).slice(0, 25),
    draft_communication: draftCommunication,
    next_steps: [...nextSteps, ...(hitlRequired ? [HITL_GATE] : [])],
  });

  return {
    mode, status, summary, verifiedFacts, inferredRisks, recommendedActions,
    dataHygieneFlags: hygieneFlagsOut, exceptions, reconLines, reconOverall, auditNote,
    draftCommunication, nextSteps, kpiNotes, workflow, study, brief,
    securityFlag, hitlRequired, jsonContract: contract, jsonOnly,
    recordCount: parsed.looksLikeCsv ? parsed.rows.length : 0,
    meta: { detectedMode: mode, explicitTag: explicit, formulaAuditTrail: auditTrail },
  };
}

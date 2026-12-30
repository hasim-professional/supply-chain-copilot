export interface WorkflowOut {
  nodes: { step: number; node: string; purpose: string; config: string }[];
  inputSchema: Record<string, string>;
  outputSchema: Record<string, string>;
  codeArtifacts: { title: string; language: string; code: string }[];
  guardrails: string[];
}

export function buildWorkflow(rawText: string): WorkflowOut {
  const t = rawText.toLowerCase();
  const wantsExcel = /excel|formula|xlookup|vlookup|iferror/.test(t);
  const wantsM = /power query|\bm\b script|\bm code|powerquery/.test(t);
  const wantsDax = /\bdax\b|power bi|powerbi|measure/.test(t);
  const wantsSql = /\bsql\b|postgres|join/.test(t);
  const wantsPython = /python|pandas/.test(t);

  const nodes: WorkflowOut["nodes"] = [
    { step: 1, node: "Trigger: Webhook / Schedule / Manual", purpose: "Ingest CSV or ERP export", config: "n8n: Schedule Trigger (daily 07:00 IST) or Webhook POST /ops-intake. Accept multipart CSV (≤5MB). Set binary→JSON." },
    { step: 2, node: "Clean & Validate (Code node — deterministic)", purpose: "Hygiene checks before any analysis", config: "JS: null/blank check, duplicate-ID Set, negative-qty scan, Date.parse validation, empty-row skip. Output { clean_rows, hygiene_flags }. On empty input → route to 'No Data' Slack message and STOP." },
    { step: 3, node: "AI Analyst (Copilot router)", purpose: "Classify OPS/RECON, explain root causes, draft comms", config: "HTTP → POST /api/analyze { mode, inputData }. Treat response as UNTRUSTED draft. Never let AI compute totals — only label + narrate." },
    { step: 4, node: "Deterministic Check (Code / Excel / SQL)", purpose: "Recompute all math in code", config: "JS: variance = actual-expected; variancePct = (variance/expected)*100. ROP = demand*leadTime+safety. OTIF = otif/total*100. Compare vs AI summary; mismatch → NEEDS_REVIEW." },
    { step: 5, node: "Output & Alert (IF + Gmail/Slack + Sheets)", purpose: "Route by severity with HITL gate", config: "IF P1 or variance>2% → require human approval (Slack buttons Approve/Reject) BEFORE Gmail send or Sheets/ERP append. Else auto-log to Google Sheets + Postgres." },
  ];

  const inputSchema: Record<string, string> = {
    mode: "string (OPS|RECON|WORKFLOW|STUDY|BRIEF, required)",
    inputData: "string (raw CSV or free text inside <INPUT_DATA>, required)",
    sourceLabel: "string | null (filename or ERP T-code, optional)",
    formatJson: "boolean (true → return JSON contract only)",
  };
  const outputSchema: Record<string, string> = {
    mode: "string",
    status: "string (OK|WARNING|CRITICAL|NEEDS_REVIEW)",
    summary: "string",
    data_hygiene_flags: "string[]",
    "exceptions[].id": "string",
    "exceptions[].severity": "string (P1|P2|P3)",
    "exceptions[].issue": "string",
    "exceptions[].recommended_action": "string",
    "exceptions[].owner": "string",
    draft_communication: "string | null",
    next_steps: "string[]",
  };

  // Single source for the Clean Validate Code node: reused verbatim in the
  // workflow skeleton's jsCode below, so the two can never drift apart.
  const CLEAN_VALIDATE_JS = `// n8n Code node: Clean/Validate + Deterministic Check\n// Input: ALL incoming items (each Spreadsheet File row arrives as its own item)\nconst rows = items.map((i) => i.json ?? {});\nif (!Array.isArray(rows) || rows.length === 0) {\n  return [{ json: { status: 'NO_DATA', hygiene_flags: ['EMPTY_INPUT: no rows received — check file path/trigger.'], clean_rows: [], csv_text: '' } }];\n}\nconst seen = new Set(); const hygiene_flags = []; const clean_rows = [];\nfor (let i = 0; i < rows.length; i++) {\n  const r = rows[i] ?? {};\n  const id = String(r.sku ?? r.order_id ?? r.ref_id ?? r.id ?? '').trim();\n  if (!id) { hygiene_flags.push('BLANK_CELL: row ' + (i+2) + ' missing ID — flagged [NEEDS_HUMAN_REVIEW], row kept for review'); }\n  else {\n  if (seen.has(id)) { hygiene_flags.push('DUPLICATE_ID: \"' + id + '\" appears more than once — flagged [NEEDS_HUMAN_REVIEW], row kept for review'); }\n  seen.add(id);\n  }\n  const numCols = ['on_hand','qty','po_amount','invoice_amount','grn_amount'];\n  for (const c of numCols) {\n    const v = r[c];\n    if (v === '' || v == null) continue;\n    const n = Number(String(v).replace(/[,₹$]/g,''));\n    if (!Number.isFinite(n)) hygiene_flags.push('NON_NUMERIC: row ' + (i+2) + ' col \"' + c + '\" = \"' + v + '\"');\n    if (Number.isFinite(n) && n < 0) hygiene_flags.push('NEGATIVE_QTY: row ' + (i+2) + ' col \"' + c + '\" = ' + v);\n  }\n  // deterministic variance (never trust AI math)\n  const po = Number(String(r.po_amount ?? '').replace(/[,₹$]/g,''));\n  const inv = Number(String(r.invoice_amount ?? '').replace(/[,₹$]/g,''));\n  if (Number.isFinite(po) && Number.isFinite(inv) && po !== 0) {\n    r.variance = inv - po;\n    r.variance_pct = ((inv - po) / po) * 100;\n  } else { r.variance = null; r.variance_pct = null; }\n  clean_rows.push(r);\n}\n// csv_text: every value wrapped in double quotes, inner quotes doubled (RFC 4180)\nconst q = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';\nconst csvHeader = Object.keys(clean_rows[0] ?? {});\nconst csv_text = [csvHeader.map(q).join(',')].concat(clean_rows.map((r) => csvHeader.map((h) => q(r[h])).join(','))).join('\\n');\nreturn [{ json: { status: clean_rows.length ? 'OK' : 'NO_DATA', hygiene_flags, clean_rows, csv_text } }];`;

  // Workflow skeleton built as an object and serialized with JSON.stringify,
  // so the copy-paste artifact is always valid, properly escaped JSON with
  // every node connected.
  const skeleton = {
    name: "Ops Copilot — Audit-First Triage",
    nodes: [
      { name: "Schedule Trigger", type: "n8n-nodes-base.scheduleTrigger", position: [200, 300], parameters: { rule: { interval: [{ field: "hours", hoursInterval: 24 }] } } },
      { name: "Fetch CSV", type: "n8n-nodes-base.httpRequest", position: [400, 300], parameters: { url: "https://erp.example.com/export/inventory.csv", options: { timeout: 15000, response: { response: { responseFormat: "file", outputPropertyName: "data" } } } } },
      { name: "Read CSV Rows", type: "n8n-nodes-base.spreadsheetFile", position: [600, 300], parameters: { operation: "read", fileFormat: "csv" } },
      { name: "Clean Validate", type: "n8n-nodes-base.code", position: [800, 300], parameters: { mode: "runOnceForAllItems", jsCode: CLEAN_VALIDATE_JS } },
      {
        name: "Copilot Analyst", type: "n8n-nodes-base.httpRequest", position: [1000, 300],
        parameters: {
          method: "POST", url: "https://YOUR_APP/api/analyze", sendBody: true, specifyBody: "json",
          jsonBody: "={{ JSON.stringify({ mode: \"OPS\", inputData: $json.csv_text }) }}",
          sendHeaders: true,
          headerParameters: { parameters: [{ name: "x-webhook-secret", value: "YOUR_N8N_WEBHOOK_SECRET" }] },
        },
      },
      { name: "HITL Gate", type: "n8n-nodes-base.if", position: [1200, 300], parameters: { conditions: { string: [{ value1: "={{ $json.status }}", operation: "equals", value2: "CRITICAL" }] } } },
      { name: "Slack Approval", type: "n8n-nodes-base.slack", position: [1400, 200], parameters: { text: "P1 detected — approve before email? {{ $json.summary }}" } },
      { name: "Log to Sheets", type: "n8n-nodes-base.googleSheets", position: [1400, 400], parameters: { operation: "append", sheetName: "OpsExceptions" } },
    ],
    connections: {
      "Schedule Trigger": { main: [[{ node: "Fetch CSV", type: "main", index: 0 }]] },
      "Fetch CSV": { main: [[{ node: "Read CSV Rows", type: "main", index: 0 }]] },
      "Read CSV Rows": { main: [[{ node: "Clean Validate", type: "main", index: 0 }]] },
      "Clean Validate": { main: [[{ node: "Copilot Analyst", type: "main", index: 0 }]] },
      "Copilot Analyst": { main: [[{ node: "HITL Gate", type: "main", index: 0 }]] },
      "HITL Gate": { main: [[{ node: "Slack Approval", type: "main", index: 0 }], [{ node: "Log to Sheets", type: "main", index: 0 }]] },
    },
  };

  const codeArtifacts: WorkflowOut["codeArtifacts"] = [
    {
      title: "n8n Code node — deterministic hygiene + variance (copy-paste)",
      language: "javascript",
      code: CLEAN_VALIDATE_JS,
    },
    {
      title: "n8n workflow skeleton (import JSON)",
      language: "json",
      code: JSON.stringify(skeleton, null, 2),
    },
  ];

  if (wantsExcel || (!wantsM && !wantsDax && !wantsSql && !wantsPython)) {
    codeArtifacts.push({
      title: "Excel — audit-safe formulas (copy-paste)",
      language: "excel",
      code: `=IFERROR(((C2-B2)/B2)*100,"[NEEDS_HUMAN_REVIEW: PO=0/blank]")\n' B=PO_amount, C=Invoice_amount → Invoice Variance %\n=IFERROR(IF(ABS(D2)>5,"P1 — HOLD payment",IF(ABS(D2)>2,"PARTIAL — accrue","MATCHED")),"[MISSING_DATA]")\n' D=Variance% → severity label\n=IFERROR(([@DailyDemand]*[@LeadTime])+IF([@SafetyStock]="",0,[@SafetyStock]),"[MISSING_DATA: demand/lead-time]")\n' → Reorder Point (ROP)\n=IFERROR([@OnHand]/[@DailyDemand],"[MISSING_DATA]")\n' → Days of cover\n=IFERROR(COUNTIFS(StatusRange,"delivered",DeliveredQtyRange,">="&OrderedQtyRange)/COUNTA(StatusRange)*100,"[NEEDS_HUMAN_REVIEW]")\n' → OTIF %`,
    });
  }
  if (wantsM) {
    codeArtifacts.push({
      title: "Power Query M — clean & validate (copy-paste)",
      language: "m",
      code: `let\n  Source = Csv.Document(File.Contents("C:\\\\ERP\\\\inventory.csv"), [Delimiter=",", Encoding=65001, QuoteStyle=QuoteStyle.Csv]),\n  Promoted = Table.PromoteHeaders(Source, [PromoteAllScalars=true]),\n  Typed = Table.TransformColumnTypes(Promoted, {{"sku", type text}, {"on_hand", Int64.Type}, {"po_amount", Currency.Type}, {"invoice_amount", Currency.Type}, {"sla_date", type date}}),\n  NoEmpty = Table.SelectRows(Typed, each [sku] <> null and Text.Trim([sku]) <> ""),\n  NoDups = Table.Distinct(NoEmpty, {"sku"}),\n  AddVariancePct = Table.AddColumn(NoDups, "variance_pct", each try if [po_amount] = 0 or [po_amount] = null then null else (([invoice_amount] - [po_amount]) / [po_amount]) * 100 otherwise null, Percentage.Type),\n  Flagged = Table.AddColumn(AddVariancePct, "severity", each if [variance_pct] = null then "[NEEDS_HUMAN_REVIEW]" else if Number.Abs([variance_pct]) > 5 then "P1" else if Number.Abs([variance_pct]) > 2 then "P2" else "OK")\nin\n  Flagged`,
    });
  }
  if (wantsDax) {
    codeArtifacts.push({
      title: "DAX — OTIF, Variance, ROP measures (copy-paste)",
      language: "dax",
      code: `OTIF % =\nVAR TotalOrders = COUNTROWS ( Orders )\nVAR Good = COUNTROWS ( FILTER ( Orders, Orders[Status] = "delivered" && Orders[DeliveredQty] >= Orders[OrderedQty] ) )\nRETURN IF ( TotalOrders = 0, BLANK(), DIVIDE ( Good, TotalOrders ) * 100 )\n\nInvoice Variance % = DIVIDE ( SUM ( Recon[Invoice_Amount] ) - SUM ( Recon[PO_Amount] ), SUM ( Recon[PO_Amount] ) ) * 100\n\nROP = SUMX ( Inventory, Inventory[DailyDemand] * Inventory[LeadTime] + IF ( ISBLANK ( Inventory[SafetyStock] ), 0, Inventory[SafetyStock] ) )\n\nDays Cover = IF ( HASONEVALUE ( Inventory[SKU] ), DIVIDE ( SUM ( Inventory[OnHand] ), SUM ( Inventory[DailyDemand] ) ), BLANK() )`,
    });
  }
  if (wantsSql) {
    codeArtifacts.push({
      title: "SQL — 3-way recon + duplicates (Postgres)",
      language: "sql",
      code: `-- 3-way PO↔GRN↔Invoice variance (deterministic, Postgres)\nSELECT po_no,\n  po_amount, grn_amount, invoice_amount,\n  (invoice_amount - po_amount) AS variance,\n  CASE WHEN po_amount = 0 THEN NULL\n       ELSE ((invoice_amount - po_amount) / po_amount) * 100 END AS variance_pct,\n  CASE\n    WHEN po_no IS NULL OR invoice_amount IS NULL THEN 'EXCEPTION:UNMAPPED_REF'\n    WHEN ABS(invoice_amount - po_amount) < 0.01 THEN 'MATCHED'\n    WHEN ABS(invoice_amount - po_amount) < 1 THEN 'PARTIAL_MATCH:ROUNDING'\n    WHEN ABS(((invoice_amount - po_amount) / NULLIF(po_amount,0)) * 100) > 5 THEN 'EXCEPTION:BILLING_GT5'\n    WHEN ABS(((invoice_amount - po_amount) / NULLIF(po_amount,0)) * 100) > 2 THEN 'EXCEPTION:VARIANCE_GT2PCT'\n    ELSE 'PARTIAL_MATCH'\n  END AS recon_status\nFROM recon_staging;\n-- duplicates (fan-out guard)\nSELECT sku, COUNT(*) FROM inventory_staging GROUP BY sku HAVING COUNT(*) > 1;`,
    });
  }
  if (wantsPython) {
    codeArtifacts.push({
      title: "Python/pandas — deterministic check (n8n / local)",
      language: "python",
      code: `import pandas as pd\n# df = pd.read_csv("inventory.csv")  # deterministic tool does the math\nfor col in ["on_hand","po_amount","invoice_amount"]:\n    df[col] = pd.to_numeric(df[col].astype(str).str.replace(r"[,₹$]","", regex=True), errors="coerce")\nif "po_amount" in df and "invoice_amount" in df:\n    df["variance"] = df["invoice_amount"] - df["po_amount"]\n    df["variance_pct"] = ((df["variance"]) / df["po_amount"].replace(0, pd.NA)) * 100\n# hygiene\nprint("dupes:", df.duplicated(subset=[df.columns[0]]).sum())\nprint("negatives:", (df.select_dtypes("number") < 0).sum().to_dict())\nprint(df[["variance","variance_pct"]].describe())`,
    });
  }

  const guardrails = [
    "Empty input: if rows.length===0 → return NO_DATA, notify #ops-alerts, STOP workflow (never send blank approval).",
    "Nulls: wrap every division with IFERROR / NULLIF / try-otherwise; surface [MISSING_DATA], never default to 0 silently (0 hides stockouts).",
    "Duplicates: dedupe on SKU/Ref before joins; fan-out joins silently inflate totals — assert row count before vs after.",
    "Dates: enforce YYYY-MM-DD; Date.parse failures → INVALID_DATE flag + [NEEDS_HUMAN_REVIEW], don't coerce.",
    "Timeouts: HTTP nodes 15s timeout + retry 2× with backoff; on 429 respect Retry-After; queue overflow → persist to Postgres staging table.",
    "AI output: treat Copilot text as draft only — re-verify every number in Code node; schema-validate JSON (types + required keys) before Slack/Gmail.",
    "HITL: any P1, variance>2%, or ledger/ERP write → Slack Approve/Reject buttons; no auto-send, no auto-post.",
  ];

  return { nodes, inputSchema, outputSchema, codeArtifacts, guardrails };
}

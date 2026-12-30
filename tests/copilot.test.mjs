// Deterministic unit tests for the Supply Chain Copilot (no mocks).
// Run: npm test  (node:test + type stripping, no extra packages)
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register(new URL("./loader.mjs", import.meta.url));

const { analyzeRecon } = await import("../src/lib/copilot/recon.ts");
const { parseCSV } = await import("../src/lib/copilot/csv.ts");
const { isAnalyzeAuthorized } = await import("../src/lib/webhookAuth.ts");
const { buildWorkflow } = await import("../src/lib/copilot/workflow.ts");
const { analyze } = await import("../src/lib/copilot/router.ts");

const line = (csv) => analyzeRecon(parseCSV(csv), csv).lines[0];

test("GRN short is EXCEPTION", () => {
  const l = line("ref_id,po_amount,grn_amount,invoice_amount\nR1,1000,500,1000");
  assert.equal(l.status, "EXCEPTION");
  assert.equal(l.reasonCode, "GRN_VALUE_MISMATCH");
});

test("GRN quantity 0 is EXCEPTION", () => {
  const l = line("ref_id,po_amount,received_qty,invoice_amount\nR7,1000,0,1000");
  assert.equal(l.status, "EXCEPTION");
  assert.equal(l.reasonCode, "GRN_MISSING");
});

test("missing invoice column is EXCEPTION, never MATCHED", () => {
  const l = line("ref_id,po_amount\nR2,1000");
  assert.equal(l.status, "EXCEPTION");
  assert.equal(l.reasonCode, "MISSING_AMOUNT");
});

test("GST mismatch is EXCEPTION", () => {
  const l = line("ref_id,po_amount,grn_amount,invoice_amount,po_tax,gst\nT1,1000,1000,1000,180,50");
  assert.equal(l.status, "EXCEPTION");
  assert.equal(l.reasonCode, "TAX_GST_MISMATCH");
});

test("blank GRN cell is EXCEPTION", () => {
  const l = line("ref_id,po_amount,grn_amount,invoice_amount\nR4,1000,,1000");
  assert.equal(l.status, "EXCEPTION");
  assert.equal(l.reasonCode, "GRN_MISSING");
});

test("grn document numbers never cause GRN_UNKNOWN_COLUMN", () => {
  const l = line(
    "ref_id,po_amount,grn_amount,invoice_amount,grn_no,grn_number,grn_id,grn_ref\nR13,1000,1000,1000,G1,G2,G3,G4"
  );
  assert.equal(l.status, "MATCHED");
  assert.equal(l.reasonCode, "EXACT_MATCH");
});

test("no GRN amount column is never MATCHED or PARTIAL_MATCH", () => {
  const l = line("ref_id,po_amount,invoice_amount\nR14,1000,1000");
  assert.equal(l.status, "EXCEPTION");
  assert.equal(l.reasonCode, "GRN_MISSING");
  assert.ok(!["MATCHED", "PARTIAL_MATCH"].includes(l.status));
});

test("correct 3-way order still MATCHED", () => {
  const l = line("ref_id,po_amount,grn_amount,invoice_amount\nR8,1000,1000,1000");
  assert.equal(l.status, "MATCHED");
  assert.equal(l.reasonCode, "EXACT_MATCH");
});

test("Clean Validate quotes csv_text and keeps duplicate rows", () => {
  // Runs the exact shipped n8n code string, not a copy of it.
  const code = buildWorkflow("n8n please").codeArtifacts.find((a) => a.title.includes("Code node")).code;
  const items = [
    { json: { sku: "SKU-1", vendor: "Sharma, Pune", qty: 10 } },
    { json: { sku: "SKU-1", vendor: "Sharma, Pune", qty: 10 } },
  ];
  const out = new Function("items", code)(items)[0].json;
  assert.equal(out.clean_rows.length, 2);
  assert.ok(out.hygiene_flags.some((f) => f.includes("DUPLICATE_ID")));
  assert.equal(typeof out.csv_text, "string");
  const back = parseCSV(out.csv_text);
  assert.equal(back.rows.length, 2);
  for (const r of back.rows) {
    assert.equal(r.sku, "SKU-1");
    assert.equal(r.vendor, "Sharma, Pune");
    assert.equal(r.qty, "10");
  }
});

test("grn_amt alias is a valid GRN amount column", () => {
  const l = line("ref_id,po_amount,grn_amt,invoice_amount\nR9,1000,1000,1000");
  assert.equal(l.status, "MATCHED");
});

test("unrecognized grn column is EXCEPTION", () => {
  const l = line("ref_id,po_amount,grn_amount,invoice_amount,grn_note\nR10,1000,1000,1000,x");
  assert.equal(l.status, "EXCEPTION");
  assert.equal(l.reasonCode, "GRN_COL_UNRECOGNIZED");
});

test("non-numeric GRN cell is EXCEPTION", () => {
  const l = line("ref_id,po_amount,grn_amount,invoice_amount\nR11,1000,abc,1000");
  assert.equal(l.status, "EXCEPTION");
  assert.equal(l.reasonCode, "GRN_INVALID");
});

test("repeated ref_id is EXCEPTION even at PARTIAL_MATCH", () => {
  const csv = "ref_id,po_amount,grn_amount,invoice_amount\nR12,10000,10000,10000.4\nR12,10000,10000,10000.4";
  const lines = analyzeRecon(parseCSV(csv), csv).lines;
  assert.equal(lines.length, 2);
  for (const l of lines) {
    assert.equal(l.status, "EXCEPTION");
    assert.equal(l.reasonCode, "DUPLICATE_ENTRY");
  }
});

test("draft emails list each ID only once", () => {
  // NOTE: mode passed via opts — a literal "[MODE: …]" first line is not CSV
  // (router tag-stripping is a separate, out-of-scope issue — see report).
  const ops = analyze("sku,on_hand,reorder_point,daily_demand,status\nDUP,0,100,10,blocked\nDUP,0,100,10,blocked", { mode: "OPS" });
  const affected = ops.draftCommunication.split("\n").find((x) => x.startsWith("Affected ID(s):"));
  assert.equal(affected, "Affected ID(s): DUP");
  const recon = analyze("ref_id,po_amount,grn_amount,invoice_amount\nP1,100,100,110\nP1,100,100,110", { mode: "RECON" });
  assert.ok(recon.draftCommunication.includes("invoice variance on P1 — corrected"));
});

test("Clean Validate flags missing-ID rows but keeps them", () => {
  const code = buildWorkflow("n8n please").codeArtifacts.find((a) => a.title.includes("Code node")).code;
  const items = [{ json: { sku: "A", qty: 1 } }, { json: { qty: 2 } }];
  const out = new Function("items", code)(items)[0].json;
  assert.equal(out.clean_rows.length, 2);
  assert.ok(out.hygiene_flags.some((f) => f.includes("BLANK_CELL")));
  assert.equal(parseCSV(out.csv_text).rows.length, 2);
});

test("no secret with verbose:true is unauthorized when a secret is set", () => {
  // verbose:true must never skip authentication: no credential headers → deny.
  assert.equal(
    isAnalyzeAuthorized({
      webhookSecret: "s3cr3t",
      historyPassword: "sup3r",
      headerSecret: null,
      headerPassword: null,
    }),
    false
  );
  // Correct history password (what the web page sends) still passes.
  assert.equal(
    isAnalyzeAuthorized({
      webhookSecret: "s3cr3t",
      historyPassword: "sup3r",
      headerSecret: null,
      headerPassword: "sup3r",
    }),
    true
  );
  // Correct webhook secret (machine callers) still passes.
  assert.equal(
    isAnalyzeAuthorized({
      webhookSecret: "s3cr3t",
      historyPassword: "sup3r",
      headerSecret: "s3cr3t",
      headerPassword: null,
    }),
    true
  );
  // Nothing configured → stays open, as before.
  assert.equal(
    isAnalyzeAuthorized({
      webhookSecret: undefined,
      historyPassword: undefined,
      headerSecret: null,
      headerPassword: null,
    }),
    true
  );
});

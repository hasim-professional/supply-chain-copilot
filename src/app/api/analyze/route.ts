import { NextResponse } from "next/server";
import { z } from "zod";
import { analyze } from "@/lib/copilot/router";
import { rowsToCsv, buildApiContract } from "@/lib/engine";
import { isAnalyzeAuthorized } from "@/lib/webhookAuth";
import { db } from "@/db";
import { analyses } from "@/db/schema";

export const dynamic = "force-dynamic";

/**
 * POST /api/analyze — validated API boundary.
 *
 * Accepts EITHER:
 *   - { inputData: string }   CSV text / free-text question (also aliased as `input`)
 *   - { rows: object[] }      JSON rows (ERP export, n8n item list) → converted to CSV in code
 * Optional: { mode, sourceLabel, fileName, contentType | fileType, verbose }
 *
 * - Unsupported binary uploads (raw .zip/.rar/.exe/.pdf/.xlsx …) → 415
 * - Schema / validation failures → 400
 * - Oversize payloads → 413
 * - Default response = the EXACT public JSON contract (8 keys, no extras).
 *   The audit id travels in the `X-Audit-Id` response header.
 * - verbose:true → contract + { audit_id, detail } for the rich UI.
 *
 * SERVER-ONLY: this route (and everything it calls) runs on the server.
 * No LLM/API secrets exist in this codebase; nothing is read from
 * NEXT_PUBLIC_* (verified: grep finds zero NEXT_PUBLIC_ references in src/).
 * All arithmetic is deterministic code in src/lib/engine.ts.
 */

const MODES = ["OPS", "RECON", "WORKFLOW", "STUDY", "BRIEF"] as const;

const BodySchema = z
  .object({
    inputData: z.string().max(60000).optional(),
    input: z.string().max(60000).optional(),
    rows: z.array(z.record(z.string(), z.unknown())).max(5000).optional(),
    mode: z.string().max(20).optional(),
    sourceLabel: z.string().max(200).optional(),
    fileName: z.string().max(260).optional(),
    fileType: z.string().max(120).optional(),
    contentType: z.string().max(120).optional(),
    verbose: z.boolean().optional(),
  })
  .strict();

/** Extensions / MIME types this endpoint can deterministically parse. Everything else → 415. */
const SUPPORTED_EXT = new Set(["csv", "txt", "tsv", "json"]);
const BLOCKED_EXT = new Set([
  "zip",
  "rar",
  "7z",
  "tar",
  "gz",
  "exe",
  "dll",
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "xlsm",
  "ppt",
  "pptx",
  "png",
  "jpg",
  "jpeg",
  "mp4",
]);

function extOf(name: string): string | null {
  const m = name.toLowerCase().match(/\.([a-z0-9]+)$/);
  return m ? m[1] : null;
}

function formField(form: FormData, key: string): string | undefined {
  const v = form.get(key);
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t === "" ? undefined : t;
}

export async function POST(req: Request) {
  const contentType = req.headers.get("content-type") ?? "";
  let raw: unknown;
  if (contentType.includes("multipart/form-data")) {
    // Multipart upload: file field (csv/tsv/txt/json) + optional text fields.
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return NextResponse.json(
        { error: "Could not parse multipart body.", code: "INVALID_MULTIPART" },
        { status: 400 }
      );
    }
    const values = [...form.values()];
    const file = values.find((v): v is File => v instanceof File);
    if (!file) {
      return NextResponse.json(
        { error: "Multipart upload needs a file field (csv, tsv, txt, json).", code: "MISSING_FILE" },
        { status: 400 }
      );
    }
    if (file.size > 5 * 1024 * 1024) {
      return NextResponse.json(
        { error: "Uploaded file exceeds 5 MB. Split the export and re-run.", code: "PAYLOAD_TOO_LARGE" },
        { status: 413 }
      );
    }
    const verboseRaw = formField(form, "verbose");
    raw = {
      inputData: await file.text(),
      fileName: file.name || undefined,
      mode: formField(form, "mode"),
      sourceLabel: formField(form, "sourceLabel"),
      verbose: verboseRaw === "true" ? true : verboseRaw === "false" ? false : undefined,
    };
  } else {
    try {
      raw = await req.json();
    } catch {
      return NextResponse.json(
        { error: "Request body must be valid JSON.", code: "INVALID_JSON" },
        { status: 400 }
      );
    }
  }

  const parsed = BodySchema.safeParse(raw);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: "Invalid request shape. Send { inputData: string } or { rows: object[] }.",
        code: "BAD_REQUEST",
        issues: parsed.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })).slice(0, 10),
      },
      { status: 400 }
    );
  }
  const body = parsed.data;

  // --- 1. File-type gate: reject binaries we cannot deterministically parse (415) ---
  const declaredType = (body.contentType ?? body.fileType ?? "").toLowerCase();
  const declaredExt = body.fileName ? extOf(body.fileName) : null;
  if (declaredExt && (BLOCKED_EXT.has(declaredExt) || !SUPPORTED_EXT.has(declaredExt))) {
    return NextResponse.json(
      {
        error: `Unsupported file type ".${declaredExt}". Export the ERP data as CSV (or send JSON rows) and re-run. Raw archives/binaries (.zip, .xlsx, .pdf …) are never auto-extracted.`,
        code: "UNSUPPORTED_MEDIA_TYPE",
      },
      { status: 415 }
    );
  }
  if (
    declaredType &&
    !/text\/|csv|json/.test(declaredType) &&
    !body.rows
  ) {
    return NextResponse.json(
      {
        error: `Unsupported Content-Type "${declaredType}". Send text/csv, text/plain, or application/json with { rows }.`,
        code: "UNSUPPORTED_MEDIA_TYPE",
      },
      { status: 415 }
    );
  }

  // --- 2. Mode allow-list (400 on unknown mode) ---
  let modeOpt: string | undefined;
  if (body.mode !== undefined) {
    const m = body.mode.toUpperCase();
    if (!(MODES as readonly string[]).includes(m)) {
      return NextResponse.json(
        { error: `Unknown mode "${body.mode}". Use one of: ${MODES.join(" | ")}.`, code: "UNKNOWN_MODE" },
        { status: 400 }
      );
    }
    modeOpt = m;
  }

  // --- 3. Normalize payload: JSON rows → CSV text (deterministic, in code) ---
  let inputText = (body.inputData ?? body.input ?? "").trim();
  if (body.rows && body.rows.length > 0) {
    try {
      inputText = rowsToCsv(body.rows as Record<string, unknown>[]);
    } catch {
      return NextResponse.json(
        { error: "Could not serialize `rows` to CSV. Send an array of flat objects.", code: "ROWS_SERIALIZE_FAILED" },
        { status: 400 }
      );
    }
  }
  if (!inputText || inputText.length < 3) {
    return NextResponse.json(
      {
        error: "inputData (CSV text / question, min 3 chars) or rows (non-empty object array) is required.",
        code: "MISSING_INPUT",
      },
      { status: 400 }
    );
  }
  if (inputText.length > 60000) {
    return NextResponse.json(
      { error: "Payload exceeds 60,000 chars. Split the file and re-run.", code: "PAYLOAD_TOO_LARGE" },
      { status: 413 }
    );
  }

  // --- 3b. Raw-binary sniff: pasted archives with no filename still get a 415, not a bogus triage ---
  const compactHead = inputText.slice(0, 8);
  const looksLikeZip =
    compactHead.startsWith("UEsDB") || // base64-encoded .zip ("PK\x03\x04")
    inputText.includes("PK\x03\x04") ||
    /^%PDF-/.test(inputText);
  if (looksLikeZip) {
    return NextResponse.json(
      {
        error: "Payload looks like a raw binary archive/document, not CSV or JSON rows. Export the ERP data as CSV (or send JSON rows) and re-run.",
        code: "UNSUPPORTED_MEDIA_TYPE",
      },
      { status: 415 }
    );
  }

  // --- 3c. Webhook gate: when N8N_WEBHOOK_SECRET is set, accept only a
  // correct x-webhook-secret or a correct x-history-password (what the web
  // page sends). No verbose / [FORMAT: JSON] bypass. Secrets never echoed.
  if (
    !isAnalyzeAuthorized({
      webhookSecret: process.env.N8N_WEBHOOK_SECRET,
      historyPassword: process.env.HISTORY_PASSWORD,
      headerSecret: req.headers.get("x-webhook-secret"),
      headerPassword: req.headers.get("x-history-password"),
    })
  ) {
    return NextResponse.json(
      { error: "Missing or invalid x-webhook-secret or x-history-password.", code: "WEBHOOK_UNAUTHORIZED" },
      { status: 401 }
    );
  }

  // --- 4. Deterministic analysis (untrusted input stays passive data inside the engine) ---
  let result;
  try {
    result = analyze(inputText, { mode: modeOpt, sourceLabel: body.sourceLabel });
  } catch (e) {
    return NextResponse.json(
      { error: "Analysis failed", code: "ANALYZE_FAILED", detail: String(e).slice(0, 300) },
      { status: 500 }
    );
  }

  // --- 5. Exact public contract (built by the canonical engine) ---
  const contract = buildApiContract({
    mode: result.mode,
    status: result.status,
    summary: result.summary,
    data_hygiene_flags: result.dataHygieneFlags,
    exceptions: result.jsonContract.exceptions,
    draft_communication: result.draftCommunication,
    next_steps: result.hitlRequired
      ? [...result.nextSteps, "[HUMAN_APPROVAL_REQUIRED: Confirm IDs, amounts, and recipient before execution.]"]
      : result.nextSteps,
  });

  // --- 6. Persist audit trail (parameterized Drizzle insert; analysis succeeds even if DB is down) ---
  let savedId: number | null = null;
  try {
    const inserted = await db
      .insert(analyses)
      .values({
        mode: contract.mode,
        status: contract.status,
        summary: contract.summary.slice(0, 2000),
        inputText: inputText.slice(0, 20000),
        sourceLabel: body.sourceLabel ?? body.fileName ?? null,
        recordCount: result.recordCount,
        exceptionCount: contract.exceptions.length,
        resultJson: contract as unknown as Record<string, unknown>,
      })
      .returning({ id: analyses.id });
    savedId = inserted[0]?.id ?? null;
  } catch {
    savedId = null;
  }

  const headers = new Headers();
  if (savedId !== null) headers.set("X-Audit-Id", String(savedId));

  // Verbose envelope is opt-in (used by the web UI). Default callers (n8n,
  // pipelines, demos) receive ONLY the 8-key contract.
  if (body.verbose === true || result.jsonOnly) {
    if (result.jsonOnly && body.verbose !== true) {
      return NextResponse.json(contract, { headers });
    }
    return NextResponse.json({ ...contract, audit_id: savedId, detail: { ...result, id: savedId } }, { headers });
  }
  return NextResponse.json(contract, { headers });
}

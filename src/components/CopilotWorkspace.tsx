"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  SAMPLE_BRIEF_TXT,
  SAMPLE_INJECTION,
  SAMPLE_OPS_CSV,
  SAMPLE_RECON_CSV,
  SAMPLE_STUDY_Q,
  SAMPLE_WORKFLOW_REQ,
} from "@/lib/samples";

type Mode = "AUTO" | "OPS" | "RECON" | "WORKFLOW" | "STUDY" | "BRIEF";

interface ApiResult {
  id?: number | null;
  mode: string;
  status: string;
  summary: string;
  verifiedFacts?: string[];
  inferredRisks?: string[];
  recommendedActions?: { action: string; owner: string; priority: string }[];
  dataHygieneFlags?: string[];
  exceptions?: { id: string; issue: string; severity: string; rootCauseHypothesis?: string; recommendedAction?: string; recommended_action?: string; owner?: string; verifiedFact?: string }[];
  audit_id?: number | null;
  reconLines?: { refId: string; expected: number | null; actual: number | null; variance: number | null; variancePct: number | null; status: string; reasonCode: string; action: string }[];
  reconOverall?: string;
  auditNote?: string;
  draftCommunication?: string | null;
  nextSteps?: string[];
  kpiNotes?: { name: string; formula: string; value: string; verifyWith: string }[];
  workflow?: { nodes: { step: number; node: string; purpose: string; config: string }[]; inputSchema: Record<string, string>; outputSchema: Record<string, string>; codeArtifacts: { title: string; language: string; code: string }[]; guardrails: string[] };
  study?: { topic: string; definition: string; example: string; operationalImpact: string; interviewQuestion: string; examPoints: string[] };
  brief?: { takeaways: string[]; action: string; shortsScript: string | null; visualCues: string[] };
  securityFlag?: string | null;
  hitlRequired?: boolean;
  jsonContract?: unknown;
  jsonOnly?: boolean;
  recordCount?: number;
  meta?: { detectedMode: string; explicitTag: string | null; formulaAuditTrail: string[] };
  // JSON-only shape
  data_hygiene_flags?: string[];
  draft_communication?: string | null;
  next_steps?: string[];
  _audit_id?: number | null;
}

const MODES: { key: Mode; label: string; hint: string }[] = [
  { key: "AUTO", label: "Auto Router", hint: "Detect from input" },
  { key: "OPS", label: "OPS Triage", hint: "Inventory / dispatch / PO-GRN" },
  { key: "RECON", label: "Recon", hint: "PO↔GRN↔Invoice / BRS" },
  { key: "WORKFLOW", label: "Workflow", hint: "n8n / Excel / M / DAX" },
  { key: "STUDY", label: "Study", hint: "B.Com / ERP / Interview" },
  { key: "BRIEF", label: "Brief", hint: "Digest / tickers / Shorts" },
];

function statusStyle(s: string) {
  if (s === "CRITICAL") return "bg-red-700 text-white";
  if (s === "WARNING") return "bg-amber-400 text-stone-950";
  if (s === "NEEDS_REVIEW") return "bg-stone-900 text-amber-300";
  return "bg-emerald-600 text-white";
}

function sevStyle(s: string) {
  if (s === "P1") return "bg-red-700 text-white";
  if (s === "P2") return "bg-amber-400 text-stone-950";
  return "bg-stone-200 text-stone-800";
}

async function copyText(t: string) {
  try {
    await navigator.clipboard.writeText(t);
    return true;
  } catch {
    return false;
  }
}

export default function CopilotWorkspace() {
  const [mode, setMode] = useState<Mode>("AUTO");
  const [input, setInput] = useState<string>(SAMPLE_OPS_CSV);
  const [sourceLabel, setSourceLabel] = useState("inventory_export.csv");
  const [jsonFormat, setJsonFormat] = useState(false);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<ApiResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [approved, setApproved] = useState(false);
  const [history, setHistory] = useState<{ id: number; mode: string; status: string; summary: string; recordCount: number; exceptionCount: number; createdAt: string; sourceLabel: string | null }[]>([]);
  const [showKpi, setShowKpi] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const [hpwDraft, setHpwDraft] = useState("");
  const [historyLocked, setHistoryLocked] = useState(false);
  // Supervisor password for /api/analyze (sent as x-history-password, never the
  // webhook secret). Shared with the history-panel unlock via sessionStorage.
  const [apiPw, setApiPw] = useState("");
  function savedPassword(): string {
    try {
      return sessionStorage.getItem("history-password") ?? "";
    } catch {
      return "";
    }
  }
  function savePassword(pw: string) {
    try {
      sessionStorage.setItem("history-password", pw);
    } catch {
      /* storage unavailable */
    }
    setApiPw(pw);
  }

  const refreshHistory = useCallback(async () => {
    try {
      const pw = (() => {
        try {
          return sessionStorage.getItem("history-password") ?? "";
        } catch {
          return "";
        }
      })();
      const r = await fetch("/api/history?limit=12", {
        cache: "no-store",
        headers: pw ? { "x-history-password": pw } : {},
      });
      if (r.status === 401) {
        setHistoryLocked(true);
        setHistory([]);
        return;
      }
      const j = await r.json();
      setHistoryLocked(false);
      if (Array.isArray(j.rows)) {
        setHistory(
          j.rows.map((x: Record<string, unknown>) => ({
            id: Number(x.id),
            mode: String(x.mode),
            status: String(x.status),
            summary: String(x.summary),
            recordCount: Number(x.recordCount ?? 0),
            exceptionCount: Number(x.exceptionCount ?? 0),
            createdAt: String(x.createdAt),
            sourceLabel: (x.sourceLabel as string | null) ?? null,
          }))
        );
      }
    } catch {
      /* history is best-effort */
    }
  }, []);

  // Initial history load: setState happens inside the fetch callback
  // (external-system subscription), not synchronously in the effect body.
  useEffect(() => {
    let cancelled = false;
    let pw = "";
    try {
      pw = sessionStorage.getItem("history-password") ?? "";
    } catch {
      pw = "";
    }
    fetch("/api/history?limit=12", {
      cache: "no-store",
      headers: pw ? { "x-history-password": pw } : {},
    })
      .then(async (r) => {
        if (cancelled) return;
        if (r.status === 401) {
          setHistoryLocked(true);
          return;
        }
        const j = (await r.json()) as { rows?: unknown };
        setHistoryLocked(false);
        if (!Array.isArray(j.rows)) return;
        setHistory(
          (j.rows as Record<string, unknown>[]).map((x) => ({
            id: Number(x.id),
            mode: String(x.mode),
            status: String(x.status),
            summary: String(x.summary),
            recordCount: Number(x.recordCount ?? 0),
            exceptionCount: Number(x.exceptionCount ?? 0),
            createdAt: String(x.createdAt),
            sourceLabel: (x.sourceLabel as string | null) ?? null,
          }))
        );
      })
      .catch(() => {
        /* history is best-effort */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const payload = useMemo(() => {
    let text = input;
    if (mode !== "AUTO" && !/\[MODE\s*:/i.test(text)) text = `[MODE: ${mode}]\n` + text;
    if (jsonFormat && !/\[FORMAT\s*:\s*JSON\]/i.test(text)) text = text + `\n[FORMAT: JSON]`;
    return text;
  }, [input, mode, jsonFormat]);

  async function run() {
    setLoading(true);
    setError(null);
    setApproved(false);
    try {
      const pw = apiPw || savedPassword();
      const res = await fetch("/api/analyze", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(pw ? { "x-history-password": pw } : {}),
        },
        // verbose:true → exact contract + { audit_id, detail } for the rich UI.
        // verbose:false ([FORMAT: JSON]) → the exact 8-key machine contract only.
        body: JSON.stringify({ inputData: payload, mode: mode === "AUTO" ? undefined : mode, sourceLabel, verbose: !jsonFormat }),
      });
      const j = (await res.json()) as ApiResult & { error?: string; code?: string; detail?: ApiResult };
      if (!res.ok) {
        setError(
          j.code === "WEBHOOK_UNAUTHORIZED"
            ? "Locked (401): enter the supervisor password below and retry."
            : j.code
              ? `${j.error} [${j.code}]`
              : (j.error ?? "Analysis failed")
        );
        setResult(null);
        return;
      }
      if (j.detail) {
        setResult({ ...j.detail, id: j.audit_id ?? j.detail.id ?? null, _audit_id: j.audit_id ?? null });
      } else {
        setResult(j);
      }
      refreshHistory();
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  function loadSample(kind: string) {
    if (kind === "ops") { setInput(SAMPLE_OPS_CSV); setSourceLabel("inventory_export.csv"); setMode("AUTO"); }
    if (kind === "recon") { setInput(SAMPLE_RECON_CSV); setSourceLabel("po_grn_invoice.csv"); setMode("AUTO"); }
    if (kind === "workflow") { setInput(SAMPLE_WORKFLOW_REQ); setSourceLabel("automation request"); setMode("AUTO"); }
    if (kind === "study") { setInput(SAMPLE_STUDY_Q); setSourceLabel("exam prep"); setMode("AUTO"); }
    if (kind === "brief") { setInput(SAMPLE_BRIEF_TXT); setSourceLabel("morning notes"); setMode("AUTO"); }
    if (kind === "injection") { setInput(SAMPLE_INJECTION); setSourceLabel("vendor_email.txt"); setMode("AUTO"); }
    setResult(null);
    setError(null);
  }

  function onFile(f: File | undefined) {
    if (!f) return;
    // Client-side mirror of the server 415 gate: block binaries/oversize before upload.
    const okExt = /\.(csv|txt|tsv)$/i.test(f.name);
    if (!okExt) {
      setError(`Unsupported file "${f.name}". Export ERP data as .csv/.txt/.tsv (raw .zip/.xlsx/.pdf are rejected).`);
      return;
    }
    if (f.size > 1024 * 1024) {
      setError(`File "${f.name}" exceeds 1 MB. Split the export and re-run.`);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      setInput(String(reader.result ?? ""));
      setSourceLabel(f.name);
      setResult(null);
      setError(null);
    };
    reader.readAsText(f);
  }

  const asRec = (r: ApiResult) => r as unknown as Record<string, unknown>;
  // Contract-only response: has data_hygiene_flags but no rich detail (no verifiedFacts).
  const isJsonOnly = Boolean(result && asRec(result).data_hygiene_flags && !asRec(result).verifiedFacts);

  return (
    <div className="min-h-screen">
      {/* Top bar */}
      <header className="border-b border-stone-200 bg-stone-950 text-stone-100">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-3 px-4 py-4 sm:px-6">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-amber-400 font-black text-stone-950">SC</div>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-lg font-bold tracking-tight">Supply Chain &amp; Operations Copilot</h1>
            <p className="truncate text-xs text-stone-400">Audit-first router · analyst · validator · communicator — code computes, human approves</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="rounded-full border border-stone-700 px-3 py-1 text-stone-300">Separation of concerns: Facts → Risks → Actions</span>
            <span className="rounded-full bg-red-700 px-3 py-1 font-semibold text-white">HITL gate on P1 / variance &gt;2%</span>
            <button onClick={() => setShowKpi((v) => !v)} className="rounded-full bg-amber-400 px-3 py-1 font-semibold text-stone-950 hover:bg-amber-300">
              {showKpi ? "Hide KPI sheet" : "KPI definitions"}
            </button>
          </div>
        </div>
        {showKpi && (
          <div className="border-t border-stone-800 bg-stone-900">
            <div className="mx-auto grid max-w-7xl gap-3 px-4 py-4 text-xs sm:grid-cols-2 lg:grid-cols-5 sm:px-6">
              {[
                ["OTIF", "(On-time & in-full orders / Total orders) × 100", "Excel: =COUNTIFS(status,\"delivered\",delivered,\">=\"&ordered)/COUNTA(status)*100"],
                ["Reorder Point", "(Avg daily demand × Lead time) + Safety stock", "Excel: =(Demand*LeadTime)+Safety"],
                ["Inventory Turnover", "COGS / Average inventory", "Excel: =COGS/AVERAGE(open,close)"],
                ["Days on Hand", "(Avg inventory / COGS) × 365", "Excel: =(AvgInv/COGS)*365"],
                ["Invoice Variance %", "((Invoice − PO) / PO) × 100", "Excel: =((Invoice-PO)/PO)*100"],
              ].map(([n, f, v]) => (
                <div key={n} className="rounded-lg border border-stone-700 bg-stone-950 p-3">
                  <p className="font-bold text-amber-300">{n}</p>
                  <p className="mono mt-1 text-stone-300">{f}</p>
                  <p className="mono mt-1 text-stone-500">{v}</p>
                </div>
              ))}
              <p className="text-stone-500 sm:col-span-2 lg:col-span-5">Rule: calculate in Excel / Power Query / DAX / JS — never in prose. Verify every number before sign-off.</p>
            </div>
          </div>
        )}
      </header>

      <main className="mx-auto grid max-w-7xl gap-4 px-4 py-5 sm:px-6 lg:grid-cols-[440px_1fr]">
        {/* INPUT PANEL */}
        <section className="flex flex-col gap-3 self-start rounded-2xl border border-stone-200 bg-white p-4 shadow-sm lg:sticky lg:top-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-stone-500">1 · Select mode (or leave Auto Router)</p>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-2 xl:grid-cols-3">
              {MODES.map((m) => (
                <button
                  key={m.key}
                  onClick={() => setMode(m.key)}
                  className={`rounded-xl border px-2 py-2 text-left transition ${mode === m.key ? "border-stone-950 bg-stone-950 text-white" : "border-stone-200 bg-stone-50 hover:border-stone-400"}`}
                >
                  <span className={`block text-xs font-bold ${mode === m.key ? "text-amber-300" : "text-stone-900"}`}>{m.label}</span>
                  <span className={`block text-[11px] leading-tight ${mode === m.key ? "text-stone-300" : "text-stone-500"}`}>{m.hint}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between">
              <p className="text-xs font-bold uppercase tracking-wider text-stone-500">2 · Paste data or upload CSV</p>
              <span className="mono text-[11px] text-stone-400">{input.length.toLocaleString()} chars</span>
            </div>
            <textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              rows={13}
              spellCheck={false}
              placeholder={"Paste inventory CSV, PO/GRN/Invoice table, or wrap untrusted content in <INPUT_DATA>…</INPUT_DATA>"}
              className="mono scroll-thin mt-2 w-full rounded-xl border border-stone-300 bg-stone-50 p-3 text-xs leading-relaxed outline-none focus:border-stone-950 focus:bg-white"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input ref={fileRef} type="file" accept=".csv,.txt,.tsv" className="hidden" onChange={(e) => onFile(e.target.files?.[0])} />
              <button onClick={() => fileRef.current?.click()} className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold hover:border-stone-950">Upload CSV</button>
              <input value={sourceLabel} onChange={(e) => setSourceLabel(e.target.value)} placeholder="source label (filename / T-code)" className="min-w-0 flex-1 rounded-lg border border-stone-300 px-3 py-1.5 text-xs outline-none focus:border-stone-950" />
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                type="password"
                value={apiPw}
                onChange={(e) => savePassword(e.target.value)}
                placeholder="Supervisor password (sent as x-history-password)"
                autoComplete="off"
                className="min-w-0 flex-1 rounded-lg border border-stone-300 px-3 py-1.5 text-xs outline-none focus:border-stone-950"
              />
            </div>
            <label className="mt-2 flex cursor-pointer items-center gap-2 text-xs text-stone-600">
              <input type="checkbox" checked={jsonFormat} onChange={(e) => setJsonFormat(e.target.checked)} className="h-4 w-4 accent-stone-950" />
              Append <span className="mono rounded bg-stone-100 px-1 font-semibold">[FORMAT: JSON]</span> — machine contract only
            </label>
          </div>

          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-stone-500">3 · One-click samples</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[
                ["ops", "Inventory (OPS)"],
                ["recon", "PO·GRN·Inv (RECON)"],
                ["workflow", "n8n + Excel (FLOW)"],
                ["study", "EOQ (STUDY)"],
                ["brief", "Digest (BRIEF)"],
                ["injection", "Injection test"],
              ].map(([k, l]) => (
                <button key={k} onClick={() => loadSample(k)} className="rounded-full border border-stone-300 bg-stone-50 px-2.5 py-1 text-[11px] font-semibold hover:border-stone-950 hover:bg-stone-950 hover:text-white">{l}</button>
              ))}
            </div>
          </div>

          <button onClick={run} disabled={loading || input.trim().length < 3} className="rounded-xl bg-stone-950 px-4 py-3 text-sm font-bold text-white hover:bg-stone-800 disabled:opacity-40">
            {loading ? "Analyzing deterministically…" : "Run audit-first analysis"}
          </button>
          <p className="text-[11px] leading-relaxed text-stone-500">
            Engine: injection scan → CSV hygiene (duplicates, blanks, negatives, dates, UOM) → deterministic rules → draft comms. Numbers come from code, never from prose.
          </p>
          {error && <div className="rounded-xl border border-red-300 bg-red-50 p-3 text-xs text-red-800">{error}</div>}
        </section>

        {/* RESULTS PANEL */}
        <section className="min-w-0 rounded-2xl border border-stone-200 bg-white p-4 shadow-sm sm:p-5">
          {!result && !loading && (
            <div className="grid place-items-center rounded-xl border border-dashed border-stone-300 bg-stone-50 px-6 py-14 text-center">
              <div className="max-w-md">
                <p className="text-sm font-bold uppercase tracking-wider text-stone-400">Awaiting input</p>
                <h2 className="mt-2 text-xl font-bold">Paste a CSV or pick a sample, then run the analysis.</h2>
                <p className="mt-2 text-sm text-stone-600">OPS triage tags P1/P2/P3 · Recon runs PO↔GRN↔Invoice math · Workflow emits n8n + Excel/M/DAX that you can paste · Study links theory to the floor · Brief compresses to 2 minutes.</p>
                <div className="mono mt-4 rounded-lg bg-stone-950 p-3 text-left text-[11px] leading-relaxed text-stone-200">
                  sku,on_hand,reorder_point,daily_demand…<br />SKU-101,0,150,25 ← P1 stockout<br />PO-9001,50000,…,52500 ← +5% variance
                </div>
              </div>
            </div>
          )}
          {loading && <div className="animate-pulse rounded-xl bg-stone-100 p-8 text-center text-sm text-stone-500">Running hygiene scan + deterministic checks…</div>}

          {result && isJsonOnly && (
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className={`rounded-full px-3 py-1 text-xs font-bold ${statusStyle(String(asRec(result).status ?? result.status))}`}>{String(asRec(result).status ?? result.status)}</span>
                <span className="mono rounded bg-stone-100 px-2 py-1 text-[11px]">mode={String(asRec(result).mode ?? result.mode)}</span>
                <button onClick={async () => { const ok = await copyText(JSON.stringify(result, null, 2)); setCopied(ok ? "json" : null); setTimeout(() => setCopied(null), 1500); }} className="rounded-lg border border-stone-300 px-3 py-1 text-xs font-semibold">{copied === "json" ? "Copied" : "Copy JSON"}</button>
              </div>
              <p className="mt-2 text-[11px] text-stone-500">[FORMAT: JSON] active — response is machine contract only. No prose, no fences.</p>
              <pre className="codeblock mono scroll-thin mt-3 max-h-[560px] overflow-auto rounded-xl bg-stone-950 p-4 text-[11px] leading-relaxed text-emerald-200">{JSON.stringify(result, null, 2)}</pre>
            </div>
          )}

          {result && !isJsonOnly && (
            <ResultView
              result={result}
              copied={copied}
              setCopied={setCopied}
              approved={approved}
              setApproved={setApproved}
            />
          )}
        </section>
      </main>

      {/* HISTORY */}
      <footer className="mx-auto max-w-7xl px-4 pb-10 sm:px-6">
        <div className="rounded-2xl border border-stone-200 bg-white p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold">Audit trail — persisted runs (Postgres)</h3>
            <button onClick={refreshHistory} className="rounded-lg border border-stone-300 px-3 py-1 text-xs font-semibold hover:border-stone-950">Refresh</button>
          </div>
          {historyLocked ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                savePassword(hpwDraft);
                setHpwDraft("");
                refreshHistory();
              }}
              className="mt-2 rounded-xl border border-amber-400 bg-amber-50 p-3"
            >
              <p className="text-xs font-bold text-stone-800">History is locked — enter the supervisor password.</p>
              <div className="mt-2 flex gap-2">
                <input
                  type="password"
                  value={hpwDraft}
                  onChange={(e) => setHpwDraft(e.target.value)}
                  placeholder="History password"
                  autoComplete="off"
                  className="min-w-0 flex-1 rounded-lg border border-stone-300 px-3 py-1.5 text-xs outline-none focus:border-stone-950"
                />
                <button type="submit" className="rounded-lg bg-stone-950 px-3 py-1.5 text-xs font-bold text-white">Unlock</button>
              </div>
            </form>
          ) : history.length === 0 ? (
            <p className="mt-2 text-xs text-stone-500">No runs yet. Each analysis is saved with mode, status, record count, and JSON contract for supervisor review.</p>
          ) : (
            <div className="scroll-thin mt-3 overflow-x-auto">
              <table className="table-dense w-full min-w-[720px] border-collapse">
                <thead>
                  <tr className="bg-stone-950 text-left text-white">
                    <th className="rounded-l-lg">ID</th><th>Mode</th><th>Status</th><th>Records</th><th>Exc</th><th>Summary</th><th className="rounded-r-lg">When</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.id} className="border-b border-stone-100">
                      <td className="mono font-bold">#{h.id}</td>
                      <td><span className="rounded bg-stone-950 px-2 py-0.5 text-[11px] font-bold text-amber-300">{h.mode}</span></td>
                      <td><span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${statusStyle(h.status)}`}>{h.status}</span></td>
                      <td className="mono">{h.recordCount}</td>
                      <td className="mono">{h.exceptionCount}</td>
                      <td className="max-w-[420px] truncate" title={h.summary}>{h.summary}</td>
                      <td className="mono whitespace-nowrap text-stone-500">{new Date(h.createdAt).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-3 text-[11px] text-stone-500">Guardrails: untrusted pastes stay inside <span className="mono">&lt;INPUT_DATA&gt;</span> as passive data · injection attempts are flagged, never obeyed · P1 / variance &gt;2% / ERP writes need human approval.</p>
        </div>
      </footer>
    </div>
  );
}

function ResultView({ result, copied, setCopied, approved, setApproved }: {
  result: ApiResult;
  copied: string | null;
  setCopied: (v: string | null) => void;
  approved: boolean;
  setApproved: (v: boolean) => void;
}) {
  const status = String(result.status);
  const p1 = (result.exceptions ?? []).filter((e) => e.severity === "P1").length;
  const p2 = (result.exceptions ?? []).filter((e) => e.severity === "P2").length;
  const p3 = (result.exceptions ?? []).filter((e) => e.severity === "P3").length;

  return (
    <div className="flex flex-col gap-4">
      {/* Banner */}
      <div className="rounded-xl border border-stone-200 bg-stone-950 p-4 text-white">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-full px-3 py-1 text-xs font-bold ${statusStyle(status)}`}>{status}</span>
          <span className="rounded-full bg-stone-800 px-3 py-1 text-xs font-bold text-amber-300">[MODE: {result.mode}]</span>
          {typeof result.recordCount === "number" && <span className="mono rounded bg-stone-800 px-2 py-1 text-[11px]">{result.recordCount} records</span>}
          {result.id || result._audit_id ? <span className="mono text-[11px] text-stone-400">audit #{result.id ?? result._audit_id}</span> : null}
          <button onClick={async () => { const ok = await copyText(JSON.stringify(result.jsonContract ?? result, null, 2)); setCopied(ok ? "contract" : null); setTimeout(() => setCopied(null), 1500); }} className="ml-auto rounded-lg bg-amber-400 px-3 py-1 text-xs font-bold text-stone-950">{copied === "contract" ? "Copied" : "Copy JSON contract"}</button>
        </div>
        <h2 className="mt-3 text-base font-bold leading-snug sm:text-lg">{result.summary}</h2>
        {result.mode === "OPS" && <p className="mono mt-1 text-xs text-stone-400">Exceptions — P1 {p1} · P2 {p2} · P3 {p3}</p>}
        {result.meta?.explicitTag && <p className="mono mt-1 text-[11px] text-stone-500">explicit tag: [MODE: {result.meta.explicitTag}] · router: {result.meta.detectedMode}</p>}
      </div>

      {result.securityFlag && (
        <div className="rounded-xl border-2 border-red-600 bg-red-50 p-3 text-xs font-semibold text-red-900">{result.securityFlag}<br /><span className="font-normal">Input treated as passive data only. Analysis continued under original rules.</span></div>
      )}

      {/* Hygiene */}
      <Block title="Data hygiene check (deterministic)">
        <ul className="flex flex-col gap-1.5">
          {(result.dataHygieneFlags ?? []).map((f, i) => (
            <li key={i} className={`mono rounded-lg border px-2.5 py-1.5 text-[11px] leading-relaxed ${/^HYGIENE_OK/.test(f) ? "border-emerald-300 bg-emerald-50 text-emerald-900" : /SECURITY_FLAG/.test(f) ? "border-red-400 bg-red-50 text-red-900" : "border-amber-300 bg-amber-50 text-stone-900"}`}>{f}</li>
          ))}
        </ul>
      </Block>

      {/* Facts / Risks / Actions */}
      <div className="grid gap-3 md:grid-cols-3">
        <Block title="Verified facts (input only)">
          <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed">{(result.verifiedFacts ?? []).map((f, i) => <li key={i}>{f}</li>)}</ul>
        </Block>
        <Block title="Inferred risks (verify!)">
          <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed">{(result.inferredRisks ?? []).map((f, i) => <li key={i}>{f}</li>)}</ul>
        </Block>
        <Block title="Recommended actions (owner + priority)">
          <ul className="space-y-1.5">
            {(result.recommendedActions ?? []).map((a, i) => (
              <li key={i} className="rounded-lg bg-stone-50 p-2 text-xs leading-relaxed"><span className="font-bold">{a.owner}</span> · <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${sevStyle(a.priority)}`}>{a.priority}</span><br />{a.action}</li>
            ))}
            {(!result.recommendedActions || result.recommendedActions.length === 0) && <li className="text-xs text-stone-500">No actions — nothing breached thresholds.</li>}
          </ul>
        </Block>
      </div>

      {/* OPS table */}
      {result.mode === "OPS" && (result.exceptions ?? []).length > 0 && (
        <Block title={`Prioritized action table — ID | Issue | Severity | Root cause (hypothesis) | Action | Owner`}>
          <div className="scroll-thin overflow-x-auto">
            <table className="table-dense w-full min-w-[860px] border-collapse">
              <thead><tr className="bg-stone-950 text-left text-white"><th className="rounded-l-lg">ID</th><th>Issue</th><th>Sev</th><th>Root cause hypothesis</th><th>Recommended action</th><th className="rounded-r-lg">Owner</th></tr></thead>
              <tbody>
                {(result.exceptions ?? []).map((e, i) => (
                  <tr key={i} className="border-b border-stone-100">
                    <td className="mono font-bold">{e.id}</td>
                    <td>{e.issue}<br /><span className="mono text-[11px] text-stone-500">{e.verifiedFact}</span></td>
                    <td><span className={`rounded px-2 py-0.5 text-[11px] font-bold ${sevStyle(e.severity)}`}>{e.severity}</span></td>
                    <td className="text-stone-600">{e.rootCauseHypothesis}</td>
                    <td>{e.recommendedAction ?? e.recommended_action}</td>
                    <td className="font-semibold">{e.owner}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Block>
      )}

      {/* RECON */}
      {result.mode === "RECON" && (
        <Block title={`Reconciliation status — ${result.reconOverall ?? ""}`}>
          <div className="scroll-thin overflow-x-auto">
            <table className="table-dense w-full min-w-[820px] border-collapse">
              <thead><tr className="bg-stone-950 text-left text-white"><th className="rounded-l-lg">Ref ID</th><th>Expected</th><th>Actual</th><th>Variance</th><th>Var %</th><th>Status</th><th>Reason</th><th className="rounded-r-lg">Action</th></tr></thead>
              <tbody>
                {(result.reconLines ?? []).map((l, i) => (
                  <tr key={i} className="border-b border-stone-100">
                    <td className="mono font-bold">{l.refId}</td>
                    <td className="mono">{l.expected ?? "[MISSING]"}</td>
                    <td className="mono">{l.actual ?? "[MISSING]"}</td>
                    <td className="mono">{l.variance !== null && l.variance !== undefined ? Number(l.variance).toFixed(2) : "—"}</td>
                    <td className="mono">{l.variancePct !== null && l.variancePct !== undefined ? Number(l.variancePct).toFixed(2) + "%" : "—"}</td>
                    <td><span className={`rounded px-2 py-0.5 text-[11px] font-bold ${l.status === "MATCHED" ? "bg-emerald-600 text-white" : l.status === "PARTIAL_MATCH" ? "bg-amber-400 text-stone-950" : "bg-red-700 text-white"}`}>{l.status}</span></td>
                    <td className="mono text-[11px]">{l.reasonCode}</td>
                    <td className="text-stone-700">{l.action}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {result.auditNote && <p className="mt-2 rounded-lg bg-stone-50 p-2 text-xs italic text-stone-700">Sign-off memo: {result.auditNote}</p>}
        </Block>
      )}

      {/* KPIs */}
      {(result.kpiNotes ?? []).length > 0 && (
        <Block title="KPI panel — formula + verification (compute in Excel/M/DAX/JS)">
          <div className="grid gap-2 sm:grid-cols-2">
            {(result.kpiNotes ?? []).map((k, i) => (
              <div key={i} className="rounded-xl border border-stone-200 bg-stone-50 p-3">
                <p className="text-xs font-bold">{k.name}</p>
                <p className="mono mt-1 text-[11px] text-stone-600">{k.formula}</p>
                <p className="mt-1 text-xs">{k.value}</p>
                <p className="mono mt-1 rounded bg-stone-950 p-1.5 text-[11px] text-amber-200">{k.verifyWith}</p>
              </div>
            ))}
          </div>
        </Block>
      )}

      {/* WORKFLOW */}
      {result.mode === "WORKFLOW" && result.workflow && (
        <div className="flex flex-col gap-3">
          <Block title="Node-by-node flow (Trigger → Clean → Analyst → Check → Output)">
            <ol className="space-y-2">
              {result.workflow.nodes.map((n) => (
                <li key={n.step} className="rounded-xl border border-stone-200 p-3">
                  <p className="text-xs font-bold"><span className="mr-2 rounded bg-stone-950 px-2 py-0.5 text-amber-300">{n.step}</span>{n.node}</p>
                  <p className="mt-1 text-xs text-stone-600">{n.purpose}</p>
                  <p className="mono mt-1 rounded bg-stone-50 p-2 text-[11px]">{n.config}</p>
                </li>
              ))}
            </ol>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <div className="rounded-xl bg-stone-950 p-3 text-[11px]"><p className="font-bold text-amber-300">Input schema</p><pre className="codeblock mono mt-1 text-stone-200">{JSON.stringify(result.workflow.inputSchema, null, 2)}</pre></div>
              <div className="rounded-xl bg-stone-950 p-3 text-[11px]"><p className="font-bold text-amber-300">Output schema</p><pre className="codeblock mono mt-1 text-stone-200">{JSON.stringify(result.workflow.outputSchema, null, 2)}</pre></div>
            </div>
          </Block>
          {result.workflow.codeArtifacts.map((c, i) => (
            <Block key={i} title={`${c.title}  ·  ${c.language}`}>
              <div className="relative">
                <pre className="codeblock mono scroll-thin max-h-72 overflow-auto rounded-xl bg-stone-950 p-3 text-[11px] leading-relaxed text-emerald-100">{c.code}</pre>
                <button onClick={async () => { const ok = await copyText(c.code); setCopied(ok ? `code${i}` : null); setTimeout(() => setCopied(null), 1500); }} className="absolute right-2 top-2 rounded-lg bg-amber-400 px-2.5 py-1 text-[11px] font-bold text-stone-950">{copied === `code${i}` ? "Copied" : "Copy"}</button>
              </div>
            </Block>
          ))}
          <Block title="Guardrails (never silently break)">
            <ul className="list-disc space-y-1 pl-4 text-xs leading-relaxed">{result.workflow.guardrails.map((g, i) => <li key={i}>{g}</li>)}</ul>
          </Block>
        </div>
      )}

      {/* STUDY */}
      {result.mode === "STUDY" && result.study && (
        <Block title={result.study.topic}>
          <div className="grid gap-2 md:grid-cols-2">
            <div className="rounded-xl border border-stone-200 p-3"><p className="text-xs font-bold uppercase text-stone-500">Definition</p><p className="mt-1 text-xs leading-relaxed">{result.study.definition}</p></div>
            <div className="rounded-xl border border-stone-200 p-3"><p className="text-xs font-bold uppercase text-stone-500">Real-world example</p><p className="mono mt-1 text-xs leading-relaxed">{result.study.example}</p></div>
            <div className="rounded-xl border border-stone-200 p-3"><p className="text-xs font-bold uppercase text-stone-500">Operational impact</p><p className="mt-1 text-xs leading-relaxed">{result.study.operationalImpact}</p></div>
            <div className="rounded-xl border border-amber-400 bg-amber-50 p-3"><p className="text-xs font-bold uppercase text-amber-800">Possible interview question</p><p className="mt-1 text-xs leading-relaxed">{result.study.interviewQuestion}</p></div>
          </div>
          <p className="mt-2 text-xs font-bold">Exam-ready points</p>
          <ul className="list-disc space-y-1 pl-4 text-xs">{result.study.examPoints.map((p, i) => <li key={i}>{p}</li>)}</ul>
        </Block>
      )}

      {/* BRIEF */}
      {result.mode === "BRIEF" && result.brief && (
        <Block title="2-minute brief">
          <ol className="space-y-1.5">{result.brief.takeaways.map((t, i) => <li key={i} className="rounded-lg bg-stone-50 p-2 text-xs"><span className="mr-2 rounded bg-stone-950 px-2 py-0.5 text-[11px] font-bold text-amber-300">{i + 1}</span>{t}</li>)}</ol>
          <p className="mt-2 rounded-xl border border-emerald-300 bg-emerald-50 p-2.5 text-xs font-semibold">This week: {result.brief.action}</p>
          {result.brief.shortsScript && <pre className="codeblock mono mt-2 rounded-xl bg-stone-950 p-3 text-[11px] leading-relaxed text-amber-100">{result.brief.shortsScript}</pre>}
          <p className="mono mt-2 text-[11px] text-stone-500">Visuals: {result.brief.visualCues.join(" · ")}</p>
        </Block>
      )}

      {/* Draft comm */}
      {result.draftCommunication && (
        <Block title="Draft communication (ready-to-send — verify before sending)">
          <pre className="codeblock mt-1 rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs leading-relaxed">{result.draftCommunication}</pre>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button onClick={async () => { const ok = await copyText(result.draftCommunication ?? ""); setCopied(ok ? "email" : null); setTimeout(() => setCopied(null), 1500); }} className="rounded-lg border border-stone-300 px-3 py-1.5 text-xs font-semibold">{copied === "email" ? "Copied" : "Copy email"}</button>
            <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-stone-300 px-3 py-1.5 text-xs">
              <input type="checkbox" checked={approved} onChange={(e) => setApproved(e.target.checked)} className="h-4 w-4 accent-red-700" />
              I verified IDs, amounts & recipient
            </label>
            {!approved && <span className="text-[11px] font-semibold text-red-700">Do not send until the box is checked.</span>}
          </div>
        </Block>
      )}

      {/* Audit trail */}
      {(result.meta?.formulaAuditTrail ?? []).length > 0 && (
        <Block title="Formula audit trail (how each number was derived)">
          <ul className="mono space-y-1 text-[11px] text-stone-600">{(result.meta?.formulaAuditTrail ?? []).map((a, i) => <li key={i}>· {a}</li>)}</ul>
        </Block>
      )}

      {/* Next steps + HITL */}
      <Block title="Next steps + human-verification checkpoint">
        <ol className="list-decimal space-y-1 pl-4 text-xs leading-relaxed">{(result.nextSteps ?? []).map((n, i) => <li key={i}>{n}</li>)}</ol>
        {(result.hitlRequired || (result.exceptions ?? []).some((e) => e.severity === "P1")) && (
          <p className="mono mt-2 rounded-lg bg-red-700 p-2.5 text-center text-xs font-bold text-white">[HUMAN_APPROVAL_REQUIRED: Confirm IDs, amounts, and recipient before execution.]</p>
        )}
        {!result.hitlRequired && <p className="mono mt-2 rounded-lg bg-stone-950 p-2 text-center text-[11px] text-stone-300">No P1 / &gt;2% variance in this run — routine checkpoint still applies before any ERP or ledger write.</p>}
        {result.auditNote && <p className="mt-2 text-[11px] italic text-stone-500">{result.auditNote}</p>}
      </Block>
    </div>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-stone-200 p-3 sm:p-4">
      <h3 className="text-xs font-bold uppercase tracking-wider text-stone-500">{title}</h3>
      <div className="mt-2">{children}</div>
    </div>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

interface HistoryRow {
  id: number;
  mode: string;
  status: string;
  summary: string;
  recordCount: number;
  exceptionCount: number;
  createdAt: string;
  sourceLabel: string | null;
  resultJson: unknown;
}

function loadSavedPassword(): string {
  try {
    return sessionStorage.getItem("history-password") ?? "";
  } catch {
    return "";
  }
}

export default function HistoryPage() {
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [draft, setDraft] = useState("");
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchRows = useCallback(async (pw: string) => {
    try {
      const r = await fetch("/api/history?limit=50", {
        cache: "no-store",
        headers: pw ? { "x-history-password": pw } : {},
      });
      if (r.status === 401) {
        setLocked(true);
        setRows([]);
        return;
      }
      const j = (await r.json()) as { rows?: HistoryRow[] };
      setLocked(false);
      setRows(Array.isArray(j.rows) ? j.rows : []);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/history?limit=50", {
      cache: "no-store",
      headers: loadSavedPassword() ? { "x-history-password": loadSavedPassword() } : {},
    })
      .then(async (r) => {
        if (cancelled) return;
        if (r.status === 401) {
          setLocked(true);
          return;
        }
        const j = (await r.json()) as { rows?: HistoryRow[] };
        setLocked(false);
        setRows(Array.isArray(j.rows) ? j.rows : []);
      })
      .catch(() => {
        /* history is best-effort */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function unlock(e: React.FormEvent) {
    e.preventDefault();
    try {
      sessionStorage.setItem("history-password", draft);
    } catch {
      /* storage unavailable — keep in memory only */
    }
    setDraft("");
    fetchRows(draft);
  }

  return (
    <main className="mx-auto max-w-5xl px-4 py-8 sm:px-6">
      <Link href="/" className="text-xs font-bold text-stone-600 hover:text-stone-950">← Back to Copilot</Link>
      <h1 className="mt-2 text-2xl font-bold">Audit trail</h1>
      <p className="mt-1 text-sm text-stone-600">Every analysis persisted to Postgres with mode, status, and JSON contract. Supervisor reviews here before sign-off.</p>
      {locked && (
        <form onSubmit={unlock} className="mt-4 rounded-xl border border-amber-400 bg-amber-50 p-4">
          <p className="text-xs font-bold text-stone-800">History is locked — enter the supervisor password.</p>
          <div className="mt-2 flex gap-2">
            <input
              type="password"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="History password"
              autoComplete="off"
              className="min-w-0 flex-1 rounded-lg border border-stone-300 px-3 py-1.5 text-xs outline-none focus:border-stone-950"
            />
            <button type="submit" className="rounded-lg bg-stone-950 px-3 py-1.5 text-xs font-bold text-white">Unlock</button>
          </div>
        </form>
      )}
      {error && <p className="mt-2 text-xs text-red-700">{error}</p>}
      {!locked && (
        <div className="mt-4 flex flex-col gap-2">
          {rows.length === 0 && <p className="rounded-xl border border-stone-200 bg-white p-4 text-sm text-stone-500">No runs yet.</p>}
          {rows.map((r) => (
            <div key={r.id} className="rounded-xl border border-stone-200 bg-white p-4">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="mono font-bold">#{r.id}</span>
                <span className="rounded bg-stone-950 px-2 py-0.5 font-bold text-amber-300">[{r.mode}]</span>
                <span className="rounded-full bg-stone-100 px-2 py-0.5 font-bold">{r.status}</span>
                <span className="mono text-stone-500">{r.recordCount} rec · {r.exceptionCount} exc · {r.createdAt ? new Date(r.createdAt).toLocaleString() : ""}</span>
                {r.sourceLabel && <span className="mono rounded bg-stone-100 px-2 py-0.5">{r.sourceLabel}</span>}
              </div>
              <p className="mt-2 text-sm">{r.summary}</p>
              <details className="mt-2">
                <summary className="cursor-pointer text-xs font-bold text-stone-600">JSON contract</summary>
                <pre className="mono mt-1 max-h-64 overflow-auto rounded-lg bg-stone-950 p-3 text-[11px] text-emerald-200">{JSON.stringify(r.resultJson, null, 2)}</pre>
              </details>
            </div>
          ))}
        </div>
      )}
    </main>
  );
}

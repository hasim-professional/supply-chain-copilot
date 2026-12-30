import { NextResponse } from "next/server";
import { db } from "@/db";
import { analyses } from "@/db/schema";
import { desc, eq } from "drizzle-orm";
import { isHistoryAuthorized } from "@/lib/historyAuth";

export const dynamic = "force-dynamic";

function locked() {
  return NextResponse.json(
    { error: "History is locked. Provide the history password.", code: "HISTORY_UNAUTHORIZED" },
    { status: 401 }
  );
}

export async function GET(req: Request) {
  if (!isHistoryAuthorized(req)) return locked();
  try {
    const url = new URL(req.url);
    const limit = Math.min(Math.max(Number(url.searchParams.get("limit") ?? "25") || 25, 1), 100);
    // Fully parameterized via Drizzle query builder — no string-interpolated SQL.
    const rows = await db
      .select({
        id: analyses.id,
        mode: analyses.mode,
        status: analyses.status,
        summary: analyses.summary,
        sourceLabel: analyses.sourceLabel,
        recordCount: analyses.recordCount,
        exceptionCount: analyses.exceptionCount,
        createdAt: analyses.createdAt,
        resultJson: analyses.resultJson,
      })
      .from(analyses)
      .orderBy(desc(analyses.id))
      .limit(limit);
    return NextResponse.json({ rows });
  } catch (e) {
    return NextResponse.json({ error: "History unavailable", detail: String(e).slice(0, 300) }, { status: 500 });
  }
}

export async function DELETE(req: Request) {
  if (!isHistoryAuthorized(req)) return locked();
  try {
    const url = new URL(req.url);
    const id = Number(url.searchParams.get("id"));
    if (!Number.isInteger(id) || id <= 0) {
      return NextResponse.json({ error: "Valid numeric id query param required", code: "BAD_ID" }, { status: 400 });
    }
    // Parameterized delete via Drizzle eq() — no raw SQL string building.
    await db.delete(analyses).where(eq(analyses.id, id));
    return NextResponse.json({ ok: true, id });
  } catch (e) {
    return NextResponse.json({ error: "Delete failed", detail: String(e).slice(0, 300) }, { status: 500 });
  }
}

export interface ParsedCSV {
  headers: string[];
  rows: Record<string, string>[];
  rawLineCount: number;
  emptyRowsSkipped: number;
  looksLikeCsv: boolean;
}

function splitLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (c === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

export function parseCSV(text: string): ParsedCSV {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l)
    .filter((l) => l.trim().length > 0);
  if (lines.length < 2 || !lines[0].includes(",")) {
    return { headers: [], rows: [], rawLineCount: lines.length, emptyRowsSkipped: 0, looksLikeCsv: false };
  }
  const headers = splitLine(lines[0]).map((h) => h.trim());
  // normalize: keep original but also lowercase map
  const rows: Record<string, string>[] = [];
  let emptySkipped = 0;
  for (let i = 1; i < lines.length; i++) {
    const cells = splitLine(lines[i]);
    if (cells.every((c) => c === "")) {
      emptySkipped++;
      continue;
    }
    const row: Record<string, string> = {};
    headers.forEach((h, idx) => {
      row[h] = (cells[idx] ?? "").trim();
    });
    // track extra cells beyond headers
    if (cells.length > headers.length) {
      row["__extra"] = cells.slice(headers.length).join(",");
    }
    rows.push(row);
  }
  return { headers, rows, rawLineCount: lines.length, emptyRowsSkipped: emptySkipped, looksLikeCsv: true };
}

export function normKey(k: string): string {
  return k.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function findCol(headers: string[], candidates: string[]): string | null {
  const map = new Map(headers.map((h) => [normKey(h), h]));
  for (const c of candidates) {
    const n = normKey(c);
    if (map.has(n)) return map.get(n)!;
  }
  // partial contains match
  for (const h of headers) {
    const nh = normKey(h);
    for (const c of candidates) {
      const nc = normKey(c);
      if (nh.includes(nc) || nc.includes(nh)) return h;
    }
  }
  return null;
}

import { toNumberSafe, isValidDateValue } from "@/lib/engine";

/** Scalar parser — delegates to the canonical engine (single source of truth). */
export function toNumber(v: string | undefined | null): number | null {
  return toNumberSafe(v);
}

/** Strict date check — delegates to the canonical engine (single source of truth). */
export function isValidDate(v: string): boolean {
  return isValidDateValue(v);
}

export function hygieneCheck(parsed: ParsedCSV): string[] {
  const flags: string[] = [];
  if (!parsed.looksLikeCsv) return flags;
  const { headers, rows } = parsed;
  if (parsed.emptyRowsSkipped > 0) flags.push(`EMPTY_ROWS_SKIPPED: ${parsed.emptyRowsSkipped} fully-empty row(s) ignored by parser.`);
  if (headers.length === 0) {
    flags.push("[MISSING_DATA] No header row detected — first non-empty line has no comma. Treated as free text, not CSV.");
    return flags;
  }
  // duplicate headers
  const seen = new Set<string>();
  const dupH: string[] = [];
  headers.forEach((h) => {
    const n = normKey(h);
    if (seen.has(n)) dupH.push(h);
    seen.add(n);
  });
  if (dupH.length) flags.push(`DUPLICATE_COLUMNS: header(s) repeated: ${dupH.join(", ")}. Joins may double-count — dedupe in Power Query before loading.`);

  // duplicate IDs on first column (assumed key)
  const keyCol = headers[0];
  const counts = new Map<string, number>();
  rows.forEach((r) => {
    const k = (r[keyCol] ?? "").trim();
    if (!k) return;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  });
  counts.forEach((c, k) => {
    if (c > 1) flags.push(`DUPLICATE_ID: "${k}" appears ×${c} in column "${keyCol}". Remove/aggregate duplicates or GRN join will fan out.`);
  });

  // blank mandatory cells
  rows.forEach((r, i) => {
    const lineNo = i + 2;
    headers.forEach((h) => {
      const v = r[h];
      if (v === "" && isMandatoryish(h)) {
        flags.push(`BLANK_CELL: row ${lineNo} col "${h}" is blank (key/Qty/Date). Flagged ${"[NEEDS_HUMAN_REVIEW]"}.`);
      }
    });
  });

  // negative quantities
  const qtyCols = headers.filter((h) => /qty|quant|onhand|on_hand|stock|deliver|invoice|amount|price|total/i.test(h));
  rows.forEach((r, i) => {
    const lineNo = i + 2;
    qtyCols.forEach((h) => {
      const n = toNumber(r[h]);
      if (n !== null && n < 0) flags.push(`NEGATIVE_QTY: row ${lineNo} col "${h}" = ${r[h]}. Negative stock/amount blocks ERP posting — verify return vs data entry error.`);
    });
  });

  // invalid dates — real date columns only. Document numbers (po_no,
  // invoice_no), amounts, quantities and other identifiers are NOT dates,
  // even though their names contain "po" / "invoice" / "deliver".
  const dateCols = headers.filter((h) => {
    const n = normKey(h);
    if (/(no|number|amount|total|value|qty|quantity|id|ref|code|status)$/.test(n)) return false;
    return /date|day|due|sla|expir|dispatch|deliver|grn/i.test(h);
  });
  rows.forEach((r, i) => {
    const lineNo = i + 2;
    dateCols.forEach((h) => {
      const v = (r[h] ?? "").trim();
      if (v !== "" && !isValidDate(v) && toNumber(v) === null) {
        // only flag if it looks like a date attempt (contains - / or letters)
        if (/[-/]/.test(v) || /[a-zA-Z]/.test(v)) flags.push(`INVALID_DATE: row ${lineNo} col "${h}" = "${v}" not parseable (use YYYY-MM-DD).`);
      }
    });
  });

  // inconsistent units
  const unitCol = findCol(headers, ["uom", "unit", "units"]);
  if (unitCol) {
    const vals = rows.map((r) => (r[unitCol] ?? "").trim()).filter(Boolean);
    const lower = new Map<string, Set<string>>();
    vals.forEach((v) => {
      const k = v.toLowerCase();
      if (!lower.has(k)) lower.set(k, new Set());
      lower.get(k)!.add(v);
    });
    lower.forEach((variants, k) => {
      if (variants.size > 1) flags.push(`INCONSISTENT_UNIT: UOM "${k}" has case variants [${[...variants].join(", ")}]. Standardize to one code in ERP.`);
    });
    const distinct = [...new Set(vals.map((v) => v.toLowerCase()))];
    if (distinct.length > 6) flags.push(`UNIT_PROLIFERATION: ${distinct.length} distinct UOM values (${distinct.slice(0, 8).join(", ")}…). Harmonize UOM master.`);
  }

  if (flags.length === 0) flags.push("HYGIENE_OK: No duplicates, blanks in key cols, negatives, or invalid dates detected by deterministic scan.");
  return flags;
}

function isMandatoryish(h: string): boolean {
  return /^(id|sku|code|ref|po|grn|invoice|order|item|material|vendor|qty|quantity|onhand|amount|total|date|due|sla)/i.test(h.replace(/[^a-z]/gi, ""));
}

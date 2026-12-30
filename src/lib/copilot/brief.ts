export interface BriefOut {
  takeaways: string[];
  action: string;
  shortsScript: string | null;
  visualCues: string[];
}

export function buildBrief(rawText: string): BriefOut {
  const t = rawText;
  const sentences = t
    .replace(/\[MODE:[^\]]+\]/gi, "")
    .replace(/\[FORMAT:[^\]]+\]/gi, "")
    .split(/(?<=[.!?])\s+|\r?\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 25)
    .slice(0, 20);

  const tickers = [...t.matchAll(/\b([A-Z]{2,10}\.(NS|BO)|NVDA|AAPL|MSFT|TCS|RELIANCE|INFY|HDFCBANK)\b/g)].map((m) => m[0]);
  const uniqTickers = [...new Set(tickers)].slice(0, 5);

  const scored = sentences
    .map((s) => ({
      s,
      score:
        (/(profit|margin|revenue|growth|loss|guidance|rate|inflation|order|shipment|inventory|delay|launch|deal|merger|buyback|dividend|gdp|rbi|fed|result)/i.test(s) ? 3 : 0) +
        (/\d/.test(s) ? 2 : 0) +
        (s.length > 60 && s.length < 220 ? 1 : 0),
    }))
    .sort((a, b) => b.score - a.score);

  const takeaways: string[] = [];
  for (let i = 0; i < 3; i++) {
    if (scored[i]) {
      let s = scored[i].s;
      if (s.length > 180) s = s.slice(0, 177) + "…";
      takeaways.push(s);
    }
  }
  while (takeaways.length < 3) {
    takeaways.push(
      takeaways.length === 0
        ? "[MISSING_DATA: paste the article/notes or ticker summary — no verifiable signal extracted. No prices invented.]"
        : "No further distinct signal in input — avoid padding; pull one more source before deciding."
    );
  }
  if (uniqTickers.length) {
    takeaways.unshift(`Tickers in scope: ${uniqTickers.join(", ")} — prices ${"[MISSING_DATA: live price not in input — pull from broker / Yahoo Finance before trading]"}.`);
    takeaways.splice(3, takeaways.length - 3);
  }

  const wantsShorts = /shorts|youtube|script|hook|50.?sec/i.test(t);
  const action =
    "This week: pick ONE takeaway, validate its number in Excel/source doc, and run a 15-min ops experiment (e.g., re-check ROP for top-3 SKUs or reconcile one vendor ledger). Log result before scaling.";

  const shortsScript = wantsShorts
    ? `HOOK (0-3s): "Your shelf went empty for ONE reason — and it's not demand."\nBEAT 1 (3-18s): Signal #1 — "${takeaways[0].slice(0, 90)}" [B-roll: warehouse aisle, red P1 tag].\nBEAT 2 (18-33s): Signal #2 — costly miss + 1-line Excel check [overlay: =((Invoice-PO)/PO)*100].\nCTA (33-50s): "Run the 15-min ROP check today — comment ROP and I'll send the template." [Subscribe pulse + KPI card].`
    : null;

  const visualCues = wantsShorts
    ? ["Red P1 tag zoom + SLA clock", "Excel variance formula overlay", "Before/after stock shelf split", "Captions: 3 takeaways, 1 action"]
    : ["2-min read card: 3 bullets + 1 action checkbox", "Ticker strip (no invented prices)"];

  return { takeaways, action, shortsScript, visualCues };
}

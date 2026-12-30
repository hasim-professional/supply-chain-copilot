export interface StudyOut {
  topic: string;
  definition: string;
  example: string;
  operationalImpact: string;
  interviewQuestion: string;
  examPoints: string[];
}

const BANK: { keys: string[]; out: StudyOut }[] = [
  {
    keys: ["eoq", "economic order quantity"],
    out: {
      topic: "EOQ — Economic Order Quantity",
      definition: "EOQ is the order size that minimizes total inventory cost (ordering cost + holding cost). EOQ = √(2DS/H), where D = annual demand, S = ordering cost per order, H = holding cost per unit/year.",
      example: "D=12,000 units/yr, S=₹500/order, H=₹20/unit/yr → EOQ=√(2×12000×500/20)=~775 units. Compute in Excel: =SQRT((2*D*S)/H).",
      operationalImpact: "Ordering EOQ reduces stockouts vs over-ordering (which locks working capital) and under-ordering (which spikes freight + stockouts). ERP (SAP MM) stores S & H in material master for auto-lot-sizing.",
      interviewQuestion: "If lead-time demand doubles but H stays flat, what happens to EOQ and ROP? (Answer: EOQ rises √2×; ROP rises linearly — show both formulas.)",
      examPoints: ["Assumptions: constant demand, fixed costs, no stockouts, instant replenishment", "Total cost curve is U-shaped — EOQ at minimum", "Discounts break EOQ — compare total cost at price-break qty"],
    },
  },
  {
    keys: ["rop", "reorder", "safety stock", "safety"],
    out: {
      topic: "ROP & Safety Stock",
      definition: "Reorder Point (ROP) = (Average Daily Demand × Lead Time in Days) + Safety Stock. Safety Stock = Z × σ_demand × √Lead Time (for variable demand).",
      example: "Demand 40/day, lead time 6 days, safety 80 → ROP=(40×6)+80=320. In Excel: =(40*6)+80. When on-hand hits 320, raise PO.",
      operationalImpact: "ROP prevents stockouts during replenishment lag; too-high ROP ties cash in DOH, too-low ROP causes P1 stockouts and SLA misses.",
      interviewQuestion: "How would you set safety stock for a C-item with erratic demand vs an A-item with stable demand?",
      examPoints: ["ROP triggers ORDER; EOQ decides HOW MUCH", "Lead-time variability matters more than demand variability for imports", "Review ROP quarterly — demand drift silently creates P2 low-cover"],
    },
  },
  {
    keys: ["fifo", "lifo", "weighted average", "inventory valuation"],
    out: {
      topic: "FIFO / LIFO / Weighted Average Valuation",
      definition: "FIFO issues oldest stock first (COGS = oldest cost, closing stock = newest cost). LIFO issues newest first (banned under Ind AS/IFRS). Weighted average re-averages cost after each GRN.",
      example: "Buy 100@₹10, then 100@₹12. Sell 100. FIFO COGS=₹1,000, stock=₹1,200. Weighted avg=₹11/unit → COGS=₹1,100.",
      operationalImpact: "In inflation, FIFO shows higher profit + higher tax vs average; ERP (SAP) valuation class + movement types enforce the chosen method — wrong method = audit exception.",
      interviewQuestion: "A pharma warehouse must use which method and why? (FEFO/FIFO — expiry control; show batch + expiry in MIGO.)",
      examPoints: ["Ind AS 2 allows FIFO + weighted average only", "Perishables → FEFO; electronics → FIFO for obsolescence", "Valuation affects Inventory Turnover = COGS / Avg Inventory"],
    },
  },
  {
    keys: ["3-way", "3 way", "three-way", "po", "grn", "invoice", "matching"],
    out: {
      topic: "3-Way Match (PO ↔ GRN ↔ Invoice)",
      definition: "3-way match verifies PO qty/price = GRN received qty = Invoice billed qty/price before payment. Tolerance (e.g., ±2%) routes to approval; >5% is blocked.",
      example: "PO 100 units @₹50 (₹5,000). GRN 100 units. Invoice ₹5,250 (+5%) → BLOCKED, variance%=((5250-5000)/5000)×100=5%.",
      operationalImpact: "Prevents overpayment, duplicate invoices, and GST ITC loss. SAP MIRO blocks payment until match; mismatches park as P1 billing exceptions.",
      interviewQuestion: "GRN shows 90 units but invoice bills 100 — what do you do? (Pay 90, short-close or hold 10, debit memo.)",
      examPoints: ["2-way (PO↔Invoice) is weaker — no receipt proof", "Timing differences need accrual, not rejection", "Duplicate invoice numbers = EXCEPTION even if amounts match"],
    },
  },
  {
    keys: ["otif", "on-time", "sla", "service level"],
    out: {
      topic: "OTIF & SLA Adherence",
      definition: "OTIF = (Orders delivered on/before SLA with full qty / Total Orders) × 100. On-time alone hides short picks; in-full alone hides lateness — OTIF requires both.",
      example: "100 orders, 82 on-time AND full → OTIF 82%. In Excel: =COUNTIFS(status,\"delivered\",delivered,qualifiers)/COUNTA(status)*100.",
      operationalImpact: "OTIF <95% triggers penalties and lost shelf space; root causes split into vendor delay (>48h), warehouse pick errors, and carrier misses.",
      interviewQuestion: "OTIF is 88% but on-time is 97% — where do you look first? (In-full: pick accuracy, BOM shortage, partial GRN.)",
      examPoints: ["Measure OTIF at customer-promise date, not dispatch date", "Exclude customer-caused reschedules with reason codes", "Report OTIF by vendor/route to target P2 delays"],
    },
  },
  {
    keys: ["bullwhip", "forecast", "demand"],
    out: {
      topic: "Bullwhip Effect",
      definition: "Small demand swings amplify up the chain (retailer → distributor → factory) due to batch ordering, price gaming, and forecast lag.",
      example: "Retail +5% → distributor orders +15% (safety) → factory produces +30%. Result: overstock then stockout cycle.",
      operationalImpact: "Causes P2 low-cover alternating with dead stock; fix with shared POS data, smaller lots, and stable pricing instead of promotions.",
      interviewQuestion: "Give two operational fixes for bullwhip you can do without new software.",
      examPoints: ["Causes: batching, rationing fear, price fluctuations, forecast updating", "Cures: VMI, CPFR, everyday-low-price, lead-time compression", "Links to safety-stock inflation"],
    },
  },
  {
    keys: ["abc", "xyz", "classification", "pareto"],
    out: {
      topic: "ABC / XYZ Analysis",
      definition: "ABC ranks SKUs by consumption value (A=~80% value, B=~15%, C=~5%). XYZ ranks by demand variability (X=stable, Z=erratic). AX items get tight control + low safety; CZ items get simple reorder or MTO.",
      example: "1,000 SKUs: top 80 by value = A (daily review, low safety via good forecast); bottom 600 = C (bulk order, high tolerance).",
      operationalImpact: "Focuses cycle counts, safety stock, and vendor SLA where money is — A-items mis-stocked = P1 revenue hit; C-stockout = P3.",
      interviewQuestion: "How often would you count A vs C items and why? (A: weekly cycle; C: quarterly — cost vs risk.)",
      examPoints: ["Combine ABC×XYZ into 9-box matrix", "A-items: EOQ + service-level safety; C-items: visual/bin or two-bin", "Re-run ABC quarterly — assortment drift"],
    },
  },
  {
    keys: ["sap", "erp", "mm", "sd", "fi", "migo", "miro", "t-code"],
    out: {
      topic: "SAP ERP — MM / SD / FI Flow",
      definition: "SAP MM (procure: PR→PO→MIGO GRN→MIRO invoice), SD (OTC: SO→delivery→PGI→billing), FI (postings: GR/IR clearing, vendor ledger). T-codes: ME21N (PO), MIGO (GRN), MIRO (invoice), MB52 (stock), FBL1N (vendor ledger).",
      example: "ME21N creates PO → MIGO 101 posts stock + GR/IR debit → MIRO posts invoice, clears GR/IR. Mismatch parks in MR11.",
      operationalImpact: "Skipping MIGO before MIRO breaks 3-way match and GST; period-end MR11 + MB5B reviews catch GR/IR and in-transit leakage.",
      interviewQuestion: "MIRO fails with 'PO-GRN balance' — what are your first 3 checks? (GRN posted? qty/price tolerance? duplicate invoice?)",
      examPoints: ["MM↔FI via GR/IR account; SD↔FI via revenue + COGS postings", "Master data (material/vendor) errors cause most ERP exceptions", "Authorizations + audit trail = SOX control"],
    },
  },
  {
    keys: ["bank", "reconciliation", "brs", "ledger", "cash"],
    out: {
      topic: "Bank Reconciliation (BRS)",
      definition: "BRS matches cash-book vs bank statement: outstanding cheques, deposits in transit, bank charges, direct credits, and errors. Adjusted balance must agree; unreconciled items age and escalate.",
      example: "Cash book ₹5,20,000 vs statement ₹5,35,000. Less: unpresented cheques ₹25,000; Add: direct UPI credit ₹10,000 not in books → reconciled.",
      operationalImpact: "Unreconciled credits hide revenue; stale cheques overstate cash and break working-capital decisions.",
      interviewQuestion: "A ₹50,000 credit appears in statement but not books for 20 days — treatment? (Trace UTR, accrue, follow up; age as exception.)",
      examPoints: ["Prepare BRS monthly, review >30-day items weekly", "Reason codes: TIMING / CHARGES / ERROR / UNMAPPED", "Segregate preparer vs approver (HITL)"],
    },
  },
  {
    keys: ["gst", "tax", "input credit", "itc", "hsn"],
    out: {
      topic: "GST & Input Tax Credit (ITC)",
      definition: "GST is charged on supply; ITC lets buyers offset GST paid on inputs if supplier files GSTR-1/3B, invoice has GSTIN + HSN, and goods are received (GRN proof). Mismatched GSTR-2B = ITC on hold.",
      example: "Purchase ₹1,00,000 + 18% GST ₹18,000. Claim ITC ₹18,000 only if vendor filed and GRN exists; else cost rises 18%.",
      operationalImpact: "Missing GRN or vendor non-filing converts ITC to cost and triggers P1 billing holds; e-invoice/IRN + EWB needed for movement.",
      interviewQuestion: "GSTR-2B misses a ₹2L purchase already paid — what do you do? (Hold ITC, chase vendor filing, reverse if needed.)",
      examPoints: ["Conditions: tax invoice, receipt, filing, payment in 180 days", "Blocked credits: motor vehicles, food, personal use (Sec 17(5))", "Reconcile books vs 2B monthly"],
    },
  },
  {
    keys: ["working capital", "cash conversion", "doh", "turnover", "ratio"],
    out: {
      topic: "Working Capital & Inventory Ratios",
      definition: "Working capital = Current Assets − Current Liabilities. Inventory Turnover = COGS / Avg Inventory. DOH = (Avg Inventory / COGS) × 365. Cash Conversion Cycle = DIO + DSO − DPO.",
      example: "COGS ₹36L, avg inventory ₹6L → Turnover 6×, DOH=(6/36)×365≈61 days. Cutting DOH to 45 frees ~₹1.6L cash.",
      operationalImpact: "High DOH locks cash and raises obsolescence; too-low DOH risks P1 stockouts — target varies by ABC class.",
      interviewQuestion: "Turnover doubled but stockouts rose — explain. (Avg inventory cut too far on A-items; safety gutted.)",
      examPoints: ["Compute in Excel/Power BI, never in prose", "Compare DOH vs lead-time + safety cover", "Link to EOQ/ROP policy"],
    },
  },
  {
    keys: ["lead time", "throughput", "logistics", "incoterms", "3pl"],
    out: {
      topic: "Lead Time, Logistics & Incoterms",
      definition: "Lead time = order-to-receipt days (supplier + transit + GRN). Throughput = units through warehouse/day. Incoterms (EXW/FOB/CIF/DAP) split cost/risk between buyer/seller.",
      example: "EXW: buyer bears freight from gate; DAP: seller bears to buyer door. CIF Chennai: seller covers freight+insurance to port, buyer clears customs.",
      operationalImpact: "Long variable lead times inflate safety stock; wrong Incoterm silently shifts demurrage/insurance cost.",
      interviewQuestion: "Import lead time jumps 20→35 days — what changes in ROP and safety? (Show math; expedite vs air-freight tradeoff.)",
      examPoints: ["Measure lead-time mean AND variability", "3PL SLA: OTIF, damage %, dock-to-stock hours", "Decompose lead time to target the bottleneck"],
    },
  },
];

export function studyTopic(query: string): StudyOut {
  const q = query.toLowerCase();
  let best: StudyOut | null = null;
  let bestScore = 0;
  for (const entry of BANK) {
    let score = 0;
    for (const k of entry.keys) {
      if (q.includes(k)) score += k.length;
    }
    if (score > bestScore) {
      bestScore = score;
      best = entry.out;
    }
  }
  if (best && bestScore > 0) return best;
  return {
    topic: "Operations Concept — Structured Answer Framework",
    definition: "No exact match in the ops playbook for this query — answering with the exam-ready framework so nothing is invented. Share the exact term (e.g., EOQ, ROP, FIFO, 3-way match, OTIF, BRS, GST-ITC) for a deep dive.",
    example: "Real-world example needs the specific process + one number from your data (e.g., demand/day, lead-time days, PO vs invoice amounts). Paste the row and the example will be computed deterministically.",
    operationalImpact: "Without the term pinned, operational impact stays generic: cost (holding/ordering), service (OTIF/SLA), and cash (DOH/working capital) — the three lenses examiners and managers expect.",
    interviewQuestion: "How would you explain this concept to a warehouse supervisor in 60 seconds using one live SKU from your floor?",
    examPoints: [
      "Define with formula where applicable (show Excel/DAX, not mental math)",
      "Anchor with one real SKU/PO/invoice ID from your data",
      "Close with control: which ERP T-code / report proves it (MB52, FBL1N, MR11)",
    ],
  };
}

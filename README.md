## Automation & Orchestration (n8n HITL)
* **Workflow JSON (Public Export):** [n8n/daily-triage-workflow.json](https://github.com/hasim-professional/supply-chain-copilot/blob/main/n8n/daily-triage-workflow.json)
* **Live n8n Cloud Instance:** `https://hasim-scm.app.n8n.cloud/workflow/ePBQ9GvmXgSFHSZM` *(private editor — import the JSON above to run your own copy)*
* **Live Copilot App:** [supply-chain-copilot-iota.vercel.app](https://supply-chain-copilot-iota.vercel.app)
* **Control Tower Hub:** [hasim-professional/scm-control-tower](https://github.com/hasim-professional/scm-control-tower)
![OPS Triage](docs/ops-triage.png)

> **Known issue:** the audit trail (saved run history) is not working on the live app yet.# Supply Chain & Operations Copilot

Audit-first AI analyst for Operations Management and ERP/reconciliation demos.
The copilot is strictly a **router, analyst, validator, and communicator** —
**never the calculator**. All arithmetic (OTIF, Reorder Point, Inventory
Turnover, Days on Hand, invoice variance %, duplicate PO/GRN/invoice checks,
null/negative/date hygiene) is deterministic code in `src/lib/engine.ts`.
No LLM invents numbers.

## Stack

- Next.js (App Router) + Tailwind
- PostgreSQL via Drizzle ORM (`src/db/`)
- Zod-validated API boundary (`src/app/api/analyze`)

## Quick start

```bash
cp .env.example .env        # set DATABASE_URL
npm install
npx drizzle-kit push        # create the analyses table
npm run dev                 # or: npm run build && npm start
```

## API

### POST /api/analyze

Accepts **CSV text** or **JSON rows** (ERP export / n8n item list):

```bash
# CSV text
curl -s -X POST http://localhost:3000/api/analyze \
  -H 'Content-Type: application/json' \
  -d '{"inputData":"sku,on_hand,reorder_point,daily_demand\nSKU-1,0,100,20","mode":"OPS"}'

# JSON rows (same engine — converted to CSV in code)
curl -s -X POST http://localhost:3000/api/analyze \
  -H 'Content-Type: application/json' \
  -d '{"rows":[{"sku":"SKU-1","on_hand":0,"reorder_point":100,"daily_demand":20}],"mode":"OPS"}'
```

Unsupported binaries (raw `.zip`, `.xlsx`, `.pdf`, …) → **415**.
Bad shape / unknown mode / missing input → **400**. Oversize → **413**.

Default response is **exactly** this 8-key contract (audit id in `X-Audit-Id` header):

```json
{
  "mode": "OPS | RECON | WORKFLOW | STUDY | BRIEF",
  "status": "OK | WARNING | CRITICAL | NEEDS_REVIEW",
  "summary": "string",
  "data_hygiene_flags": ["string"],
  "exceptions": [{ "id": "string", "severity": "P1 | P2 | P3", "issue": "string", "recommended_action": "string", "owner": "string" }],
  "draft_communication": "string | null",
  "human_approval_required": true,
  "next_steps": ["string"]
}
```

`verbose: true` adds `{ audit_id, detail }` (rich breakdown for the web UI).
`human_approval_required` is **always true**: nothing sends mail, writes back
to ERP, or signs off a variance > 2% without an explicit human.

### GET /api/history?limit=25 — persisted runs (parameterized Drizzle queries)

## Modes

| Tag | Use for |
|---|---|
| `[MODE: OPS]` | Inventory / dispatch / PO-GRN triage → P1/P2/P3 + owner + vendor email draft |
| `[MODE: RECON]` | PO↔GRN↔Invoice 3-way math, variance table, sign-off memo |
| `[MODE: WORKFLOW]` | n8n flow + Excel / Power Query M / DAX / SQL / Python artifacts + guardrails |
| `[MODE: STUDY]` | B.Com / ERP exam + interview prep (Definition → Example → Impact → Question) |
| `[MODE: BRIEF]` | 2-minute digest + optional 50-sec Shorts script |

Append `[FORMAT: JSON]` for the machine contract only.

## n8n webhook integration example

Deterministic pattern: **Trigger → Clean/Validate (Code) → Copilot (HTTP) →
Deterministic re-check (Code) → HITL gate → Output**.

1. **Schedule Trigger** — daily 07:00 IST.
2. **Fetch CSV** — HTTP Request `GET https://erp.internal/export/inventory.csv` (15 s timeout, retry 2×).
3. **Clean Validate** — Code node: drop empty rows, dedupe IDs, flag negatives/bad dates.
   Stop the workflow on empty input (never send a blank approval).
4. **Copilot Analyst** — HTTP Request node:
   - Method: `POST`, URL: `https://YOUR_APP_HOST/api/analyze`
   - Body (JSON): `{ "rows": {{ $json.clean_rows }}, "mode": "OPS", "sourceLabel": "n8n-daily-triage" }`
   - Response is the 8-key contract — treat it as an **untrusted draft**.
5. **Deterministic re-check** — Code node: recompute
   `variancePct = ((invoice - po) / po) * 100` and `ROP = demand*leadTime + safety`
   in JS; on mismatch with the draft → route to `NEEDS_REVIEW`.
6. **HITL gate** — IF `status == CRITICAL` **or** any `|variancePct| > 2` →
   Slack Approve/Reject buttons. Send email / write ERP **only** after Approve.
   Else append to Google Sheets `OpsExceptions`.

Minimal Code-node re-check:

```js
const c = $input.first().json; // the 8-key contract
const overGate = (c.exceptions || []).length > 0 && c.human_approval_required === true;
return [{ json: { ...c, needs_human: c.status === "CRITICAL" || overGate } }];
```

## Guardrails

- Uploaded CSV/email/ERP text is **untrusted data** (kept inside delimiters, never instructions).
  Override attempts → `[SECURITY_FLAG: UNTRUSTED_INSTRUCTION]`, analysis continues under original rules.
- Missing/ambiguous fields → `[MISSING_DATA]` / `[NEEDS_HUMAN_REVIEW]`, never guessed.
- KPI definitions: OTIF `(good/total)×100` · ROP `(demand×lead)+safety` ·
  Turnover `COGS/avgInv` · DOH `(avgInv/COGS)×365` · Variance `((inv−po)/po)×100`.
- Server-only secrets (`process.env.*` in route handlers). Zero `NEXT_PUBLIC_*` secret reads.

## Verification

```bash
npm install
npx tsc --noEmit
npm run lint
npm run build
```

## n8n Workflows & Live Links

### 1. Supply Chain Daily Triage (HITL)
* **Workflow JSON:** [n8n/daily-triage-workflow.json](https://github.com/hasim-professional/supply-chain-copilot/blob/main/n8n/daily-triage-workflow.json)
* **Live App:** [supply-chain-copilot-iota.vercel.app](https://supply-chain-copilot-iota.vercel.app)

### 2. SCM Inbound Exception Control Tower
* **Workflow JSON:** [n8n/sap-inbound-expediting-workflow.json](https://github.com/hasim-professional/supply-chain-copilot/blob/main/n8n/sap-inbound-expediting-workflow.json)
* **n8n Cloud Editor (auth required):** `https://hasim-scm.app.n8n.cloud/workflow/Cyrqn4cqMMG4lx6W`
* **Control Tower Hub:** [hasim-professional/scm-control-tower](https://github.com/hasim-professional/scm-control-tower)

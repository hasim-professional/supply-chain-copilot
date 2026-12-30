export type CopilotMode = "OPS" | "RECON" | "WORKFLOW" | "STUDY" | "BRIEF";

export type CopilotStatus = "OK" | "WARNING" | "CRITICAL" | "NEEDS_REVIEW";

export type Severity = "P1" | "P2" | "P3";

export interface HygieneFlag {
  code: string;
  message: string;
}

export interface OpsException {
  id: string;
  issue: string;
  severity: Severity;
  rootCauseHypothesis: string;
  recommendedAction: string;
  owner: string;
  verifiedFact: string;
}

export interface ReconLine {
  refId: string;
  expected: number | null;
  actual: number | null;
  variance: number | null;
  variancePct: number | null;
  status: "MATCHED" | "PARTIAL_MATCH" | "EXCEPTION";
  reasonCode: string;
  action: string;
}

export interface JsonContract {
  mode: CopilotMode;
  status: CopilotStatus;
  summary: string;
  data_hygiene_flags: string[];
  exceptions: {
    id: string;
    severity: Severity;
    issue: string;
    recommended_action: string;
    owner: string;
  }[];
  draft_communication: string | null;
  human_approval_required: boolean;
  next_steps: string[];
}

export interface AnalysisResult {
  mode: CopilotMode;
  status: CopilotStatus;
  summary: string;
  verifiedFacts: string[];
  inferredRisks: string[];
  recommendedActions: { action: string; owner: string; priority: Severity | "—" }[];
  dataHygieneFlags: string[];
  exceptions: OpsException[];
  reconLines?: ReconLine[];
  reconOverall?: string;
  auditNote?: string;
  draftCommunication: string | null;
  nextSteps: string[];
  kpiNotes: { name: string; formula: string; value: string; verifyWith: string }[];
  workflow?: {
    nodes: { step: number; node: string; purpose: string; config: string }[];
    inputSchema: Record<string, string>;
    outputSchema: Record<string, string>;
    codeArtifacts: { title: string; language: string; code: string }[];
    guardrails: string[];
  };
  study?: {
    topic: string;
    definition: string;
    example: string;
    operationalImpact: string;
    interviewQuestion: string;
    examPoints: string[];
  };
  brief?: {
    takeaways: string[];
    action: string;
    shortsScript: string | null;
    visualCues: string[];
  };
  securityFlag: string | null;
  hitlRequired: boolean;
  jsonContract: JsonContract;
  jsonOnly: boolean;
  recordCount: number;
  meta: {
    detectedMode: CopilotMode;
    explicitTag: string | null;
    formulaAuditTrail: string[];
  };
}

export const HITL_GATE =
  "[HUMAN_APPROVAL_REQUIRED: Confirm IDs, amounts, and recipient before execution.]";

export const MISSING = "[MISSING_DATA]";
export const REVIEW = "[NEEDS_HUMAN_REVIEW]";

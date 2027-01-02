import { ARTIFACT_REFERENCE_SCHEMA } from "./artifacts.js";
import { TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA } from "../services/project-approvals.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import { ACTION_SUBJECT_SCHEMA, defineErrorCodes, type ActionDefinition, type ActionSubject } from "../platform/actions.js";
import { REVIEW_REFERENCE_SCHEMA, type ReviewOwner, type ReviewReference } from "../platform/placement-review-types.js";

/**
 * Requirements, what was delivered against them, how each was checked and what the person decided (specs/proactive-assistant §7.3.1,
 * PWA-144～147; `modules/acceptance`). A platform capability: the object the requirements hang on is any provider's — an Assistant
 * task, a to-do, a Goal — named by (provider, kind, id), and nothing here knows Goals. The shapes follow the shared review contract
 * (`platform/reviews`, specs/agent-approval §3.5): a requirement has its own version, checks record truthful facts without platform
 * evidence tiers (D-35), and a person's decision names the exact requirement versions and delivered version it is about.
 */
export const ACCEPTANCE_PROVIDER_ID = "system.acceptance";
export const ACCEPTANCE_READ_PERMISSION = "acceptance:read";
/** Attaching requirements, recording a delivered version and reporting a check. Never a decision. */
export const ACCEPTANCE_REPORT_PERMISSION = "acceptance:report";
/** The person's own accept or return. No Agent, workflow, plugin or MCP client is offered the action that needs it. */
export const ACCEPTANCE_DECIDE_PERMISSION = "acceptance:decide";
export const ACCEPTANCE_REVIEW_SUBJECT_KINDS = ["acceptance_subject", "acceptance_requirement", "acceptance_check"] as const;

/** The canonical request identifier for an object's acceptance review on the platform's trusted-decision entry (APR-15, APR-16). */
export function acceptanceRequestId(subject: AcceptanceSubject): string {
  return `${encodeURIComponent(subject.provider_id.trim())}/${encodeURIComponent(subject.subject.kind.trim())}/${encodeURIComponent(subject.subject.id.trim())}`;
}

export function parseAcceptanceRequestId(requestId: string): AcceptanceSubject | null {
  const parts = requestId.split("/");
  if (parts.length !== 3) return null;
  try {
    const [provider_id, kind, id] = parts.map(part => decodeURIComponent(part).trim()) as [string, string, string];
    return provider_id && kind && id ? { provider_id, subject: { kind, id } } : null;
  } catch { return null; }
}

/** The object requirements hang on: whose it is and which one. The record is kept per project; the object stays with its owner. */
export interface AcceptanceSubject { provider_id: string; subject: ActionSubject }

/** One requirement as its writer states it. `part` names the part of the deliverable it is about, in the deliverable's own words. */
export interface AcceptanceRequirementInput {
  id: string; statement: string; expected?: string; part?: string; requires_person: boolean;
  /** An observed revision for merging edits. Saving does not depend on it still being current. */
  base_version?: number;
}

/** A reference only: the record stays with its owner (the 成果库, the Agent Host) and is read there. */
export type AcceptanceEvidenceRef =
  | { kind: "artifact_version"; version_uuid: string }
  | { kind: "command_receipt"; run_id: string; call_id: string };

/** Engineering evidence and trying the product by hand are told apart and neither stands for the other (PWA-145). */
export type AcceptanceCheckKind = "engineering" | "hands_on";
/**
 * Why a check that names evidence does not count as passed: nothing the platform could look up, evidence of an earlier delivered
 * version, evidence of another object (or of a round that did not make this version), evidence that could not be read, or a
 * command that did not end well.
 */
export type AcceptanceGap = "evidence_missing" | "evidence_stale" | "wrong_object" | "evidence_unreadable" | "check_failed";

export interface AcceptanceReportInput {
  requirement_id: string;
  verdict: "supports" | "contradicts";
  kind?: AcceptanceCheckKind;
  /** The delivered version that was looked at, exactly; and the object, when it was not the requirement's own. */
  checked: { version: string; subject?: ActionSubject };
  method: string;
  observed: string;
  evidence?: AcceptanceEvidenceRef[];
}

export interface AcceptanceCheck {
  kind: AcceptanceCheckKind;
  verdict: "supports" | "contradicts";
  gap: AcceptanceGap | null;
  requirement_version: number;
  checked_version: string;
  method: string;
  observed: string;
  evidence: AcceptanceEvidenceRef[];
  reported_by: string;
  reported_at: string;
}

/**
 * Something the person put beside a requirement to look at when they decide (user, 2026-12-23): always one exact version. It checks
 * nothing and accepts nothing, so a requirement stands as it did before.
 */
export interface AcceptanceAttachment {
  evidence_id: string;
  version_uuid: string;
  /** What it was called when it was put there. */
  title: string;
  attached_at: string;
  /** Put there before the delivery the requirement stands on now. */
  earlier: boolean;
}

/** Where a decision's standing comes from: always the platform's trusted-decision entry. */
export type AcceptanceDecisionOrigin = "trusted_decision";

export interface AcceptancePersonDecision {
  decision_id: string;
  origin: AcceptanceDecisionOrigin;
  decision: "accepted" | "returned";
  note: string | null;
  requirement_version: number;
  /** The delivered version the requirement stood on when the person decided. */
  version: string;
  actor_id: string;
  decided_at: string;
}

/** One line of a requirement's record, oldest first. Nothing in it is ever rewritten (PWA-146). */
export type AcceptanceHistoryEntry =
  | { type: "requirement"; at: string; requirement_version: number; statement: string; by_person: boolean }
  | { type: "delivery"; at: string; version: string; round: number; touched: boolean }
  | ({ type: "check"; at: string } & AcceptanceCheck)
  | { type: "evidence"; at: string; evidence_id: string; version_uuid: string; title: string; withdrawn: boolean }
  | ({ type: "decision"; at: string } & AcceptancePersonDecision);

export interface AcceptanceRequirementState {
  id: string;
  version: number;
  statement: string;
  expected: string | null;
  part: string | null;
  requires_person: boolean;
  /** The delivered version this requirement's state is about: the last one that touched it. Null before anything is delivered. */
  stands_on: string | null;
  /** True when the current delivered version did not touch it, so what was found and decided on `stands_on` still holds. */
  carried: boolean;
  /** Waiting for rework or a new check: the person returned it, or the requirement itself changed since it was last checked. */
  recheck: "returned" | "requirement_changed" | null;
  check: AcceptanceCheck | null;
  hands_on: AcceptanceCheck | null;
  /** What the person put beside this version of the requirement, oldest first. No part of `verified`, `person` or `satisfied`. */
  attached: AcceptanceAttachment[];
  verified: boolean;
  /** Why it is not verified. */
  gap: AcceptanceGap | "contradicted" | null;
  person: "accepted" | "returned" | "pending" | "not_needed";
  decision: AcceptancePersonDecision | null;
  /** A decision synced from another device whose trusted-decision record has not arrived here yet: it does not count until it does. */
  awaiting_voucher: boolean;
  satisfied: boolean;
  history: AcceptanceHistoryEntry[];
}

export interface AcceptanceView {
  subject: AcceptanceSubject;
  /** The current delivered version and how many there have been; null and 0 before the first. */
  version: string | null;
  round: number;
  requirements: AcceptanceRequirementState[];
  /** When what is asked last changed, a requirement added, reworded or withdrawn, and whether the person changed it themself. Null before there is any. */
  asked: { at: string; by_person: boolean } | null;
  /** Kept apart on purpose: that the work ran, what was verified, and what the person accepted (PWA-145). */
  counts: { total: number; verified: number; needs_person: number; accepted: number; satisfied: number };
  /** Every requirement satisfied. A finished run or a round of rework never makes this true by itself. */
  complete: boolean;
  /** What the current round changed, as its deliverer said: only on a second or later delivery. */
  changes: { summary: string | null; touched: string[] } | null;
  /** The canonical review reference of the current delivered state, shared by the acceptance card and the decision request card (APR-16). */
  review_reference?: ReviewReference<ReviewOwner>;
}

export interface AcceptanceSetRequest { /** Retry of a producer attaching the initial list. */ initialize_only?: boolean; /** Update only listed requirement IDs. */ merge?: boolean; subject: AcceptanceSubject; requirements: AcceptanceRequirementInput[] }
export interface AcceptanceDeliverRequest {
  subject: AcceptanceSubject;
  version: string;
  summary?: string;
  /** The requirements this version changed anything for. Omitted on the first delivery (all of them); required afterwards. */
  touches?: string[];
  /** The round of the caller's own session that made this version, for command receipts to be weighed against. */
  made_in?: { run_id: string };
}
export interface AcceptanceReportRequest { subject: AcceptanceSubject; reports: AcceptanceReportInput[] }
/**
 * The person's own evidence for one requirement, as shown to them. `object` is a fixed version, or an object whose owner can fix the version
 * it is at now; `evidence_id` is the page's own, so a retry adds nothing.
 */
export interface AcceptanceAttachRequest { subject: AcceptanceSubject; requirement: { id: string; version: number }; evidence_id: string; object: ActionSubject }
/** Taken off again; that it was there stays in the record. */
export interface AcceptanceWithdrawRequest { subject: AcceptanceSubject; evidence_id: string }
/** Several objects at once; the views come back in the order asked, an object with nothing hung on it as an empty view. */
export interface AcceptanceReadRequest { subjects: AcceptanceSubject[] }
export interface AcceptanceReadResult { views: AcceptanceView[] }
/** The person's selection, frozen: each item names the requirement version it is about, and `version` the delivery being looked at. */
export interface AcceptanceDecideRequest {
  subject: AcceptanceSubject;
  version: string;
  accepts: Array<{ id: string; version: number }>;
  returns: Array<{ id: string; version: number; note?: string }>;
}
export interface AcceptanceReviewRequest {
  request_id: string;
  draft?: Readonly<Record<string, unknown>>;
}

export const acceptanceErrors = /* @__PURE__ */ defineErrorCodes("acceptance", {
  /** Not called in a project, or the subject is not well formed. */
  scope: "invalid",
  invalid: "invalid",
  /** Nothing is attached to this object in this project. */
  subject_unknown: "not_found",
  requirement_unknown: "not_found",
  /** After the first delivery only the person changes what was asked. */
  requirements_fixed: "forbidden",
  /** The version reported, or decided on, is not one that was delivered. */
  version_unknown: "conflict",
  /** Only the person puts evidence beside a requirement or takes it off. */
  person_only: "forbidden",
  evidence_unknown: "not_found",
  /** What the person selected is no longer what stands: a requirement or the delivered version moved since it was shown. */
  selection_changed: "conflict",
});

const text = { type: "string", minLength: 1 } as const;
const id = text;
const SUBJECT = { type: "object", properties: { provider_id: id, subject: ACTION_SUBJECT_SCHEMA }, required: ["provider_id", "subject"] } as const;
const EVIDENCE = { oneOf: [
  { type: "object", properties: { kind: { const: "artifact_version" }, version_uuid: ARTIFACT_REFERENCE_SCHEMA.properties.version_uuid }, required: ["kind", "version_uuid"] },
  { type: "object", properties: { kind: { const: "command_receipt" }, run_id: id, call_id: id }, required: ["kind", "run_id", "call_id"] },
] } as const;
const REQUIREMENT = { type: "object", properties: { id, base_version: { type: "integer", minimum: 1 }, statement: text, expected: text, part: text, requires_person: { type: "boolean" } },
  required: ["id", "statement", "requires_person"] } as const;
const REPORT = { type: "object", properties: { requirement_id: id, verdict: { enum: ["supports", "contradicts"] }, kind: { enum: ["engineering", "hands_on"] },
  checked: { type: "object", properties: { version: id, subject: ACTION_SUBJECT_SCHEMA }, required: ["version"] },
  method: text, observed: text, evidence: { type: "array", items: EVIDENCE } },
  required: ["requirement_id", "verdict", "checked", "method", "observed"] } as const;
const ITEM = { type: "object", properties: { id, version: { type: "integer", minimum: 1 } }, required: ["id", "version"] } as const;
/** The view is the owner's projection; a consumer reads it whole. */
const VIEW = { type: "object", properties: { subject: SUBJECT, version: { type: ["string", "null"] }, round: { type: "integer", minimum: 0 }, requirements: { type: "array", items: { type: "object" } },
  asked: { type: ["object", "null"], properties: { at: { type: "string" }, by_person: { type: "boolean" } }, required: ["at", "by_person"] }, counts: { type: "object" }, complete: { type: "boolean" }, changes: { type: ["object", "null"] }, review_reference: REVIEW_REFERENCE_SCHEMA }, required: ["subject", "version", "round", "requirements", "asked", "counts", "complete", "changes"] } as const;

const metadata = { scope: "project" as const, scheduling: "concurrent" as const, subject_kinds: [] };
export const acceptanceActions = {
  set: { capability_id: "acceptance.requirements.set", operation: "command", action: { ...metadata,
    title: "Set delivery requirements", description: "Set requirements on a work subject. Give each a sentence, optional expected outcome and target part, and whether personal acceptance is needed. When editing a listed requirement, send its base_version from the read so independent changes can be merged. Changing the description creates a revision and invalidates its checks and acceptance. Omitted requirements are withdrawn unless merge is true. With merge, update only the listed requirements. After first delivery only the person may change requirements.",
    kind: "operation", effect: "local_write", audiences: ["user", "agent", "workflow", "plugin"], permissions: [ACCEPTANCE_REPORT_PERMISSION],
    input_schema: inputSchemaFor<AcceptanceSetRequest>()({ type: "object", properties: { initialize_only: { type: "boolean" }, merge: { type: "boolean" }, subject: SUBJECT, requirements: { type: "array", minItems: 1, items: REQUIREMENT } },
      required: ["subject", "requirements"] } as const), output_schema: VIEW } } as ActionDefinition<AcceptanceSetRequest, AcceptanceView>,
  deliver: { capability_id: "acceptance.deliveries.record", operation: "command", action: { ...metadata,
    title: "Record a delivery", description: "Record the exact delivered revision. Never use latest. On redelivery, identify the changed requirements and describe the changes. Carry forward checks and acceptance only for untouched requirements. Delivery alone does not pass any check.",
    kind: "operation", effect: "local_write", audiences: ["user", "agent", "workflow", "mcp"], permissions: [ACCEPTANCE_REPORT_PERMISSION],
    input_schema: inputSchemaFor<AcceptanceDeliverRequest>()({ type: "object", properties: { subject: SUBJECT, version: id, summary: text, touches: { type: "array", uniqueItems: true, items: id },
      made_in: { type: "object", properties: { run_id: id }, required: ["run_id"] } }, required: ["subject", "version"] } as const), output_schema: VIEW } } as ActionDefinition<AcceptanceDeliverRequest, AcceptanceView>,
  report: { capability_id: "acceptance.reports.submit", operation: "command", action: { ...metadata,
    title: "Report verification results", description: "For each requirement, report revision, method and observation. Optionally cite exact artifact versions or platform command receipts from this session. Keep engineering checks separate from hands-on product use. The platform retains reporter, method, observation and references without downgrading them. Missing, unreadable, stale, unrelated or unsuccessful evidence is saved with gaps flagged.",
    kind: "operation", effect: "local_write", audiences: ["agent", "workflow", "mcp"], permissions: [ACCEPTANCE_REPORT_PERMISSION],
    input_schema: inputSchemaFor<AcceptanceReportRequest>()({ type: "object", properties: { subject: SUBJECT, reports: { type: "array", minItems: 1, items: REPORT } },
      required: ["subject", "reports"] } as const), output_schema: VIEW } } as ActionDefinition<AcceptanceReportRequest, AcceptanceView>,
  attach: { capability_id: "acceptance.evidence.attach", operation: "command", action: { ...metadata,
    title: "Attach evidence to a requirement", description: "Only the person may put an exact version beside one requirement, to look at when deciding. It verifies and accepts nothing.",
    kind: "operation", effect: "local_write", audiences: ["user"], permissions: [ACCEPTANCE_REPORT_PERMISSION],
    input_schema: inputSchemaFor<AcceptanceAttachRequest>()({ type: "object", properties: { subject: SUBJECT, requirement: ITEM, evidence_id: ARTIFACT_REFERENCE_SCHEMA.properties.version_uuid, object: ACTION_SUBJECT_SCHEMA },
      required: ["subject", "requirement", "evidence_id", "object"] } as const), output_schema: VIEW } } as ActionDefinition<AcceptanceAttachRequest, AcceptanceView>,
  withdraw: { capability_id: "acceptance.evidence.withdraw", operation: "command", action: { ...metadata,
    title: "Take evidence off a requirement", description: "Only the person may take off evidence they attached. The record keeps that it was there.",
    kind: "operation", effect: "local_write", audiences: ["user"], permissions: [ACCEPTANCE_REPORT_PERMISSION],
    input_schema: inputSchemaFor<AcceptanceWithdrawRequest>()({ type: "object", properties: { subject: SUBJECT, evidence_id: ARTIFACT_REFERENCE_SCHEMA.properties.version_uuid },
      required: ["subject", "evidence_id"] } as const), output_schema: VIEW } } as ActionDefinition<AcceptanceWithdrawRequest, AcceptanceView>,
  read: { capability_id: "acceptance.read", operation: "query", action: { ...metadata,
    title: "View delivery progress", description: "Read requirements for subjects in request order. Include checked revisions, reporters, methods, evidence, results, gaps, personal acceptance or rejection, history and separate execution, verification and acceptance progress. A subject without requirements returns an empty view.",
    kind: "query", effect: "read", audiences: ["user", "agent", "workflow", "plugin", "mcp"], permissions: [ACCEPTANCE_READ_PERMISSION],
    input_schema: inputSchemaFor<AcceptanceReadRequest>()({ type: "object", properties: { subjects: { type: "array", minItems: 1, items: SUBJECT } }, required: ["subjects"] } as const),
    output_schema: { type: "object", properties: { views: { type: "array", items: VIEW } }, required: ["views"] } } } as ActionDefinition<AcceptanceReadRequest, AcceptanceReadResult>,
  review: { capability_id: "acceptance.review", operation: "query", action: { ...metadata, subject_kinds: [...ACCEPTANCE_REVIEW_SUBJECT_KINDS],
    title: "Review delivery decisions", description: "Read the requirements, evidence, retained approvals and available decisions for one delivered item. The protected decision UI and both cards use this read-only view.",
    kind: "query", effect: "read", audiences: ["user"], permissions: [ACCEPTANCE_READ_PERMISSION],
    input_schema: inputSchemaFor<AcceptanceReviewRequest>()(TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA), output_schema: { type: "object" } } } as ActionDefinition<AcceptanceReviewRequest, object>,
  decide: { capability_id: "acceptance.decide", operation: "command", action: { ...metadata, subject_kinds: [...ACCEPTANCE_REVIEW_SUBJECT_KINDS],
    requires_trusted_decision: true, trusted_decision_request: { capability_id: "acceptance.review" },
    title: "Accept or return requirements", description: "Only the person may accept or return the listed requirements through the protected decision screen. Returns may include reasons. Check both the requirement and delivery revision for every decision. Apply none if any has changed since display. Leave unlisted requirements unchanged.",
    kind: "operation", effect: "local_write", audiences: ["user"], permissions: [ACCEPTANCE_DECIDE_PERMISSION],
    input_schema: inputSchemaFor<AcceptanceDecideRequest>()({ type: "object", properties: { subject: SUBJECT, version: id, accepts: { type: "array", items: ITEM },
      returns: { type: "array", items: { ...ITEM, properties: { ...ITEM.properties, note: { type: "string" } }, required: ["id", "version"] } } },
      required: ["subject", "version", "accepts", "returns"] } as const), output_schema: VIEW } } as ActionDefinition<AcceptanceDecideRequest, AcceptanceView>,
};

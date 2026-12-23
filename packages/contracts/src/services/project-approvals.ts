import type { ActionSubject } from "../platform/action-presentation.js";
import { inputSchemaFor, type FlatUnion } from "../platform/action-types-meta.js";
import type { ActionReference, InferActionInput } from "../platform/actions.js";
import type { ReviewOwner, ReviewReference, ReviewRequest, ReviewRequirement, ReviewTarget, TrustedReviewDecisionRecord } from "../platform/placement-review-types.js";
import type { TextRef } from "../platform/ui-surface-types.js";

// ── project-approvals.ts ──

export type TrustedReviewReference = ReviewReference<Extract<ReviewOwner, { kind: "trusted-decision" }> & { readonly scope: "project" }>;

/** Exact saved request and option. A request body cannot supply the decision's actor, provenance, or target. */
export interface TrustedReviewCommand {
  readonly reference: TrustedReviewReference;
  readonly choice_id: string;
  readonly request_key: string;
  readonly note?: string;
}

/** Locate the owner's current, read-only review. The Host attaches its actual installation and project. */
export interface TrustedReviewLookup {
  readonly action: Required<ActionReference>;
  readonly request_id: string;
  /** An owner may inspect the person's unsaved choice. It is neither a receipt nor an approval. */
  readonly draft?: Readonly<Record<string, unknown>>;
}

export type TrustedReviewRead = TrustedReviewLookup | { readonly reference: TrustedReviewReference };

/** Output of the original command owner's declared review query. Option inputs remain within Host dispatch. */
/**
 * A choice as its owner offers it: plain text references, which the platform binds to that owner (`tryOwnedTextRef`) and refuses if they
 * name an owner of their own. The request the platform keeps and shows has them owned (`ReviewRequest`).
 */
export type OfferedReviewChoice = Omit<ReviewRequest["choices"][number], "label" | "availability"> & {
  readonly label: TextRef;
  readonly availability: { readonly available: true } | { readonly available: false; readonly code: string; readonly reason: TextRef };
};

export interface TrustedReviewOffer {
  readonly request: Omit<ReviewRequest, "reference" | "decision" | "target" | "choices"> & { readonly choices: readonly OfferedReviewChoice[] };
  readonly target: { readonly subject: ActionSubject; readonly version: string };
  readonly commands: Readonly<Record<string, unknown>>;
  /** For objects with several distinct decision rounds, the owner gives each round its own immutable request ID. */
  readonly round_id?: string;
  /** Explicit whole-object choices shown by this offer. The Host pins the subject on the original person's entry. */
  readonly whole_choices?: readonly string[];
}

/** A request as the platform keeps, shows and hashes it: its text bound to its owner. */
export type ReviewPresentation = Omit<ReviewRequest, "reference" | "decision" | "target">;
/** An offer after the platform bound it (`projectReviewPresentation`). */
export type BoundReviewOffer = Omit<TrustedReviewOffer, "request"> & { readonly request: ReviewPresentation };

const id = { type: "string", minLength: 1, maxLength: 240, pattern: "\\S" } as const;
const projectOwner = {
  oneOf: [
    { type: "object", properties: { kind: { const: "trusted-decision" }, project_id: id,
      scope: { const: "project" }, plugin_id: id, install_id: id, installation_generation: id },
      required: ["kind", "project_id", "scope", "plugin_id", "install_id", "installation_generation"] },
    { type: "object", properties: { kind: { const: "trusted-decision" }, project_id: id,
      scope: { const: "project" }, provider_id: id },
      required: ["kind", "project_id", "scope", "provider_id"] },
  ],
} as const;
const reference = { type: "object", properties: { owner: projectOwner, id: { ...id, maxLength: 2800 }, version: id },
  required: ["owner", "id", "version"] } as const;
export const TRUSTED_REVIEW_COMMAND_SCHEMA = { type: "object", properties: {
  reference,
  choice_id: id, request_key: id, note: { type: "string" },
}, required: ["reference", "choice_id", "request_key"] } as const;
inputSchemaFor<TrustedReviewCommand>()(TRUSTED_REVIEW_COMMAND_SCHEMA);
export const TRUSTED_REVIEW_LOOKUP_SCHEMA = { type: "object", properties: {
  action: { type: "object", properties: { capability_id: id, provider_id: id },
    required: ["capability_id", "provider_id"] }, request_id: id, draft: { type: "object" },
}, required: ["action", "request_id"] } as const;
inputSchemaFor<TrustedReviewLookup>()(TRUSTED_REVIEW_LOOKUP_SCHEMA);
export const TRUSTED_REVIEW_READ_SCHEMA = { type: "object", properties: { ...TRUSTED_REVIEW_LOOKUP_SCHEMA.properties, reference },
  oneOf: [
    { required: ["action", "request_id"], not: { required: ["reference"] } },
    { required: ["reference"], not: { anyOf: [{ required: ["action"] }, { required: ["request_id"] }, { required: ["draft"] }] } },
  ],
} as const;
inputSchemaFor<FlatUnion<TrustedReviewRead>>()(TRUSTED_REVIEW_READ_SCHEMA);
export const TRUSTED_REVIEW_OWNER_INPUT_SCHEMA = { type: "object", properties: { request_id: { type: "string", minLength: 1, maxLength: 240 } },
  required: ["request_id"] } as const;
export const TRUSTED_REVIEW_OWNER_DRAFT_INPUT_SCHEMA = { ...TRUSTED_REVIEW_OWNER_INPUT_SCHEMA, properties: {
  ...TRUSTED_REVIEW_OWNER_INPUT_SCHEMA.properties, draft: { type: "object" },
} } as const;

export const trustedReviewActions = {
  read: { capability_id: "project.approvals.request.read" },
  decide: { capability_id: "project.approvals.request.decide" },
} as const;

/** A historical rule follows the object owner's publisher, across reinstall by that same publisher. */
export type ApprovalRuleOwner =
  | { readonly kind: "system"; readonly provider_id: string }
  | { readonly kind: "plugin"; readonly plugin_id: string };

export type ProjectApprovalRuleScope = { readonly kind: "project_default"; readonly owner?: ApprovalRuleOwner } | {
  readonly kind: "ancestor_minimum" | "object";
  readonly owner: ApprovalRuleOwner;
  readonly subject: ActionSubject;
};

export interface ProjectApprovalRule {
  readonly id: string;
  readonly project_id: string;
  readonly scope: ProjectApprovalRuleScope;
  /** null preserves a binding that left this choice to the other applicable rules. */
  readonly requires_person: boolean | null;
  /** Project-default precedence is explicit so it survives export and restore. */
  readonly order: number;
  readonly revision: number;
  readonly state: "active" | "replaced" | "withdrawn";
  readonly created_by: string;
  readonly created_at: string;
  readonly reason: string;
  readonly changed_by: string | null;
  readonly changed_at: string | null;
  readonly change_reason: string | null;
}

export interface ProjectApprovalRules {
  readonly revision: string;
  readonly rules: readonly ProjectApprovalRule[];
}

export interface ProjectApprovalRulePage extends ProjectApprovalRules {
  readonly project_default_requires_person: boolean;
  readonly next_cursor: { readonly order: number; readonly id: string } | null;
}

export const PROJECT_APPROVAL_RULE_FILTER_SCHEMA = { type: "object", properties: {
  cursor: { type: "object", properties: { order: { type: "integer", minimum: 1 }, id }, required: ["order", "id"] },
} } as const;
const ruleReason = { type: "string" } as const;
export const PROJECT_APPROVAL_RULE_CHANGE_SCHEMA = {
  type: "object", properties: {
    reason: ruleReason, kind: { enum: ["set", "withdraw"] }, id,
    requires_person: { type: "boolean" },
    scope: { type: "object", properties: { kind: { const: "project_default" } }, required: ["kind"] },
  },
  required: ["kind"],
  oneOf: [
    { properties: { kind: { const: "set" } }, required: ["scope", "requires_person"], not: { required: ["id"] } },
    { properties: { kind: { const: "withdraw" } }, required: ["id"], not: { anyOf: [{ required: ["scope"] }, { required: ["requires_person"] }] } },
  ],
} as const;

type RuleChangeFields = InferActionInput<typeof PROJECT_APPROVAL_RULE_CHANGE_SCHEMA>;
/**
 * The schema's fields, split by `kind` as its `oneOf` does. The reason is optional and local saves use last-write-wins
 * (SUP-07 / D6; AGENTS 不强迫填原因说明、不用单人 CAS 阻断本机保存).
 */
export type ProjectApprovalRuleChange = Pick<RuleChangeFields, "reason"> & (
  | { readonly kind: "set" } & Required<Pick<RuleChangeFields, "scope" | "requires_person">>
  | { readonly kind: "withdraw" } & Required<Pick<RuleChangeFields, "id">>
);

export const projectApprovalRuleActions = {
  read: { capability_id: "project.approvals.rules.read" },
  change: { capability_id: "project.approvals.rules.change" },
} as const;

export type ProjectTrustedDecision = TrustedReviewDecisionRecord & {
  readonly request_key: string;
  readonly choice_fingerprint: string;
  /** Digest of the original owner's applied facts, when its sync stream carries them separately. */
  readonly outcome_digest?: string;
  readonly review: ProjectReviewCoverage;
  /** The reviewed facts and labels the person saw, for reopening the exact decision after the owner's current state moves. */
  readonly presentation?: ReviewPresentation;
};

/** The selected option's exact targets and evidence. Command payloads stay with the original business owner. */
export interface ProjectReviewCoverage {
  readonly target: ReviewTarget;
  readonly requirements: readonly (Pick<ReviewRequirement, "id" | "version" | "target" | "evidence"> &
    { readonly disposition: "accepted" | "returned" })[];
}

// ── trusted-review-row.ts ──

/** The sandbox writer compares this declared owner row with the frozen review target at BEGIN IMMEDIATE. */
export interface TrustedReviewRow {
  readonly table: string;
  readonly id_column: string;
  readonly version_column: string;
}

const alike = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);
/**
 * What is given to send now, with the person's own changes to what was given before (`from` changed into `input`): a field that is given as it was
 * keeps them, and one that is given anew is the new one. A list goes entry by entry, so one more or one less leaves what was changed in the others.
 */
export function withKeptEdits(kept: { readonly from: Readonly<Record<string, unknown>>; readonly input: Readonly<Record<string, unknown>> }, given: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const value = (name: string): unknown => {
    const before = kept.from[name], edited = kept.input[name], now = given[name];
    if (alike(before, now)) return edited;
    if (!Array.isArray(before) || !Array.isArray(now) || !Array.isArray(edited) || before.length !== edited.length) return now;
    // Two entries that say the same are two: each keeps what was changed in its own.
    const taken = new Set<number>();
    return now.map((entry: unknown) => { const at = before.findIndex((one, index) => !taken.has(index) && alike(one, entry)); taken.add(at); return at < 0 ? entry : edited[at] as unknown; });
  };
  return Object.fromEntries([...new Set([...Object.keys(given), ...Object.keys(kept.input)])].map(name => [name, value(name)]).filter(([, one]) => one !== undefined));
}

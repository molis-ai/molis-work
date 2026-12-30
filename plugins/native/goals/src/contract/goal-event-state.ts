import type { InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { acknowledgeInput, agreeInput, citeDecisionInput, closeInput, concernInput, EventWriteCommon, GoalDecisionActionInput,
  GoalNoteActionInput, progressInput, requestDecisionInput, resumeInput } from "../action-schema.js";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { AcceptanceView } from "@molis-ai/molis-work-contracts/modules/acceptance";

export const goalEventWorkStatuses = ["open", "completed", "cancelled"] as const;
export type GoalEventWorkStatus = (typeof goalEventWorkStatuses)[number];

export const goalEventConcernStatuses = ["open", "resolved", "accepted", "overturned"] as const;
export type GoalEventConcernStatus = (typeof goalEventConcernStatuses)[number];

/** An object a concern cites: its owner's kind and id. Goals reads nothing of it; the page draws it by the platform's presentation. */
export interface GoalCitedSubject { kind: string; id: string }

export const goalEventConcernActions = ["open", "resolve", "accept", "overturn"] as const;
export type GoalEventConcernAction = (typeof goalEventConcernActions)[number];

export const goalEventClosureKinds = ["complete", "cancel"] as const;
export type GoalEventClosureKind = (typeof goalEventClosureKinds)[number];

/** A person's decision is made on a workbench page, and through no other entry. */
export const goalEventTrustedAuthoritySources = ["web"] as const;
export type GoalEventTrustedAuthoritySource = (typeof goalEventTrustedAuthoritySources)[number];

/**
 * Effects a recorded decision may hold. Accepting or returning a requirement is the platform's per-item review (contract-design §10.3).
 */
export const goalEventDecisionEffectKinds = [
  "accept_concerns",
  "reject_concerns",
  "authorize_action",
  "deny_action",
  "authorize_agreement_change",
] as const;
export type GoalEventDecisionEffectKind = (typeof goalEventDecisionEffectKinds)[number];

/** Purposes a decision request may hold: accepting requirements is the platform's per-item review. */
export const goalEventDecisionPurposes = [
  "suggestion",
  "action",
  "agreement_change",
] as const;
export type GoalEventDecisionPurpose = (typeof goalEventDecisionPurposes)[number];
/** A request's status: waiting for the person or already decided. */
export const goalEventDecisionRequestStatuses = ["pending", "decided"] as const;
export type GoalEventDecisionRequestStatus = (typeof goalEventDecisionRequestStatuses)[number];

export const goalEventSystemOperations = [
  "progress_summary",
  "concern_opened",
  "concern_resolved",
  "concern_accepted",
  "concern_overturned",
  "decision_requested",
  "user_decision",
  "decision_cited",
  "agreement_set",
  "closure_submitted",
  "completion_reopened",
  "work_resumed",
  "event_owner_continued",
  "observation_note",
  "intent_created",
  "input_acknowledged",
] as const;
export type GoalEventSystemOperation = (typeof goalEventSystemOperations)[number];
/** Why a completed Goal was opened again: the person continued it, or a later decision of theirs rejected what completed it. */
export const goalEventReopenCauses = ["resumed", "decision_rejected"] as const;
export type GoalEventReopenCause = (typeof goalEventReopenCauses)[number];

/**
 * How an AI session says it will treat a note, requirement or decision it read on a Goal. Goals owns this closed set: it is what the
 * `goals` acknowledgement action takes and what the Goal page shows; no runtime word list stands behind it.
 */
export const goalEventAcknowledgementTreatments = [
  "apply-now",
  "later-step",
  "new-task",
  "needs-clarification",
  "not-adopted",
  "answered",
  "noted",
  "merged",
] as const;
export type GoalEventAcknowledgementTreatment = (typeof goalEventAcknowledgementTreatments)[number];

/** What kind of record an acknowledgement can point at: a note, a requirement (the agreement or a configuration), or the person's decision. */
export const goalEventAcknowledgementCategories = ["note", "requirement", "decision"] as const;
export type GoalEventAcknowledgementCategory = (typeof goalEventAcknowledgementCategories)[number];

/** Where an acknowledgement came from, all taken from the call's trusted context. `session_id` and `runtime_id` are what the transport named; Molis does not verify them further. */
export interface GoalEventAcknowledgementBy {
  channel: "mcp" | "assistant" | "agent";
  runtime_id: string | null;
  session_id: string | null;
}

/** The record an acknowledgement is about, copied by Goals from that record at the time; the caller names only its id. */
export interface GoalEventAcknowledgementReference {
  event_id: string;
  category: GoalEventAcknowledgementCategory;
  operation: string | null;
  title: string;
  journal_seq: number;
}

/**
 * A Goal's requirements as the platform's acceptance had them when Goals' own handler read them (`acceptance.read@1`, as Goals) just
 * before a command: what each says, whether it needs the person, whether it is satisfied, and the delivery round. A command that commits
 * to requirements or completes the Goal is given it; no caller supplies it (contract-design §10.3).
 */
export interface GoalAcceptanceReading {
  round: AcceptanceView["round"];
  complete: AcceptanceView["complete"];
  requirements: Array<Pick<AcceptanceView["requirements"][number], "id" | "statement" | "requires_person" | "person" | "satisfied">>;
}

export interface GoalEventStateOwnerView {
  kind: "event_work";
  adopted_at: string;
  adopted_by: string;
  source: "intent" | "configuration" | "continue";
}

export interface GoalEventScope {
  requirement_ids: string[];
  event_ids: string[];
  concern_ids: string[];
  action: string | null;
}

/** Exact saved evidence; opening it navigates only, never executes work. */
export interface GoalProgressArtifactSource extends ArtifactReference {
  title: string;
  origin: { plugin_id: string; item_id: string };
}

export interface GoalEventProgressSummaryView {
  source?: GoalProgressArtifactSource;
  summary_id: string;
  event_id: string;
  summary: string;
  based_on_cursor: number;
  next_step: string | null;
  next_actor: string | null;
  recorded_at: string;
  actor_id: string;
  stale: boolean;
  stale_because_cursor: number | null;
}

export interface GoalEventConcernView {
  concern_id: string;
  event_id: string;
  title: string;
  statement: string;
  scope: GoalEventScope;
  blocks_closure: boolean;
  status: GoalEventConcernStatus;
  resolution_reason: string | null;
  resolution_event_id: string | null;
  cited_decision_id: string | null;
  /** Objects the concern cites as its cause (a risk, a message): their owners' kind and id, nothing copied (specs/risk-plugin RISK-01, RISK-02). */
  cited_subjects: GoalCitedSubject[];
  previous_status: GoalEventConcernStatus | null;
  created_at: string;
  updated_at: string;
}

export interface GoalEventDecisionOption {
  option_id: string;
  label: string;
  impact: string;
}

export interface GoalEventDecisionEffect {
  kind: GoalEventDecisionEffectKind;
  action?: string | null;
}

export interface GoalEventRequirementCommitment {
  requirement_id: string;
  statement: string;
  human_decision_required: boolean;
  bound_type_ids: string[];
}

export interface GoalEventDecisionCommitment {
  outcome: string;
  requirements: GoalEventRequirementCommitment[];
}

/**
 * A change of a Goal's agreement: its new outcome; requirements are managed on the platform (contract-design §10.9 question 3).
 */
export interface GoalEventAgreementChange {
  outcome?: string;
}

export interface GoalEventDecisionRequestView {
  request_id: string;
  event_id: string;
  question: string;
  options: GoalEventDecisionOption[];
  scope: GoalEventScope;
  purpose: GoalEventDecisionPurpose;
  proposed_change: GoalEventAgreementChange | null;
  commitment: GoalEventDecisionCommitment | null;
  status: GoalEventDecisionRequestStatus;
  created_at: string;
}

export interface GoalEventAppliedDecisionView {
  decision_id: string;
  governance_decision_id: string;
  request_id: string | null;
  selected_option_id: string | null;
  conclusion: string;
  accepts_requirements: boolean;
  effects: GoalEventDecisionEffect[];
  scope: GoalEventScope;
  commitment: GoalEventDecisionCommitment;
  authorized_change: GoalEventAgreementChange | null;
  config_version: number | null;
  agreement_version: number | null;
  actor_id: string;
  authority_source: GoalEventTrustedAuthoritySource;
  recorded_at: string;
}

export interface GoalEventAgreementView {
  version: number;
  outcome: string;
  has_minimum_result_agreement: boolean;
  /** What the agreement still lacks, by code; the page names each in the reader's language (plugins-10). */
  missing: GoalAgreementMissingPart[];
  updated_at: string | null;
  updated_by: string | null;
  /** Whether the person set it themself; false where an AI did, on their approval or not, and before anyone changed it. */
  updated_by_person: boolean;
}

/** What a result agreement can lack: its outcome, or at least one standing requirement. */
export const goalAgreementMissingParts = ["outcome", "requirement"] as const;
export type GoalAgreementMissingPart = (typeof goalAgreementMissingParts)[number];

/**
 * Why a completion did not take effect, by code (`goals.event_closure.*`). `words` is the one piece of author words the reason quotes (a
 * requirement's statement, an issue's title, a prerequisite Goal's title, a pending question); `missing` names what the agreement lacks.
 * The sentence is put around them when shown, in the reader's language (plugins-10).
 */
export interface GoalEventUnmetReason {
  code: string;
  words?: string;
  missing?: GoalAgreementMissingPart[];
  requirement_id?: string;
  concern_id?: string;
  goal_id?: string;
  request_id?: string;
}

export interface GoalEventClosureView {
  closure_id: string;
  event_id: string;
  kind: GoalEventClosureKind;
  result: string | null;
  reason: string;
  recorded: true;
  completion_applied: boolean;
  expected_config_version: number;
  expected_agreement_version: number;
  config_version: number | null;
  agreement_version: number | null;
  unmet_reasons: GoalEventUnmetReason[];
  superseded: boolean;
  superseded_reason: string | null;
  recorded_at: string;
  /** The platform's delivery round a completion stood on (its every requirement satisfied there); null for a cancellation or a refused completion. */
  acceptance_round: number | null;
}

export interface GoalEventTrustedAuthority {
  actor_id: string;
  actor_kind: "user";
  authority_source: GoalEventTrustedAuthoritySource;
  conversation_ref: string;
  message_ref: string;
}

export interface GoalEventTrustedDecisionRecord {
  decision_id: string;
  project_id: string;
  goal_id: string;
  actor_id: string;
  actor_kind: "user";
  authority_source: GoalEventTrustedAuthoritySource;
  conversation_ref: string;
  message_ref: string;
  request_id: string | null;
  selected_option_id: string | null;
  conclusion: string;
  accepts_requirements: boolean;
  scope: GoalEventScope;
  authorized_change: GoalEventAgreementChange | null;
  recorded_at: string;
}


export interface GoalEventActor {
  project_id: string;
  actor_id: string;
  actor_kind?: "user" | "runtime";
}

export type GoalEventWrite = GoalEventActor & EventWriteCommon;

type GoalEventWithAcceptance = GoalEventActor & {
  /** Set by Goals' own handler from its reading of the platform, never by a caller. */
  acceptance?: GoalAcceptanceReading;
};

export type RecordGoalProgressSummaryInput = GoalEventActor & InferActionInput<typeof progressInput>;
export type ApplyGoalConcernInput = GoalEventWithAcceptance & InferActionInput<typeof concernInput>;
export type RequestGoalDecisionInput = GoalEventWithAcceptance & InferActionInput<typeof requestDecisionInput>;
export type CiteGoalDecisionInput = GoalEventWithAcceptance & InferActionInput<typeof citeDecisionInput>;

export type RecordGoalUserDecisionInput = GoalDecisionActionInput & {
  project_id: string;
  authority: GoalEventTrustedAuthority;
  /** Set by Goals' own handler, never by a caller: the requirements the decision commits to, as the platform has them. */
  acceptance?: GoalAcceptanceReading;
};

export type SetGoalEventAgreementInput = GoalEventWithAcceptance & InferActionInput<typeof agreeInput>;

export type SubmitGoalEventClosureInput = GoalEventWithAcceptance & InferActionInput<typeof closeInput> & {
  /**
   * Set by Goals' own handler, never by a caller: the person completes from a trusted entry. Their completion takes effect with what is
   * still unmet as hints, unless they refused this completion earlier or the project asks for a separate approval.
   */
  person_entry?: boolean;
};

export type ResumeGoalEventWorkInput = GoalEventActor & InferActionInput<typeof resumeInput>;

export interface GoalEventMutationResult {
  event_id: string;
  observed_event_cursor: number;
  replayed: boolean;
  recorded: true;
}

export interface GoalEventProgressResult extends GoalEventMutationResult {
  progress_summary: GoalEventProgressSummaryView;
  previous_cursor?: number;
}

export interface GoalEventConcernResult extends GoalEventMutationResult {
  concern: GoalEventConcernView;
}

export interface GoalEventDecisionRequestResult extends GoalEventMutationResult {
  decision_request: GoalEventDecisionRequestView;
}

export interface GoalEventDecisionResult extends GoalEventMutationResult {
  decision: GoalEventAppliedDecisionView;
}

export interface GoalEventAgreementResult extends GoalEventMutationResult {
  agreement: GoalEventAgreementView;
  previous_agreement?: GoalEventAgreementView;
}

export interface GoalEventClosureResult {
  event_id: string;
  observed_event_cursor: number;
  replayed: boolean;
  recorded: true;
  completion_applied: boolean;
  work_status: GoalEventWorkStatus;
  previous_work_status?: GoalEventWorkStatus;
  unmet_reasons: GoalEventUnmetReason[];
  closure: GoalEventClosureView;
}

export interface GoalEventResumeResult extends GoalEventMutationResult {
  work_status: "open";
}

export type GoalEventSystemPayload =
  | {
      operation: "progress_summary";
      source?: GoalProgressArtifactSource;
      summary: string;
      based_on_cursor: number;
      next_step: string | null;
      next_actor: string | null;
    }
  | {
      operation: "concern_opened";
      concern_id: string;
      title: string;
      statement: string;
      scope: GoalEventScope;
      blocks_closure: boolean;
      /** Absent in events written before batch 17; that means the concern cites no object. */
      cited_subjects?: GoalCitedSubject[];
    }
  | {
      operation: "concern_resolved" | "concern_accepted" | "concern_overturned";
      concern_id: string;
      status: GoalEventConcernStatus;
      reason: string;
      supporting_event_ids: string[];
      cited_decision_id: string | null;
      previous_status: GoalEventConcernStatus;
    }
  | {
      operation: "decision_requested";
      request_id: string;
      question: string;
      options: GoalEventDecisionOption[];
      scope: GoalEventScope;
      purpose: GoalEventDecisionPurpose;
      proposed_change: GoalEventAgreementChange | null;
    }
  | {
      operation: "user_decision";
      decision_id: string;
      governance_decision_id: string;
      request_id: string | null;
      selected_option_id: string | null;
      conclusion: string;
      accepts_requirements: boolean;
      effects: GoalEventDecisionEffect[];
      scope: GoalEventScope;
      authorized_change: GoalEventAgreementChange | null;
      config_version: number;
      agreement_version: number;
    }
  | {
      operation: "decision_cited";
      decision_id: string;
      scope: GoalEventScope;
    }
  | {
      operation: "agreement_set";
      outcome: string;
      version: number;
      config_version: number;
      change: GoalEventAgreementChange;
    }
  | {
      operation: "closure_submitted";
      kind: GoalEventClosureKind;
      result: string | null;
      reason: string;
      completion_applied: boolean;
      unmet_reasons: GoalEventUnmetReason[];
      expected_config_version: number;
      expected_agreement_version: number;
      config_version: number;
      agreement_version: number;
    }
  | {
      operation: "completion_reopened";
      /** Why: the person continued the completed Goal (`reason` is then their own words), or a later decision of theirs rejected it. */
      cause: GoalEventReopenCause;
      requirement_ids: string[];
      reason: string;
      previous_work_status: GoalEventWorkStatus;
    }
  | {
      operation: "work_resumed";
      reason: string;
      previous_work_status: GoalEventWorkStatus;
    }
  | {
      operation: "event_owner_continued";
      previous_fulfillment: "unmet" | "satisfied";
      reopened: boolean;
      previous_work_status: GoalEventWorkStatus | null;
    }
  | {
      operation: "observation_note";
      body: string;
    }
  | {
      operation: "intent_created";
      source_kind: "web" | "onboarding" | "runtime" | "tree";
    }
  | {
      /** An AI session's own statement that it read the referenced record and how it will treat it. A claim: nothing here changes the Goal. */
      operation: "input_acknowledged";
      reference: GoalEventAcknowledgementReference;
      treatment: GoalEventAcknowledgementTreatment;
      /** One sentence on how it will be handled, 1 to 300 characters. */
      note: string;
      /** The project event cursor the session says it had read up to; Goals checks only that it is in range. */
      read_cursor: number;
      by: GoalEventAcknowledgementBy;
    };

export type RecordGoalNoteInput = GoalEventActor & GoalNoteActionInput;

/** What the call's trusted context gives (`by`); the caller's own input names the record, the way it will be treated, and the cursor it read to. */
export type AcknowledgeGoalEventInput = GoalEventActor & InferActionInput<typeof acknowledgeInput> & { by: GoalEventAcknowledgementBy };

export interface GoalEventAcknowledgementsApi {
  acknowledge(input: AcknowledgeGoalEventInput): GoalEventMutationResult;
}

export interface GoalEventWorkStateView {
  owner: GoalEventStateOwnerView | null;
  work_status: GoalEventWorkStatus;
  agreement: GoalEventAgreementView;
  progress_summary: GoalEventProgressSummaryView | null;
  concerns: GoalEventConcernView[];
  pending_decisions: GoalEventDecisionRequestView[];
  applied_decisions: GoalEventAppliedDecisionView[];
  current_decisions: GoalEventAppliedDecisionView[];
  closure: GoalEventClosureView | null;
}


/** The protected input review uses this capability in both the action registry and the frame’s review draft. */
export const GOAL_INPUT_REVIEW_CHANGE = "goals.inputs.review_change";

/** Goal-owned confirmation receipt. A locator is not automatically an Artifact identity. */
export interface GoalInputBindingRecord {
  binding_id: string;
  project_id: string;
  goal_id: string;
  input_name: string;
  source_type: string;
  source_ref: string;
  snapshot_digest: string | null;
  state: "proposed" | "confirmed" | "inactive";
  reason: string;
  created_by: string;
  created_at: string;
}

export interface GoalInputBindingsApi {
  list(page?: { goal_id?: string | null; after?: readonly [string, string]; limit: number }): GoalInputBindingRecord[];
  register(input: GoalInputBindingRecord): void;
  /** Ends a binding; the receipt stays in history as `inactive`. Returns false when it was already inactive. */
  deactivate?(bindingId: string): boolean;
  /** Puts an ended binding back as it was. Returns false when it is not `inactive`. */
  reactivate?(bindingId: string, state: "proposed" | "confirmed"): boolean;
  /** Atomically adopts a new digest, or deactivates with a null next digest, while the reviewed digest is current. */
  acknowledgeSourceChange?(bindingId: string, expectedOldDigest: string, nextDigest: string | null, reason: string): boolean;
  /** The person accepts an input that was only proposed: `proposed` becomes `confirmed`. Returns false when the binding is not `proposed`. */
  accept(bindingId: string, by: string, read?: string | null): boolean;
}

/** A Plugin object bound to a Goal (source_type `plugin_object`): the owner's subject kind and id, in the Goal's project. */
export const GOAL_PLUGIN_OBJECT_SOURCE = "plugin_object";
export { actionSubjectKey as goalPluginObjectRef } from "@molis-ai/molis-work-contracts/platform/actions";
/**
 * A version the platform's materials service fixed (a snapshot or a quote of a project-folder file, source_type `material_snapshot`),
 * kept by its process-item version UUID only: never a path. What file it stands for is read back from that version under the
 * reader's own authority (`materials.pinned`).
 */
export const GOAL_MATERIAL_SNAPSHOT_SOURCE = "material_snapshot";
export function goalMaterialSnapshotRef(version: ArtifactReference): string {
  return version.version_uuid;
}
export { parseArtifactSubjectId as parseGoalMaterialSnapshotRef } from "@molis-ai/molis-work-contracts/modules/artifacts";
export function parseGoalPluginObjectRef(ref: string): { kind: string; id: string } | null {
  try {
    const value: unknown = JSON.parse(ref);
    return Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && typeof value[1] === "string" && value[0] && value[1] ? { kind: value[0], id: value[1] } : null;
  } catch { return null; }
}

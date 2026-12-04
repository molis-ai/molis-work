import type { ActionSubject } from "../platform/action-subjects.js";
import type { ContractDescriptor } from "../platform/package.js";

export const modulesAttentionResumptionContract = {
  contractId: "io.molis.work.module.attention-resumption.v1",
  kind: "module",
  schemaVersion: 1,
  maturity: "partial",
  ssot: "docs/modules/attention-resumption.md",
} as const satisfies ContractDescriptor;

/**
 * The shape of a subject type and of a reason. Both are the owner plugin's own words, declared in its Manifest (`attention.subjects`,
 * `PluginAttentionDeclaration`); the platform keeps no list of them, and ownership is a separate fact, never implied by a type.
 */
export const ATTENTION_NAME_PATTERN = "^[a-z][a-z0-9_]{0,63}$";
export const isAttentionName = (value: unknown): value is string => typeof value === "string" && new RegExp(ATTENTION_NAME_PATTERN, "u").test(value);
/** An entry, subject or actor id: a non-empty string of at most 500 characters. */
export const isAttentionId = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= 500;
/** A subject type its owner declared (`attention.subjects[].type`). */
export type AttentionSubjectType = string;
export const ATTENTION_CONTENT_REPLICA_ID = 'attention_content';
/** Why the subject needs the person, one of the reasons its owner declared for that type (`attention.subjects[].reasons`). */
export type AttentionReason = string;
export type AttentionStatus = "open" | "in_progress" | "done" | "dismissed";

/** The statuses an entry moves through; the same table applies to the owner's own writes and to the person's handling. */
export const ATTENTION_STATUS_TRANSITIONS: Readonly<Record<AttentionStatus, readonly AttentionStatus[]>> = {
  open: ["in_progress", "done", "dismissed"],
  in_progress: ["open", "done", "dismissed"],
  done: ["open"],
  dismissed: ["open"],
};

/** The status table both the owner's writes and the person's handling follow; staying put is always allowed. */
export function assertAttentionTransition(from: AttentionStatus, to: AttentionStatus): void {
  if (from !== to && !ATTENTION_STATUS_TRANSITIONS[from].includes(to)) throw attentionErrors.invalid_transition(`attention_invalid_transition:${from}:${to}`);
}

/**
 * One entry as its owner writes it: a reference to one of the owner's own objects and why it needs the person, never a copy of the
 * object's content. It names neither project nor owner: the platform knows both from where it read the entry.
 */
export interface AttentionOwnedEntry {
  entry_id: string;
  subject_type: AttentionSubjectType;
  subject_id: string;
  reason: AttentionReason;
  status: AttentionStatus;
  detail: Record<string, unknown>;
  revision: number;
  /**
   * Random per creation (the SDK's `create` makes it). The person's handling records the one it saw: an entry deleted and created again
   * under the same id is a new entry, and the earlier handling no longer applies to it.
   */
  incarnation: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

/** An entry with the project and the owner plugin the platform read it from. */
export interface AttentionEntryRecord extends AttentionOwnedEntry {
  project_id: string;
  owner_plugin_uuid: string;
}

/** The owner's active references for composition. The caller still needs permission to read each object. */
export interface AttentionSurfaceEntry {
  owner_plugin_id: string;
  subject: ActionSubject;
  reason: AttentionReason;
  /** What the owner declared the reason asks of the person, when it did (`attention.subjects[].reasons[].attention`). */
  attention?: AttentionCategory;
  revision: number;
  entered_at: string;
}

/** What a waiting entry asks of the person; the same words a presentation's status map uses (要你决定／要你验收／失败). */
export type AttentionCategory = "needs_decision" | "needs_acceptance" | "failed";
export const ATTENTION_CATEGORIES: readonly AttentionCategory[] = ["needs_decision", "needs_acceptance", "failed"];

export interface CreateAttentionEntryInput {
  project_id: string;
  /** The owner plugin, from its trusted installation; every entry has one. */
  owner_plugin_uuid: string;
  subject_type: AttentionSubjectType;
  subject_id: string;
  reason: AttentionReason;
  detail?: Record<string, unknown>;
  entry_id?: string;
  at?: string;
}

export interface AttentionSubjectResolver {
  exists(projectId: string, subjectType: AttentionSubjectType, subjectId: string): boolean;
}

export interface AttentionQuery {
  list(projectId: string): AttentionEntryRecord[];
  get(projectId: string, entryId: string): AttentionEntryRecord;
  findActiveForSubject(
    projectId: string,
    subjectType: AttentionSubjectType,
    subjectId: string,
    ownerPluginUuid: string,
  ): AttentionEntryRecord | null;
  findForSubject(
    projectId: string,
    subjectType: AttentionSubjectType,
    subjectId: string,
    ownerPluginUuid: string,
  ): AttentionEntryRecord[];
}

export interface AttentionCommands {
  create(input: CreateAttentionEntryInput): { entry: AttentionEntryRecord; created: boolean };
  setStatus(
    projectId: string,
    entryId: string,
    status: AttentionStatus,
    expectedRevision?: number,
  ): AttentionEntryRecord;
  deleteSubject(projectId: string, subjectType: AttentionSubjectType, subjectId: string, ownerPluginUuid: string): number;
}

export interface AttentionEvent {
  event_id: string;
  project_id: string;
  entry_id: string;
  /** Recorded with the event, so deleting an entry does not erase its ownership. */
  owner_plugin_uuid: string;
  type: `attention_entry.${"created" | AttentionStatus | "deleted"}`;
  subject_type: AttentionSubjectType;
  subject_id: string;
  at: string;
}

export interface AttentionEvents {
  list(projectId: string, entryId?: string): AttentionEvent[];
}

export interface AttentionApi {
  readonly query: AttentionQuery;
  readonly commands: AttentionCommands;
  readonly events: AttentionEvents;
}

export { attentionErrors } from "./attention-errors.js";
import { attentionErrors } from "./attention-errors.js";

import { objectSchema as object } from "../platform/shared-helpers.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import { defineErrorCodes, type ActionDefinition } from "../platform/actions.js";

/*
 * A project's confirmed guidance (specs/plugin-equal-standing/contract-design.md §9, batch 44 item 2): what the person told this project
 * to keep in mind, which every Agent Run, Assistant turn and connected client starts with. The platform's project service keeps it
 * (`modules/projects`), so it holds whichever plugins are installed.
 *
 * Only the person writes it (user 2026-12-06: "AI 只能提议，你点一下才写入"; C-05 keeps instructions apart from data). The Assistant, an
 * Agent or a workflow proposes a change; the person accepts or dismisses it. A connected MCP client only reads.
 */

export const PROJECT_GUIDANCE_KINDS = ["context", "requirement", "constraint", "convention", "workflow", "quality_bar"] as const;
export type ProjectGuidanceKind = (typeof PROJECT_GUIDANCE_KINDS)[number];

export interface ProjectGuidanceEntryRecord {
  guidance_id: string;
  project_id: string;
  position: number;
  revision: number;
  active: boolean;
  kind: ProjectGuidanceKind;
  content: string;
  content_hash: string;
  source_refs: string[];
  /** Set when the stored sources cannot be read back: `source_refs` is then empty because they are unreadable, not because there are none. */
  sources_unreadable?: true;
  created_by: string;
  confirmation_summary: string;
  reason: string;
  created_at: string;
  updated_by: string;
  updated_at: string;
}

export type ProjectGuidanceChangeKind = "created" | "edited" | "deactivated" | "restored";

export interface ProjectGuidanceRevisionRecord {
  revision_id: string;
  guidance_id: string;
  project_id: string;
  revision: number;
  kind: ProjectGuidanceKind;
  content: string;
  content_hash: string;
  source_refs: string[];
  sources_unreadable?: true;
  active: boolean;
  changed_by: string;
  change_kind: ProjectGuidanceChangeKind;
  confirmation_summary: string;
  reason: string;
  created_at: string;
}

export type ProjectGuidanceProposalAction = "add" | "edit" | "deactivate" | "restore";

/** A change the Assistant, an Agent or a workflow proposed; it waits for the person and is not in force. */
export interface ProjectGuidanceProposalRecord {
  proposal_id: string;
  project_id: string;
  action: ProjectGuidanceProposalAction;
  /** The entry an edit, a deactivation or a restore is about; null for an addition. */
  guidance_id: string | null;
  /** The kind and text an addition or an edit would write; null otherwise. */
  kind: ProjectGuidanceKind | null;
  content: string | null;
  source_refs: string[];
  sources_unreadable?: true;
  reason: string;
  proposed_by: string;
  created_at: string;
}

/** The project's guidance: active entries in order, the inactive ones, every revision and the proposals waiting. A round's project layer is rendered from `entries` by the prompt register's `projectGuidancePrompt`. */
export interface ProjectGuidanceView {
  entries: ProjectGuidanceEntryRecord[];
  inactive_entries: ProjectGuidanceEntryRecord[];
  revisions: ProjectGuidanceRevisionRecord[];
  proposals: ProjectGuidanceProposalRecord[];
}

/**
 * What the person's write carries besides its change: the key a retry repeats and, when given, why it is kept and a note on where it came
 * from (113 asset ⑤: optional; empty when not given).
 */
interface ProjectGuidanceWrite {
  reason?: string;
  confirmation_summary?: string;
  idempotency_key: string;
}

export interface AddProjectGuidanceInput extends ProjectGuidanceWrite {
  kind: ProjectGuidanceKind;
  content: string;
  source_refs?: string[];
}

export interface AddProjectGuidanceResult {
  entry: ProjectGuidanceEntryRecord;
  /** Identifies the exact revision this write made, when it made one. */
  revision_id?: string;
  /** False when an entry of the same kind and text was there already: that one is returned, back in force if it was switched off. */
  created: boolean;
  /** False when that entry was in force already, so nothing was written. */
  changed: boolean;
  observed_event_cursor: number;
  replayed: boolean;
}

export interface UpdateProjectGuidanceInput extends ProjectGuidanceWrite {
  guidance_id: string;
  /** `edit` needs `kind` and `content`, and puts a switched-off entry back in force. */
  action: "edit" | "deactivate" | "restore" | "undo";
  /** Required for undo. Restore the preceding state only while this is the person's latest revision of this entry. */
  undo_revision_id?: string;
  kind?: ProjectGuidanceKind;
  content?: string;
  source_refs?: string[];
}

export interface UpdateProjectGuidanceResult {
  entry: ProjectGuidanceEntryRecord;
  /** The entry's latest revision: this write's when it changed something. */
  revision: ProjectGuidanceRevisionRecord;
  /** False when the entry was already as asked: no revision is written. */
  changed: boolean;
  observed_event_cursor: number;
  replayed: boolean;
}

/** A proposed change. `add` and `edit` need `kind` and `content`; `edit`, `deactivate` and `restore` need `guidance_id`. */
export interface ProposeProjectGuidanceInput {
  action: ProjectGuidanceProposalAction;
  guidance_id?: string;
  kind?: ProjectGuidanceKind;
  content?: string;
  source_refs?: string[];
  reason?: string;
  idempotency_key: string;
}

export interface ProposeProjectGuidanceResult {
  proposal: ProjectGuidanceProposalRecord;
  replayed: boolean;
}

/** Take back a proposal of one's own that the person has not answered yet: the proposal's undo. */
export interface WithdrawProjectGuidanceProposalInput {
  proposal_id: string;
}

/** The person's answer to a proposal: `accept` writes it as theirs, `dismiss` drops it. */
export interface DecideProjectGuidanceProposalInput {
  proposal_id: string;
  decision: "accept" | "dismiss";
}

export interface DecideProjectGuidanceProposalResult {
  decision: "accept" | "dismiss";
  /** The entry as written; null when dismissed. */
  entry: ProjectGuidanceEntryRecord | null;
  /** What the accepted change did to the entry, for the page's undo; null when dismissed or when the entry was already as proposed. */
  applied: ProjectGuidanceProposalAction | null;
  /** The revision made by accepting this proposal, if anything changed. */
  revision_id?: string;
}

/** The provider the Host registers the guidance actions under. */
export const PROJECT_GUIDANCE_PROVIDER_ID = "system.project-guidance";
/**
 * What reading asks for. The Host's own reads (a Run's or an Assistant turn's project layer, the settings page) carry it; a connected client
 * reads only once the person granted it, as when Goals kept the guidance (user 2026-11-18: a permission-free system action would be open
 * to every MCP client by default).
 */
export const PROJECT_GUIDANCE_READ_PERMISSION = "projects:guidance-read";
/** What a write asks for. */
export const PROJECT_GUIDANCE_WRITE_PERMISSION = "projects:guidance";

/**
 * The project guidance refusals, under the platform's name `projects.guidance.*`. `already_active`, `already_inactive` and `inactive`
 * refuse only a proposal that would do nothing; the person's own write succeeds.
 */
export const projectGuidanceErrors = /* @__PURE__ */ defineErrorCodes("projects.guidance", {
  action_invalid: "invalid",
  already_active: "invalid",
  already_inactive: "invalid",
  duplicate: "invalid",
  inactive: "invalid",
  invalid: "invalid",
  kind_invalid: "invalid",
  not_found: "not_found",
  proposal_not_found: "not_found",
  undo_changed: "conflict",
  undo_unavailable: "conflict",
  idempotency_key_reused: "invalid",
});

const text = { type: "string" } as const;
const identifier = { type: "string", minLength: 1 } as const;
const count = { type: "integer", minimum: 0 } as const;
const boolean = { type: "boolean" } as const;
const unreadable = { sources_unreadable: { const: true } } as const;
const strings = { type: "array", items: text } as const;
const kind = { enum: [...PROJECT_GUIDANCE_KINDS] } as const;
const common = { guidance_id: text, project_id: text, revision: count, active: boolean, kind, content: text, content_hash: text,
  source_refs: strings, confirmation_summary: text, reason: text, created_at: text };
const proposalAction = { enum: ["add", "edit", "deactivate", "restore"] } as const;
const nullable = (schema: object) => ({ anyOf: [schema, { type: "null" }] });
/** A stored record: every field is there, and `sources_unreadable` only when its sources cannot be read back. */
const record = <const P extends Readonly<Record<string, unknown>>>(properties: P) => ({ ...object(properties), properties: { ...properties, ...unreadable } } as const);
export const PROJECT_GUIDANCE_PROPOSAL_SCHEMA = record({ proposal_id: text, project_id: text, action: proposalAction, guidance_id: nullable(text),
  kind: nullable(kind), content: nullable(text), source_refs: strings, reason: text, proposed_by: text, created_at: text });
export const PROJECT_GUIDANCE_ENTRY_SCHEMA = record({ ...common, position: count, created_by: text, updated_by: text, updated_at: text });
export const PROJECT_GUIDANCE_REVISION_SCHEMA = record({ ...common, revision_id: text, changed_by: text,
  change_kind: { enum: ["created", "edited", "deactivated", "restored"] } });
const write = { reason: text, confirmation_summary: text, idempotency_key: identifier } as const;
const writeRequired = ["idempotency_key"] as const;
const link = {
  label: "View project guidance",
  label_text: { owner: "workbench" as const, key: "workbench.action-result.view-guidance" as const },
  href_template: "/projects/{project_id}/settings/guidance",
};

/**
 * Read, add and change a project's guidance. The project and who acts come from the call context, never from the input. Only the person
 * adds or changes it; the Assistant, an Agent or a workflow proposes, and the person decides (user 2026-12-06, C-05).
 */
export const projectGuidanceActions = {
  read: {
    capability_id: "projects.guidance.read", operation: "query",
    action: { title: "Read project guidance", description: "Read active and disabled project guidance, its revision history, and proposals awaiting the person’s decision.", kind: "query", scope: "project", effect: "read",
      audiences: ["user", "agent", "mcp", "workflow", "plugin"], permissions: [PROJECT_GUIDANCE_READ_PERMISSION], subject_kinds: ["project"], result_items: { list: "entries", id: "guidance_id" },
      input_schema: inputSchemaFor<Record<string, never>>()(object({})), output_schema: object({ entries: { type: "array", items: PROJECT_GUIDANCE_ENTRY_SCHEMA },
        inactive_entries: { type: "array", items: PROJECT_GUIDANCE_ENTRY_SCHEMA }, revisions: { type: "array", items: PROJECT_GUIDANCE_REVISION_SCHEMA },
        proposals: { type: "array", items: PROJECT_GUIDANCE_PROPOSAL_SCHEMA } }) },
  } as ActionDefinition<Record<string, never>, ProjectGuidanceView>,
  add: {
    capability_id: "projects.guidance.add", operation: "command",
    action: { title: "Add project guidance", description: "Add guidance as the person, optionally with a reason. Reuse an active entry of the same kind and text. If all matches are disabled, restore one. Keep the same idempotency_key on retries.",
      kind: "operation", scope: "project", effect: "local_write", audiences: ["user"], authorship: "session", permissions: [PROJECT_GUIDANCE_WRITE_PERMISSION],
      subject_kinds: ["project"],
      input_schema: inputSchemaFor<AddProjectGuidanceInput>()(object({ ...write, kind, content: identifier, source_refs: strings }, [...writeRequired, "kind", "content"])),
      output_schema: object({ entry: PROJECT_GUIDANCE_ENTRY_SCHEMA, revision_id: identifier, created: boolean, changed: boolean, observed_event_cursor: count, replayed: boolean },
        ["entry", "created", "changed", "observed_event_cursor", "replayed"]),
      result_view: { summary: "Project guidance saved", summary_text: { owner: "workbench", key: "workbench.action-result.guidance-saved" }, text_pointer: "/entry/content", link } },
  } as ActionDefinition<AddProjectGuidanceInput, AddProjectGuidanceResult>,
  update: {
    capability_id: "projects.guidance.update", operation: "command",
    action: { title: "Update project guidance", description: "Let the person edit, disable or restore an entry with revision history. Editing requires kind and content and puts a disabled entry back in force. Undo requires the exact undo_revision_id of the person's change while it is still current. A write that changes nothing succeeds without a new revision. Keep the original idempotency key on retries.",
      kind: "operation", scope: "project", effect: "local_write", audiences: ["user"], authorship: "session", permissions: [PROJECT_GUIDANCE_WRITE_PERMISSION],
      subject_kinds: ["project"],
      input_schema: inputSchemaFor<UpdateProjectGuidanceInput>()(object({ ...write, guidance_id: identifier, action: { enum: ["edit", "deactivate", "restore", "undo"] }, undo_revision_id: identifier, kind, content: text, source_refs: strings },
        [...writeRequired, "guidance_id", "action"])),
      output_schema: object({ entry: PROJECT_GUIDANCE_ENTRY_SCHEMA, revision: PROJECT_GUIDANCE_REVISION_SCHEMA, changed: boolean, observed_event_cursor: count, replayed: boolean }),
      result_view: { summary: "Project guidance changes saved", summary_text: { owner: "workbench", key: "workbench.action-result.guidance-updated" }, text_pointer: "/entry/content", link } },
  } as ActionDefinition<UpdateProjectGuidanceInput, UpdateProjectGuidanceResult>,
  propose: {
    capability_id: "projects.guidance.propose", operation: "command",
    action: { title: "Propose guidance changes", description: "Propose adding, editing, deactivating or restoring project guidance. Proposals have no effect until the person adopts them. Direct them to project guidance to accept or decline. Supply kind and content for add or edit, and guidance_id for edit, deactivate or restore. Keep idempotency_key on retries.",
      kind: "operation", scope: "project", effect: "local_write", audiences: ["agent", "workflow"], authorship: "session", permissions: [PROJECT_GUIDANCE_WRITE_PERMISSION],
      subject_kinds: ["project"],
      input_schema: inputSchemaFor<ProposeProjectGuidanceInput>()(object({ action: proposalAction, guidance_id: identifier, kind, content: identifier, source_refs: strings, reason: text, idempotency_key: identifier },
        ["action", "idempotency_key"])),
      output_schema: object({ proposal: PROJECT_GUIDANCE_PROPOSAL_SCHEMA, replayed: boolean }),
      result_view: { summary: "Changes proposed. Review and confirm them on the Project guidance page.", summary_text: { owner: "workbench", key: "workbench.action-result.guidance-proposed" }, text_pointer: "/proposal/content", link },
      // Proposing changes nothing in force and is taken back by withdrawing it, so it runs without a review in the conversation: the
      // person's one decision is accepting it on the guidance page.
      undo: { capability_id: "projects.guidance.withdraw", input: { proposal_id: "proposal.proposal_id" } } },
  } as ActionDefinition<ProposeProjectGuidanceInput, ProposeProjectGuidanceResult>,
  withdraw: {
    capability_id: "projects.guidance.withdraw", operation: "command",
    action: { title: "Withdraw a guidance proposal", description: "Withdraw only your own project guidance proposal while the person has not acted on it.",
      kind: "operation", scope: "project", effect: "local_write", audiences: ["agent", "workflow"], permissions: [PROJECT_GUIDANCE_WRITE_PERMISSION],
      subject_kinds: ["project"],
      input_schema: inputSchemaFor<WithdrawProjectGuidanceProposalInput>()(object({ proposal_id: identifier })), output_schema: object({ withdrawn: boolean }) },
  } as ActionDefinition<WithdrawProjectGuidanceProposalInput, { withdrawn: boolean }>,
  decide: {
    capability_id: "projects.guidance.decide", operation: "command",
    action: { title: "Decide on a project guidance proposal", description: "Accept or dismiss a proposal. Acceptance applies it as a change by the person.",
      kind: "operation", scope: "project", effect: "local_write", audiences: ["user"], permissions: [PROJECT_GUIDANCE_WRITE_PERMISSION],
      subject_kinds: ["project"],
      input_schema: inputSchemaFor<DecideProjectGuidanceProposalInput>()(object({ proposal_id: identifier, decision: { enum: ["accept", "dismiss"] } })),
      output_schema: object({ decision: { enum: ["accept", "dismiss"] }, entry: nullable(PROJECT_GUIDANCE_ENTRY_SCHEMA), applied: nullable(proposalAction), revision_id: identifier },
        ["decision", "entry", "applied"]) },
  } as ActionDefinition<DecideProjectGuidanceProposalInput, DecideProjectGuidanceProposalResult>,
} as const;

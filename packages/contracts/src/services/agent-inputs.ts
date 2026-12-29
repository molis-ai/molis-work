import { MATERIAL_NOTICE_OFFSETS_SCHEMA, type MaterialNotices } from "../platform/model-prompts.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import type { ActionDefinition } from "../platform/actions.js";
import type { AgentRunRef, AgentMemoryExecutionControl } from "./agent-host.js";
import { MATERIAL_REF_SCHEMA, type MaterialRef } from "../platform/project-materials.js";

/**
 * Who wrote a supplement. Only `person` is the person's own words. `host` is the Host relaying something on their behalf
 * (a review note, a board update): the model receives it as data. The run shows the person's own words that went with it, else
 * which note it was; what the model reads is never shown, so a plugin's own instruction to its round is not shown either.
 */
export type AgentInputSource = "person" | "host";
export const AGENT_INPUT_SOURCES: readonly AgentInputSource[] = ["person", "host"];

/** An immutable initial input owned by the original Session's existing start attempt. Never an authority grant. */
export interface AgentOriginalInputRef {
  readonly session_id: string;
  readonly input_id: string;
  /** @record-revision Immutable original input points to its first saved revision. */
  readonly version: 1;
}
/** Original text before material/digest assembly. The protected Host, never business input, establishes authorship/time. */
export interface AgentOriginalInputDraft {
  readonly input_id: string;
  readonly text: string;
  readonly written_by: AgentInputSource;
  readonly occurred_at: string;
}
/** Read from the canonical attempt; derived rounds retain this same reference. */
export interface AgentOriginalInput extends Omit<AgentOriginalInputDraft, "input_id"> {
  readonly ref: AgentOriginalInputRef;
}

/**
 * When a supplement reaches the model (specs/ai-input-receipts §4.1). `next-boundary`: after the reply or batch of tools
 * under way. `interrupt`: the reply being written is dropped and the round goes on with this at once; what already ran
 * stays done. `after-run`: it waits in the session for the next round, which never starts on its own.
 */
export type AgentSteerMode = "next-boundary" | "interrupt" | "after-run";
export const AGENT_STEER_MODES: readonly AgentSteerMode[] = ["next-boundary", "interrupt", "after-run"];

/** Characters an input key may use, so it can name the input in the runtime's own references. */
export const AGENT_INPUT_KEY_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$";

/** Exact personal words kept by the input owner, separate from the assembled model text. */
export interface AgentInputOriginalText { readonly text: string; readonly source: "person" }

/** A supplement to a round: it reaches the model at its next boundary, beside what it is already doing. */
export interface AgentInputSend extends MaterialNotices {
  text: string;
  /** Trusted Host only; excluded from the public Action input schema. Requires source host. */
  original?: AgentInputOriginalText;
  /** `person` when absent. */
  source?: AgentInputSource;
  /**
   * The caller's idempotency key (`AGENT_INPUT_KEY_PATTERN`): the same key with the same text counts once across the
   * whole session, the same key with other text is refused. A page that lost the answer sends again with the same key.
   */
  key?: string;
  /** `next-boundary` when absent. */
  mode?: AgentSteerMode;
  /** Refuse an ended Run (`agent.message_closed`), including a race at admission; never queue for a later Run. Only what a person sent themselves waits in the session when the Run took it and ended without reading it. */
  require_running?: true;
  /**
   * The earlier input of this session this one is about, by its id: a correction, or a new target for it (§4.6). The
   * runtime keeps it on its ledger without reading anything into it; what changes is in the text, the person's own words.
   */
  about?: string;
}

/**
 * What became of a supplement the Host took. `run`: the round under way takes it. `queued`: it waits in the session for
 * the next round — asked for (`after-run`), or the round had just ended when it arrived.
 */
export interface AgentSteerReceipt {
  input_id: string;
  /** The same key and text came before: this is that supplement, and nothing was added. */
  replayed: boolean;
  delivered: "run" | "queued";
}

/** Whether a round takes the supplements waiting in its session: all, none, or the ones named. */
export type AgentQueuedInputs = "carry" | "leave" | readonly string[];

/**
 * A supplement waiting in the session for a round to take it (specs/ai-input-receipts §4.8): sent for the next round, or
 * left unread when its round ended. The runtime's input record is its only owner; this is that record as the Host reads it.
 */
export interface AgentQueuedInput {
  input_id: string;
  /** Original Host acceptance time, if the runtime can prove it; carry/restart never replace it. */
  accepted_at_ms?: number;
  original?: AgentInputOriginalText;
  /** The person's words, or those a page wrote for them. Empty for a note of the Host's or another session's update: neither's wording is for people. */
  text: string;
  /** `peer`: another session's Agent said it. */
  source: AgentInputSource | "peer";
  key?: string;
  /** The earlier input it is about (`AgentInputSend.about`). */
  about?: string;
  /** The round that ended without reading it; `applied`: it was in the context, but no reply came. Absent when it was sent straight to the session. */
  left_by?: { run_id: string; applied: boolean };
}

/** The receipt for one unanswered carry. A stale id, applied answer or ambiguous queue cannot start a new round. */
export function queuedAnswerFor(inputs: readonly AgentQueuedInput[] | undefined, runId: string, pendingId: string): AgentQueuedInput | undefined {
  if (!runId || !pendingId) return undefined;
  const matches = inputs?.filter(input => input.key === `answer.${pendingId}` && input.left_by?.run_id === runId && input.left_by.applied === false);
  return matches?.length === 1 && matches[0]!.input_id ? matches[0] : undefined;
}

/** Trusted Host report between two of its own Sessions. It is context data, never a person input or permission. */
export interface AgentSessionNotification {
  readonly from_session_id: string;
  readonly to_session_id: string;
  readonly key: string;
  readonly text: string;
}
export interface AgentSessionNotificationControl extends AgentMemoryExecutionControl {
  readonly actor_id: string;
  readonly plugin_id: string;
  readonly install_id: string;
  readonly project_id: string;
}

/**
 * The runtime's side. `beforeQueue` runs right before each handoff: to a live round, and again before keeping it in the
 * session when the round ended. `beforeWithdraw` runs right before the round or session is asked to give one back. The caller checks
 * there that it may still write.
 */
export interface AgentInputsPort {
  /** Host only. Persist at the original Session; a live boundary consumes it, or a later explicit Run. Never starts. */
  notify?(input: AgentSessionNotification, control: AgentSessionNotificationControl): Promise<{ notification_id: string }>;
  /** Exact owner lookup. Current withdrawal wins over any old Run receipt; missing history remains unknown. */
  read?(ref: AgentInputRef): Promise<AgentInputOriginal | undefined>;
  /** Original input owner lookup by the caller's retained key; never sends or starts. */
  findByKey?(sessionId: string, key: string): Promise<AgentInputOriginal | undefined>;
  send(run: AgentRunRef, input: AgentInputSend, beforeQueue?: () => void): Promise<AgentSteerReceipt>;
  /** Takes a supplement back before the model saw it; absent where the runtime cannot. */
  withdraw?(run: AgentRunRef, inputId: string, beforeWithdraw?: () => void): Promise<AgentInputWithdrawal>;
}

/**
 * A supplement taken back before the model saw it (§4.3, §4.6): it never reaches the model, and the runtime's ledger keeps
 * the withdrawal. `run`: the round under way had not put it in the context yet. `queued`: it was waiting in the session.
 * One already in the context cannot be taken back, since the model has seen it; a correction (`about`) changes course.
 */
export interface AgentInputWithdrawal { input_id: string; from: "run" | "queued" }

/** One input as the runtime's ledger knows it: whose session it belongs to and its id there. */
export interface AgentInputRef { session_id: string; input_id: string }

/** Data from the existing input owner, not proof of permission to form memory. */
export type AgentInputOriginal = { state: "withdrawn"; ref: AgentInputRef }
  | { state: "queued"; ref: AgentInputRef; input: AgentQueuedInput }
  | { state: "run"; ref: AgentInputRef; run: AgentRunRef; text: string; receipt: AgentTurnSteer };

/** A question the round asked about an input. `unresolved`: the round ended with no settlement on its ledger. */
export interface AgentInputQuestion { pending_id: string; state: "open" | "settled" | "expired" | "cancelled" | "unresolved" }

/**
 * A supplement's receipt on its turn, projected by the runtime's own `projectInputReceipts` from the round's ledger.
 * `state` is what happened to it.
 */
export interface AgentTurnSteer {
  id: string;
  /** Original speaker from the runtime, independently of the user-role transport wrapper. */
  source?: AgentInputSource | "peer";
  /** Original Host acceptance time, present only when the runtime supplies it; never replaced by a Run start or read time. */
  accepted_at_ms?: number;
  original?: AgentInputOriginalText;
  /** received: taken, not yet in the context; applied: in the context; read: a kept reply was made with it (not compliance); unread: the round ended before that. */
  state: "received" | "applied" | "read" | "unread" | "withdrawn";
  /** The model call whose kept reply was made with it, in the round that read it. A step that reply added carries the same id (`AgentBoardTask.added_in`). */
  read_by?: string;
  /** The key it was sent under (`AGENT_INPUT_KEY_PATTERN`), so the page that sent it knows it here even when its answer was lost. */
  key?: string;
  /** The earlier input it is about (`AgentInputSend.about`), as the ledger keeps it. */
  about?: string;
  /** Questions asked about it, in the order asked. */
  questions?: AgentInputQuestion[];
}

/** Only the runtime's personal text or its preserved raw personal original qualifies. */
export function personalInputText(text: string, receipt: Pick<AgentTurnSteer, "source" | "original">): string | undefined {
  return receipt.source === "person" ? text : receipt.source === "host" && receipt.original?.source === "person" ? receipt.original.text : undefined;
}

/** A supplement selects exact material references; their text is read separately on demand. */
export type AgentInputMaterial = { readonly via: "materials.read" | "knowledge.read"; readonly ref: MaterialRef; readonly read_revision: string };
export type AgentInputSendRequest = Omit<AgentInputSend, "original"> & { runtime_id: string; session_id: string; run_id: string; materials?: readonly AgentInputMaterial[] };
/** `run_id`: the round the caller saw it in, or the session's latest; a supplement no round took is the session's. */
export type AgentInputWithdrawRequest = { runtime_id: string; session_id: string; run_id: string; input_id: string };

const id = { type: "string", minLength: 1 } as const;

/** The one way a plugin speaks to a round of its sessions; the Assistant, inside the Host, uses the runtime's port. */
export const agentInputActions = {
  send: {
    capability_id: "agent.inputs.send", operation: "command",
    action: { title: "Supplement an agent turn", description: "Plugin only. Deliver text to a turn in this project at the next boundary, interrupt the current reply or queue it for the next turn. Use about to correct or relink an earlier input. Report whether it was accepted or queued. Count identical text under the same key once.", kind: "operation", scope: "project", effect: "local_write", scheduling: "concurrent",
      audiences: ["plugin"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<AgentInputSendRequest>()({ type: "object", required: ["runtime_id", "session_id", "run_id", "text"], properties: {
        runtime_id: id, session_id: id, run_id: id, text: { type: "string", minLength: 1, pattern: "\\S" },
        material_notice_offsets: MATERIAL_NOTICE_OFFSETS_SCHEMA, source: { enum: [...AGENT_INPUT_SOURCES] }, key: { type: "string", pattern: AGENT_INPUT_KEY_PATTERN }, mode: { enum: [...AGENT_STEER_MODES] }, require_running: { const: true }, about: id,
        materials: { type: "array", items: { type: "object", required: ["via", "ref", "read_revision"], properties: { via: { enum: ["materials.read", "knowledge.read"] }, ref: MATERIAL_REF_SCHEMA, read_revision: id } } } } }),
      output_schema: { type: "object", required: ["input_id", "replayed", "delivered"], properties: {
        input_id: { type: "string" }, replayed: { type: "boolean" }, delivered: { enum: ["run", "queued"] } } } },
  } as ActionDefinition<AgentInputSendRequest, AgentSteerReceipt>,
  withdraw: {
    capability_id: "agent.inputs.withdraw", operation: "command",
    action: { title: "Withdraw a supplement", description: "Plugin only. Withdraw a supplement not yet delivered to the model in this project, including one queued for the next turn. If already in context, send a correction instead.", kind: "operation", scope: "project", effect: "local_write", scheduling: "concurrent",
      audiences: ["plugin"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<AgentInputWithdrawRequest>()({ type: "object", required: ["runtime_id", "session_id", "run_id", "input_id"], properties: { runtime_id: id, session_id: id, run_id: id, input_id: id } }),
      output_schema: { type: "object", required: ["input_id", "from"], properties: { input_id: { type: "string" }, from: { enum: ["run", "queued"] } } } },
  } as ActionDefinition<AgentInputWithdrawRequest, AgentInputWithdrawal>,
} as const;

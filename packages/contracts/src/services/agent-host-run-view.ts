import { inputSchemaFor } from "../platform/action-types-meta.js";
import type { ActionDefinition, ActionMetadata, ActionSubject, ActionProvider, ExactActionReference } from "../platform/actions.js";
import type { ModelProviderCheckReason } from "./models.js";
import type { AgentRunRef, AgentRunPhase, AgentSessionRef, AgentStopCategory, AgentStepBoard } from "./agent-host-runtime.js";
import type { AgentFrozenStart, AgentSessionOwner } from "./agent-host-start.js";
import type { AgentAnswerControl, AgentPendingQuestion } from "./agent-interaction.js";
import type { AgentMemoryRecallFact } from "./agent-host-memory.js";

// ── agent-host-offers.ts ──

/**
 * An action the model proposes for the person to run with one click: the exact capability and prepared input, what
 * it does in plain words, and which fields the person may adjust or must still supply. A proposal runs nothing.
 */
export interface AgentActionOffer {
  /** The button's words, verb first ("加入计划（3 项）"). */
  title: string;
  /** What clicking does: to which object, with which key values, in the person's words. */
  summary: string;
  reference: ExactActionReference;
  input: unknown;
  /** Top-level input fields the person may change before running it. */
  editable?: string[];
  /** Fields still needed, each with the question to ask; the card cannot run until they are given. */
  missing?: Array<{ field: string; question: string }>;
}

/**
 * One thing on a card of several (decision 132). An object and a figure are references: what they say is read from their owner each time the
 * card is shown, for whoever looks. An action is a suggestion like any other and runs like one.
 */
export type AgentOfferItem =
  | { kind: "object"; subject: ActionSubject }
  | { kind: "figure"; plugin_id: string; block_id: string; subject?: ActionSubject }
  | { kind: "action"; offer: AgentActionOffer };
/** Several things the person asked to have in one place, in the order they are worth looking at. */
export interface AgentOfferCard { title: string; summary: string; items: AgentOfferItem[] }
/** A suggestion as a Run recorded it: once, under its own id, never changed afterwards. */
export interface AgentRunOffer extends AgentActionOffer {
  offer_id: string;
  offered_at: string;
  /**
   * The action's contract as the round froze it (sha256 of its declaration and operation): running the offer later is
   * refused once the action's current contract differs (`actions.definition_changed`).
   */
  action_digest: string;
}

/** A plugin runs a suggestion of one of its sessions' rounds, as the person clicked it, with the fields they changed. */
export interface AgentOfferRunRequest {
  runtime_id: string;
  session_id: string;
  run_id: string;
  offer_id: string;
  /** The reference the plugin's card shows: it must be the offer's own, exactly. */
  reference: ExactActionReference;
  /** The prepared input, the person's changes included; the action's own check decides it. */
  input: unknown;
}

const id = { type: "string", minLength: 1 } as const;

/**
 * Running a round's suggestion (specs/ai-interaction-experience D25, D27): the Host runs only the action that offer names,
 * under the grant the round itself had, as that grant reads now; a click is the person's confirmation. Only for plugins:
 * the plugin keeps the card and its claim, so a second click runs nothing (the Host keeps no state for it).
 */
export const agentOfferActions = {
  run: {
    capability_id: "agent.offers.run", operation: "command",
    action: { title: "Run a suggestion from a turn", description: "Only a plugin may run the exact action and version named on a suggestion card the person selected, under the original turn's authority. Validate its input against that action. Refuse without execution if the reference differs, the action is disabled or the contract has changed.", kind: "operation", scope: "project", effect: "local_write", scheduling: "concurrent",
      audiences: ["plugin"], permissions: [], subject_kinds: [],
      input_schema: inputSchemaFor<AgentOfferRunRequest>()({ type: "object", required: ["runtime_id", "session_id", "run_id", "offer_id", "reference", "input"], properties: {
        runtime_id: id, session_id: id, run_id: id, offer_id: id, input: {},
        reference: { type: "object", required: ["capability_id", "provider_id"], properties: { capability_id: id, provider_id: id } } } }),
      output_schema: { type: "object", required: ["output"], properties: { output: {} } } },
  } as ActionDefinition<AgentOfferRunRequest, { output: unknown }>,
} as const;

// ── agent-host-run-stream.ts ──

type Turn = AgentRunView["turns"][number];
type Step = AgentRunView["activity"][number];

/**
 * A published view and everything in it is read-only. Host and page subscribers share entries. Freeze only the new parts
 * of each publication; an unchanged tail or field is already frozen.
 */
export function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const child of Object.values(value)) deepFreeze(child);
  return value;
}

export function freezeAgentRunView(view: AgentRunView): AgentRunView {
  return deepFreeze(view);
}

/** The tail of a list from its first entry that is not the same as before: everything before `from` is kept as it was. */
export interface AgentRunListTail<T> {
  readonly from: number;
  readonly entries: readonly T[];
}

/**
 * One frame of a followed round (91-2). The first frame is the whole view. Each later frame carries only what changed since the frame
 * before it: the fields whose value changed, the fields that went away, and for the turn and step lists the tail from the first entry
 * that changed. A published view never changes an entry in place, so an unchanged entry is the same object. `end` says the round has
 * ended and nothing more will come; a stream that stops without it was cut (the page's access, its account, or the connection).
 */
export type AgentRunStreamFrame =
  | { readonly type: "view"; readonly view: AgentRunView }
  | {
    readonly type: "patch";
    readonly fields?: Partial<AgentRunView>;
    readonly removed?: readonly (keyof AgentRunView)[];
    readonly turns?: AgentRunListTail<Turn>;
    readonly activity?: AgentRunListTail<Step>;
  }
  | { readonly type: "end" };

const LISTS = new Set<keyof AgentRunView>(["turns", "activity"]);

function tail<T>(before: readonly T[], after: readonly T[]): AgentRunListTail<T> | undefined {
  let from = 0;
  while (from < before.length && from < after.length && before[from] === after[from]) from++;
  return from === before.length && from === after.length ? undefined : { from, entries: after.slice(from) };
}

/** What changed from `before` to `after`, both published views of the same round; nothing when they are the same. */
export function agentRunPatch(before: AgentRunView, after: AgentRunView): AgentRunStreamFrame | undefined {
  const fields: Record<string, unknown> = {}, removed: (keyof AgentRunView)[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof AgentRunView>) {
    if (LISTS.has(key) || before[key] === after[key]) continue;
    if (after[key] !== undefined) fields[key] = after[key];
    else removed.push(key);
  }
  const turns = tail(before.turns, after.turns), activity = tail(before.activity, after.activity);
  if (!turns && !activity && !removed.length && !Object.keys(fields).length) return undefined;
  return { type: "patch", ...(Object.keys(fields).length ? { fields: fields as Partial<AgentRunView> } : {}), ...(removed.length ? { removed } : {}),
    ...(turns ? { turns } : {}), ...(activity ? { activity } : {}) };
}

/** The view after `frame`: a `view` frame replaces it, a `patch` applies to it, and `end` leaves it as it is. */
export function applyAgentRunFrame(view: AgentRunView | undefined, frame: AgentRunStreamFrame): AgentRunView | undefined {
  if (frame.type === "view") return frame.view;
  if (frame.type === "end" || !view) return view;
  const next: AgentRunView = {
    ...view,
    ...frame.fields,
    ...(frame.turns ? { turns: [...view.turns.slice(0, frame.turns.from), ...frame.turns.entries] } : {}),
    ...(frame.activity ? { activity: [...view.activity.slice(0, frame.activity.from), ...frame.activity.entries] } : {}),
  };
  for (const key of frame.removed ?? []) Reflect.deleteProperty(next, key);
  return next;
}

// ── agent-host-run-view.ts ──

export interface AgentRunHandle {
  ref: AgentRunRef;
  frozen: AgentFrozenStart;
}

export type AgentRunControl =
  | { kind: "pause" }
  | { kind: "resume" }
  | { kind: "stop"; reply_only?: true }
  | { kind: "cancel" }
  /**
   * Send this Run's later model calls to another configured model, from its next model call. History, tools,
   * permissions and budget stay as they are; refused when the model cannot carry what the Run was started with.
   */
  | { kind: "switch-model"; provider_id: string; model_id: string }
  /**
   * Answer one question the Run is stopped on.
   *
   * Deliberately not `steer`: an answer is addressed to a specific pending
   * question and closes it. Sending it as a free instruction would leave the
   * question open while the Run reads the text as unrelated guidance.
   */
  | AgentAnswerControl;

/**
 * What the caller of `agent.run.control` may ask beside: the answer it gave was kept, for the round that asked had ended with its question open. The
 * platform starts the next round with it, as the one that asked was started, or as the role the person picked since. Nobody else starts anything.
 */
export type AgentKeptAnswerControl = { kind: "take-up"; pending_id: string };

export type AgentTurnKind = "user" | "assistant" | "system" | "notice";

/** Notices another session's input or a subtask stood for: every page that shows a conversation words these. */
export const AGENT_PEER_NOTICES = ["peer-update", "subagent-input", "task-unavailable"] as const;
export type AgentPeerNotice = typeof AGENT_PEER_NOTICES[number];
/**
 * The platform's own notices, each with its structured facts on the turn; a page that does not word one leaves it out. `review-declined`:
 * the model was told of the person's refusal, which the declined step itself shows. `host-note`: the Host told the model something and
 * kept no words or facts for people with it.
 */
export type AgentPlatformNotice = "review-declined" | "host-note" | AgentHostNotice;
export const isAgentPeerNotice = (notice: AgentPeerNotice | AgentPlatformNotice | undefined): notice is AgentPeerNotice =>
  (AGENT_PEER_NOTICES as readonly string[]).includes(notice ?? "");

/**
 * What the Host itself tells the person: a round it closed after an interruption, history it held back, a message from another
 * conversation, another conversation given priority over shared files, a changed plan, the browser given back, that the round was told it
 * keeps repeating itself, or was reminded of something it did. Every page words these.
 */
export const AGENT_HOST_NOTICES = ["recovered", "history-omitted", "session-message", "session-priority", "plan-updated", "repeat", "execution-reminder"] as const;
export type AgentHostNotice = typeof AGENT_HOST_NOTICES[number];
export const isAgentHostNotice = (notice: AgentPeerNotice | AgentPlatformNotice | undefined): notice is AgentHostNotice =>
  (AGENT_HOST_NOTICES as readonly string[]).includes(notice ?? "");

/**
 * What a note the Host gave the model says to people: which note it was and its facts, kept by the Host when it sends the note. The
 * wording, the fenced data and the ids the model reads are never part of a run's record.
 */
export type AgentHostNoteFacts =
  | { readonly notice: "review-declined" | "plan-updated" | "host-note" }
  | { readonly notice: "session-message" | "session-priority"; readonly other_session?: { readonly title: string } };

export type AgentRecoveredOperationOutcome = "completed" | "failed" | "not-dispatched" | "unknown";

const RECOVERED_OPERATION_KEYS = {
  completed: "common.agent.recovered.operation.completed",
  failed: "common.agent.recovered.operation.failed",
  "not-dispatched": "common.agent.recovered.operation.not-dispatched",
  unknown: "common.agent.recovered.operation.unknown",
} as const satisfies Record<AgentRecoveredOperationOutcome, string>;

const REPEAT_KEYS = {
  "repeated-errors": "common.agent.note.repeated-errors",
  "repeated-calls": "common.agent.note.repeated-calls",
  "repeated-text": "common.agent.note.repeated-text",
} as const satisfies Record<NonNullable<AgentTurnView["repeat"]>["kind"], string>;

const UNSETTLED_CHECK_KEYS = {
  failed: "common.agent.note.unsettled-check-failed",
  "not-run": "common.agent.note.unsettled-check-not-run",
  stale: "common.agent.note.unsettled-check-stale",
} as const;

/**
 * A Host notice in words (decision 97), read with the page's own reader of platform words; undefined for any other turn. A recovered
 * round says it ended, then one line per operation the runtime settled, its own summary in a slot; held-back history says how many parts;
 * a message or a priority names the other conversation as it was called then, or says only that there is one when it had no title yet.
 */
export function agentHostNoticeText(turn: Pick<AgentTurnView, "notice" | "recovered" | "history" | "other_session" | "repeat" | "reminder">,
  read: (key: string, args?: Record<string, string | number>) => string): string | undefined {
  if (turn.notice === "recovered") return [read("common.agent.recovered.notice"),
    ...(turn.recovered?.operations ?? []).map(operation => read(RECOVERED_OPERATION_KEYS[operation.outcome], { summary: operation.summary }))].join("\n");
  if (turn.notice === "history-omitted") return read("common.agent.history.omitted", { count: turn.history?.omitted ?? 0 });
  if (turn.notice === "session-message") return turn.other_session ? read("common.agent.note.session-message", { ...turn.other_session }) : read("common.agent.note.session-message-untitled");
  if (turn.notice === "session-priority") return turn.other_session ? read("common.agent.note.session-priority", { ...turn.other_session }) : read("common.agent.note.session-priority-untitled");
  if (turn.notice === "plan-updated") return read("common.agent.note.plan-updated");
  if (turn.notice === "repeat") return turn.repeat && read(REPEAT_KEYS[turn.repeat.kind], { count: turn.repeat.count });
  if (turn.notice === "execution-reminder" && turn.reminder) {
    const { reminder } = turn;
    if (reminder.kind === "living-document") return read("common.agent.note.reminder-document", { path: reminder.path, count: reminder.appends });
    if (reminder.kind === "unsettled") return [read("common.agent.note.unsettled"), ...reminder.items.map(item => item.what === "unchecked" ? read("common.agent.note.unsettled-unchecked")
      : item.what === "command" ? read("common.agent.note.unsettled-command", { command: item.command }) : read(UNSETTLED_CHECK_KEYS[item.state], { name: item.name })), ...(reminder.more ? [read("common.agent.note.unsettled-more", { count: reminder.more })] : [])].join("\n");
    if (reminder.kind === "second-look") return read("common.agent.note.second-look", { count: reminder.findings });
    if (reminder.kind === "macro") return read("common.agent.note.reminder-structure", { path: reminder.changes[0]?.path ?? "" });
    const [first = "", ...more] = reminder.new_modules;
    return more.length ? read("common.agent.note.reminder-places", { path: first, count: more.length }) : read("common.agent.note.reminder-place", { path: first });
  }
  return undefined;
}

export interface AgentTurnView {
  turn_id: string;
  kind: AgentTurnKind;
  text: string;
  /**
   * Localized presentation for an empty notice only; never authorship, authority or a model instruction. `review-declined`: the model was told
   * of a refusal; the Host's own notices (`AGENT_HOST_NOTICES`, with `recovered`, `history`, `other_session`, `repeat` or `reminder`) are worded
   * through `agentHostNoticeText`; `host-note`: a note to the model with nothing for people.
   */
  notice?: AgentPeerNotice | AgentPlatformNotice;
  /** With `notice: "repeat"`: what repeated and how many times in a row, as the runtime counted it. No tool name or arguments. */
  repeat?: { kind: "repeated-errors" | "repeated-calls" | "repeated-text"; count: number };
  /** With `notice: "execution-reminder"`: which reminder and the Host's facts it was given on; its English wording is not repeated here. */
  reminder?: import("./agent-execution-reminders.js").AgentExecutionReminderFacts;
  /** With `notice: "recovered"`: the operations of the interrupted round as they stood when it was closed, each with its own summary. */
  recovered?: { operations: ReadonlyArray<{ summary: string; outcome: AgentRecoveredOperationOutcome }> };
  /** With `notice: "history-omitted"`: how many parts of the earlier background could not be traced to their source and were not sent. */
  history?: { omitted: number };
  /** With `notice: "session-message"` or `"session-priority"`: the other conversation, by its title when the note was given; absent when it had none. */
  other_session?: { title: string };
  /** An empty update from the recipient session itself, verified against the original envelope. */
  self_update?: true;
  /** This notice is a verified report for a subagent activity in this run. Its text is the original report. */
  report_for?: string;
  /** Observation time; null when the original replay has no recorded time. */
  at: string | null;
  /** Relative presentation order within this Run, reconstructed from its events. */
  sequence?: number;
  /** Run-owned supplemental input and its receipt, from the run's ledger. */
  steer?: import("./agent-inputs.js").AgentTurnSteer;
  /** Only on an answer to a question of an earlier round: what the person wrote of it themselves, none of it where they picked. `text` is the whole answer. */
  said?: readonly import("./agent-interaction.js").AgentSaidAnswer[];
  /** Beside `said`: the options of it the person picked. */
  picked?: readonly string[];
}

export type AgentToolActivityState = "started" | "completed" | "failed" | "unknown";

/** What came of a `compaction` step, which writes summaries of a round's earlier work, so each page words it from `common.agent.compaction.*` (decision 97). */
export type AgentCompactionOutcome = "started" | "updated" | "skipped" | "cancelled" | "failed";

export interface AgentCompactionActivity {
  readonly outcome: AgentCompactionOutcome;
  /** Present when `outcome === "updated"` and the runtime reported how many earlier context entries the snapshot replaced. */
  readonly replaced?: number;
}

/**
 * What sort of thing a step did, declared by the Agent Host's tool catalog for each tool it offers. For any question a kind answers,
 * readers sort steps by it rather than by a list of tool names. Absent for a tool the catalog does not list (a capability's own `act__…` tool, an MCP tool, a round
 * extension's tool) and for a step the Host records itself (`reasoning`, `compaction`, `subagent`, …): such a step is read by its name.
 */
export const AGENT_ACTIVITY_KINDS = [
  "file-read", "file-change", "command", "command-output", "command-stop", "tool-lookup", "context", "capability-lookup", "capability-read",
  "capability-change", "suggest", "ask", "board", "plan-step", "subagent", "message", "delegate", "memory", "result", "mcp-resource", "surface",
] as const;
export type AgentActivityKind = typeof AGENT_ACTIVITY_KINDS[number];

/**
 * What a capability is called for people: its action's title and its provider's, as the Host found them when a step used it, with the keys
 * they are read by. A page that asks for the run gets both titles in its reader's language.
 */
export interface AgentCapabilityWords extends Pick<ActionMetadata, "title" | "title_text"> {
  readonly provider: Pick<ActionProvider, "provider_id" | "kind" | "title" | "title_text" | "title_args" | "text_prefix" | "plugin_id">;
}

/** A run's capability steps as one person reads them, and the same two titles for a change that is taken back. */
export interface CapabilityStepReader {
  (activity: readonly AgentToolActivity[]): readonly AgentToolActivity[];
  titles(id: string, capability: AgentCapabilityWords): AgentCapabilityWords;
}

/** A capability read, changed or offered as a button: such a step is named by its capability, never by an id. */
const CAPABILITY_STEPS: ReadonlySet<AgentActivityKind | undefined> = /* @__PURE__ */ new Set<AgentActivityKind>(["capability-read", "capability-change", "suggest"]);

/** The capability a step is about, as people know it: empty while the Host does not know the capability; undefined for any other step. */
export function capabilityStepName({ activity_kind, capability }: Pick<AgentToolActivity, "activity_kind" | "capability">): string | undefined {
  return CAPABILITY_STEPS.has(activity_kind) ? capability ? `${capability.provider.title} · ${capability.title}` : "" : undefined;
}

const MISWRITTEN = /* @__PURE__ */ new Set<string | undefined>(["TOOL_ARGUMENTS_INVALID", "actions.input_invalid"]);
/** A call turned away before its owner heard of it, because its input was not in the tool's or the action's form: nothing was done or refused, and the model writes it again.
 * What an owner itself refuses is a failure, whatever kind it gives it. */
export const isMiswrittenCall = ({ error_code }: Pick<AgentToolActivity, "error_code">): boolean => MISWRITTEN.has(error_code);

/** A change of the AI's that the person can take back: `agent.conversation.undo` does, on their press. `what`: the thing it was done to, by its title. `detail`: why that did not work, in their words. */
export interface AgentStepUndo { readonly undo_id: string; readonly title: string; readonly what?: string; readonly state: "available" | "undone" | "failed"; readonly detail?: string }
export const AGENT_STEP_UNDO_SCHEMA = { type: "object", required: ["undo_id", "title", "state"], properties: { undo_id: { type: "string", minLength: 1 }, title: { type: "string" }, what: { type: "string" }, state: { enum: ["available", "undone", "failed"] }, detail: { type: "string" } } } as const;

export interface AgentStepLooked { readonly words?: string; readonly count: number; readonly ids: readonly string[] }
export interface AgentToolActivity {
  /** The exact attempt that started this child step, which may outlive this round. */
  child_run?: AgentRunRef;
  /** Frozen material identified by a successful content read. */
  read_material_id?: string;
  /** Text of the conversation the step read, by the list of the round that offered it (`AgentTextMaterial.listed_texts`): it came with an earlier round, not with this one. */
  read_listed?: import("./agent-host-start.js").AgentListedText;
  /** Exact completed attempts returned to this run by its delegation tools. */
  read_delegated_runs?: readonly string[];
  call_id: string;
  name: string;
  /** From the tool catalog, written once by the platform when the step is recorded. */
  activity_kind?: AgentActivityKind;
  /** Provider named in the structured capability call. A display hint only, never a grant. */
  provider_id?: string;
  /** The capability of a capability step, for people. Absent when nothing by that identity was there to call. */
  capability?: AgentCapabilityWords;
  /** The object a capability step was asked to act on (`actionInputSubject`), kept by the platform for one that was declined or failed too. */
  subject?: { readonly kind: string; readonly id: string };
  /** What a search looked for and what it answered with (`ActionMetadata.result_items.words`): how many, and the first of them by their ids. Never their words. */
  looked?: AgentStepLooked;
  /** Safe target summary (path, command, query). Never raw credentials. */
  target: string;
  /** Run-local file identity for `file-change` steps, matching `turn_changes[].files[].file_number` without exposing unredacted paths. */
  file_number?: number;
  /** The round used its desktop surface for this activity. */
  surface?: "desktop";
  state: AgentToolActivityState;
  /**
   * What is known since of this write, whose outcome nobody knew as its round ended: what the person said of it, whichever card they answered on, or, of a call
   * that hands work out, what the board says (`by`), which nobody was asked about. Every page reads it here.
   */
  settled?: { readonly outcome: "completed" | "failed"; readonly at: string; readonly by?: "board" };
  /** What this step changed that the person can take back, or has; of a step that started a sub-task, what that changed. Given as the round is read, never kept with it. */
  undos?: readonly AgentStepUndo[];
  summary: string;
  /** The action owner's structured failure kind, recorded with the code, never extracted from the receipt's text. */
  error_kind?: import("../platform/action-errors-and-client.js").ActionErrorKind;
  /**
   * For an input its contract refused, which fields broke which rule (at most three), as the platform's validator recorded them: `path` is
   * the JSON pointer into the input (`/` is the whole input; a path can name a key the person typed), `rule` the schema keyword. Never
   * a value, never read from the step's text.
   */
  error_fields?: readonly { readonly path: string; readonly rule: string }[];
  /** Why a tool did not run, recorded by its owner or original approval receipt. */
  failure_reason?: "declined" | "not-authorized" | "interrupted" | "unavailable";
  /** The verified command receipt's end. Absent: no receipt can be read, it still runs, or it was `cut_off`. */
  command_end?: number | "cancelled" | "timed-out" | "signal";
  /** A command left in the background that has gone since, with the Host that ran it: how it ended is not known. */
  cut_off?: true;
  /** Original answers or selected labels grouped by question (decision 91). Only from a successful ask-user receipt. */
  answered_by_parent?: true;
  answers?: readonly { question_id?: string; values: readonly string[] }[];
  /** Of those answers, what the person wrote themselves, where the Host heard it from them. */
  said?: readonly import("./agent-interaction.js").AgentSaidAnswer[];
  /** And the options the person picked, where the Host heard those from them too. */
  picked?: readonly string[];
  /** Execution preview, bounded independently of the person's input (L5-16). */
  output?: string;
  output_truncated?: boolean;
  /** On a display copy only: lines of output left out because the surface never shows them. */
  output_hidden_lines?: number;
  /** Last observation time; null when absent from the original replay. */
  at: string | null;
  /** Position of the original call; a result updates it without moving it. */
  sequence?: number;
  /**
   * For a step that failed or whose outcome is unknown: the code it failed with, recorded when its result came in. The runtime's
   * own code (`EFFECT_NOT_AUTHORIZED`, `TOOL_INTERRUPTED`, …), or, for a refusal the Host raised that crossed the runtime, the
   * platform or owner code it carried (`assistant.action_revoked`, `actions.input_invalid`, `sessions.project_ai_read_off`, …).
   * Readers decide by this and `ended_by`, never by the wording of `summary` or `output`.
   */
  error_code?: string;
  /**
   * How a step that never ran ended, when that is known: `person-declined` — the person declined it on its confirmation;
   * `round-ended` — the round ended while it still waited for their approval.
   */
  ended_by?: AgentToolActivityEnd;
  /**
   * With `name: "compaction"`: structured facts of that compaction so pages word it in the viewer's language
   * from `common.agent.compaction.*` (decision 97), never pre-localized into `target`, `summary` or `output`.
   */
  compaction?: AgentCompactionActivity;
}

export type AgentToolActivityEnd = "person-declined" | "round-ended";

export interface AgentTokenCount {
  input: number;
  output: number;
  cached_input?: number;
  cache_creation?: number;
  reasoning?: number;
}

/** Partial values are known subtotals; estimated values are not provider bills. */
export type AgentUsageCoverage = "unknown" | "reported" | "estimated" | "partial" | "partial-estimated";

export const AGENT_USAGE_COVERAGE_FIELDS = ["input", "output", "cached_input", "cache_creation", "cost_usd"] as const;
export type AgentUsageCoverageField = typeof AGENT_USAGE_COVERAGE_FIELDS[number];

/** R8 protocol catalog for missing or incomplete usage receipts. */
export const AGENT_USAGE_UNAVAILABLE_CODES = ["unreported", "partial", "estimated", "interrupted"] as const;

export interface AgentRunUsage {
  /** These totals include attributed calls; incomplete operations may lack final receipts. */
  compaction?: { recorded_calls: number; incomplete: boolean };
  tokens: AgentTokenCount;
  cost_usd?: number;
  /** Costs reported in CNY stay separate from USD and are never converted or combined. */
  cost_cny?: number;
  /** Per-field provenance; absent when the runtime reports none. Unknown numeric placeholders must not be displayed. */
  coverage?: Record<AgentUsageCoverageField, AgentUsageCoverage>;
  /** Missing, interrupted or estimated scope; known subtotals remain readable with this warning. */
  unavailable_reason?: typeof AGENT_USAGE_UNAVAILABLE_CODES[number];
  /**
   * How much of the model's window the latest main call used: its whole prompt as the provider counted it (cached
   * parts included). Absent until a call is recorded; compaction calls never count.
   */
  context?: { tokens: number; coverage: AgentUsageCoverage };
}

/**
 * Provenance of one usage field as a round reported it. Missing, non-finite or negative numbers are always `"unknown"`.
 * When per-field `coverage` is absent, a runtime that set `unavailable_reason` cannot separate placeholders from reported
 * values, so the field stays `"unknown"`; otherwise a finite non-negative value was reported in full (`"reported"`).
 */
export function agentUsageFieldCoverage(
  usage: Pick<AgentRunUsage, "tokens" | "cost_usd" | "coverage" | "unavailable_reason"> | undefined,
  field: AgentUsageCoverageField,
): AgentUsageCoverage {
  if (!usage) return "unknown";
  const value = field === "cost_usd" ? usage.cost_usd : usage.tokens[field];
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "unknown";
  return usage.coverage?.[field] ?? (usage.unavailable_reason !== undefined ? "unknown" : "reported");
}

/**
 * Aggregate coverage of a sum from its contributing entries: all `"unknown"` (or empty) stays `"unknown"`, any gap turns
 * known totals into `"partial"` or `"partial-estimated"`, and complete totals stay `"estimated"` or `"reported"`.
 */
export function combineAgentUsageCoverage(sources: Iterable<AgentUsageCoverage>): AgentUsageCoverage {
  let known = false, missing = false, estimated = false;
  for (const source of sources) {
    if (source === "unknown") { missing = true; continue; }
    known = true;
    if (source === "partial" || source === "partial-estimated") missing = true;
    if (source === "estimated" || source === "partial-estimated") estimated = true;
  }
  return !known ? "unknown" : missing ? (estimated ? "partial-estimated" : "partial") : estimated ? "estimated" : "reported";
}

export interface AgentCommandOutputRef {
  call_id: string;
  /** The run that produced it: a call id is only unique within its run. */
  run_id: string;
}

export interface AgentCommandOutput {
  ref: AgentCommandOutputRef;
  command: string;
  exit_code: number | null;
  stdout: string;
  stderr: string;
  truncated: boolean;
  timed_out?: boolean;
  cancelled?: boolean;
  stop_reason?: "cancelled" | "timed-out";
}

/** Which commands of one round the caller asks about (`agent.evidence.check`); the session is the caller's own, never an input. */
export interface AgentEvidenceCheckRequest {
  run_id: string;
  command_call_ids: string[];
}

/**
 * What the Agent Host itself recorded of those commands, for an owner elsewhere (a Goal's requirement) to weigh. Facts only, no
 * output text: whether each has a receipt and how it ended, and whether the round wrote a file after it ran.
 */
export interface AgentEvidenceCheck {
  /** The plugin whose installation owns the session, and the round asked about. */
  owner_plugin_id: string;
  run: AgentRunRef;
  commands: Array<{
    call_id: string;
    /** False when the round kept no receipt under this id (never run, refused, or not this round's): the rest is then unknown. */
    recorded: boolean;
    exit_code: number | null;
    timed_out: boolean;
    cancelled: boolean;
    /** The round finished a write, or recorded a file change, after this command was called: what it checked may not be what was left. */
    changed_after: boolean;
  }>;
}

/**
 * A model call the runtime is about to try again: the wall-clock time it will (`until`), the attempt that failed and why —
 * the provider limited the rate, was unavailable after the request went out, or the request was never sent. The page counts
 * down to `until`; it never retries on its own.
 */
export interface AgentRetryWait {
  until: string;
  reason: "rate-limited" | "unavailable" | "not-sent";
  attempt: number;
}

/** One Skill a Run read from the catalog, by body or declared resource: the exact reference and the name it had then. */
export interface AgentRunSkillRead {
  ref: import("./agent-definitions.js").SkillSelection;
  name: string;
  /** The tool call that read it. */
  call_id: string;
  /** The round's catalog handle it was read by (`s1`…`sN`, numbered in catalog order); absent when the call named the Skill itself. */
  handle?: string;
}

/**
 * A picture of a page the round took for the person (`surface-observe` with `screenshot`, in the side-panel browser), password, card and
 * one-time-code fields covered. The view says that there is one; its bytes are the person's alone to read back (`AgentRuntimeAdapter.readPicture`):
 * no action, other Agent or other plugin is handed them, and they go when the conversation is deleted. The round's own model was shown
 * it with that step if it reads pictures.
 */
export interface AgentRunPicture {
  readonly picture_id: string;
  /** The step it was taken in (`AgentToolActivity.call_id`). */
  readonly call_id: string;
  readonly media_type: string;
  /** The site it shows, as its address begins (scheme and host). Absent for a page on no site. */
  readonly site?: string;
  /** How wide the page was laid out for it, when the AI chose that: pictures of the same `page` and width show one thing at different times. */
  readonly view?: import("./ui-surfaces.js").HostSurfaceShot;
  readonly at: string;
}

/** Where a plugin's page reads one of its rounds' pictures: `?runtime=&session=&run=&picture=`, answered `{ media_type, data }` in base64. */
export const PLUGIN_RUN_PICTURE_PATH = "/api/host/plugin-run-picture";

/** A round as another plugin may be told of it, the one that handed the work over included: without the pictures and what the person has switched off, which are the person's. */
export function agentRunForOthers({ pictures: _pictures, no_browser: _switch, ...view }: AgentRunView): AgentRunView {
  return view;
}

/** What kept the side panel's browser from a round and is the person's to change: the network off, the plugin's leave for the panel taken back, or AI's use of the browser turned off. */
export const AGENT_NO_BROWSER = ["network", "plugin", "ai"] as const;
export type AgentNoBrowser = typeof AGENT_NO_BROWSER[number];

export interface AgentSurfaceWait {
  readonly surface: import("./ui-surfaces.js").HostSurfaceKind;
  readonly for: import("./ui-surfaces.js").HostSurfaceWait;
}

export interface AgentRunView {
  /** Accepted arguments of this round's latest result submission. A later failed submission clears it. */
  submitted_result?: Record<string, unknown>;
  /** The spaces this Run's memory reads were bound to; absent means it reads no memory. */
  readonly memory_spaces?: readonly string[];
  readonly memory_scene?: string;
  /** Memories an earlier round of the conversation opened and this one was only given again: it did not look at them. */
  readonly memory_carried?: readonly string[];
  /** Canonical original input read from its existing Session attempt; absent when no source was recorded. */
  original_input?: import("./agent-inputs.js").AgentOriginalInput;
  step_board?: AgentStepBoard;
  step_board_error?: string;
  ref: AgentRunRef;
  phase: AgentRunPhase;
  /** Why a stopped Run stopped, without reading the person's language: "person" for the person's stop, "host" for the Host,
   *  a guardrail or the runtime. Absent while the Run has not stopped. */
  readonly error_code?: string;
  readonly stop_reason_code?: "person" | "host";
  frozen: AgentFrozenStart;
  turns: AgentTurnView[];
  activity: AgentToolActivity[];
  /** Live drafts, keyed by model call and index. Only a committed tool call starts an activity. */
  tool_previews?: readonly { model_call_id?: string; index: number; call_id?: string; name: string;
    phase: "started" | "receiving" | "ready"; bytes: number; target?: string }[];
  /** The latest foreground output sample. A command receipt is separate and survives a restart. */
  command_preview?: { call_id: string; command_id: string; bytes: number; tail: readonly string[] };
  /** The pictures the round took for the person, oldest first. Absent while there are none. */
  pictures?: readonly AgentRunPicture[];
  /** What the round's next look at the page or the computer waits for. Absent while it waits for nothing; the round stays `running`, and stopping it or writing to it acts at once. */
  surface_wait?: AgentSurfaceWait;
  /** Why the round began without the side panel's browser, when that is the person's to change. Absent when it had it, or when nothing they switch would have given it. */
  no_browser?: AgentNoBrowser;
  /** What the person's checks came to in this round. Absent while none ran and none waits to be looked at. */
  checks?: import("./agent-host-checks.js").AgentRoundChecks;
  /** What the conversation's work had come to before this round, as far as it bears on the commands of this one: whose a failure is turns on it. Absent: not known. */
  before?: import("./agent-round-trail.js").WorkBefore;
  /** What another AI found as it looked over the work that ended with this round, or is finding. Absent: nobody looked. */
  second_look?: import("./agent-second-look.js").AgentSecondLook;
  /** References to durable command facts, not inferred from assistant text. */
  command_outputs?: AgentCommandOutputRef[];
  usage: AgentRunUsage;
  /**
   * Questions this Run is stopped on. Empty while it is running.
   *
   * The phase alone was not enough: a surface could see `awaiting-input` but
   * had no way to show what was being asked, so the Run stalled with the user
   * unable to act.
   */
  awaiting_input: readonly AgentPendingQuestion[];
  /** Content-free reason when the Run stopped, failed or needs reconciliation. */
  stop_reason?: string;
  /** What kind of end `stop_reason` describes, when the Host knows it from a code or event rather than from words. */
  stop_category?: AgentStopCategory;
  /** With `stop_category` `model-failed`: why the provider failed the model call, as for a single call (`model_provider.<reason>`). */
  model_failure?: ModelProviderCheckReason;
  /** What the Run took from memory at its start (references only), when it was given memory. */
  memory_recalled?: AgentMemoryRecallFact;
  /**
   * Files this Run really wrote, turn by turn, as the runtime computed them from its write receipts (never from what
   * the model said). A turn that only read has no entry. Absent until a turn writes, or empty when a completed
   * Run's write calls changed nothing.
   */
  turn_changes?: readonly AgentTurnChanges[];
  /**
   * Present while the Run sleeps on its own until this time and then goes on by itself. It stays `running`: stop and
   * cancel act at once, an added instruction waits for it to wake. The wait counts against its time budget.
   */
  sleeping_until?: string;
  /** While a model call waits to try again (the runtime's `retry-waiting`): when, and why. Gone once a call answers or the Run ends. */
  retry_wait?: AgentRetryWait;
  /**
   * The person switched this Run's model: `now` is where its calls go since (`frozen.model_id` stays the start), and
   * `requested` one asked for that takes effect at the next model call. Context tidying keeps the start model.
   */
  model_switch?: { now?: string; now_provider_id?: string; requested?: string; requested_provider_id?: string };
  /**
   * What this Run suggested to the person from its own frozen actions (`role.host_tools` grants `suggest-action`), in
   * the order it suggested them. Each is the Host's record, checked against the action as it was then; nothing ran.
   * The caller that shows them owns what becomes of each (specs/ai-interaction-experience D25). Absent: none.
   */
  offers?: readonly AgentRunOffer[];
  /**
   * The Skills read through `skills.body.read` or `skills.resource.read` in this Run, once each in order of first use. This is the
   * Host's record from the Run's own events, never from what the model said. Which of them the person named is the frozen
   * `skills[].named` (or the caller's own record of the round); the rest the AI picked (SKL-11). Absent: none.
   */
  skill_reads?: readonly AgentRunSkillRead[];
  started_at: string;
  ended_at: string | null;
}

/** What one turn of a Run wrote: each file's size, the SHA-256 of its bytes on disk, and the checkpoint before it. */
export interface AgentTurnChanges {
  /** The runtime's turn number within the Run, from 0. */
  turn: number;
  /** Position among this Run's visible entries. */
  sequence: number;
  at: string | null;
  /** display_path matches the safe activity target. In a redacted export, file_number preserves which writes
   * were to the same file within this run without revealing the original names. */
  files: ReadonlyArray<{ path: string; display_path?: string; file_number?: number; byte_length: number; digest: string; checkpoint_id: string }>;
}

export interface AgentSessionView {
  /** A manual rewind is in progress or has an unresolved execution outcome. */
  checkpoint_busy?: boolean;
  /** Persisted work exists but is not safe to continue automatically. */
  recovery?: { required: true; reason: string };
  /**
   * A write in this conversation's tree was sent and its answer never came. Nothing more is written or handed out in the whole tree until the
   * person says whether it happened (`AgentReviewReceipt.holds_session`); rounds that look and answer go on.
   */
  unsettled_write?: true;
  /** The same of something that works for this conversation: a part it handed out, or work its AI asked a plugin for. It is held as well, and its page asks. */
  unsettled_below?: true;
  owner: AgentSessionOwner;
  session: AgentSessionRef;
  title: string;
  /** The session this one took its conversation over from: the conversation's earlier rounds are there. */
  continues?: AgentSessionRef;
  /** The conversation this one branched off, and the round it branched after when it was not the latest. */
  forked_from?: import("./agent-conversations.js").AgentForkOrigin;
  runs: AgentRunRef[];
  latest_run: AgentRunView | null;
  /** What compacting it between its rounds came to. Absent: it never was. */
  compactions?: import("./agent-conversations.js").AgentConversationCompactions;
  /** It is being compacted now, with no round running. */
  compacting?: true;
  /** An ask to compact it that outlived its latest round came to nothing: everything earlier is still there. */
  compact_missed?: true;
  /**
   * Supplements waiting for the next round, read only while no round is live (ended, or stopped for checking) (specs/ai-input-receipts
   * D31). Absent: not read this time, so nothing is known; `[]`: read, and none wait.
   */
  queued_inputs?: import("./agent-inputs.js").AgentQueuedInput[];
}

/** Routed attachments and long supplements can arrive on the app channel. Only the Host's
 * original establishes personal authorship there. Never reclassify an ordinary host note. */
export function personalSupplement(turn: AgentRunView["turns"][number]): string | undefined {
  const input = turn.steer;
  if (!input || turn.kind !== "user" && turn.kind !== "notice") return undefined;
  if (input.original?.source === "person") return input.original.text;
  return turn.kind === "user" && (input.source === undefined || input.source === "person") ? turn.text : undefined;
}

/**
 * A conversation's rounds as one run of messages, oldest first. What the person told it is theirs, once, also when later rounds go on from those
 * words. What a round was handed otherwise is said by nobody in it (`notice`), also where nothing says whose words they are: only the record of
 * the person's own (`original_input`) makes words theirs. A round it went on with by itself opens with neither.
 */
export function agentRoundMessages(rounds: readonly (AgentRunView | AgentSavedHistoryRun)[]): Array<AgentTurnView & { run: AgentRunRef }> {
  const said = new Set<string>();
  return rounds.flatMap(round => {
    const opening = round.turns.find(turn => turn.kind === "user" && !turn.steer);
    return round.turns.flatMap((turn): Array<AgentTurnView & { run: AgentRunRef }> => {
      const at = { ...turn, turn_id: `${round.ref.run_id}:${turn.turn_id}`, run: round.ref };
      if (turn.kind === "system") return [];
      const supplement = personalSupplement(turn);
      if (supplement !== undefined) return [{ ...at, kind: "user", text: supplement }];
      if (turn !== opening) return [turn.steer?.original ? { ...at, text: turn.steer.original.text } : at];
      // The passive projection has already replaced the opening with the person's words, if any.
      if ("requested" in round) return round.requested ? [at] : [];
      const { original_input: given, frozen } = round;
      if (!given) return frozen.continued_from ? [] : [{ ...at, kind: "notice" }];
      if (said.has(given.ref.input_id)) return [];
      said.add(given.ref.input_id);
      return [{ ...at, kind: given.written_by === "person" ? "user" : "notice", text: given.text }];
    });
  });
}

/** A session's place among its conversation's: its own rounds, and where the earlier ones are. */
export type AgentConversationPart = Pick<AgentSessionView, "continues" | "forked_from" | "runs">;

/**
 * A conversation's rounds, oldest first, each under the session it was run in, which is where it is read: this session's (up to round `through`), and
 * before them those of the session it took over from, or of the conversation it branched off up to the last one it carried over.
 */
export async function agentConversationRounds({ continues, forked_from, runs }: AgentConversationPart, readSession: (session: AgentSessionRef) => Promise<AgentConversationPart>, through?: string): Promise<AgentRunRef[]> {
  const upto = through === undefined ? runs.length : runs.findIndex(run => run.run_id === through) + 1, further = upto ? undefined : through;
  const earlier = continues ? await agentConversationRounds(await readSession(continues), readSession, further)
    : forked_from?.run ? await agentConversationRounds(await readSession(forked_from.session), readSession, further ?? forked_from.run.run_id) : [];
  return [...earlier, ...runs.slice(0, upto)];
}

/** Where a session stands, without its rounds: enough for a directory of many sessions. */
export interface AgentSessionStatus {
  session_id: string;
  /** The latest round's phase; null before the first round. */
  latest_phase: AgentRunPhase | null;
  /** Persisted work exists but is not safe to continue automatically. */
  recovery: boolean;
  /** As `AgentSessionView.unsettled_write` and `unsettled_below`. */
  unsettled_write?: true;
  unsettled_below?: true;
  checkpoint_busy: boolean;
  /** Unfinished steps on the session's latest unfinished plan graph, by who holds them; absent when there are none. */
  steps?: { mine: number; subtasks: number; unowned: number };
  /** The rounds the platform started (`AgentFrozenStart.goes_on`), oldest first: a plugin that keeps something of each round itself takes in here those it has not got, however late it looks. */
  goes_on_runs?: string[];
  /** As `AgentSessionView.forked_from`: a page that lists conversations says which one branched off which. */
  forked_from?: import("./agent-conversations.js").AgentForkOrigin;
}

/** One of a plugin's own conversations in the list of them. `state`: where the whole of it stands (`WORK_EXECUTOR_SESSION_STATES`), not only its latest round. */
export interface AgentSessionListed {
  session_id: string;
  title: string;
  /** Null when this one could not be read: `error` says why. It is there all the same. */
  state: import("../platform/work-schedule-types.js").WorkExecutorSessionState | null;
  error?: string;
  /** When anything of it was last saved. */
  changed_at: string;
  /** The person put it away. */
  archived?: true;
}
/** The newest change first. `incomplete`: records on this computer could not be read, and one of the caller's may be among them; never told as if there were none. */
export interface AgentSessionList { sessions: AgentSessionListed[]; incomplete?: true }

/**
 * One round of a saved conversation as another device reads it: read from the same events by the same projection as a round of its own,
 * with nothing that could act on it. No execution handles, grants, folders or setup.
 */
export interface AgentSavedHistoryRun extends Pick<AgentRunView, "ref" | "phase" | "started_at" | "ended_at" | "turns" | "activity" | "before" | "error_code" | "stop_reason" | "stop_category" | "model_failure" | "turn_changes"> {
  /** The opening turn holds the person's own words. False: the round was not opened by words of theirs, and that turn is empty. */
  readonly requested: boolean;
  /** What the person sent the round with, by name; what is in them is for the model and is not in a transcript, nor is what the platform or a plugin added. */
  readonly materials: readonly { readonly material_id: string; readonly title?: string }[];
  /** What the person's checks came to, without what they wrote. */
  readonly checks?: import("./agent-host-checks.js").AgentRoundChecks;
  /** What another AI found in its work. Only in a branch on this device: a copy on another one is without it. */
  readonly second_look?: import("./agent-second-look.js").AgentSecondLook;
}
/** A passive, portable view of canonical saved SDK history. */
export interface AgentSavedHistoryView { runs: AgentSavedHistoryRun[] }

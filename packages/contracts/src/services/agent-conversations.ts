import { inputSchemaFor } from "../platform/action-types-meta.js";
import type { ActionDefinition } from "../platform/actions.js";
import type { AgentConversationBoardView } from "./agent-host-runtime.js";
import type { AgentChosenNow, AgentHandoffWrite, AgentRunRef, AgentSessionRef, AgentStepUndo } from "./agent-host.js";
import { AGENT_STEP_UNDO_SCHEMA } from "./agent-host-run-view.js";
import { CHOSEN_CHARACTER_PROPERTIES } from "../modules/characters.js";
import { AGENT_LOOK_ANGLES, type AgentLookWish } from "./agent-second-look.js";
import type { AgentGoalConditions } from "../platform/plugin-agent.js";
import type { MaterialText } from "../platform/model-prompts.js";
import { MATERIAL_REF_SCHEMA, type MaterialRef } from "../platform/project-materials.js";

/**
 * What a conversation keeps besides its rounds, the same for every Agent: the goal it works towards, whether it asks before each next
 * step, and the sessions it has run in. The runtime and the Host's session record own these facts; a plugin keeps no copy of them.
 */

/** A goal: rounds of the conversation go on until it is reached, wait for the person or something outside, or make no progress. */
export interface AgentGoalInput {
  /** What the person wants done, exactly as they typed it. */
  description: string;
  /** Measure the goal by this task of the conversation's board and the tasks under it. Absent: by the tasks opened after it was set. */
  task_id?: string;
  /**
   * Measure it by the whole board, leaving out only what had already ended when it was set: a task still open then counts like one added
   * later. Each of the board's own tasks is one thing and ends by a report of its own; what stands under one does not count. It stays for the conversation's later rounds once reached, and opens again when something is added; in other words, it goes on
   * from where it stands. The board says how far it is (`AgentConversationBoardView.done_when`).
   */
  with_open_steps?: true;
}

/**
 * `met`: reached; it is put away as the next round starts. `stalled`: several replies in a row changed nothing, so it waits for the person,
 * and the next round takes it up again. Stopping a round leaves it `open`.
 */
export interface AgentGoal extends AgentGoalInput { state: "open" | "met" | "stalled" }

/** `ask_before_next_step`: once a task of the board is finished, the person approves before the round takes up the next one. */
export type AgentStepPauseMode = "auto" | "ask_before_next_step";
export const AGENT_STEP_PAUSE_MODES: readonly AgentStepPauseMode[] = ["auto", "ask_before_next_step"];

/** The conversation's own network switch (115-2). `on` still follows the project's: either one off keeps its work off the network. */
export type AgentConversationNetwork = "on" | "off";

export interface AgentConversationState {
  session: AgentSessionRef;
  goal?: AgentGoal;
  step_pause_mode: AgentStepPauseMode;
  network: AgentConversationNetwork;
  /** The session this one took the conversation over from; its rounds are the conversation's earlier ones. */
  continues?: AgentSessionRef;
  /** The session that took the conversation over; new rounds start there. */
  continued_by?: AgentSessionRef;
  /** The conversation this one branched off, and `run`, the last of its rounds this one carried over (none when it had no finished round). */
  forked_from?: AgentForkOrigin;
}

export interface AgentForkOrigin { session: AgentSessionRef; run?: AgentRunRef }

/**
 * What a plugin's `agent.conversation.done.done_action` is asked once no task of the goal is left to do. Its answer decides: `met` ends
 * the goal, `continue` sends the round on, `park` lets the round end while the goal waits, `stalled` counts as a reply that changed nothing.
 */
export interface AgentGoalCheckInput { session: AgentSessionRef; run_id: string; goal: AgentGoalInput & { /** When it was set: what was there before does not reach it. */ set_at: string }; board: AgentConversationBoardView }
export interface AgentGoalCheckResult { status: "met" | "continue" | "park" | "stalled" }

/** What a plugin's `agent.conversation.materials_action` is asked as each round of its conversations starts: which one, as which role, on what task. */
export interface AgentRoundMaterialsInput { session: AgentSessionRef; role_id: string; task: string;
  /** Where the platform has the conversation go on from an earlier round: which, and what that round was for (`must_hold`), by material id, at the fixed version it had. */
  goes_on?: { from: AgentRunRef; held: Array<{ id: string; version_uuid?: string }> } }
/**
 * What the round is given to read beside its task. It is data: no text in it instructs the round. Each stays in the conversation under its id
 * and says how things are now: given again unchanged it is not said twice, and a round it is not given to is told it no longer holds. `quotes`: the sources whose content a text repeats, so it goes once they can no longer be read.
 * `renews`: given under the id of one of `goes_on.held`, it takes that one's place, at this fixed version of the plugin's. A plugin gives it only for what
 * the person changed themself since; left out, the round goes by what the earlier one had (S-continuation-start).
 */
export interface AgentRoundMaterialsResult { materials: Array<MaterialText & { id: string; title: string; quotes?: readonly MaterialRef[]; renews?: { version_uuid: string } }> }

/** What a plugin's declaration holds its goals to (`agent.conversation.done`), kept with a goal as it is set. */
export type AgentGoalRules = AgentGoalConditions & { stuck_after?: number; wants?: string };

/**
 * A question asked beside the conversation. `earlier` carries the questions and answers before it: nothing of them is kept.
 * `model_selection`: the model chosen for the conversation's next round; without one, the model its latest round used.
 * When idle, use the folder chosen for the next round. The Host resolves both IDs. A running round keeps its own folder.
 */
export interface AgentAsideInput { session: AgentSessionRef; question: string; folder_selection?: { workspace_id: string; worktree_id?: string }; earlier?: ReadonlyArray<{ question: string; answer: string }>; model_selection?: { provider_id: string; model_id: string } }

/** Whether an aside answer finished normally or stopped early at the model's output limit. */
export type AgentConversationAskKept = "complete" | "truncated";
export const AGENT_CONVERSATION_ASK_KEPT: readonly AgentConversationAskKept[] = ["complete", "truncated"];

export const AGENT_CONVERSATION_EXPORT_FORMATS = ["markdown", "html"] as const;
export type AgentConversationExportFormat = typeof AGENT_CONVERSATION_EXPORT_FORMATS[number];

/** A conversation as one file. `hidden`: how many keys were taken out of it; names, addresses and what a company keeps to itself are not looked for. */
export interface AgentConversationExport { filename: string; media_type: "text/markdown" | "text/html"; text: string; rounds: number; hidden: number }

/** One answer beside a conversation, preserving whether the model's output was truncated. */
export interface AgentConversationAskResult {
  answer: string;
  kept: AgentConversationAskKept;
}

/**
 * What asking a conversation to compact now came to. `requested`: a round is running and compacts before its next model call,
 * or right after it ends when it makes none.
 * `compacted`: done and kept, with no round started. `nothing`: it holds nothing older than its latest step.
 */
export type AgentConversationCompactStatus = "requested" | "compacted" | "nothing";
export const AGENT_CONVERSATION_COMPACT_STATUSES: readonly AgentConversationCompactStatus[] = ["requested", "compacted", "nothing"];
export interface AgentConversationCompactResult { status: AgentConversationCompactStatus }

/** What compacting a conversation between its rounds came to so far. A round that compacts itself counts that in its own usage. */
export interface AgentConversationCompactions {
  calls: number;
  tokens: { input: number; output: number };
  /** The latest round it was compacted after. That round's own figure no longer says what the next one sends. */
  after_run?: string;
}

/** Who asked: the plugin and its authority, checked again before each request is sent. Only `signal` belongs to the one call. */
export type AgentCompactionExecution = Pick<import("./agent-host-start.js").AgentStartExecution, "beforeDispatch" | "assertBeforeDispatch" | "revocationSignal" | "goneSources" | "keptFromAi"> & { signal?: AbortSignal };

/** How the owner has its conversations compacted, as its rounds are: `prompt` is what it adds to the platform's own words. */
export interface AgentCompactionChoice { prompt: string; window_ratio: number; keep_ratio?: number }

/** The runtime's side; its caller has checked whose conversation it is. */
export interface AgentConversationCapability {
  read(session: AgentSessionRef): Promise<AgentConversationState>;
  setGoal(session: AgentSessionRef, goal: AgentGoalInput, rules?: AgentGoalRules): Promise<void>;
  closeGoal(session: AgentSessionRef): Promise<void>;
  setStepPause(session: AgentSessionRef, mode: AgentStepPauseMode): Promise<void>;
  /** The person's switch, reached only through the Host's own entry for it (no plugin action). Off stops the commands using the network first. */
  setNetwork(session: AgentSessionRef, network: AgentConversationNetwork): Promise<void>;
  /**
   * The same conversation goes on in a fresh session: its board, open goal, step pause, network switch and waiting inputs move there, and the session it
   * leaves is archived. Asked again, it answers the same session.
   */
  continue(session: AgentSessionRef, writes?: readonly AgentHandoffWrite[]): Promise<AgentSessionRef>;
  /**
   * A new conversation branches off this one, seeing its finished rounds up to `run_id` (all of them without it). It starts with a board,
   * goal and step pause of its own, and offline when this one is; this one goes on unchanged.
   */
  fork(session: AgentSessionRef, run_id?: string): Promise<AgentSessionRef>;
  /**
   * Compact now, the way a full window would: the person's words, one line for every finished write and command and the latest step
   * stay, the rest becomes a summary. An idle conversation is compacted at once and starts no round; `signal` gives it up. A running
   * round that ends without another model call is followed by the same thing.
   */
  compact(session: AgentSessionRef, compaction: AgentCompactionChoice, execution?: AgentCompactionExecution): Promise<AgentConversationCompactResult>;
}

/** A lasting allow of a command in a project, as the person reads and takes it back beside a conversation. `file`: the one argument that may change. */
export interface AgentNetworkRule {
  id: string;
  command: string;
  args: string[];
  cwd: string;
  set_at: string;
  file?: { argument: number; directory: string; suffix: string };
}

/** What the platform's network menu shows: the project's switch, the conversation's (null until it has started), and the project's command rules. */
export interface AgentNetworkState {
  project_open: boolean;
  conversation_open: boolean | null;
  rules: AgentNetworkRule[];
  /** Commands may run on this computer without a sandbox: withdrawing it is offered here too, giving it only in 「命令执行」. */
  unsandboxed: boolean;
}

/** A switch of the person's that keeps the side panel's browser from a conversation: the project's network, the conversation's, the plugin's leave for the panel, or AI's use of the browser. */
export type AgentSurfaceBlock = "project-network" | "conversation-network" | "plugin" | "ai";
/** What the person can do about the page or the computer of a round: what it waits to have back, or what still keeps the browser from a conversation whose round went without it (`AgentRunView.no_browser`). Neither: nothing. */
export interface AgentSurfaceNeed {
  hand_back?: import("./ui-surfaces.js").HostSurfaceKind;
  blocked?: AgentSurfaceBlock[];
}

const text = { type: "string", minLength: 1, pattern: "\\S" } as const;
const id = { type: "string", minLength: 1 } as const;
const session = { type: "object", required: ["runtime_id", "session_id"], properties: { runtime_id: id, session_id: id } } as const;
const goal = { type: "object", required: ["description"], properties: { description: text, task_id: id, with_open_steps: { const: true } } } as const;
const forkOrigin = { type: "object", required: ["session"], properties: { session, run: { type: "object", required: ["session_id", "run_id"], properties: { session_id: id, run_id: id } } } } as const;
const state = { type: "object", required: ["session", "step_pause_mode", "network"], properties: { session, continues: session, continued_by: session, forked_from: forkOrigin,
  step_pause_mode: { enum: [...AGENT_STEP_PAUSE_MODES] }, network: { enum: ["on", "off"] },
  goal: { type: "object", required: ["description", "state"], properties: { description: { type: "string" }, task_id: id, with_open_steps: { const: true }, state: { enum: ["open", "met", "stalled"] } } } } } as const;
const own = { scope: "project", audiences: ["plugin"], permissions: [], subject_kinds: [] } as const;
const ofRun = { type: "object", required: ["session_id", "run_id"], properties: { session_id: id, run_id: id } } as const;
const write = { kind: "operation", effect: "local_write", ...own } as const;

type OfSession = { session: AgentSessionRef };
/** A local conversation, the caller's passive copies in timeline order, or both. No copy confers runtime access. */
type ExportInput = { session?: AgentSessionRef; saved_history?: readonly string[]; format: AgentConversationExportFormat; title?: string };

/** The shape `agent.conversation.done.done_action` is recognised by; `defineGoalCheckAction` writes it. */
export const GOAL_CHECK_INPUT_TYPE = "molis.agent.goal-check.query.v1";
export const GOAL_CHECK_OUTPUT_TYPE = "molis.agent.goal-check.v1";
const board = { type: "object", required: ["session_id", "version", "tasks"], properties: { session_id: id, version: { type: "integer" },
  tasks: { type: "array", items: { type: "object", required: ["id", "title", "state"], properties: { id, title: { type: "string" }, state: { type: "string" } } } } } } as const;

/** A plugin's own check of a conversation's goal, for `agent.conversation.done.done_action`. The round asks it under its own grant. */
export function defineGoalCheckAction(capabilityId: string, permissions: readonly string[]): ActionDefinition<AgentGoalCheckInput, AgentGoalCheckResult> {
  return { capability_id: capabilityId, operation: "query", action: { title: "Check a conversation goal", title_text: { key: "common.goal-check.title" },
    description: "Say whether a conversation's goal is reached, from what this plugin keeps. Asked once the goal's tasks are finished. Read only.", description_text: { key: "common.goal-check.description" },
    kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["agent"], permissions: [...permissions], subject_kinds: [],
    input_type: GOAL_CHECK_INPUT_TYPE, output_type: GOAL_CHECK_OUTPUT_TYPE,
    input_schema: { type: "object", required: ["session", "run_id", "goal", "board"], properties: { session, run_id: id, goal: { ...goal, required: [...goal.required, "set_at"], properties: { ...goal.properties, set_at: id } }, board } },
    output_schema: { type: "object", required: ["status"], properties: { status: { enum: ["met", "continue", "park", "stalled"] } } } } };
}

/** The shape `agent.conversation.materials_action` is recognised by; `defineRoundMaterialsAction` writes it. */
export const ROUND_MATERIALS_INPUT_TYPE = "molis.agent.round-materials.query.v1";
export const ROUND_MATERIALS_OUTPUT_TYPE = "molis.agent.round-materials.v1";

/** What a plugin gives each round of its conversations to read, for `agent.conversation.materials_action`. The round asks it under its own grant. */
export function defineRoundMaterialsAction(capabilityId: string, permissions: readonly string[]): ActionDefinition<AgentRoundMaterialsInput, AgentRoundMaterialsResult> {
  return { capability_id: capabilityId, operation: "query", action: { title: "Give a turn its materials", title_text: { key: "common.round-materials.title" },
    description: "Say what the AI is given to read as each turn of a conversation starts, from what this plugin keeps. Read only.", description_text: { key: "common.round-materials.description" },
    kind: "query", effect: "read", scope: "project", scheduling: "concurrent", audiences: ["agent"], permissions: [...permissions], subject_kinds: [],
    input_type: ROUND_MATERIALS_INPUT_TYPE, output_type: ROUND_MATERIALS_OUTPUT_TYPE,
    input_schema: { type: "object", required: ["session", "role_id", "task"], properties: { session, role_id: id, task: { type: "string" }, goes_on: { type: "object", required: ["from", "held"], properties: { from: { type: "object", required: ["session_id", "run_id"], properties: { session_id: id, run_id: id } },
      held: { type: "array", items: { type: "object", required: ["id"], properties: { id, version_uuid: id } } } } } } },
    output_schema: { type: "object", required: ["materials"], properties: { materials: { type: "array", items: { type: "object", required: ["id", "title", "text"], properties: { id, title: { type: "string" }, text: { type: "string" },
      material_notice_offsets: { type: "array", items: { type: "integer", minimum: 0 } }, quotes: { type: "array", items: MATERIAL_REF_SCHEMA }, renews: { type: "object", required: ["version_uuid"], properties: { version_uuid: id } } } } } } } } };
}

/** The one way a plugin works with its own conversations' goals, pauses and sessions. */
export const agentConversationActions = {
  read: {
    capability_id: "agent.conversation.read", operation: "query",
    action: { title: "Read a conversation", description: "Read the goal, the step pause and the earlier and later sessions of one of the caller's own conversations.",
      kind: "query", effect: "read", ...own, input_schema: inputSchemaFor<OfSession>()({ type: "object", required: ["session"], properties: { session } }), output_schema: state },
  } as ActionDefinition<OfSession, AgentConversationState>,
  setGoal: {
    capability_id: "agent.conversation.goal.set", operation: "command",
    action: { title: "Set a conversation goal", description: "Give one of the caller's own conversations a goal. Its rounds go on until the tasks of the goal are finished, the person is needed or nothing more is achieved. It replaces an earlier goal and starts no round.",
      ...write, input_schema: inputSchemaFor<OfSession & { goal: AgentGoalInput }>()({ type: "object", required: ["session", "goal"], properties: { session, goal } }), output_schema: state },
  } as ActionDefinition<OfSession & { goal: AgentGoalInput }, AgentConversationState>,
  closeGoal: {
    capability_id: "agent.conversation.goal.close", operation: "command",
    action: { title: "Close a conversation goal", description: "Put down the goal of one of the caller's own conversations. Its tasks and its running round stay as they are.",
      ...write, input_schema: inputSchemaFor<OfSession>()({ type: "object", required: ["session"], properties: { session } }), output_schema: state },
  } as ActionDefinition<OfSession, AgentConversationState>,
  setStepPause: {
    capability_id: "agent.conversation.step-pause.set", operation: "command",
    action: { title: "Set the step pause", description: "Choose whether one of the caller's own conversations asks the person before it takes up the next task after finishing one.",
      ...write, input_schema: inputSchemaFor<OfSession & { mode: AgentStepPauseMode }>()({ type: "object", required: ["session", "mode"], properties: { session, mode: { enum: [...AGENT_STEP_PAUSE_MODES] } } }), output_schema: state },
  } as ActionDefinition<OfSession & { mode: AgentStepPauseMode }, AgentConversationState>,
  /** Kept only as the person's own act: a plugin by itself, an Agent and a timer are refused. */
  setCharacter: {
    capability_id: "agent.conversation.character.set", operation: "command",
    action: { title: "Pick the role a conversation goes on as", description: "Keep the role the person picked for one of the caller's own conversations, or none. What the platform has go on there works as that role from then on. Only the person may pick it. It starts no round.",
      ...write, input_schema: inputSchemaFor<OfSession & AgentChosenNow>()({ type: "object", required: ["session", "character"], properties: { session, ...CHOSEN_CHARACTER_PROPERTIES } }), output_schema: state },
  } as ActionDefinition<OfSession & AgentChosenNow, AgentConversationState>,
  /**
   * Take back a change the AI made there without asking (`AgentToolActivity.undos`): the owner's own undo, run once as the person's choice. Kept only as the
   * person's own act, as `setCharacter` is. `run`: the round whose step names it.
   */
  undo: {
    capability_id: "agent.conversation.undo", operation: "command",
    action: { title: "Take back a change", description: "Undo one change the AI made in a round of the caller's own conversation without asking the person first, named by that round's step. Only the person takes it back, from an open page or by their own action.",
      ...write, input_schema: inputSchemaFor<OfSession & { run: AgentRunRef; undo_id: string }>()({ type: "object", required: ["session", "run", "undo_id"], properties: { session, run: ofRun, undo_id: id } }),
      output_schema: { type: "object", required: ["undo"], properties: { undo: AGENT_STEP_UNDO_SCHEMA } } },
  } as ActionDefinition<OfSession & { run: AgentRunRef; undo_id: string }, { undo: AgentStepUndo }>,
  /**
   * Have another AI look over the work that ended with a round (`AgentRunView.second_look`), again or for the first time, as the person asks: at all of it,
   * only at what changed since the last look, or more closely from each of some angles, with one more that argues against what they find. It answers once the look has begun; what it comes to is on the round, which can be followed meanwhile.
   */
  lookOver: {
    capability_id: "agent.conversation.look-over", operation: "command",
    action: { title: "Have another AI look over the work", description: "Have another AI look over the files changed in the caller's own conversation up to a round that is over, as the plugin's second look declares it. Only the person asks for it, from an open page or by their own action. It changes no file, and what it finds is on the round.",
      ...write, input_schema: inputSchemaFor<OfSession & { run: AgentRunRef } & AgentLookWish>()({ type: "object", required: ["session", "run"], properties: { session, run: ofRun, only: { const: "changed" }, angles: { type: "array", minItems: 1, uniqueItems: true, items: { enum: AGENT_LOOK_ANGLES } } } }),
      output_schema: { type: "object" } },
  } as ActionDefinition<OfSession & { run: AgentRunRef } & AgentLookWish, Record<string, never>>,
  stopLook: {
    capability_id: "agent.conversation.look-stop", operation: "command",
    action: { title: "Stop looking over the work", description: "End a look the person asked for in the caller's own conversation. What was found before stays.",
      ...write, input_schema: inputSchemaFor<OfSession & { run: AgentRunRef }>()({ type: "object", required: ["session", "run"], properties: { session, run: ofRun } }),
      output_schema: { type: "object" } },
  } as ActionDefinition<OfSession & { run: AgentRunRef }, Record<string, never>>,
  /** The person's word on one thing that was found: to leave it as it is, so that it is not raised again in the conversation, or that it is to be put right after all. */
  settleFinding: {
    capability_id: "agent.conversation.finding.settle", operation: "command",
    action: { title: "Leave a finding as it is", description: "Record the person's word on one finding about a round's work in the caller's own conversation: to leave it as it is, or to have it put right after all. Only the person says so, from an open page or by their own action.",
      ...write, input_schema: inputSchemaFor<OfSession & { run: AgentRunRef; finding: string; waived: boolean }>()({ type: "object", required: ["session", "run", "finding", "waived"], properties: { session, run: ofRun, finding: id, waived: { type: "boolean" } } }),
      output_schema: { type: "object" } },
  } as ActionDefinition<OfSession & { run: AgentRunRef; finding: string; waived: boolean }, Record<string, never>>,
  continue: {
    capability_id: "agent.conversation.continue", operation: "command",
    action: { title: "Continue in a fresh session", description: "Move one of the caller's own idle conversations to a fresh session with its task board, open goal and waiting inputs. The earlier session is archived and stays readable.",
      ...write, input_schema: inputSchemaFor<OfSession>()({ type: "object", required: ["session"], properties: { session } }), output_schema: session },
  } as ActionDefinition<OfSession, AgentSessionRef>,
  fork: {
    capability_id: "agent.conversation.fork", operation: "command",
    action: { title: "Branch off a conversation", description: "Start a new conversation from one of the caller's own, seeing its finished rounds up to the named round (all of them without one). The original goes on unchanged; the new one has its own task board.",
      ...write, input_schema: inputSchemaFor<OfSession & { run_id?: string }>()({ type: "object", required: ["session"], properties: { session, run_id: id } }), output_schema: session },
  } as ActionDefinition<OfSession & { run_id?: string }, AgentSessionRef>,
  compact: {
    capability_id: "agent.conversation.compact", operation: "command",
    action: { title: "Compact a conversation now", description: "Compact one of the caller's own conversations without waiting for its window to fill. A running round does it before its next model call, or right after it ends when it makes none. An idle one is compacted at once with its own model and starts no round. The person's words and one line for every finished write and command stay.",
      ...write, scheduling: "concurrent", execution: { cost: "metered" }, input_schema: inputSchemaFor<OfSession>()({ type: "object", required: ["session"], properties: { session } }),
      output_schema: { type: "object", required: ["status"], properties: { status: { enum: [...AGENT_CONVERSATION_COMPACT_STATUSES] } } } },
  } as ActionDefinition<OfSession, AgentConversationCompactResult>,
  /** For the person to keep or pass on. The page saves it (`host.download`); nothing is sent anywhere. */
  export: {
    capability_id: "agent.conversation.export", operation: "query",
    action: { title: "Export a conversation", description: "Write one of the caller's own conversations as a Markdown or HTML file, with every finished round and one line for each step. Keys are taken out. Command output and the model's thinking are left out.",
      kind: "query", effect: "read", scheduling: "concurrent", ...own,
      input_schema: inputSchemaFor<ExportInput>()({ type: "object", required: ["format"], properties: { session, saved_history: { type: "array", items: text }, format: { enum: [...AGENT_CONVERSATION_EXPORT_FORMATS] }, title: { type: "string" } } }),
      output_schema: { type: "object", required: ["filename", "media_type", "text", "rounds", "hidden"], properties: { filename: text, media_type: { enum: ["text/markdown", "text/html"] }, text, rounds: { type: "integer", minimum: 0 }, hidden: { type: "integer", minimum: 0 } } } },
  } as ActionDefinition<ExportInput, AgentConversationExport>,
  ask: {
    capability_id: "agent.conversation.ask", operation: "query",
    action: { title: "Ask beside a conversation", description: "Answer one question from what a conversation of the caller's own holds so far, its running round and task board included, and from the files of the folder it works in. It uses the conversation's model, changes nothing and leaves no trace in the conversation.",
      kind: "query", effect: "read", scheduling: "concurrent", execution: { cost: "metered" }, ...own, permissions: ["model:invoke"],
      input_schema: inputSchemaFor<AgentAsideInput>()({ type: "object", required: ["session", "question"], properties: { session, question: text,
        folder_selection: { type: "object", required: ["workspace_id"], properties: { workspace_id: id, worktree_id: id } },
        earlier: { type: "array", items: { type: "object", required: ["question", "answer"], properties: { question: text, answer: { type: "string" } } } }, model_selection: { type: "object", required: ["provider_id", "model_id"], properties: { provider_id: id, model_id: id } } } }),
      output_schema: { type: "object", required: ["answer", "kept"], properties: { answer: { type: "string" }, kept: { enum: [...AGENT_CONVERSATION_ASK_KEPT] } } } },
  } as ActionDefinition<AgentAsideInput, AgentConversationAskResult>,
} as const;

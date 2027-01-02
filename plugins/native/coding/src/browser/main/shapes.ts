import type { InteractionQuestionView, InteractionStepRow } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SkillPick } from "@molis-ai/molis-work-contracts/services/skills";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { KeptImage } from "./goals.js";
import type { RoundStep } from "../../page/round-reading.js";
import type {
  AgentFrozenSkill,
  AgentMaterialChecklistItem,
  AgentMaterialDeliveryMode,
  AgentRunCodeIntelligence,
  AgentRunInstructions,
  AgentRunRef, AgentRunView,
  AgentRunUsage,
  AgentMcpServerView as McpServer,
  AgentMcpSourceRef as McpSourceRef,
} from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { ProjectDirectories } from "@molis-ai/molis-work-contracts/modules/projects";
import type { CodingEnvironmentReadiness } from "../../git-actions.js";
import type { RunCard } from "../actions.js";
import type { CharacterRef } from "../composer-model.js";
import type { ModelChoice } from "../composer-model.js";
import type { UsageData } from "../usage-meter.js";
import type { PlanDraft } from "../plans.js";
import type { PlanEntry } from "../dom.js";
import type { SubagentGroup } from "../subagents.js";

/** The Host's own shapes, under the names this page uses: an exact Skill the Host checks when a round starts, and an MCP server with its tools and sources. */
export type { McpServer, McpSourceRef, SkillSelection };

/** The JSON the Coding routes answer, as far as the main page reads it (src/routes-*.ts write it). */

export interface GoalSummary { readonly goal_id: string; readonly title: string; readonly work_status?: string }

export interface GoalChoice {
  readonly snapshot: {
    readonly goal: {
      readonly goal_id: string;
      readonly title: string;
      readonly outcome: string;
      readonly why: string;
      readonly business_logic: string;
      readonly in_scope: readonly string[];
      readonly out_of_scope: readonly string[];
      readonly constraints: readonly string[];
      readonly required_inputs: readonly string[];
      readonly promised_outputs: readonly string[];
      readonly [field: string]: unknown;
    };
    readonly state: {
      readonly agreement: { readonly version: number; readonly outcome?: string };
      readonly goal_event_cursor: number | string;
    };
    /** The Goal's requirements in the platform's words. */
    readonly requirements?: readonly GoalRequirementWords[];
  };
  readonly digest: string;
  readonly material: { readonly text: string };
}

export interface ArtifactRow {
  readonly session_id: string;
  readonly run_id: string;
  readonly reference: ArtifactReference;
  readonly version: number;
  readonly title: string;
  readonly kind: string;
  readonly saved_at: string;
  readonly file_count?: number;
  readonly archived?: boolean;
}

/** One entry of a round's conversation: the person's words, the model's reply, or a steer. */
export interface TurnView {
  readonly turn_id: string;
  readonly kind: string;
  readonly text: string;
  readonly notice?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentTurnView["notice"];
  readonly self_update?: true;
  /** With a Host notice: the facts the page words it from. */
  readonly recovered?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentTurnView["recovered"];
  readonly history?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentTurnView["history"];
  readonly reminder?: import("@molis-ai/molis-work-contracts/services/agent-host").AgentTurnView["reminder"];
  readonly sequence?: number;
  readonly steer?: { readonly id: string; readonly key?: string };
}

/** One tool call of a round. */
export interface ActivityView extends RoundStep { readonly child_run?: AgentRunRef }

/** A question the model asked and nobody has answered (src/routes-sessions.ts writes it). */
export interface PendingQuestion {
  readonly pending_id: string;
  readonly pending_revision?: number;
  readonly sequence?: number;
  readonly view?: InteractionQuestionView;
  readonly answerable?: boolean;
  readonly parked?: boolean;
  readonly unavailable_code?: import("@molis-ai/molis-work-contracts/services/agent-interaction").AgentPendingQuestion["unavailable_code"];
  readonly unavailable_reason?: string;
}

/** The round a question belongs to, as far as its card reads it. */
export type QuestionRun = Pick<RunView, "ref" | "phase" | "awaiting_input">;

/** What a round changed in the files, shown where it happened. */
export interface ChangeView {
  readonly turn: number;
  readonly sequence: number;
  readonly files: readonly { path: string; byte_length: number; digest: string; checkpoint_id: string }[];
}

export interface CommandRef { readonly run_id: string; readonly call_id: string }
export interface CommandOutput extends CommandRef { readonly target?: string }

/** What the Host recorded of one command. */
export interface CommandReceipt {
  readonly command: string;
  readonly stdout: string;
  readonly stderr: string;
  readonly exit_code: number | null;
  readonly timed_out?: boolean;
  readonly cancelled?: boolean;
  readonly stop_reason?: string;
  readonly truncated?: boolean;
}

/** The setup a round was frozen with: what it was allowed to use. */
export interface FrozenSetup {
  /** Whether the round could write: `read-only` or `workspace-write`. */
  readonly execution?: string;
  /** It went on by itself from this round: its `original_input` is that one's. */
  readonly continued_from?: { readonly run_id: string };
  /** Pictures the round was sent with (A3): names and references only; the bytes are read back through the session's route. */
  readonly image_materials?: readonly { readonly material_id: string; readonly title: string; readonly media_type: string }[];
  readonly model_id: string;
  /** Whose model it is, when the round was started with a chosen one. */
  readonly provider_id?: string;
  readonly reasoning_effort?: string;
  readonly role_id: string;
  readonly directory?: { readonly canonical_path: string };
  /** Where the round ran, as the Host froze it: the project's output, or one of the Host's worktrees of it (by id). */
  readonly directories?: { readonly default?: string; readonly execution: { readonly kind: "folder"; readonly workspace_id: string } | { readonly kind: "worktree"; readonly worktree_id: string } };
  readonly skills: readonly Pick<AgentFrozenSkill, "name" | "ref">[];
  readonly mcp_sources?: readonly { readonly server: string; readonly server_label?: string; readonly configuration_version: number }[];
  /** The round used what the space has on, through the platform. */
  readonly action_gateway?: true;
  readonly character?: { readonly title: string; readonly action_tools?: readonly unknown[] | null };
  readonly host_tools?: readonly string[];
  readonly text_materials: readonly {
    readonly material_id: string;
    readonly title?: string;
    readonly subject?: { readonly kind: string; readonly id: string };
    readonly material_ref?: { readonly subject?: { readonly kind: string; readonly id: string } };
    readonly source_version_uuid?: string;
    readonly read_revision?: string;
    readonly delivery?: AgentMaterialDeliveryMode;
    readonly total_chars?: number;
    readonly delivered_chars?: number;
    readonly overflow_materials?: readonly AgentMaterialChecklistItem[];
    /** Where this round's answer may cite it (CUI-11), set by the Host. */
    readonly cite?: { readonly anchor: string; readonly lines: number };
  }[];
  readonly compaction?: { readonly above_tokens: number };
  readonly model_context?: { readonly window_tokens?: number };
  /** The prompts the round was composed with; `project` ones are the project's own instructions (the rules menu's first group). */
  readonly prompts?: readonly { readonly prompt_id: string; readonly hash: string; readonly layer: string; readonly user_revision?: number }[];
  /** The repository's instruction files the round was given, recorded once it started; absent on a round from before (batch12-design §3.6). */
  readonly instructions?: AgentRunInstructions;
  /** Which languages the round could understand, checked when it started (A4); absent on a round without code understanding. */
  readonly code_intelligence?: AgentRunCodeIntelligence;
}

/** A round as the session read gives it: loaded in full, or a summary of the rounds the page has not opened. */
export interface RunView {
  /** What another AI found in its work, or is finding (round-look.ts). */
  readonly second_look?: import("@molis-ai/molis-work-contracts/services/agent-second-look").AgentSecondLook;
  readonly submitted_result?: Record<string, unknown>;
  readonly has_plan_proposal?: true;
  readonly ref: { readonly run_id: string };
  /** How Coding put the round's text together, when Coding started it (rounds.ts). */
  readonly round?: import("../../rounds.js").CodingRound;
  readonly original_input?: { readonly ref?: { readonly input_id: string }; readonly text: string; readonly written_by: string };
  readonly phase: string;
  /** For developers; the person reads `stop_category` and `model_failure` (`explainFailure`). */
  readonly stop_reason?: string;
  readonly error_code?: string;
  readonly stop_category?: import("../../words.js").FailureFacts["stop_category"];
  readonly model_failure?: import("../../words.js").FailureFacts["model_failure"];
  readonly turns: TurnView[];
  readonly activity: ActivityView[];
  readonly awaiting_input?: readonly PendingQuestion[];
  readonly turn_changes?: readonly ChangeView[];
  readonly command_outputs?: readonly CommandOutput[];
  readonly pictures?: readonly import("@molis-ai/molis-work-contracts/services/agent-host").AgentRunPicture[];
  readonly frozen: FrozenSetup;
  readonly usage: AgentRunUsage;
  readonly step_board?: {
    terminal: boolean;
    nodes: {
      id?: string;
      parent_id?: string;
      state: string;
      skipped?: boolean;
      scope_removed?: boolean;
      unknown_outcome?: boolean;
    }[];
  };
  readonly cards?: readonly RunCard[];
  readonly next_steps?: InteractionStepRow;
  readonly skill_picks?: readonly SkillPick[];
  readonly started_at?: string | null;
  readonly ended_at?: string | null;
  /** The commit the round's folder stood at when the round started, and the commits it gained until the round ended (start-round.ts). */
  readonly code_revision?: string | null;
  readonly commits?: import("../../rounds.js").RoundCommits;
  /** While it goes on: a model call waiting to try again, the last lines of the running command, the calls being written. */
  readonly retry_wait?: AgentRunView["retry_wait"];
  readonly surface_wait?: AgentRunView["surface_wait"];
  readonly no_browser?: AgentRunView["no_browser"];
  readonly skill_reads?: AgentRunView["skill_reads"];
  readonly command_preview?: AgentRunView["command_preview"];
  readonly tool_previews?: AgentRunView["tool_previews"];
  /** What the person's checks and hooks did in the round. */
  readonly checks?: AgentRunView["checks"];
  /** What the conversation's work had come to before it. */
  readonly before?: AgentRunView["before"];
  readonly file_review?: import("../../rounds.js").FileReview;
  /** Set on the summary of a round the page has not opened. */
  readonly light?: boolean;
  readonly fingerprint?: string;
  /** The Host answered that the round is as the page already has it. */
  readonly unchanged?: boolean;
}

/** What closing an interrupted round would settle, as `GET /sessions/<id>/recovery` answers. */
export interface RecoveryRun {
  readonly run_id: string;
  readonly version: number;
  readonly can_close: boolean;
  readonly subagent?: { readonly subagent_id: string };
  readonly operations: readonly { readonly outcome: "completed" | "failed" | "not-dispatched" | "unknown"; readonly summary: string }[];
  readonly waiting?: number;
  readonly blockers: readonly string[];
}
export interface RecoveryReport {
  readonly runs: readonly RecoveryRun[];
  readonly inputs?: readonly { readonly text: string }[];
  readonly blockers: readonly string[];
}

export interface Checkpoint {
  readonly checkpoint_id: string;
  readonly paths?: readonly string[];
  readonly label: string;
  readonly created_at: string;
  readonly origin_run_id?: string;
  readonly directory?: { readonly canonical_path: string };
  readonly rewound_at?: string;
}

/** A round that waits for another session before it starts. */
export interface QueuedRound {
  readonly wait_id: string;
  readonly note?: string;
  readonly waiting_for?: "reply" | "command" | "run" | "subtasks" | "tool";
  readonly after_title: string;
  /** What the round said it waits for. */
  readonly reason?: string;
  /** The session of another tool it waits for, and when that was last looked at. */
  readonly session?: { readonly surface: string; readonly id: string };
  readonly looked_at?: string;
}

/** A session's start as the person left it: what the composer is set to. */
export interface SessionConfiguration {
  readonly intent: string;
  readonly provider_id: string;
  readonly model_id: string;
  readonly workspace_id: string;
  readonly reasoning_effort?: string;
  /** The Host's worktree of the folder the session's rounds run in, when the person chose one. */
  readonly worktree?: { readonly worktree_id: string; readonly canonical_path: string };
  readonly [field: string]: unknown;
}

/** `GET /sessions/<id>`: the open session, its newest rounds in full, and what the page needs of the rest. */
export interface SessionData extends UsageData {
  readonly held_drafts?: readonly import("../../inputs.js").CodingHeldMessage[];
  readonly input_revision: number;
  readonly plan_revision: number;
  readonly saved_history?: import("./read.js").SavedHistory;
  /** Of a branch: the conversation it is of (null: this project has it no more), how many of its rounds came along, and whether the two work in folders of their own. */
  readonly forked_from?: { readonly session: Pick<SessionRecord, "session_id" | "title" | "untitled" | "archived"> | null; readonly rounds: number; readonly apart: boolean };
  readonly session: SessionRecord & {
    readonly runtime_session_id: string;
    readonly queued_inputs?: readonly import("@molis-ai/molis-work-contracts/services/agent-inputs").AgentQueuedInput[];
    readonly queued?: QueuedRound | null;
    /** The Host is taking in a request for a round: it has none to show yet. */
    readonly submitting?: boolean;
    readonly priority?: boolean;
    readonly goal_title?: string;
  };
  readonly runs: RunView[];
  /** The session's rounds could not be read: `runs` says nothing about them. */
  readonly unreadable?: true;
  readonly earlier?: RunView[];
  readonly earlier_fingerprint?: string;
  readonly recovery_required?: boolean;
  readonly checkpoint_busy?: boolean;
  readonly unsettled_write?: true;
  readonly configuration?: SessionConfiguration | null;
  readonly mcp_sources?: readonly McpSourceRef[];
  readonly materials?: readonly unknown[];
  /** Brought to its box from beside it, for the next words sent. */
  readonly brought?: readonly unknown[];
  readonly character?: CharacterRef | null;
  readonly character_title?: string;
  readonly character_skill_ids?: readonly string[];
  readonly skills?: readonly SkillSelection[];
  readonly question_drafts?: Readonly<Record<string, unknown>>;
  readonly draft?: string;
  readonly plan?: PlanDraft | null;
  readonly round_plans?: readonly PlanEntry[];
  readonly subagents?: readonly SubagentGroup[];
  readonly error?: string;
}

/** A session in the project's list (the state read and the session read both give it). */
export interface SessionRecord {
  readonly archived?: boolean;
  readonly execution_state?: "active" | "archived" | null;
  readonly session_id: string;
  readonly title: string;
  readonly untitled?: boolean;
  /** The conversation it branched off, and the round it branched after. */
  readonly forked_from?: import("../../words.js").CodingForkOrigin;
  readonly runtime_id?: string;
  readonly goal_id?: string | null;
  readonly goal_title?: string;
  readonly updated_at: string;
  readonly priority?: boolean;
  readonly checkpoint_busy?: boolean;
  readonly state: string;
  readonly background_unreadable?: boolean;
  readonly steps?: { readonly mine?: number; readonly subtasks?: number; readonly unowned?: number };
  /** Nobody has begun it; `words`: something written in it was never sent. */
  readonly unstarted?: "empty" | "words";
  readonly [field: string]: unknown;
}

export interface WorkspaceRecord {
  readonly workspace_id: string;
  readonly canonical_path: string;
  readonly realpath_verified?: boolean;
  readonly [field: string]: unknown;
}

/** A Skill the method menu offers (`GET /state`, `skill-choices.ts`). */
export interface SkillChoice {
  readonly ref: SkillSelection;
  readonly name: string;
  readonly description: string;
  readonly excerpt: string;
  readonly available: boolean;
  readonly reason?: string;
  /** Another plugin's `manual` Skill: only the Assistant names it, so the menu does not keep it. */
  readonly assistant_only: boolean;
}


/** `GET /state`: the project's sessions, models, directories and the runtime's roles. */
export interface StateRead {
  sessions: SessionRecord[];
  models: ModelChoice[];
  /** The model a session that has none yet starts with. */
  starting_model?: ModelChoice | null;
  workspaces: WorkspaceRecord[];
  workspace?: WorkspaceRecord | null;
  readonly mcp?: readonly McpServer[];
  readonly skills?: readonly SkillChoice[];
  readonly runtimes: readonly { readonly runtime_id: string; readonly roles: readonly { readonly role_id: string; readonly available: boolean }[] }[];
  readonly project_runtime_id?: string;
  /** Whether the next round reads the output's instruction files, and if not the first thing to change (`ProjectDirectories.instructions`). */
  instructions?: ProjectDirectories["instructions"];
  readonly environment_readiness?: CodingEnvironmentReadiness | null;
  readonly [field: string]: unknown;
}

/** What a round is started with besides its words: the choices the session holds. */
export interface RoundSelection {
  readonly workspace_id: string;
  /** The Host's worktree of that folder the round runs in, when the session was pointed at one. */
  readonly worktree_id?: string;
  readonly skills: readonly SkillSelection[];
  readonly mcp_sources: readonly McpSourceRef[];
  readonly materials: readonly unknown[];
  readonly character: CharacterRef | null;
  /** Pictures from the composer, kept by the platform; the round names them and the Agent Host reads them again (A3). */
  readonly images?: readonly KeptImage[];
}

/** Another conversation under way that names the same files as the round about to start. */
export interface Overlap {
  /** The other conversation's runtime session: what a queued round waits for. */
  readonly runtime_session_id: string;
  readonly title: string;
  readonly state: string;
  readonly task?: string;
  readonly paths: readonly string[];
}

/** `GET /sessions/<id>/runs/<run>/continuation`: how a round goes on from where it stopped; the Host states what it did when the next round starts. */
export interface ContinuationRead {
  readonly intent: string;
  readonly plan_revision?: number;
  readonly plan_version_uuid?: string;
  readonly continue_plan_of?: string;
  readonly continued_from?: { readonly session_id: string; readonly run_id: string };
  /** What the continuation says it picks up, kept with the round it starts (rounds.ts). */
  readonly line?: string;
}

export interface StartedRound {
  readonly cleared_input_revision?: number;
}

/** The Goal's fields as the progress record shows them. */
export interface GoalFacts {
  readonly title: string;
  readonly outcome?: string;
  readonly why?: string;
  readonly business_logic?: string;
  readonly in_scope?: readonly string[];
  readonly out_of_scope?: readonly string[];
  readonly constraints?: readonly string[];
  readonly required_inputs?: readonly string[];
  readonly promised_outputs?: readonly string[];
  readonly acceptance_criteria: readonly { readonly statement: string; readonly pass_condition: string; readonly decision_method: string }[];
}

/** `GET …/report/progress`: what a progress record would rest on, and the record when one was saved. */
/** A requirement of a Goal as the platform's requirement list words it. */
export interface GoalRequirementWords { readonly statement: string; readonly requires_person: boolean }

export interface ProgressPreview {
  readonly title: string;
  readonly reference: ArtifactReference;
  readonly version: number;
  readonly report_goal: { readonly goal_id: string; readonly title: string; readonly goal_event_cursor: number | string; readonly agreement_version: number };
  current?: {
    readonly goal: GoalFacts;
    readonly state: {
      readonly agreement: { readonly version: number; readonly outcome?: string };
      readonly progress_summary?: { readonly summary: string };
      readonly goal_event_cursor: number | string;
    };
    readonly requirements: readonly GoalRequirementWords[];
  } | null;
  recorded?: { readonly progress_summary: { readonly summary: string; readonly next_step?: string; readonly recorded_at: string } } | null;
}

/** The progress dialog's reading: which report it is for and what the Host said. */
export interface ProgressView { readonly id: string; readonly runId: string; preview: ProgressPreview | null; readonly ticket: number }

/** `GET …/report`: the report's text, and its saved version when there is one. */
export interface ReportRead {
  readonly reference?: ArtifactReference | null;
  readonly version?: number;
  readonly saved_at?: string;
  readonly report: { readonly title: string; readonly run_id: string; readonly body_markdown: string; readonly goal?: unknown; readonly goal_source_error?: unknown };
}

/** Whether the saved report is the session's output. */
export interface ReportOutput { readonly selected: boolean; readonly current: unknown }

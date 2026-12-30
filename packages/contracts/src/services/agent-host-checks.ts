import type { TextArgs } from "../platform/ui-surface-types.js";

/**
 * Checks and hooks (115-3, decision 135): commands the person has run at set moments of an AI's work in one of a project's folders. Two of the
 * five moments hold the AI to something: before a step (it can be stopped) and after changes (it is told what did not pass and goes on fixing).
 * The other three only run the command.
 *
 * A check belongs to a folder, not to a plugin: whoever's AI works there is checked. The person's own are kept on this computer; those of the
 * repository are read from its `.molis/hooks.json`. Either runs only while the person has it on, which is a lasting allow of exactly this check
 * in the Unified Permission Service (S-42): a changed command is another one, and is off until they have seen it.
 */

export const AGENT_CHECK_MOMENTS = ["before-step", "after-changes", "step-failed", "conversation", "stopped"] as const;
export type AgentCheckMoment = typeof AGENT_CHECK_MOMENTS[number];

/** Once for everything one reply changed, or once for each file. */
export type AgentCheckPace = "batch" | "file";
/** Which steps a check before a step looks at. */
export type AgentCheckSteps = "edit" | "command" | "all";
export type AgentCheckOrigin = "own" | "repository";

/** What the person writes for one check. */
export interface AgentCheckInput {
  readonly display_name: string;
  readonly when: AgentCheckMoment;
  /** Given to `bash` as it is written. `{file}` stands for the file of a check that runs once per file; the name itself never enters the command. */
  readonly command: string;
  /** After changes only. */
  readonly pace?: AgentCheckPace;
  /** After changes only: the endings it looks at, with the dot. None: every file. */
  readonly files?: readonly string[];
  /** Before a step only. */
  readonly steps?: AgentCheckSteps;
  /** At a conversation's start or end only: just one of the two. */
  readonly edge?: "start" | "end";
  /** Which tools a hook in Claude Code's form names, as it is written there: it narrows `steps`, never widens it. */
  readonly matcher?: string;
  /** The person's or the repository's own limit for one run. None: it runs as long as it takes. */
  readonly timeout_ms?: number;
}

/** A check as it is kept or read. `check_id` is the digest of everything that decides what it does and when, so another command is another check. */
export interface AgentCheck extends AgentCheckInput {
  readonly check_id: string;
  readonly origin: AgentCheckOrigin;
}

export const AGENT_CHECK_STATES = ["running", "passed", "failed", "stopped-step", "not-run"] as const;
export type AgentCheckState = typeof AGENT_CHECK_STATES[number];

/** Why a check has no result. A code, never words: who shows it says it from the dictionary. */
export const AGENT_CHECK_REASONS = ["timed-out", "program-missing", "turned-off", "cancelled", "not-started", "asks-to-rewrite", "no-git", "no-sandbox", "nobody-to-ask", "file-unreadable"] as const;
export type AgentCheckReason = typeof AGENT_CHECK_REASONS[number];

/** One run of one check, kept with the round it belongs to. */
export interface AgentCheckRun {
  readonly run_id: string;
  readonly check_id: string;
  readonly display_name: string;
  readonly when: AgentCheckMoment;
  readonly origin: AgentCheckOrigin;
  /** After changes only: a run of the whole batch stands for all of it, a run of one file for that file. */
  readonly pace?: AgentCheckPace;
  /** The files it looked at, relative to the folder; for a check before a step, the file the step was about to change. */
  readonly files: readonly string[];
  readonly state: AgentCheckState;
  readonly reason?: AgentCheckReason;
  readonly exit_code?: number;
  /** The end of what it wrote, bounded; the whole is in the command's receipt. */
  readonly output?: string;
  /** Files the check itself changed (a formatter). They set off no other check. */
  readonly changed?: readonly string[];
  /** What says what this command does (`package.json`) changed during the round, by whoever's hand, so passing says less than it seems. */
  readonly loosened_by?: readonly string[];
  /** The tool call whose result carries this run's answer to the model; for a check before a step, that step. None: run by the person's hand. */
  readonly call_id?: string;
  readonly at: string;
  readonly ms?: number;
}

/** The receipt of a check's own command, among the commands of a round: it is told by its check, and is none of the AI's. */
export const isCheckReceipt = (callId: string): boolean => /:checks:\d+$/u.test(callId);

/** What a round has to say about checks beside the runs themselves. */
export interface AgentRoundChecks {
  readonly runs: readonly AgentCheckRun[];
  /** Checks of the repository the person has not looked at yet: none of them ran. */
  readonly unseen?: number;
  /** What commands of the round changed cannot be told, so that part was not checked: the folder is no Git repository, or its files could not be listed. */
  readonly blind?: "no-git" | "unknown";
  /** While checks wait to be looked at: the files commands changed, for the run that makes up for it. */
  readonly by_commands?: readonly string[];
}

/** How a check last went, for its row. */
export type AgentCheckLast = Pick<AgentCheckRun, "state" | "reason" | "exit_code" | "output" | "changed" | "at" | "ms"> & { readonly files: number };

/** `omitted`: how many characters of a long script are left out of `text`. */
export interface AgentCheckScript { readonly path: string; readonly text: string; readonly omitted?: number }

/** A check that held a step of a round and is still on: what the person is asked about, by that round's own record. */
export interface AgentHeldCheck { readonly check_id: string; readonly display_name: string; readonly command: string; readonly reason?: AgentCheckReason; readonly output?: string }
/** What one round still waits to be told about its checks. */
export interface AgentRoundAsks {
  readonly held?: AgentHeldCheck;
  /** What it changed is being checked right now, by a press made on another page or before this one was opened. */
  readonly catching_up?: true;
}

/** Why a hook of a file cannot be used here: a code, and what of the file it is about. */
export type AgentCheckProblemCode = "stop" | "event" | "kind" | "no-command" | "condition" | "matcher" | "start" | "tools" | "only-files";
export interface AgentCheckProblem { readonly code: AgentCheckProblemCode; readonly args?: TextArgs }

export interface AgentCheckRow extends AgentCheck {
  readonly on: boolean;
  readonly last?: AgentCheckLast;
  /** The scripts of the folder the command names, for the person to read beside it. */
  readonly scripts?: readonly AgentCheckScript[];
  /** Of the repository, and the person has not said whether to run it. */
  readonly unseen?: true;
  /** It was on with this command, and the repository has another one now: held until the person has seen the difference. */
  readonly was?: string;
  readonly problem?: AgentCheckProblem;
}

export interface AgentCheckFolder {
  readonly workspace_id: string;
  readonly name: string;
  /** The folder is read-only for this project: nothing is written into its repository. */
  readonly read_only: boolean;
}

/** One folder's checks as the settings page and the conversation's card show them. */
export interface AgentChecksView {
  readonly folders: readonly AgentCheckFolder[];
  readonly folder: AgentCheckFolder;
  readonly checks: readonly AgentCheckRow[];
  /** `.molis/hooks.json` could not be read: the line it stops making sense at, where that is known. */
  readonly broken?: { readonly line?: number };
  /** The hooks of the repository's Claude Code settings, while the person has neither taken nor declined them. */
  readonly importable?: readonly AgentCheckRow[];
  /** Commands the project already has, offered while the person has no check of their own. */
  readonly suggested?: readonly { readonly command: string; readonly kind: "types" | "lint" | "test" }[];
  /** This computer has no working command sandbox: every run is asked. */
  readonly sandboxed: boolean;
  /** Asked for a conversation: what its last round waits for. */
  readonly round?: AgentRoundAsks;
}

export const AGENT_CHECK_LIMITS = { name: 120, command: 8000, files: 32, checks: 60, output: 4000, script: 32_000 } as const;
export const MOLIS_HOOKS_FILE = ".molis/hooks.json";

/** One folder of a project, as its owner resolved it for this call. */
export interface AgentChecksAt { readonly project_id: string; readonly workspace_id: string; readonly folder: string; readonly read_only: boolean }

/** What the person did with one folder's checks. Every one of these is their own act: no model, client, workflow or plugin reaches them (S-42). */
export type AgentChecksChange =
  | { readonly save: AgentCheckInput; /** In the repository, for everyone who works on it. */ readonly shared: boolean; readonly replaces?: string }
  | { readonly remove: string }
  /** The check just removed, exactly as it was: written as it stood, and on only if it was on. */
  | { readonly restore: string }
  | { readonly turn: string; readonly on: boolean }
  /** Of the repository's checks they were just shown: these on, the rest of those left off, and none of those asked about again. */
  | { readonly decide: readonly string[]; readonly shown: readonly string[] }
  /** The hooks of the repository's Claude Code settings: these copied for the person themselves and turned on. */
  | { readonly take: readonly string[] };

export interface AgentChecksCapability {
  /** Where a conversation's round works, a worktree included, and which of the project's folders that is; none where it has no folder any more. */
  worksIn(run: import("./agent-host.js").AgentRunRef): Promise<{ readonly workspace_id: string; readonly folder: string } | undefined>;
  read(at: AgentChecksAt): Promise<Omit<AgentChecksView, "folders" | "folder" | "round">>;
  /** What a round still waits to be told. */
  round(at: AgentChecksAt, run: import("./agent-host.js").AgentRunRef): Promise<AgentRoundAsks>;
  change(at: AgentChecksAt, caller: import("../platform/actions.js").ActionExecutionContext, change: AgentChecksChange): Promise<void>;
  /** Runs one now, kept or not: the person's press is the yes for this one run. */
  tryOnce(at: AgentChecksAt, check: AgentCheckInput): Promise<AgentCheckRun>;
  /**
   * Runs the checks the person just turned on over what a finished round changed, onto that round's record; any other check keeps its own yes.
   * Asked again while it is under way, it waits for that one; with none named it only waits.
   */
  catchUp(run: import("./agent-host.js").AgentRunRef, checks: readonly string[]): Promise<void>;
}

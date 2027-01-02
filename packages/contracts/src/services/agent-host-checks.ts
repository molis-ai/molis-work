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
export const AGENT_CHECK_REASONS = ["timed-out", "program-missing", "turned-off", "cancelled", "not-started", "asks-to-rewrite", "no-sandbox", "nobody-to-ask", "file-unreadable"] as const;
export type AgentCheckReason = typeof AGENT_CHECK_REASONS[number];

/** One run of one check, kept with the round it belongs to. */
export interface AgentCheckRun {
  readonly run_id: string;
  readonly check_id: string;
  readonly display_name: string;
  readonly when: AgentCheckMoment;
  /** `platform`: no check of the person's but the language server's look at what the round wrote (115-7). It is always there, and nobody turns it on or off. */
  readonly origin: AgentCheckOrigin | "platform";
  /** After changes only: a run of the whole batch stands for all of it, a run of one file for that file. */
  readonly pace?: AgentCheckPace;
  /** After changes only: the endings it looks at. A file with another one changes nothing about what it found. None: every file. */
  readonly endings?: readonly string[];
  /** The files it looked at, relative to the folder; for a check before a step, the file the step was about to change. */
  readonly files: readonly string[];
  readonly state: AgentCheckState;
  /** While it is running: it waits for another check of the same folder to end, another conversation's perhaps. */
  readonly waiting?: true;
  readonly reason?: AgentCheckReason;
  readonly exit_code?: number;
  /** The end of what one that did not pass wrote, bounded; the whole is in the command's receipt. */
  readonly output?: string;
  /** What the language server found, for a page to say in its own words: how many errors in how many files, and the first of them. */
  readonly errors?: { readonly count: number; readonly files: number; readonly first: { readonly path: string; readonly line: number; readonly text: string } };
  /** The one file it looked at is no longer there, so what it found is about nothing any more. */
  readonly gone?: true;
  /** Files the check itself changed (a formatter). They set off no other check. */
  readonly changed?: readonly string[];
  /** What says what this command does (`package.json`) changed during the round, by whoever's hand, so passing says less than it seems. */
  readonly loosened_by?: readonly string[];
  /** The tool call whose result carries this run's answer to the model; for a check before a step, that step. None: run by the person's hand. */
  readonly call_id?: string;
  readonly at: string;
  readonly ms?: number;
}

/**
 * The runs that still speak for each check of one moment, by its id in the order they first ran: its newest over the whole batch or, where it looks at
 * each file by itself, over each; none over a file that is gone.
 */
export function standingCheckRuns(runs: readonly AgentCheckRun[], when: AgentCheckMoment): ReadonlyMap<string, readonly AgentCheckRun[]> {
  const newest = new Map<string, Map<string, AgentCheckRun>>();
  for (const one of runs) {
    if (one.when !== when) continue;
    const kept = newest.get(one.check_id) ?? new Map<string, AgentCheckRun>();
    kept.set(one.pace === "file" ? one.files[0] ?? "" : "", one);
    newest.set(one.check_id, kept);
  }
  return new Map([...newest].flatMap(([id, held]) => { const left = [...held.values()].filter(one => !one.gone); return left.length ? [[id, left] as const] : []; }));
}

/** The checks before a step that broke by themselves at some step, each once by the newest of those: that step went on unguarded, whatever they judged of a later one. */
export const brokenGuards = (runs: readonly AgentCheckRun[]): readonly AgentCheckRun[] =>
  [...new Map(runs.filter(one => one.when === "before-step" && one.state === "failed").map(one => [one.check_id, one])).values()];

/** The receipt of a check's own command, among the commands of a round: it is told by its check, and is none of the AI's. */
export const isCheckReceipt = (callId: string): boolean => /:checks:\d+$/u.test(callId);

/** What a round has to say about checks beside the runs themselves. */
export interface AgentRoundChecks {
  readonly runs: readonly AgentCheckRun[];
  /** Checks of the repository the person has not looked at yet: none of them ran, over what the round changed or a sub-task of it did. */
  readonly unseen?: number;
  /**
   * Something a command changed was not checked: the folder is no Git repository, its files could not be listed, or a background command changed
   * them after the round's last reply that could be checked.
   */
  readonly blind?: "no-git" | "unknown" | "background";
  /** While checks wait to be looked at: the files commands and sub-tasks changed, for the run that makes up for it. */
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
export type AgentCheckProblemCode = "stop" | "event" | "kind" | "no-command" | "condition" | "matcher" | "start" | "tools" | "only-files" | "file-in-code";
export interface AgentCheckProblem { readonly code: AgentCheckProblemCode; readonly args?: TextArgs }

export interface AgentCheckRow extends AgentCheck {
  readonly on: boolean;
  readonly last?: AgentCheckLast;
  /** The scripts of the folder the command names, for the person to read beside it. */
  readonly scripts?: readonly AgentCheckScript[];
  /** Programs of the folder the command names in a way that could not be told from what it only looks at: an AI may change these. */
  readonly loose?: readonly string[];
  /** Linked folders its script stands behind: these are kept from an AI with everything in them. */
  readonly whole?: readonly string[];
  /** Of the repository, and the person has not said whether to run it. */
  readonly unseen?: true;
  /** It was on as this, and the repository says something else now: held until the person has seen what is different. */
  readonly was?: AgentCheckInput;
  /** `.molis/hooks.json` cannot be read right now: this is what the person saw of it, and it is on. One before a step holds that step; any other does not run. */
  readonly unread?: true;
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
  /** `.molis/hooks.json` could not be read: the line it stops making sense at and how that begins, where it is known. */
  readonly broken?: { readonly line?: number; readonly text?: string };
  /** The hooks of the repository's Claude Code settings, while the person has neither taken nor declined them. */
  readonly importable?: readonly AgentCheckRow[];
  /** Commands the project already has, offered while the person has no check of their own. */
  readonly suggested?: readonly { readonly command: string; readonly kind: "types" | "lint" | "test" }[];
  /** This computer has no working command sandbox: every run is asked. */
  readonly sandboxed: boolean;
  /** The plugin whose settings page has this list and is in use in the project; none: the person has nowhere to go through it one by one. */
  readonly settings_page?: string;
  /** Asked for a conversation: what its last round waits for. */
  readonly round?: AgentRoundAsks;
}

/** `outputs`: how many of a round's runs keep what they wrote, newest first, so one command over many files does not make a record nobody can open (L5). */
export const AGENT_CHECK_LIMITS = { name: 120, command: 8000, files: 32, checks: 60, output: 4000, outputs: 40, script: 32_000, error: 300 } as const;
export const MOLIS_HOOKS_FILE = ".molis/hooks.json";
/**
 * The beginning of a text that is longer than `limit`, up to a space: where it is cut, half a word may be half a key, which nothing would know for one
 * any more when keys are taken out of it (C-02). One unbroken run that long leaves only the mark.
 */
export const cutAtSpace = (text: string, limit: number): string => text.length <= limit ? text : `${text.slice(0, limit).replace(/\S*$/u, "").trimEnd()}…`;
/** A name as it is kept, on one line; and what a check goes by while it was given none, which is its command the same way. */
export const checkName = (text: string): string => cutAtSpace(text.replace(/\s+/gu, " ").trim(), AGENT_CHECK_LIMITS.name);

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
  read(at: AgentChecksAt): Promise<Omit<AgentChecksView, "folders" | "folder" | "round" | "settings_page">>;
  /** What a round still waits to be told. */
  round(at: AgentChecksAt, run: import("./agent-host.js").AgentRunRef): Promise<AgentRoundAsks>;
  change(at: AgentChecksAt, caller: import("../platform/actions.js").ActionExecutionContext, change: AgentChecksChange): Promise<void>;
  /** Runs one now, kept or not: the person's press is the yes for this one run, and it ends with `signal`, when they stop it or leave. */
  tryOnce(at: AgentChecksAt, check: AgentCheckInput, signal?: AbortSignal): Promise<AgentCheckRun>;
  /**
   * Runs the checks the person just turned on over what a finished round changed, onto that round's record; any other check keeps its own yes.
   * Asked again while it is under way, it waits for that one; with none named it only waits.
   */
  catchUp(run: import("./agent-host.js").AgentRunRef, checks: readonly string[]): Promise<void>;
}

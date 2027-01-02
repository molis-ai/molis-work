/**
 * The platform's execution reminders (62-4B-1f): short notes the Host appends at the tail of a running round's conversation, through
 * the same supplement channel the Host's other notes take, each from a structured fact the Host recorded itself (a write receipt, a
 * size, a count), never from reading the task or a file's words (decision 90). They are marked as the platform's, never the person's,
 * and nothing is computed or written for a round once it is stopping. Every round has them; the page says each one in words (`agentHostNoticeText`).
 *
 * - `scope`: a turn wrote in a package or module outside those the current step has written in so far.
 * - `macro`: a turn changed the project's structure: a new package or module, or the dependency names a `package.json` lists.
 * - `repeat_notice`: the runtime's own note on repeated failures or text (`repeatNotice`). The platform adds no second one.
 * - `living_document`: a file the round keeps growing only by appending (its earlier bytes unchanged) on `appends` turns in a row (a
 *   turn that writes it several times counts once, by what it left), and at least `min_bytes` long, is pointed out once; the count
 *   starts again after that or after a turn that left it any other way.
 *
 * Which of them a Host gives, and from what size on, is recorded with the round (`AgentFrozenStart.execution_reminders`).
 */
export type AgentExecutionReminders = {
  readonly scope: boolean;
  readonly macro: boolean;
  readonly repeat_notice: boolean;
  readonly living_document: { readonly enabled: boolean; readonly appends: number; readonly min_bytes: number };
};

export const DEFAULT_AGENT_EXECUTION_REMINDERS: AgentExecutionReminders = {
  scope: true,
  macro: true,
  repeat_notice: true,
  living_document: { enabled: true, appends: 3, min_bytes: 8192 },
};

/**
 * Which reminder a round was given and the facts it was given it on, for a page to say so in the person's words. Only the Host's
 * own record: the wording the model read is never read back.
 */
export type AgentExecutionReminderFacts =
  | { readonly kind: "living-document"; readonly path: string; readonly bytes: number; readonly appends: number }
  /** Modules are directories in the round's folder that hold a package manifest (`.` is the folder itself). */
  | { readonly kind: "scope"; readonly step_modules: readonly string[]; readonly new_modules: readonly string[] }
  | { readonly kind: "macro"; readonly changes: readonly AgentStructureChange[] }
  /** Another AI looked over what it changed (`AgentSecondLook`) and found this many things, which the round was given once to deal with. */
  | { readonly kind: "second-look"; readonly findings: number }
  /** About to end, and the records still show this of what it changed (`unsettledWork`): each is said once in a piece of work. `more`: how many commands besides, too many to name. */
  | { readonly kind: "unsettled"; readonly items: readonly AgentUnsettledItem[]; readonly more?: number };

/** How many commands that did not succeed the model is told of by name before it ends. */
export const AGENT_UNSETTLED_COMMANDS_TOLD = 12;

/** How a command or a check that did not succeed ended. */
type UnsettledEnd = number | "timed-out" | "signal";

/** One thing the records show of what was changed since the person last wrote. A fact, never a verdict: no receipt says whether a command was a check. */
export type AgentUnsettledItem =
  /** A check the person keeps for the folder: its newest run did not pass or came to nothing, or a file it looks at changed after it passed. */
  | { readonly what: "check"; readonly check_id: string; readonly name: string; readonly state: "failed" | "not-run" | "stale"; readonly end?: UnsettledEnd }
  /** Files changed, and since then no command ran and no check of the person's looked at them. */
  | { readonly what: "unchecked"; readonly files: number }
  /** The newest run of this command line did not succeed. `changed_since`: files changed after it. `failed_before`: it had not succeeded before the first change either. */
  | { readonly what: "command"; readonly command: string; readonly end: UnsettledEnd; readonly changed_since?: true; readonly failed_before?: true };

/**
 * One change to the project's structure a turn made, read from a manifest it wrote, each manifest parsed by its own format only: a
 * manifest of any listed kind that did not exist before (a new package or module), or a `package.json` whose dependency lists gained
 * or lost names, with those added whose version points inside the workspace or at a local folder (`workspace:`, `file:`, `link:`).
 * The dependencies of other kinds of manifest are not parsed.
 */
export type AgentStructureChange =
  | { readonly path: string; readonly change: "new-module" }
  | { readonly path: string; readonly change: "dependencies"; readonly added: readonly string[]; readonly removed: readonly string[]; readonly local: readonly string[] };

import { childWork, editedPaths, isTerminalAgentPhase, type AgentCheckRun, type AgentRoundChecks, type AgentSubagentView, type CommandCheck, type CommandEnd, type HelperCommand, type OwnCheck, type RoundChecks, type WorkRound, type WriteRun } from "@molis-ai/molis-work-contracts/services/agent-host";
import { briefCommand, checkReasonText, format, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * What a round's commands and the person's own checks came to (`roundChecks`), in words: the page under the answer and the saved report say the same.
 */

/**
 * The latest round that changed files and came to its end, with no commit known since: Git takes the files over from there. A commit the
 * person makes themselves is known once a later round starts from it.
 */
export function waitsForCommit<Run extends WriteRun & { readonly phase: string; readonly commits?: unknown; readonly code_revision?: string | null; readonly light?: unknown }>(run: Run, all: readonly Run[]): boolean {
  return !run.light && run.phase === "completed" && !run.commits && editedPaths(run).length > 0
    && all.slice(all.indexOf(run) + 1).every(later => !later.light && isTerminalAgentPhase(later.phase) && !later.commits && later.code_revision === run.code_revision && !editedPaths(later).length);
}

/** A finished command's end from its verified receipt: its exit code, or why it has none. */
export const endWords = (end: CommandEnd): string => typeof end === "number" ? end === 0 ? uiText.text("coding.timeline.end.ok") : uiText.text("coding.timeline.end.exit", { code: end })
  : { cancelled: uiText.text("coding.timeline.end.cancelled"), "timed-out": uiText.text("coding.timeline.end.timed-out"), signal: uiText.text("coding.timeline.end.signal"), unknown: uiText.text("coding.timeline.end.unknown") }[end];

/** What a command's newest run came to, as its row under the answer and the saved report both say it. */
export const checkWords = (check: Pick<CommandCheck, "end" | "stale" | "failed_before">): string => check.end === 0 ? uiText.text(check.stale ? "coding.reading.check-stale" : "coding.reading.check-passed")
  : [uiText.text(check.stale ? "coding.reading.check-failed-stale" : "coding.reading.check-failed", { end: endWords(check.end) }), ...(check.failed_before ? [uiText.text("coding.reading.check-failed-before")] : [])].join(" · ");

const FAILED = { running: "coding.checks.running", passed: "coding.checks.passed", failed: "coding.checks.failed", "not-run": "coding.checks.not-run" } as const;
/** What a check goes by: the name the person knows it by, or what the language server's look at the changed files is called here. */
export const checkTitle = ({ origin, display_name }: Pick<AgentCheckRun, "origin" | "display_name">) => origin === "platform" ? uiText.text("coding.checks.language-server") : display_name;
/** One check and what it came to, in one phrase. */
export const ownCheckName = ({ state, run }: { readonly state: OwnCheck["state"]; readonly run: Pick<AgentCheckRun, "origin" | "display_name" | "waiting"> }): string => uiText.text(state === "running" && run.waiting ? "coding.checks.waiting" : FAILED[state], { name: checkTitle(run) });

/** What the language server found, where and how much, by the record of its look. */
function foundErrors({ errors }: Pick<AgentCheckRun, "errors">): { readonly name: string; readonly meta: string } | undefined {
  if (!errors) return undefined;
  const { count, files, first } = errors, file = first.path.split("/").at(-1)!;
  return files > 1 ? { name: uiText.text("coding.outcome.errors-in-files", { files: uiText.text("coding.reading.files", { count: files }), count }), meta: uiText.text("coding.outcome.error-in", { file, line: first.line, text: first.text }) }
    : { name: uiText.text("coding.outcome.errors", { file, count }), meta: uiText.text("coding.outcome.error-at", { line: first.line, text: first.text }) };
}

/** One line of what the person's own checks came to. `checks`: those a line of several speaks for. */
export interface OwnCheckLine { readonly key: string; readonly kind: "failed" | "not-run" | "stale" | "passed"; readonly name: string; readonly meta: string; readonly check?: Pick<OwnCheck, "state" | "run">; readonly checks?: readonly OwnCheck[]; readonly loosened?: string }

/**
 * What the person's own checks came to, as the rows under the answer and the saved report both say it: each that did not pass by itself, the rest in one.
 * The language server's look is among them only while it found something: that it found nothing is no check of what the change does.
 */
export function ownCheckLines({ own, broke, clear }: Pick<RoundChecks, "own" | "broke" | "clear">): readonly OwnCheckLine[] {
  const amiss = own.filter(one => one.state === "failed" || one.state === "not-run"), good = own.filter(one => one.state === "passed" && one.run.origin !== "platform"), fresh = good.filter(one => !one.stale), stale = good.filter(one => one.stale);
  const names = (checks: readonly OwnCheck[]) => format.list.text(checks.map(one => checkTitle(one.run))), files = [...new Set(fresh.flatMap(one => one.run.loosened_by ?? []))], loosened = files.length ? uiText.text("coding.checks.loosened", { files: format.list.text(files) }) : "";
  const facts = (one: OwnCheck, first = "") => [first || (one.state === "not-run" ? checkReasonText(one.run.reason) : one.run.exit_code === undefined ? "" : endWords(one.run.exit_code)), one.stale ? uiText.text("coding.checks.stale") : ""].filter(Boolean).join(" · ");
  return [...amiss.map((one): OwnCheckLine => { const found = one.state === "failed" ? foundErrors(one.run) : undefined; return { key: one.check_id, kind: one.state as "failed" | "not-run", name: found?.name ?? ownCheckName(one), meta: facts(one, found?.meta), check: one }; }),
    ...broke.map(one => ({ key: one.check_id, kind: "not-run" as const, name: uiText.text("coding.checks.let-by", { name: one.display_name }), meta: one.exit_code === undefined ? "" : endWords(one.exit_code), check: { state: "not-run" as const, run: one } })),
    ...(stale.length ? [{ key: "stale", kind: "stale" as const, name: names(stale), meta: uiText.text("coding.reading.check-stale"), checks: stale }] : []),
    ...(fresh.length ? [{ key: "passed", kind: "passed" as const, name: clear ? uiText.text("coding.checks.all-passed") : uiText.text("coding.checks.passed", { name: names(fresh) }),
      meta: [clear ? names(fresh) : "", loosened].filter(Boolean).join(" · "), checks: fresh, ...(loosened ? { loosened } : {}) }] : [])];
}

/** A command that did not pass, as what is left of a round says it; `whole` for the model. One that had failed before the round changed anything is none of it. */
export const failedName = ({ command }: Pick<CommandCheck, "command">, whole = false): string => uiText.text("coding.outcome.failed", { name: (whole ? command : briefCommand(command)) || uiText.text("coding.round.command") });

/** A command that came to no good before the round changed anything is none of what is left of it. */
export const leftOf = ({ end, failed_before }: Pick<HelperCommand, "end" | "failed_before">): boolean => end !== 0 && !failed_before;

/** Where what a sub-task ran came to nothing good is said with whose it was. */
export const helperFacts = ({ end, stale }: Pick<HelperCommand, "end" | "stale">): string => [uiText.text("coding.outcome.helper-ran"), ...(end === 0 ? [] : [endWords(end)]), ...(stale ? [uiText.text("coding.checks.stale")] : [])].join(" · ");

/** What the sub-tasks of a round did in its own folder: of what was done in another one, or in another plugin, only that nothing was done here. */
export const helpersIn = (folder: string | undefined, children: readonly (Partial<Pick<AgentSubagentView, "child_run" | "works_in" | "workspace_path" | "checks" | "earlier">> & { readonly state?: string; readonly activity?: readonly unknown[] })[]): NonNullable<WorkRound["children"]> =>
  children.flatMap(child => {
    const { child_run, works_in, workspace_path, activity, state } = child;
    if (!child_run || !activity || folder === undefined) return [];
    const { session_id } = child_run, frozen = { directory: { canonical_path: folder } };
    return works_in || workspace_path !== folder ? [{ session_id, run: { activity: [], frozen } }]
      : [{ session_id, run: { ...childWork({ ...child, activity: activity as WorkRound["run"]["activity"] }), frozen }, ...(state === "running" ? { going: true as const } : {}) }];
  });

/** The files only its sub-tasks wrote, each with whose it is. */
export const helperFiles = (edited: readonly string[], helpers: WorkRound["children"] = []): readonly (readonly [path: string, session: string])[] =>
  [...new Map(helpers.flatMap(({ session_id, run }) => editedPaths(run).flatMap(path => edited.includes(path) ? [] : [[path, session_id] as const])))];

/** What is known of a command left in the background of which nothing has come. */
export const pendingWords = ({ cut_off }: NonNullable<RoundChecks["pending"]>): string => uiText.text(cut_off ? "coding.timeline.end.unknown" : "coding.outcome.in-background");

/** Text of somebody else's, marked off from the words around it whatever it has in it. */
export function quoted(value: string): string {
  const fence = "`".repeat(Math.max(3, ...(value.match(/`+/g) ?? []).map(item => item.length + 1)));
  return `${fence}\n${value}\n${fence}`;
}

/**
 * What the AI is told for what is left of a round to be put right: each thing by the words the page has for it, and what the checks wrote that only the
 * page may have read, marked as no words of the person's. `besides`: what else is left, each in a few words. Only what still stands is said, none of what was mended since; a command's own end it has seen.
 */
export function fixWords(checks: Pick<RoundChecks, "failed" | "helped" | "own"> | undefined, besides: readonly string[] = []): string | undefined {
  const { failed = [], helped = [], own: theirs = [] } = checks ?? {}, own = theirs.filter(one => one.state === "failed");
  const names = [...[...failed, ...helped].filter(leftOf).map(one => failedName(one, true)), ...own.map(one => foundErrors(one.run)?.name ?? ownCheckName(one)), ...besides];
  const said = own.flatMap(one => {
    const wrote = [...new Set(one.runs.flatMap(run => run.state === "failed" && run.output?.trim() ? [run.output.trim()] : []))];
    return wrote.length ? [`${uiText.text("coding.outcome.fix-output", { name: checkTitle(one.run) })}\n${quoted(wrote.join("\n\n"))}`] : [];
  });
  return names.length ? [uiText.text("coding.outcome.fix-prompt", { what: format.list.text(names) }), ...said].join("\n\n") : undefined;
}

/** What of the round's changes nothing of the person's looked at, and why. */
export const uncheckedLines = (checks: AgentRoundChecks | undefined): readonly { readonly key: string; readonly name: string; readonly meta: string }[] => [
  ...(checks?.unseen ? [{ key: "unseen", name: uiText.text("coding.checks.unseen", { count: checks.unseen }), meta: uiText.text("coding.checks.unseen-why") }] : []),
  ...(checks?.blind ? [{ key: "blind", name: uiText.text("coding.checks.blind"), meta: uiText.text(checks.blind === "no-git" ? "coding.checks.blind-why" : checks.blind === "background" ? "coding.checks.blind-background" : "coding.checks.blind-unknown") }] : [])];

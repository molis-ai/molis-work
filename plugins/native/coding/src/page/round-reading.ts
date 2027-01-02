import { capabilityStepName, isMiswrittenCall, isTerminalOrReconcilingAgentPhase, type AgentCheckRun, type AgentRunView, type AgentToolActivity, agentHostNoticeText, commandEnd, didNotPass, leftRunning, namesItsObject, roundChecks, type CommandCheck, type HelperCommand, type WorkRound, type WriteRun } from "@molis-ai/molis-work-contracts/services/agent-host";
import { readTurn, renderTurn, type ReadingCheck, type ReadingOutcome, type ReadingParts, type ReadingStep, type ReadingTurn } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { briefCommand, checkReasonText, dateArg, escapeHtml, findingNamed, findingsSaid, lookLeft, lookVersion, renderButton, renderMenuItem, renderTurnEnd, renderEndList, t as uiText, type MwButtonOptions, type MwMadeRow, type MwEndFact, type MwEndRow, type PluginIconName, runStateText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderRichText } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { childStepLabel, codingText, materialLabel, type FailureFacts } from "../words.js";
import type { FileReview, RoundCommits } from "../rounds.js";
import { activeSteps, waitsForAnswer } from "../active-steps.js";
import { checkTitle, checkWords, endWords, failedName, fixWords, helperFacts, helperFiles, ownCheckLines, ownCheckName, pendingWords, uncheckedLines } from "../round-checks.js";
import { unseenWork } from "../round-look.js";
import { setAside, type SaidTurn } from "../round-reminded.js";
import { lookFact, lookItems, lookSteps, refutedFact, unlookedFact, type LookContext } from "./round-look-parts.js";
import type { codingTimelineWords } from "./timeline-words.js";

/**
 * One round of Coding as both ends read one (decision 120): what it did in one line, and under its answer what it changed, what its checks came
 * to and what is not known. Coding hands over its records in its own words; the shared reading settles what is folded away. Only the run
 * projection is read: nothing here infers a success it does not state.
 */

/** One tool call, sub-agent or thought of a round, as the run projection records it. */
export interface RoundStep extends Pick<AgentToolActivity, "call_id" | "settled" | "name" | "target" | "activity_kind" | "capability" | "surface" | "read_material_id" | "read_listed" | "output" | "output_truncated" | "output_hidden_lines"
  | "compaction" | "error_code" | "failure_reason" | "ended_by" | "command_end" | "sequence" | "undos" | "child_run"> { readonly state: string; readonly at?: string | null }

export interface ReadRun extends WriteRun, FailureFacts, Partial<Pick<AgentRunView, "tool_previews" | "command_preview" | "retry_wait" | "surface_wait" | "second_look">> {
  readonly ref: { readonly run_id: string };
  readonly phase: string;
  readonly started_at?: string | null;
  readonly ended_at?: string | null;
  readonly activity: readonly RoundStep[];
  /** The memories its model was given, by their ids: their words are the platform's to show. `memory_carried`: opened by an earlier round. */
  readonly memory_recalled?: { readonly injected: readonly { readonly memory_id: string }[]; readonly answered?: readonly { readonly memory_id: string }[] };
  readonly memory_carried?: readonly string[];
  readonly turns?: readonly (SaidTurn & { readonly at?: string | null })[];
  readonly frozen?: { readonly role_id?: string; readonly text_materials?: readonly { readonly material_id: string; readonly title?: string }[] };
  readonly step_board?: { readonly terminal: boolean; readonly nodes: readonly { readonly id?: string; readonly state: string; readonly skipped?: boolean; readonly scope_removed?: boolean; readonly held_by?: "person"; readonly unknown_outcome?: boolean }[] };
  /** The commits the repository gained while the round ran, by whoever made them; absent when that cannot be said. */
  readonly commits?: RoundCommits;
  readonly file_review?: FileReview;
}

/** What became of a step nobody saw end, once its receipt was asked for (`no-word`: it has none). */
export type StepAnswer = "checking" | "no-word" | "completed" | "failed" | "not-dispatched";

export interface ReadContext {
  /** No round came after it: only then does what is left of it ask for anything. */
  readonly newest: boolean;
  /** The session's newest round, with nothing of the session waiting to be checked or undone: only that one can be gone on from. */
  readonly goesOn: boolean;
  /** An earlier round whose unfinished plan is still the session's latest: only the plan can be gone on with. */
  readonly planOpen: boolean;
  /** Latest round with uncommitted edits. The handoff moves from the menu onto the row after review. */
  readonly commits: boolean;
  /** The model is writing its answer. */
  readonly writing: boolean;
  /** What the round was prepared with, as one step; `alone`: it is worth a line though the round did nothing else. */
  readonly prep?: { readonly words: string; readonly detail: string; readonly alone: boolean } | undefined;
  /** The subtask each of its steps started, by the step's call id. */
  readonly children: ReadonlyMap<string, string>;
  readonly answers: ReadonlyMap<string, StepAnswer>;
  /** What its sub-tasks did in the same folder, as far as their records are at hand. */
  readonly helpers?: WorkRound["children"];
  /** The conversation's rounds before it, oldest first, as far as they are at hand without a gap: what one the platform went on with left is still this one's to say. */
  readonly earlier?: readonly WorkRound[];
  /** What its checks came to, where the page has judged that already: by the round's own record, which its steps as drawn here are filled in from. */
  readonly checks?: ReturnType<typeof roundChecks>;
  readonly lines: { readonly added: number; readonly removed: number; readonly files?: readonly { readonly path: string; readonly added: number; readonly removed: number }[] } | null;
  /** Where the person's checks and hooks are kept: this plugin's page in the settings of the project. */
  readonly checksHref: string;
  /** What another AI found as it looked over this piece of work, where that is kept with an earlier round of it (`lookAt`). */
  readonly look?: AgentRunView["second_look"];
  /** Whether each piece of work is looked over, as the person has it; absent until that is read. */
  readonly looksWanted?: boolean | undefined;
  /** What came of a look the person had asked for is newer than the newest round: it stands in the open here, and `goesOn` says whether the AI can be asked to go on with it. */
  readonly lookCame?: { readonly goesOn: boolean } | undefined;
  /** The person is picking from which angles the round's work is to be looked at more closely. */
  readonly picking?: LookContext["picking"];
  /** A saved copy of another device's round: it is only read. */
  readonly passive?: true;
  /** A card at the end of the conversation asks what became of this round's write: the round does not ask as well. */
  readonly asked?: boolean;
  /** The person has just said what became of a write of an earlier round, and this one came to its end: the AI goes on only by their press. */
  readonly answered?: boolean;
}

/**
 * A row of what a round came to, and how the outcome under its answer says it: `left`, what still has to be put right, or `brief`, some words of its line.
 */
export interface RoundRow extends ReadingCheck {
  /** It ran and did not pass: what an earlier round is counted by. */
  readonly missed?: true;
  readonly left?: { readonly name: string; readonly meta?: string };
  readonly brief?: { readonly name: string; readonly value?: string };
  /** What opens in place, as trusted markup, and what can be done about it there. */
  readonly behind?: string;
  readonly foot?: readonly MwButtonOptions[];
}
export interface RoundParts extends ReadingParts { readonly made: readonly RoundRow[]; readonly results: readonly RoundRow[] }
/** What the AI changed that can be taken back keeps a row of its own. */
const isUndo = ({ attrs }: Pick<MwMadeRow, "attrs">) => String(attrs?.["data-reading-key"]).startsWith("undo:");

/** What `draw` gives the page: the line before the answer, what goes under it, and for the end of a long answer what is under way and what already did not come out. */
export interface DrawnRound { readonly process: string; readonly after: string; readonly originalReply?: string; readonly now: string; readonly amiss: string }

/** Steps that change something wherever they reach, a file or a command aside. */
const ACTS = new Set(["dispatch-subagent", "delegate-work", "follow-up-delegated-work", "steer-subagent", "change-capability", "surface-act", "session-send", "command-stop"]);
/** Taking work back and updating memory also change the outcome without asking for a review. */
const CHANGES = new Set([...ACTS, "change-reversible", "stop-delegated-work", "remember", "forget-memory", "erase-from-memory", "suggest-memory"]);
/** Only these go through review; a read started beside one is merely held until the round resumes. */
const REVIEWED = new Set([...ACTS, "edit", "write", "run-command", "start-command"]);
/** What came back is worth reading on its own. The rest answers with data for the model. */
const READABLE = new Set(["run", "start-command", "command-output", "await-commands", "read", "search", "list", "glob", "find-symbol", "read-text", "mcp-read", "compact"]);
/** Said whole in the line: which action it was, and to whom, matters more than how many. */
const NAMED = new Set(["change-capability", "change-reversible", "session-send"]);
const PHASE: Readonly<Record<string, ReadingTurn["phase"]>> = { "awaiting-review": "waiting", "awaiting-input": "waiting", paused: "paused", completed: "ended", stopped: "stopped", cancelled: "stopped", failed: "broken", "reconcile-required": "broken" };
const SHOWN_LINES = 24;

/** How much of what a check said when it stopped a step stands in the step's own line. */
const SAID = 160;
/** What a check wrote, whole: it is bounded where it is kept. */
const shownText = (text: string) => `<pre class="mw-process__tail coding-step-output" translate="no" tabindex="0">${escapeHtml(text)}</pre>`;
/** The person's checks in the settings, or one of them opened there. */
const settingOf = (context: Pick<ReadContext, "checksHref">, check?: string) => ({ variant: "ghost" as const, label: uiText.text("coding.checks.see-setting"), href: check === undefined ? context.checksHref : `${context.checksHref}${context.checksHref.includes("?") ? "&" : "?"}checks_open=${encodeURIComponent(check)}` });

const showOutput = (text: string, item: RoundStep) => {
  const all = text.split("\n"), hidden = Math.max(0, all.length - SHOWN_LINES) + (item.output_hidden_lines ?? 0);
  return `<pre class="mw-process__tail coding-step-output" translate="no" tabindex="0">${escapeHtml([all.slice(0, SHOWN_LINES).join("\n"), ...(hidden ? [uiText.text("coding.timeline.more-lines", { count: hidden })] : []), ...(item.output_truncated ? [uiText.text("coding.timeline.truncated")] : [])].join("\n"))}</pre>`;
};

/** A command's own recorded output, with the same disclosure and truncation in either reader. */
export function checkOutput(step: RoundStep | undefined): string {
  // What a start in the background returned only says that it was started; what it wrote is read where it was looked at.
  const text = step && step.state !== "failed" && step.name !== "start-command" ? step.output?.trim() : "";
  return step && text ? showOutput(text, step) : "";
}

/** A wait the round sleeps in names its end as its object, said in this machine's time. */
const sleepsUntil = (item: Pick<RoundStep, "name" | "target">) => item.name === "sleep-wait" && Number.isFinite(Date.parse(item.target)) ? item.target : "";
const waitingUntil = (at: string) => uiText.text("coding.timeline.until", { time: dateArg(at, "time-with-seconds") });
const baseName = (path: string) => path.split("/").at(-1)!;

/** What a step worked on, in the person's terms: a material of the round by its label, a capability by its title and whose it is (never by its id), anything else as the step names it. */
function stepTarget(item: RoundStep, run: Pick<ReadRun, "frozen">): string {
  const until = sleepsUntil(item), material = item.read_material_id === undefined ? undefined : run.frozen?.text_materials?.find(one => one.material_id === item.read_material_id);
  return until ? waitingUntil(until) : material && materialLabel(material) || item.read_listed?.title || (capabilityStepName(item) ?? (item.name === "compaction" ? "" : item.target));
}

function compactionWords({ compaction, output }: Pick<RoundStep, "compaction" | "output">): string {
  if (!compaction) return output ?? "";
  const { outcome, replaced } = compaction;
  if (outcome === "updated") return Number.isSafeInteger(replaced) ? uiText.text("common.agent.compaction.replaced", { count: replaced! }) : uiText.text("common.agent.compaction.updated");
  return outcome === "started" ? uiText.text("common.agent.compaction.working") : outcome === "skipped" ? uiText.text("common.agent.compaction.skipped")
    : outcome === "cancelled" ? uiText.text("common.agent.compaction.cancelled") : uiText.text("common.agent.compaction.failed");
}

/** A call that was not in its tool's form, and the same tool, or the same capability, called properly after it: on the same object, where the first one named any. */
const writtenAgain = (item: RoundStep, activity: readonly RoundStep[]) => isMiswrittenCall(item) && capabilityStepName(item) !== "" && activity.slice(activity.indexOf(item) + 1).some(later => later.name === item.name && (!item.target || later.target === item.target) && capabilityStepName(later) === capabilityStepName(item) && !isMiswrittenCall(later));

/** A round's unfinished plan steps: those that neither succeeded nor were taken out. */
function planLeft(run: ReadRun): number {
  const { step_board: board } = run;
  if (!board || board.terminal) return 0;
  return activeSteps(board.nodes).filter(node => node.unknown_outcome || !["succeeded", "cancelled"].includes(node.state)).length;
}

/** When the round stopped. One cut off by a restart has no end time: its last recorded moment is when, and one that kept none after its start says no duration. */
function stoppedAt(run: ReadRun): string | undefined {
  return run.ended_at ?? [...run.activity.map(item => item.at), ...(run.turns ?? []).map(turn => turn.at)].filter((at): at is string => typeof at === "string" && (!run.started_at || at > run.started_at)).sort().at(-1);
}

/** It stopped at a write nobody knew the outcome of, and is over: the runtime ends such a round only once somebody or a receipt has said what became of it. */
export const toldSince = ({ phase, stop_category }: Pick<ReadRun, "phase" | "stop_category">): boolean => phase === "failed" && stop_category === "outcome-unknown";

export function createRoundReading(words: ReturnType<typeof codingTimelineWords>) {
  const { kindOf, toolHint, tally } = words;
  const RETRY = { "rate-limited": "coding.live.retry-limited", unavailable: "coding.live.retry-unavailable", "not-sent": "coding.live.retry-not-sent" } as const;
  const SURFACE_WAIT = {
    browser: { person: "coding.live.wait-browser-person", pause: "coding.live.wait-browser-pause", turn: "coding.live.wait-browser-turn" },
    desktop: { person: "coding.live.wait-desktop-person", pause: "coding.live.wait-desktop-pause", turn: "coding.live.wait-desktop-turn" },
  } as const;
  /** Why a look does not go on: the person, or another task, has the page or the computer. */
  const surfaceWait = ({ surface_wait: wait }: ReadRun) => wait && uiText.text(SURFACE_WAIT[wait.surface][wait.for]);
  const BETWEEN: Readonly<Record<string, () => string>> = { starting: () => runStateText("starting"), compacting: () => runStateText("compacting"), pausing: () => uiText.text("coding.live.pausing") };
  const REASON = { "not-authorized": "coding.reading.not-authorized", interrupted: "coding.reading.interrupted", unavailable: "coding.reading.unavailable" } as const;
  const OWN_MARK = { failed: { mark: "failed", attention: true }, "not-run": { mark: "verify", attention: true }, stale: { mark: "stale", attention: true }, passed: { mark: "done" } } as const;
  const CHECKED = { completed: "coding.reading.checked-done", failed: "coding.reading.checked-failed", "not-dispatched": "coding.reading.checked-not-run" } as const;

  const outcomeOf = (item: RoundStep, waiting: boolean, over: boolean): ReadingOutcome => {
    if (item.state === "started") return waiting && REVIEWED.has(item.name) ? "waiting" : "running";
    if (item.state === "queued" || item.state === "running") return "running";
    if (item.state === "failed") return item.ended_by === "person-declined" ? "declined" : item.name === "subagent" && item.error_code === "CANCELLED" || item.compaction?.outcome === "cancelled" ? "stopped" : "failed";
    const end = item.state === "completed" ? commandEnd(item) : "unknown";
    // While the round goes on, a command that just finished has its receipt still on the way: that is not a result in doubt.
    return end === "cancelled" ? "stopped" : end === "unknown" && (over || item.state !== "completed") ? "unknown" : "done";
  };

  /** What came back of a step, as far as it is for people: a command's lines, what a read found. Never the runtime's own wording of a refusal. */
  const detailOf = (item: RoundStep, key: string, child: string | undefined): string => {
    if (child !== undefined) return `<button class="mw-btn mw-btn--link" type="button" data-coding-child-conversation="${escapeHtml(child)}">${escapeHtml(uiText.text("coding.subtask.open-result"))}</button>`;
    const text = !READABLE.has(key) || item.state === "failed" ? "" : (item.name === "compaction" ? compactionWords(item) : item.output ?? "").trim();
    if (!text) return "";
    const output = showOutput(text, item);
    // A long file must not push all following steps out of the process log.
    return !["run", "start-command", "command-output"].includes(key) && (text.split("\n").length > 4 || text.length > 420) ? folded(output) : output;
  };

  /** One run of a check of the person's among the steps. What it found went back to the model, so one that did not pass is read, not acted on. */
  const checkStep = (one: AgentCheckRun): ReadingStep => {
    const name = ownCheckName({ state: one.state === "stopped-step" ? "failed" : one.state, run: one }), output = one.state === "passed" ? "" : (one.output ?? "").trim(), all = output.split("\n");
    return { id: `check:${one.run_id}`, icon: "clipboard", outcome: one.state === "running" ? "running" : one.state === "not-run" ? one.reason === "cancelled" || one.reason === "turned-off" ? "stopped" : "failed" : "done",
      // One the person set off once the round was over goes on all the same.
      words: { name: checkTitle(one), doing: name, done: name }, shown: true, ...(one.state === "running" ? { outlives: true as const } : {}),
      // One that came to nothing did not run, and is no read that failed: its own row says so.
      ...(one.state === "not-run" ? { matters: true } : { tally: { key: "own-check", thing: one.check_id, ran: true as const, say: (count: number) => uiText.text("coding.checks.tally", { count }) } }), same: `check:${one.check_id}:${one.pace === "file" ? one.files[0] ?? "" : ""}`,
      ...(one.state === "failed" ? { unpassed: one.exit_code === undefined ? uiText.text("coding.checks.failed-short") : endWords(one.exit_code) } : {}), ...(one.state === "not-run" ? { reason: checkReasonText(one.reason) } : {}),
      ...(output ? { detail: `<pre class="mw-process__tail coding-step-output" translate="no" tabindex="0">${escapeHtml([...all.slice(0, SHOWN_LINES), ...(all.length > SHOWN_LINES ? [uiText.text("coding.timeline.more-lines", { count: all.length - SHOWN_LINES })] : [])].join("\n"))}</pre>` } : {}) };
  };
  /** Each run after the step whose result told of it; one with no such step, run by the person's hand or beside the round, by the time it had. */
  const withChecks = (steps: readonly { readonly call?: string; readonly at: string | null | undefined; readonly step: ReadingStep }[], run: ReadRun): ReadingStep[] => {
    const out: { readonly call?: string; readonly at: string | null | undefined; readonly step: ReadingStep }[] = [...steps];
    for (const one of run.checks?.runs ?? []) {
      // What stopped a step, or could not say, is told by that step.
      if (one.when === "before-step" || one.when !== "after-changes" && one.state !== "failed" && one.state !== "not-run") continue;
      let after = out.length;
      const told = one.call_id !== undefined && out.some(({ call }) => call === one.call_id);
      while (after > 0 && (told ? out[after - 1]!.call !== one.call_id : !((out[after - 1]!.at ?? "~") <= one.at))) after--;
      out.splice(after, 0, { at: one.at, ...(told ? { call: one.call_id! } : {}), step: checkStep(one) });
    }
    return out.map(({ step }) => step);
  };

  const stepOf = (item: RoundStep, run: ReadRun, context: ReadContext, over: boolean, said: ReadonlySet<RoundStep>): ReadingStep => {
    const command = item.activity_kind === "command", kind = kindOf(item), on = stepTarget(item, run), label = command && !on ? uiText.text("coding.round.command") : [kind.verb, on].filter(Boolean).join(" "), outcome = outcomeOf(item, run.phase === "awaiting-review", over), end = commandEnd(item);
    // Tidying its context is the platform's, not a thing it was to read or do; a call it wrote wrong and then wrote again never reached anything.
    const aside = kind.tally === "aside" || item.name === "compaction" || writtenAgain(item, run.activity), child = context.children.get(item.call_id), subtask = item.name === "subagent", change = item.activity_kind === "file-change";
    // In a round that is over, one nobody saw end is as much in doubt as one that says so; only a subtask may go on by itself.
    const doubtful = outcome === "unknown" || over && outcome === "running" && !subtask;
    const matters = !aside && (change || CHANGES.has(item.name) || (command || subtask) && outcome !== "done");
    const answer = item.settled?.outcome ?? (context.passive ? undefined : context.answers.get(item.call_id)), settled = answer !== undefined && answer in CHECKED ? { happened: answer === "completed", text: uiText.text(CHECKED[answer as keyof typeof CHECKED], { what: label }) } : undefined;
    const hook = outcome === "failed" ? run.checks?.runs.find(one => one.when === "before-step" && one.call_id === item.call_id && (one.state === "stopped-step" || one.state === "not-run" && one.reason !== "turned-off")) : undefined;
    // What stopped it is said in a line; more of it stands with the step.
    const [first = "", ...rest] = (hook?.state === "stopped-step" ? hook.output ?? "" : "").trim().split("\n"), told = first.length > SAID ? `${first.slice(0, SAID)}…` : first, more = rest.length > 0 || told !== first;
    const reason = hook ? hook.state === "stopped-step" ? told ? uiText.text("coding.checks.stopped-step", { name: hook.display_name, said: told }) : uiText.text("coding.checks.stopped-step-bare", { name: hook.display_name }) : uiText.text("coding.checks.held-step", { name: hook.display_name, reason: checkReasonText(hook.reason) })
      : outcome !== "failed" ? undefined : item.compaction ? compactionWords(item) : toolHint(item.error_code) || (item.failure_reason && item.failure_reason !== "declined" ? uiText.text(REASON[item.failure_reason]) : subtask ? childStepLabel(item) : undefined);
    const detail = hook && more ? shownText((hook.output ?? "").trim()) : detailOf(item, kind.key, child);
    return { id: `${item.sequence ?? ""}:${item.call_id}`, icon: kind.icon as PluginIconName, outcome,
      words: { name: label, doing: outcome === "running" && item.name === "surface-observe" && surfaceWait(run) || [kind.doing, on, ...(item.state === "queued" ? [uiText.text("coding.timeline.queued")] : [])].filter(Boolean).join(" "), done: label },
      ...(kind.tally === "targets" || kind.tally === "calls" ? NAMED.has(kind.key) ? {} : { tally: { key: kind.key === "other" ? `other:${item.name}` : kind.key, ...(kind.tally === "targets" && item.target ? { thing: item.target } : {}), ...(command ? { ran: true as const } : {}), say: (count: number) => tally(kind, count) } } : {}),
      ...(end !== null && didNotPass(end) ? { unpassed: endWords(end) } : {}), ...(aside ? { aside: true as const } : {}), ...(matters ? { matters: true } : {}),
      ...(change && outcome === "done" || said.has(item) ? { shown: true } : {}), ...(subtask ? { outlives: true as const } : {}), ...(item.undos?.length && !context.passive ? { undos: item.undos } : {}),
      // One command line is one command, in the background or not; one still running there speaks for none that ended.
      // Its task board is the AI's to put right: a report that met a newer board and then went through is one thing done.
      ...(item.name === "board-report" ? { same: item.name } : command ? namesItsObject(item.target) ? { same: JSON.stringify([leftRunning(item) ? item.name : "command", item.target]) } : {} : namesItsObject(item.target) && kind.tally === "targets" ? { same: JSON.stringify([item.name, item.target]) } : {}),
      ...(reason ? { reason } : {}), ...(hook || outcome === "failed" && item.error_code === "ROOT_PATH_PROTECTED" ? { held: true as const } : {}), ...(detail ? { detail } : {}), ...(hook && !context.passive ? { action: settingOf(context, hook.check_id) } : {}),
      ...(doubtful && matters ? settled ? { checked: settled } : context.passive ? {} : answer === "checking" ? { checked: answer }
        : { ...(answer === "no-word" ? { checked: answer } : {}), action: { label: uiText.text("coding.reading.check"), attrs: { "data-coding-check-step": item.call_id } } } : {}) };
  };

  /** What is behind a step and longer than the steps themselves: it opens on its own, so an opened line shows what was done first. */
  const folded = (html: string, label = uiText.text("coding.reading.show-detail")) => `<details class="mw-disclosure coding-step-more"><summary>${escapeHtml(label)}</summary>${html}</details>`;

  /** Where it thought it was done and was told of what was left: one step, with what it had said then behind it. */
  const reminded = (run: ReadRun) => setAside({ phase: run.phase, turns: run.turns ?? [], activity: run.activity }).filter(({ notice }) => notice.reminder?.kind === "unsettled").map(({ notice, at, reply }) => { const name = agentHostNoticeText({ ...notice, notice: "execution-reminder" }, codingText) ?? "";
    return { place: at, at: notice.at, step: { id: `reminded:${at}`, icon: "clipboard", outcome: "done", words: { name, doing: name, done: name }, ...(reply?.text ? { detail: folded(renderRichText(reply.text), uiText.text("coding.outcome.said-then")) } : {}) } satisfies ReadingStep }; });

  /** Another AI's looks at the work, each where it began, with what the round had said by then behind the first. */
  const withLooks = <One extends { readonly place: number; readonly at: string | null | undefined; readonly step: ReadingStep }>(steps: readonly One[], { second_look: look, ...run }: ReadRun) => {
    if (!look) return steps;
    const said = setAside({ phase: run.phase, turns: run.turns ?? [], activity: run.activity }).find(({ notice }) => notice.reminder?.kind === "second-look")?.reply?.text;
    return [...steps, ...lookSteps(look, seconds => spell(seconds * 1000), said && folded(renderRichText(said), uiText.text("coding.outcome.said-then"))).map(({ at, step }) => ({ at, step,
      place: Math.max(-1, ...steps.filter(one => one.at && one.at <= at).map(one => one.place)) + 0.5 }))];
  };

  /** The model's thinking as one step, apart from what it did: while it thinks its latest sentence, afterwards how long it took. */
  const thinkingStep = (run: ReadRun, over: boolean, alone: boolean): ReadingStep | undefined => {
    const thoughts = run.activity.filter(item => item.name === "reasoning");
    if (!thoughts.length) return undefined;
    const moments = [run.started_at, ...run.activity.map(item => item.at), ...(run.turns ?? []).map(turn => turn.at)].flatMap(at => at ? [Date.parse(at)] : []);
    // The seconds are counted from the moment before each thought to its last word, as the round recorded them.
    const spent = thoughts.reduce((sum, item) => { const end = item.at ? Date.parse(item.at) : NaN, from = Math.max(...moments.filter(at => at < end)); return Number.isFinite(from) ? sum + end - from : sum; }, 0);
    const live = over ? undefined : thoughts.find(item => item.state === "started");
    // Past what the Host keeps of a thought nothing newer is here to show: better no sentence than one that stands still.
    const latest = live?.output_truncated ? "" : live?.output?.trim().split(/\n+/u).at(-1) ?? "", name = spent >= 1000 ? uiText.text("coding.thinking.took", { duration: spell(spent) }) : uiText.text("coding.thinking.done");
    const body = thoughts.map(item => [item.output_hidden_lines ? uiText.text("coding.timeline.earlier-lines", { count: item.output_hidden_lines }) : "", (item.output ?? "").trim(), item.output_truncated ? uiText.text("coding.timeline.truncated") : ""].filter(Boolean).join("\n")).filter(Boolean).join("\n\n"), thought = `<div class="coding-thinking-body">${escapeHtml(body)}</div>`;
    return { id: "thinking", icon: "sparkles", outcome: live ? "running" : "done", words: { name, doing: latest || kindOf(thoughts[0]!).doing, done: name },
      ...(body ? { detail: over && alone ? thought : folded(thought) } : {}), ...(alone ? { tally: { key: "thinking", say: () => name } } : {}) };
  };

  /** What it does between its steps: waiting to try the model again, writing out its next call, or what its phase says. */
  const between = (run: ReadRun): string | undefined => {
    // Before another AI has begun to read what was changed.
    if (run.second_look?.state === "looking") return uiText.text("coding.look.reading-now");
    if (run.retry_wait) return uiText.text(RETRY[run.retry_wait.reason], { time: dateArg(run.retry_wait.until, "time-with-seconds") });
    const draft = run.phase === "running" ? run.tool_previews?.at(-1) : undefined;
    return draft ? [kindOf(draft).doing, draft.target].filter(Boolean).join(" ") : BETWEEN[run.phase]?.();
  };

  const rowKey = (run: ReadRun, part: string) => ({ attrs: { "data-reading-key": `${part}:${run.ref.run_id}` } });

  /** What the round changed: its files, what the person said of them, and the commits the repository gained meanwhile. */
  const madeRows = (run: ReadRun, context: ReadContext, edited: readonly string[]): RoundRow[] => {
    const id = run.ref.run_id, acts = !context.passive, writes = run.activity.filter(item => item.activity_kind === "file-change" && item.state === "completed").length;
    const accepted = run.file_review?.status === "accepted", review = { "data-coding-change-open": id }, lines = new Map(context.lines?.files?.map(file => [file.path, file]));
    const files = edited.map((path, at): MwEndRow => { const counts = lines.get(path); return { name: path, ...(counts ? { counts } : {}), open: { "data-coding-file": path },
      behind: { id: `change:${id}@${writes}:${at}`, ...(edited.length === 1 ? { along: true as const } : {}) }, attrs: { "data-reading-key": `change:${id}:${at}` } }; });
    // What a sub-task wrote is read where it did it: the round's own comparison has none of it, and its lines are not counted with these.
    const theirs = helperFiles(edited, context.helpers).map(([path, session], at): MwEndRow => {
      const call = run.activity.find(item => item.child_run?.session_id === session)?.call_id, child = acts && call !== undefined ? context.children.get(call) : undefined;
      return { name: path, note: uiText.text("coding.outcome.helper-wrote"), ...(child !== undefined ? { open: { "data-coding-child-conversation": child } } : {}), attrs: { "data-reading-key": `helper-change:${id}:${at}` } }; });
    const all = [...files, ...theirs], name = all.length === 1 ? baseName(all[0]!.name) : uiText.text("coding.reading.files", { count: all.length });
    return [...(all.length ? [{ name, brief: { name }, ...(context.lines && !theirs.length ? { counts: context.lines } : {}),
      ...(acts ? { behind: renderEndList(all), ...(edited.length ? { more: { label: uiText.text("coding.reading.more"), attrs: { "data-coding-round-more": id } } } : {}),
        // Interrupted work keeps its inspection and recovery paths. Only a completed turn offers a personal verdict.
        ...(run.phase === "completed" && edited.length ? { foot: [{ label: uiText.text("coding.review.open"), attrs: review }] } : {}) } : {}), ...rowKey(run, "made") }] : []),
    ...(run.file_review && edited.length ? [{ name: uiText.text(accepted ? "coding.review.accepted" : "coding.review.returned"), mark: accepted ? "done" as const : "verify" as const, ...(acts ? { open: review } : {}), ...rowKey(run, "file-review") }] : []),
    ...(acts && run.phase === "completed" && accepted && context.commits && edited.length ? [{ name: uiText.text("coding.round.commit"), open: { "data-coding-commit-round": id }, ...rowKey(run, "commit") }] : []),
    ...(run.commits ? [{ name: uiText.text("coding.reading.commits", { count: run.commits.count }), ...(acts ? { behind: commitsHtml(run.commits) } : {}), ...rowKey(run, "commits") }] : [])];
  };

  const checkRows = (run: ReadRun, context: ReadContext, checks: ReturnType<typeof roundChecks>): RoundRow[] => {
    const { failed, passed, helped: theirs, rerun, own, broke, clear, none, pending } = checks, acts = !context.passive;
    const note = (text: string) => `<p>${escapeHtml(text)}</p>`;
    const row = (check: CommandCheck, more: Partial<RoundRow>): RoundRow => {
      // One the round goes on with from before stands in the record of the round that ran it.
      const output = acts ? checkOutput((check.run_id === undefined ? run : context.earlier?.find(one => one.run.ref?.run_id === check.run_id)?.run)?.activity[check.activityIndex] as RoundStep | undefined) : "";
      return { name: check.command || uiText.text("coding.round.command"), meta: checkWords(check), ...(output ? { behind: output } : {}), ...more, ...rowKey(run, `check:${check.run_id === undefined ? "" : `${check.run_id}:`}${check.activityIndex}`) };
    };
    // Going to the setting is by the check itself, where it can be changed or turned off.
    const settings = (id?: string) => acts ? { foot: [settingOf(context, id)] } : {};
    const mine = ownCheckLines({ own: own.filter(one => one.state !== "running"), broke, clear }).map(({ key, kind, name, meta, check, checks: several = [], loosened }): RoundRow => {
      const output = acts && check && check.state !== "passed" ? (check.run.output ?? "").trim() : "", word = uiText.text("coding.outcome.passed");
      const list = several.length ? renderEndList(several.map(one => ({ name: checkTitle(one.run), note: uiText.text("coding.outcome.yours"), ...(kind === "passed" ? { value: word } : {}) }))) : "";
      return { name, meta, told: true, ...OWN_MARK[kind], ...(output || list && acts ? { behind: output ? shownText(output) : list } : {}), ...(check?.run.origin === "platform" ? {} : settings(check?.run.check_id)),
        ...(kind === "passed" && !loosened ? { brief: several.length > 1 ? { name: uiText.text("coding.outcome.checks", { count: several.length }), value: uiText.text("coding.outcome.all-passed") } : { name: checkTitle(several[0]!.run), value: word } }
          : kind === "stale" ? { brief: { name, value: meta } } : { left: { name, meta: loosened ?? meta }, ...(kind === "failed" ? { missed: true as const } : {}) }), ...rowKey(run, `own-check:${key}`) };
    });
    const unlooked = uncheckedLines(run.checks).map(({ key, name, meta }): RoundRow => ({ name, meta, mark: "idle", ...(acts ? { behind: note(meta) } : {}), ...settings(), ...rowKey(run, `own-check:${key}`) }));
    const offer: Partial<RoundRow> = acts && (rerun || none && context.goesOn) ? { behind: note(uiText.text("coding.round.card.read-project")), foot: [{ label: uiText.text("coding.round.card.rerun-check"),
      attrs: { "data-coding-read-check": run.ref.run_id, ...(rerun ? { "data-coding-check-call": rerun } : {}) } }] } : {};
    const helper = (one: HelperCommand, at: number): RoundRow => {
      const output = acts ? checkOutput((one.run_id === undefined ? context.helpers : context.earlier?.find(round => round.run.ref?.run_id === one.run_id)?.children)?.find(child => child.session_id === one.session_id)?.run.activity.filter(item => item.target === one.command).at(-1) as RoundStep | undefined) : "", name = briefCommand(one.command) || uiText.text("coding.round.command"), good = one.end === 0;
      return { name, meta: helperFacts(one), mark: one.stale ? "stale" : good ? "done" : "failed", told: true, ...(acts ? { behind: (good || one.failed_before ? note(helperFacts(one)) : "") + output } : {}), ...(good ? { brief: { name, value: uiText.text(one.stale ? "coding.reading.check-stale" : "coding.reading.check-passed") } }
        : one.failed_before ? { brief: { name, value: uiText.text("coding.reading.check-failed-before") } } : { attention: true, missed: true as const, left: { name: failedName(one), meta: helperFacts(one) } }), ...rowKey(run, `helper-check:${at}`) };
    };
    // Of those that passed, the last speaks for the sub-tasks, as it does for the round.
    const helped = [...theirs.filter(one => one.end !== 0), ...theirs.filter(one => one.end === 0).slice(-1)].map(helper);
    const inspected = run.frozen?.role_id === "reader" && run.frozen.text_materials?.some(item => item.material_id === "rerun-check");
    return [...failed.map(check => row(check, { mark: check.stale ? "stale" : "failed", attention: true, ...(check.told ? { told: true as const } : {}),
      ...(check.failed_before ? { brief: { name: briefCommand(check.command) || uiText.text("coding.round.command"), value: uiText.text("coding.reading.check-failed-before") } } : { missed: true as const, left: { name: failedName(check), meta: [endWords(check.end), check.stale ? uiText.text("coding.checks.stale") : ""].filter(Boolean).join(" · ") } }) })),
      ...helped.filter(row => row.attention), ...mine.filter(row => row.attention), ...(passed ? [row(passed, { mark: passed.stale ? "stale" : "done", ...(passed.stale ? { attention: true, ...offer } : {}), brief: { name: briefCommand(passed.command) || uiText.text("coding.round.command"), value: checkWords(passed) } })] : []), ...helped.filter(row => !row.attention), ...mine.filter(row => !row.attention), ...unlooked,
      ...own.filter(one => one.state === "running").map((one): RoundRow => ({ name: ownCheckName(one), mark: "idle", ...rowKey(run, `own-check:${one.check_id}`) })),
      ...(pending ? [{ name: briefCommand(pending.command) || uiText.text("coding.round.command"), meta: pendingWords(pending), mark: "idle" as const, ...rowKey(run, "check:pending") }] : []),
      ...(none ? [{ name: uiText.text("coding.round.no-check"), mark: "idle" as const, ...(context.goesOn ? offer : {}), ...rowKey(run, "check:none") }] : []),
      ...(inspected ? [{ name: uiText.text("coding.round.card.rerun-check"), meta: uiText.text("coding.round.card.read-result"), mark: "idle" as const, ...rowKey(run, "read-only-check") }] : [])];
  };

  /** Why it did not come to its end, and the way on. Only the newest round can be gone on from; one that was cut off is closed first. */
  const wayOn = (run: ReadRun, context: ReadContext, steps: readonly ReadingStep[]): RoundRow | undefined => {
    const left = planLeft(run), id = run.ref.run_id, cut = run.phase === "reconcile-required", explained = run.phase === "completed" ? null : explainFailure(run), open = ["failed", "stopped", "cancelled"].includes(run.phase);
    const attrs = context.passive ? undefined : context.goesOn ? cut ? { "data-coding-recover-continue": id } : open || left ? { "data-coding-continue": id } : context.answered ? { "data-coding-answered-go-on": "" } : undefined : context.planOpen && left ? { "data-coding-continue": id } : undefined;
    if (!attrs && !explained && !left) return undefined;
    // Only while a step's end is still not known is there something to check first. One that has been told since leaves nothing amiss.
    const doubt = cut && steps.some(step => step.action && step.outcome !== "failed" || step.checked === "checking"), amiss = doubt || explained !== null && !toldSince(run);
    const name = explained?.title ?? (attrs && "data-coding-answered-go-on" in attrs ? uiText.text("coding.failure.confirmed") : left ? uiText.text("coding.reading.plan-left", { count: left }) : uiText.text(doubt ? "coding.reading.cut-off" : "coding.reading.can-go-on"));
    // At a question only the person can answer there is nothing to go on with yet: the way on is the plan, where it is asked.
    if (attrs && "data-coding-continue" in attrs && run.phase === "completed" && waitsForAnswer(run.step_board?.nodes ?? []))
      return { mark: "partial", name: uiText.text("coding.reading.plan-asks"), actions: [{ variant: "secondary", label: uiText.text("coding.plan.see"), attrs: { "data-coding-plan-open": id } }], ...rowKey(run, "way-on") };
    // 「可以接着做」 is said where it can be pressed.
    return { mark: amiss ? "failed" : left ? "partial" : "stopped", name, meta: [attrs || !toldSince(run) ? explained?.hint : "", explained && left ? uiText.text("coding.reading.plan-left", { count: left }) : ""].filter(Boolean).join(" "), ...(amiss ? { attention: true } : {}),
      ...(attrs ? { actions: [{ variant: "secondary", label: uiText.text(left && !cut ? "coding.round.continue-plan" : "coding.reading.go-on"), attrs }] } : {}), ...rowKey(run, "way-on") };
  };

  /** What opens under a row or a word: what it came from, then what can be done about it. */
  const behindOf = ({ behind = "", foot = [], more, attrs }: Pick<RoundRow, "behind" | "foot" | "more" | "attrs">, acts: readonly MwButtonOptions[] = []): { readonly id: string; readonly html: string } | undefined => {
    const can = [...foot, ...acts].map(action => renderButton({ ...action, variant: "ghost", size: "sm" })).join("") + (more ? renderButton({ variant: "ghost", icon: "more", iconOnly: true, size: "sm", label: more.label, attrs: { title: more.label, "aria-haspopup": "menu", "aria-expanded": "false", ...more.attrs } }) : "");
    const html = behind + (can ? `<div class="mw-turn-end__foot">${can}</div>` : "");
    return html ? { id: `behind:${attrs!["data-reading-key"]}`, html } : undefined;
  };

  /**
   * How the round came out, as it is read at a glance (115-7): what is left to be put right, with one way to have it done, and one line for the rest. Only
   * the newest round asks for anything, and an earlier one whose plan can still be gone on with: what was left of an earlier one is some words of its
   * line, those that did not pass as how many.
   */
  const endOf = (run: ReadRun, context: ReadContext, { made, results: rows }: RoundParts, checks: ReturnType<typeof roundChecks>): string => {
    const key = (row: RoundRow) => ({ attrs: { "data-reading-key": row.attrs!["data-reading-key"] } });
    const asks = rows.filter(row => row.left || row.actions || row.mark === "failed" && !row.brief), way = asks.find(row => row.attrs?.["data-reading-key"] === `way-on:${run.ref.run_id}`), left = context.newest ? asks : way?.actions ? [way] : [], past = asks.filter(row => !left.includes(row)), missed = past.filter(row => row.missed);
    const words = ({ name, meta, left }: RoundRow) => { const under = left ? left.meta : meta; return { name: left?.name ?? name, ...(under ? { meta: under } : {}) }; };
    // How to go on is not said where it cannot be done from any more. What failed says so on the line itself: its name alone reads as done.
    const since = past.filter(row => !row.missed).map((row): MwEndFact => { const { name, meta } = words(row), behind = behindOf({ ...row, behind: (meta && row !== way ? `<p>${escapeHtml(meta)}</p>` : "") + (row.behind ?? "") }, row.actions); return { name, ...(meta && row.mark === "failed" && row !== way ? { value: meta } : {}), ...(behind ? { behind } : {}), ...key(row) }; });
    const facts = [...made.filter(row => !isUndo(row)), ...rows.filter(row => !asks.includes(row))].map((row: RoundRow): MwEndFact => { const behind = behindOf(row), value = row.brief ? row.brief.value : row.behind ? undefined : row.meta;
      return { name: row.brief?.name ?? row.name, ...(row.counts ? { counts: row.counts } : {}), ...(value ? { value } : {}), ...(row.open ? { open: row.open } : behind ? { behind } : {}), ...key(row) }; });
    const before = missed.length ? [{ name: uiText.text("coding.outcome.left", { count: missed.length }), behind: { id: `behind:left:${run.ref.run_id}`, html: renderEndList(missed.map(row => { const { name, meta } = words(row), behind = behindOf(row, row.actions); return { name, ...(meta ? { note: meta } : {}), ...(behind ? { behind } : {}), ...key(row) }; })) }, ...rowKey(run, "left") }] : [];
    const look = context.look ?? run.second_look, at: LookContext = { run_id: run.ref.run_id, acts: context.newest && !context.passive, open: (context.newest || context.lookCame !== undefined) && !context.passive, busy: look?.state === "looking" || look?.deeper?.state === "looking", goesOn: context.newest ? context.goesOn : context.lookCame?.goesOn === true, live: !context.passive, wanted: context.looksWanted, picking: context.picking,
      failure: (category => category && explainFailure({ phase: "failed", stop_category: category })?.title)(look?.deeper?.state === "not-done" ? look.deeper.stop_category : look?.stop_category) };
    const found = look && at.open ? lookItems(look, at) : [];
    const seen = look && lookVersion(look);
    const fix = at.open && at.goesOn && !at.busy && !way?.actions && roundFixWords(context.newest ? checks : undefined, look) !== undefined;
    return renderTurnEnd({ label: uiText.text("common.reading.results"), facts: [...before, ...since, ...facts, ...(look ? [lookFact(look, at), ...[refutedFact(look, at)].flatMap(one => one ?? [])] : at.acts && at.wanted !== undefined && unseenWork({ run, ...(context.helpers ? { children: context.helpers } : {}) }, context.earlier) ? [unlookedFact(at)] : [])], left: [...left.map(row => { const behind = behindOf(row); return { ...words(row), failed: row.mark === "failed" || row.mark === "stale" && row.left !== undefined && row !== way, ...(behind ? { behind } : {}), ...(row.actions ? { actions: row.actions } : {}), ...key(row) }; }), ...found],
      ...(fix ? { act: { label: uiText.text(found.length > 1 ? "coding.look.fix-all" : "coding.outcome.fix"), attrs: { "data-coding-fix-run": run.ref.run_id } } } : {}), ...(seen ? { note: seen } : {}) });
  };

  /** How many memories the round was given. Which ones is the platform's to show, in the place behind the line once that is opened. */
  const memoryStep = (ids: readonly string[]): ReadingStep => {
    const count = ids.length, name = uiText.text("coding.reading.memories-step", { count });
    return { id: "memories", icon: "sparkles", outcome: "done", words: { name, doing: name, done: name }, tally: { key: "memories", say: () => uiText.text("coding.reading.memories", { count }) },
      detail: `<div class="coding-looked" data-coding-memory-looked="${escapeHtml(ids.join(" "))}"></div>` };
  };

  const turnOf = (run: ReadRun, context: ReadContext, checks: ReturnType<typeof roundChecks>): ReadingTurn => {
    const over = isTerminalOrReconcilingAgentPhase(run.phase), phase = PHASE[run.phase] ?? "live", tools = run.activity.filter(item => item.name !== "reasoning");
    const said = new Set([...checks.failed, ...(checks.passed ? [checks.passed] : [])].flatMap(check => check.run_id === undefined ? [run.activity[check.activityIndex]!] : [])), thinking = thinkingStep(run, over, !tools.length);
    const prep = context.prep && (context.prep.alone || tools.length || thinking) ? context.prep : undefined, end = over ? stoppedAt(run) : undefined;
    const given = run.memory_recalled, own = (given?.injected ?? []).filter(one => !run.memory_carried?.includes(one.memory_id));
    const memories = [...new Set([...own, ...given?.answered ?? []].map(one => one.memory_id))];
    // Looking them up is one thing with what came of it.
    const steps = [...(memories.length ? [memoryStep(memories)] : []), ...(prep ? [{ id: "prep", icon: "folder" as const, outcome: "done" as const, words: { name: prep.words, doing: prep.words, done: prep.words }, detail: folded(prep.detail) }] : []), ...(thinking ? [thinking] : []), ...withChecks([...withLooks([...tools.filter(item => !(memories.length && item.name === "list-memories" && item.state === "completed")).map(item => ({ place: item.sequence ?? (run.turns?.length ?? 0) + run.activity.indexOf(item), call: item.call_id, at: item.at, step: stepOf(item, run, context, over, said) })), ...reminded(run)], run)].sort((a, b) => a.place - b.place), run)];
    const now = over ? undefined : between(run), look = over ? undefined : run.second_look, found = look?.state === "looking" ? 0 : look?.findings.filter(one => one.stands === "open").length ?? 0;
    const beside = look?.state === "looking" ? look.again ? "" : uiText.text("coding.reading.files", { count: look.files.length }) : found ? uiText.text("coding.look.found", { count: found }) : "";
    return { id: run.ref.run_id, phase, steps, writing: context.writing, ...(end && run.started_at ? { seconds: (Date.parse(end) - Date.parse(run.started_at)) / 1000 } : {}),
      ...(!over && run.started_at ? { since: run.started_at } : {}), ...(now ? { now } : {}), ...(beside ? { beside } : {}), ...(run.command_preview?.tail.length ? { tail: run.command_preview.tail } : {}),
      made: madeRows(run, context, checks.edited), checks: checkRows(run, context, checks) };
  };

  /** A failure explained in the person's words from its structured fields, with what to do next. */
  function explainFailure(input: FailureFacts) {
    const matched = words.explainFailure(input);
    return matched ? { title: matched.title, hint: matched.hint } : null;
  }

  const checksOf = (run: ReadRun, { checks, helpers, earlier }: ReadContext) => checks ?? roundChecks(run, helpers, earlier);

  /** The round's parts, before they are markup: its line, what it changed, what its checks and failures came to, and what is not known. */
  function read(run: ReadRun, context: ReadContext): RoundParts {
    const turn = turnOf(run, context, checksOf(run, context)), drawn = readTurn(turn), parts = context.asked ? { ...drawn, unsettled: drawn.unsettled.filter(one => one.state === "settled") } : drawn, on = isTerminalOrReconcilingAgentPhase(run.phase) ? wayOn(run, context, turn.steps) : undefined;
    return { ...parts, results: [...parts.results, ...(on ? [on] : [])] };
  }
  function draw(run: ReadRun, context: ReadContext): DrawnRound {
    const parts = read(run, context), { process, after, originalReply } = renderTurn({ ...parts, made: parts.made.filter(isUndo), results: [] }), over = isTerminalOrReconcilingAgentPhase(run.phase);
    return { process, after: (over ? endOf(run, context, parts, checksOf(run, context)) : "") + after, ...(originalReply ? { originalReply } : {}), now: parts.process?.state === "live" ? parts.process.text : "", amiss: parts.process?.amiss ?? "" };
  }
  return { read, draw, explainFailure };
}

/** What the AI is told for all that is left of a round to be put right: what its checks came to, and what another AI found. `only`: that one finding. `checks`: none of a round that is not the newest, whose files later ones have changed. */
export function roundFixWords(checks: ReturnType<typeof roundChecks> | undefined, look: AgentRunView["second_look"], only?: string): string | undefined {
  const findings = lookLeft(look).filter(one => only === undefined || one.id === only), told = fixWords(only === undefined ? checks : undefined, findings.map(findingNamed));
  return told && [told, ...(findings.length ? [findingsSaid(findings)] : [])].join("\n\n");
}

/** What else can be done with what a round changed. `onLine`: its line offers the commit already. */
export function roundMenuHtml(run: { readonly ref: { readonly run_id: string }; readonly phase: string; readonly commits?: unknown; readonly turn_changes?: readonly unknown[] }, onLine: boolean): string {
  const id = run.ref.run_id;
  return [renderMenuItem({ label: uiText.text("coding.reading.compare"), iconName: "columns", attrs: { "data-coding-change-open": id } }),
    ...(run.phase === "completed" && !onLine ? [renderMenuItem({ label: uiText.text("coding.round.commit"), iconName: "git-branch", attrs: { "data-coding-commit-round": id } })] : []),
    renderMenuItem({ label: uiText.text("coding.report.label"), iconName: "file", attrs: { "data-coding-report-open": id } }),
    ...(run.turn_changes?.length ? [renderMenuItem({ label: uiText.text("coding.reading.rewind"), iconName: "history", attrs: { "data-coding-round-rewind": id } })] : [])].join("");
}

/** The commits by name, newest first; the ones too many to name are counted. */
function commitsHtml({ commits, count }: RoundCommits): string {
  const left = count - commits.length;
  return `<ul class="coding-round-commits">${commits.map(one => `<li><code title="${escapeHtml(one.commit)}">${escapeHtml(one.commit.slice(0, 7))}</code><span>${escapeHtml(one.subject)}</span></li>`).join("")}</ul>`
    + (left > 0 ? `<p>${escapeHtml(uiText.text("coding.reading.commits-others", { count: left }))}</p>` : "");
}

/** A length of time as people say it. */
export function spell(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return seconds < 60 ? uiText.text("coding.timeline.seconds", { seconds }) : seconds < 3600 ? uiText.text("coding.timeline.minutes", { minutes: Math.floor(seconds / 60), seconds: seconds % 60 }) : uiText.text("coding.timeline.hours", { hours: Math.floor(seconds / 3600), minutes: Math.floor(seconds / 60) % 60 });
}

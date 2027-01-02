import { renderMadeList, renderProcessLine, renderUnsettled, type MwMadeRow, type MwProcessLineOptions, type MwProcessStep, type MwUnsettledOptions } from "./reading.js";
import type { MwButtonOptions, PluginIconName } from "./state-ring.js";
import { t } from "#ui-text";
import type { AgentActivityKind, AgentMaterialDeliveryMode, AgentMaterialUse, AgentStepUndo } from "@molis-ai/molis-work-contracts/services/agent-host";
import { WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { MATERIALS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { KNOWLEDGE_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/knowledge";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";

/**
 * How one turn is read, decided once for the Assistant and Coding (decision 120; specs/conversation-execution-ui §8.4). Each end hands over
 * what its own records say, in its own words for its own steps. What is folded away, what stays in the open and what is never called a
 * failure is settled here, so the two cannot tell the same turn differently. It reads outcomes, never wording.
 */
export type ReadingOutcome =
  /** Going on. In a turn that is over, nobody saw it end: it is read as `unknown`, unless it `outlives` the turn. */
  | "running"
  /** Held for the person. In a turn that is over, it is read as `not-run`, unless it `outlives` the turn. */
  | "waiting"
  | "done"
  /** The person said no. It did not run, and nothing went wrong. */
  | "declined"
  /** The turn was over before it ran. */
  | "not-run"
  /** It had begun when the person ended it, by itself or with what it belonged to. Nothing went wrong, and what it had done by then stays. */
  | "stopped"
  | "failed"
  /** Sent, and nothing says whether it happened. */
  | "unknown";

export interface ReadingStep {
  readonly id: string;
  readonly icon: PluginIconName;
  readonly outcome: ReadingOutcome;
  /** The step as a name (「建提醒『…』」), while it goes on, and done. `short` names it in the folded line. */
  readonly words: { readonly name: string; readonly doing: string; readonly done: string; readonly short?: string };
  /** How the folded line counts it: steps of one `key` are said once, with how many different `thing`s they touched.
   * `ran`: the phrase only says it was run (「跑了 2 个检查」), so one that ended badly counts, and so does one a row speaks for. Absent: only in the
   * steps, except for one that `matters` and that no row says: what it changed is then said in its own `done` words. */
  readonly tally?: { readonly key: string; readonly thing?: string; readonly ran?: true; readonly say: (count: number) => string };
  /** It ran and came to something other than a success, and nothing on record tells a check from a look around (a command's exit code): how it ended.
   * The line counts it from the moment it ends, and it is never called a failure. One that has to be read whole is a row in `checks`, and `shown`. */
  readonly unpassed?: string;
  /** The AI's own housekeeping, such as its task board: it stays among the steps, however it went. */
  readonly aside?: true;
  /** It changes or checks something. Then a failure or a doubt outlives the turn and is said outside the folded line; a read only served the answer. */
  readonly matters?: boolean;
  /** A row under the answer already says what this step did. A step that deleted or published what an earlier one edited is not said by the edit's row. */
  readonly shown?: boolean;
  /** What it changed that the person can take back, or has (`AgentToolActivity.undos`), each a row of its own under the answer. */
  readonly undos?: readonly AgentStepUndo[];
  /** The same call on the same object, by the record of both. Which action it was is not enough: two reminders are two things. A later one that is done makes good an earlier failure, and one that ran, or was refused again, speaks for an earlier refusal. */
  readonly same?: string;
  /** Work of its own, such as a subtask in the background: the turn may be over while it goes on. The line then says so. It also `matters`. */
  readonly outlives?: true;
  /** Why it did not finish, in the person's words. */
  readonly reason?: string;
  /** With `failed`: it was kept from being done, by a check of the person's or because the file may not be changed. Like a refusal it leaves the
   * model's reply open, for that is where the person reads what was done instead. */
  readonly held?: true;
  /** Trusted markup: a command's output, a call's facts. */
  readonly detail?: string;
  /** What is right to do now, from the owner of the step. Never offered for a refusal. A read that failed and has one is said outside the line as well:
   * it is the person's to do, and folded away nobody would. */
  readonly action?: MwButtonOptions;
  /** With `action` on a failure, the other way on, such as going on without it. */
  readonly alternative?: MwButtonOptions;
  /** Its owner is being asked, or has answered, what became of an unknown one. Only an answer that names this step counts.
   * `no-word`: it was asked and has nothing on record for this step, or answered about the turn alone. That is said in place, and it can be asked again. */
  readonly checked?: "checking" | "no-word" | { readonly happened: boolean; readonly text: string };
}

/** What a check came to. `told`: the model was told of it and answers to it, as of a check of the person's; not a command it only ran to back its own words. */
export interface ReadingCheck extends MwMadeRow { readonly told?: true }

export interface ReadingTurn {
  /** Ends a turn's keys, so two turns on one page never share one. Of a turn whose steps have `undos`, its round's id. */
  readonly id: string;
  /** `stopped`: the person ended it. `broken`: it ended by itself before it was finished. */
  readonly phase: "live" | "waiting" | "paused" | "ended" | "stopped" | "broken";
  readonly steps: readonly ReadingStep[];
  /** The model is writing its answer. */
  readonly writing?: boolean;
  readonly seconds?: number;
  /** While it goes on, when it began: the line keeps the time, and the page moves it (`data-reading-since`). */
  readonly since?: string;
  /** What it does between its steps, in its owner's words: waiting to try the model again, asleep until a time. */
  readonly now?: string;
  /** While it goes on, a few quiet words beside what it is doing. */
  readonly beside?: string;
  /** The last lines of the command that is running. */
  readonly tail?: readonly string[];
  /** What this turn made, each from its own record; never what an earlier turn made. */
  readonly made?: readonly MwMadeRow[];
  readonly checks?: readonly ReadingCheck[];
}

export interface ReadingParts {
  /** Disclosure label for the verbatim model reply when the execution record takes precedence. */
  readonly originalReply?: string;
  readonly process: MwProcessLineOptions | null;
  readonly made: readonly MwMadeRow[];
  /** Checks, then what did not finish: read before the person moves on. */
  readonly results: readonly MwMadeRow[];
  readonly unsettled: readonly MwUnsettledOptions[];
}

const joined = (parts: readonly string[]) => parts.reduce((a, b) => t.text("common.reading.join", { a, b }));
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** A failure a later call of the same thing made good, or a refusal a later one speaks for: the person took it back, or refused it again. */
const madeGood = (step: ReadingStep, at: number, steps: readonly ReadingStep[]) => step.same !== undefined && steps.slice(at + 1).some(later => later.same === step.same
  && (step.unpassed || step.outcome === "failed" || step.outcome === "stopped" ? later.outcome === "done" && (!later.unpassed || Boolean(step.unpassed)) : step.outcome === "declined" && later.outcome !== "not-run"));

export function readingTime(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  return whole < 60 ? t.text("common.reading.seconds", { n: whole }) : t.text("common.reading.minutes", { m: Math.floor(whole / 60), s: whole % 60 });
}

/** The word before what a turn made. Without a record of which it was, it is only said to have been worked on. One without a record whose
 * object is gone by now is no row at all: its step says what was done to it. */
export const madeVerb = (change: "created" | "updated" | undefined): string => t.text(change === "created" ? "common.reading.verb-created" : change === "updated" ? "common.reading.verb-updated" : "common.reading.verb-touched");

function stepLine(step: ReadingStep, good: boolean): MwProcessStep {
  const note = step.outcome === "done" && step.unpassed ? step.unpassed : step.outcome === "waiting" ? t.text("common.reading.waiting") : step.outcome === "declined" ? t.text("common.reading.step-declined") : step.outcome === "not-run" ? t.text("common.reading.step-not-run")
    : step.outcome === "stopped" ? t.text("common.reading.step-stopped") : good ? t.text("common.reading.step-again") : step.outcome === "failed" ? step.reason ?? t.text("common.reading.step-failed")
    : step.outcome === "unknown" ? typeof step.checked === "object" ? step.checked.text : t.text("common.reading.step-unsure") : undefined;
  const settled = step.outcome === "unknown" && typeof step.checked === "object";
  return { icon: step.icon, text: step.outcome === "running" ? step.words.doing : step.outcome === "done" ? step.words.done : step.words.name,
    ...(note ? { note } : {}), ...(step.outcome === "running" ? { state: "running" as const } : step.outcome === "failed" && !good ? { state: "failed" as const } : step.outcome === "unknown" && !settled ? { state: "verify" as const } : {}),
    ...(step.detail ? { detail: step.detail } : {}), attrs: { "data-reading-key": step.id } };
}

/** What the line says did not come out, whatever else is going on. While the turn goes on that is all of it: no row under the answer says any of it yet. */
function amiss(steps: readonly ReadingStep[], good: ReadonlySet<ReadingStep>, live: boolean): string[] {
  const open = steps.filter(step => !good.has(step) && !step.aside), own = (step: ReadingStep) => Boolean(step.matters);
  const failed = live ? open.filter(step => step.outcome === "failed" && own(step)).length : 0;
  const missed = open.filter(step => (step.outcome === "failed" && (live || !step.action) || step.outcome === "unknown") && !own(step) && step.checked === undefined).length;
  const unpassed = open.filter(step => step.outcome === "done" && step.unpassed && (live || !step.shown)).length;
  return [...(failed ? [t.text("common.reading.not-done", { n: failed })] : []), ...(unpassed ? [t.text("common.reading.unpassed", { n: unpassed })] : []), ...(missed ? [t.text("common.reading.missed", { n: missed })] : [])];
}

/** What a turn that is over did, in one line: only what no row says, and what it could not read. One cut short says that first, then what it changed all the same. */
function endedLine(turn: ReadingTurn, good: ReadonlySet<ReadingStep>): string {
  const cut = turn.phase === "stopped" ? t.text("common.reading.stopped") : turn.phase === "broken" ? t.text("common.reading.broken") : "";
  const groups = new Map<string, { say: (count: number) => string; things: Set<string>; calls: number }>(), whole = new Set<string>();
  for (const step of turn.steps) {
    // Still going on, or held for the person, after the turn: only one that `outlives` it is.
    if (step.outcome === "running" || step.outcome === "waiting") whole.add(step.outcome === "running" ? step.words.doing : t.text("common.reading.waiting"));
    if (step.outcome === "stopped" && step.matters && !step.shown && !good.has(step) && turn.phase !== "stopped") whole.add(t.text("common.reading.stopped-one", { what: step.words.short ?? step.words.name }));
    const unsaid = step.outcome === "done" && !step.shown && (step.matters || !cut);
    if (!step.tally) { if (unsaid && step.matters) whole.add(step.words.done); continue; }
    if (!unsaid && !(step.tally.ran && !cut && (step.outcome === "done" || step.outcome === "failed"))) continue;
    const group = groups.get(step.tally.key) ?? { say: step.tally.say, things: new Set<string>(), calls: 0 };
    group.calls++; if (step.tally.thing) group.things.add(step.tally.thing);
    groups.set(step.tally.key, group);
  }
  const said = [...[...groups.values()].map(group => group.say(group.things.size || group.calls)), ...(cut ? amiss(turn.steps.filter(step => step.unpassed), good, false) : amiss(turn.steps, good, false))];
  // A count is part of a sentence, a step's own words are a whole one.
  return [...(cut ? [cut] : []), ...(said.length ? [capital(joined(said))] : []), ...whole].join(" · ") || t.text("common.reading.how");
}

function refusal(steps: readonly ReadingStep[], good: ReadonlySet<ReadingStep>): string | undefined {
  const declined = steps.filter(step => step.outcome === "declined" && !good.has(step));
  if (!declined.length) return undefined;
  return declined.length === 1 ? t.text("common.reading.declined", { what: declined[0]!.words.short ?? declined[0]!.words.name }) : t.text("common.reading.declined-many", { n: declined.length });
}

/** What was changed, as a row or a line names it. */
export const changeName = ({ title, what }: Pick<AgentStepUndo, "title" | "what">): string => what ? t.text("common.reading.change-of", { action: title, what }) : title;
/** One change that the person can take back, or has: said where it was made, with the one press that undoes it (`bindTakeBack`). */
const undoRow = (run: string, { undo_id, title, what, state, detail }: AgentStepUndo): MwMadeRow => ({ name: changeName({ title, ...(what ? { what } : {}) }), attrs: { "data-reading-key": `undo:${undo_id}` },
  verb: t.text(state === "undone" ? "common.reading.undone" : "common.reading.changed"),
  ...(state === "failed" ? { meta: detail || t.text("common.reading.undo-failed"), attention: true } : {}),
  ...(state === "undone" ? {} : { actions: [{ variant: "ghost" as const, label: t.text("common.reading.undo"), attrs: { "data-agent-undo": undo_id, "data-agent-undo-run": run } }] }) });

/** The parts of one turn, from what is on record. Every step is judged on its own: the last one's success never covers an earlier one. */
export function readTurn(given: ReadingTurn): ReadingParts {
  const over = given.phase === "ended" || given.phase === "stopped" || given.phase === "broken";
  const undos = given.phase === "live" ? [] : given.steps.flatMap(step => (step.undos ?? []).map(undo => undoRow(given.id, undo))), 
    // Its row says what it did. How a step went that did not come to its end, or a sub-task, is still said of itself.
    steps = undos.length ? given.steps.map(step => step.undos?.length && step.outcome === "done" && !step.outlives ? { ...step, shown: true } : step) : given.steps;
  const turn = over ? { ...given, steps: steps.map(step => step.outlives ? step : step.outcome === "running" ? { ...step, outcome: "unknown" as const } : step.outcome === "waiting" ? { ...step, outcome: "not-run" as const } : step) } : given;
  const good = new Set(turn.steps.filter(madeGood));
  const running = turn.phase === "live" ? turn.steps.filter(step => step.outcome === "running").at(-1) : undefined;
  const text = turn.phase === "waiting" ? t.text("common.reading.waiting") : turn.phase === "paused" ? t.text("common.reading.paused") : over ? endedLine(turn, good)
    : running ? running.words.doing : turn.now ?? t.text(turn.writing ? "common.reading.writing" : "common.reading.working");
  const declined = over ? refusal(turn.steps, good) : undefined, wrong = turn.phase === "live" ? amiss(turn.steps, good, true).join(" · ") : "";
  // A turn that did nothing has no line at all once its answer is there: the words arriving say enough, and the line going away at the end would
  // move what is being read. One the person stopped, or that broke, says so.
  const process: MwProcessLineOptions | null = !turn.steps.length && (turn.phase === "ended" || turn.phase === "live" && turn.writing) ? null
    : { state: turn.phase === "waiting" || turn.phase === "paused" || turn.phase === "live" ? turn.phase : "ended", text, ...(turn.phase === "live" && turn.beside ? { beside: turn.beside } : {}), ...(wrong ? { amiss: wrong } : {}), ...(declined ? { declined } : {}), ...(over && turn.seconds !== undefined ? { time: readingTime(turn.seconds) } : {}), ...(turn.phase === "live" && turn.since ? { since: turn.since } : {}),
      steps: turn.steps.map(step => stepLine(step, good.has(step))), ...(running && turn.tail?.length ? { tail: turn.tail } : {}), attrs: { "data-reading-key": `process:${turn.id}` } };
  if (!over) return { process, made: undos, results: [], unsettled: [] };
  const failures = turn.steps.filter(step => (step.matters || step.action) && step.outcome === "failed" && !step.shown && !good.has(step) && step.checked === undefined);
  const failed = failures.map((step): MwMadeRow => ({
    mark: "failed", name: step.words.name, meta: step.reason ?? t.text("common.reading.step-failed"), attention: true, ...(step.action ? { actions: [{ variant: "secondary", ...step.action }, ...(step.alternative ? [{ variant: "ghost" as const, ...step.alternative }] : [])] } : {}), attrs: { "data-reading-key": step.id } }));
  // Once asked about, it stays where it was with the answer, even when the owner's record has caught up by then.
  const unsettled = turn.steps.filter(step => step.checked !== undefined || step.matters && step.outcome === "unknown").map((step): MwUnsettledOptions => {
    const at = { attrs: { "data-reading-key": step.id } }, what = step.words.short ?? step.words.name;
    if (typeof step.checked === "object") return { state: "settled", happened: step.checked.happened, text: step.checked.text, ...(step.action && !step.checked.happened ? { action: step.action } : {}), ...at };
    if (step.checked === "checking") return { state: "checking", text: t.text("common.reading.checking"), ...at };
    return { state: "open", text: t.text(step.checked === "no-word" ? "common.reading.no-word" : "common.reading.unsure", { what }), ...(step.action ? { action: step.action } : {}), ...at };
  });
  // Only receipts decide this. A failed lookup may have a recovery button, and a way on may need attention even when the outcome is unknown.
  // What the model was told of is said by its row, and the reply tells what it made of it.
  const incomplete = failures.some(step => step.matters && !step.held) || turn.checks?.some(row => row.mark === "failed" && !row.told)
    || unsettled.some(one => one.state === "settled" && one.happened === false);
  return { process, made: [...turn.made ?? [], ...undos], results: [...turn.checks ?? [], ...failed], unsettled,
    ...(incomplete ? { originalReply: t.text("common.reading.original-reply") } : {}) };
}

/** The markup of a turn's parts: the line that goes before the answer, and what goes under it. Either is empty when there is nothing to say. */
export function renderTurn(parts: ReadingParts): { readonly process: string; readonly after: string; readonly originalReply?: string } {
  return { process: parts.process ? renderProcessLine(parts.process) : "", ...(parts.originalReply ? { originalReply: parts.originalReply } : {}),
    after: renderMadeList({ rows: parts.made, label: t.text("common.reading.made") }) + renderMadeList({ rows: parts.results, label: t.text("common.reading.results") }) + parts.unsettled.map(renderUnsettled).join("") };
}

const ON_DISK: ReadonlySet<string | undefined> = /* @__PURE__ */ new Set([WORKSPACE_FILE_SUBJECT_KIND, WORKSPACE_FOLDER_SUBJECT_KIND]);
const FILE_STEPS: ReadonlySet<string | undefined> = /* @__PURE__ */ new Set<AgentActivityKind>(["file-read", "file-change", "command"]);
const HANDED_ON: ReadonlySet<string | undefined> = /* @__PURE__ */ new Set<AgentActivityKind>(["subagent", "delegate"]);

/** What `mayHaveRead` asks of a step, as the round's record has it (`AgentToolActivity`). */
export interface RecordedStep {
  readonly name?: string; readonly state: string; readonly activity_kind?: string; readonly provider_id?: string; readonly read_material_id?: string;
  readonly subject?: { readonly kind: string; readonly id: string };
}

/**
 * Whether one of a round's steps may have read this material without its record saying it was this one: an object through its owner, an object or
 * an added file (`file`) through the platform's readers, a file or folder of the workspace by any step that worked on files, any of them by
 * whoever a part was handed to: what a helper reads is in its own record, not in this round's.
 */
export function mayHaveRead({ subject, file }: { readonly subject?: { readonly kind: string; readonly id: string }; readonly file?: boolean },
  steps: readonly RecordedStep[]): boolean {
  return steps.some(step => step.state === "completed" && !step.read_material_id && Boolean(
    subject && step.activity_kind === "capability-read" && (!step.subject || step.subject.kind === subject.kind && step.subject.id === subject.id)
    || (subject || file) && (step.provider_id === MATERIALS_PROVIDER_ID || step.provider_id === KNOWLEDGE_PROVIDER_ID || HANDED_ON.has(step.activity_kind))
    || ON_DISK.has(subject?.kind) && FILE_STEPS.has(step.activity_kind)));
}

/**
 * Whether a later round may have read what an earlier one was given: it was given the same thing once more (`again`), one of its steps may have
 * read it, or it read a text of the conversation without saying which (the reader names only what came with its own round). "Never opened" and
 * "only its beginning" stand for the whole conversation, so the earlier round then says neither.
 */
export function mayHaveReadLater(material: Parameters<typeof mayHaveRead>[0], later: readonly { readonly again: boolean; readonly steps: readonly RecordedStep[] }[]): boolean {
  return later.some(({ again, steps }) => again || mayHaveRead(material, steps)
    || !material.subject && steps.some(step => step.state === "completed" && step.name === ROUND_TEXT_READER && !step.read_material_id));
}

/**
 * What became of a material a finished round was given, by the round's own record and nothing else. `delivery` is how it was given; without one the
 * record does not follow this material, and nothing is said of it. `unsure` (`mayHaveRead`, `mayHaveReadLater`): it may have been read by a step that does not say so,
 * and then it is not called unopened, nor read only at its beginning. Never why it was not used: no record holds that.
 */
export function materialUse({ delivery, cited, opened, unsure }: { readonly delivery?: AgentMaterialDeliveryMode; readonly cited: boolean; readonly opened: boolean; readonly unsure: boolean }): AgentMaterialUse | undefined {
  if (!delivery) return undefined;
  if (cited) return "cited";
  if (opened) return "opened";
  if (delivery === "full") return "given";
  return unsure ? undefined : delivery === "clipped" ? "clipped" : "unopened";
}

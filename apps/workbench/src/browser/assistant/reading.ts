import { conversationActions } from "@molis-ai/molis-work-contracts/services/conversations";
import { ACTION_RECOVERY_SETTINGS, actionSubjectKey as subjectKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { isMiswrittenCall } from "@molis-ai/molis-work-contracts/services/agent-host";
import { WEB_SEARCH_QUOTA_EXHAUSTED } from "@molis-ai/molis-work-contracts/services/web-search";
import type { AssistantActivity, AssistantRoundMemory, AssistantRoundResult, AssistantWorkObject } from "@molis-ai/molis-work-contracts/services/assistant";
import { madeVerb, readTurn, renderTurn, type ReadingCheck, type ReadingOutcome, type ReadingStep, type ReadingTurn } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { checkReasonText, escapeHtml, type MwMadeRow, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { activityLine, failureWords, memoryPlace, stepIcon, stepName } from "./process.js";
import type { Round } from "./types.js";

/**
 * One round of the Assistant, told by its own records (decision 120; specs/conversation-execution-ui §8.4). What is folded, what stays in the
 * open and what is never called a failure is decided in the SDK's `readTurn`, the same for Coding: here each record only becomes a step or a
 * row, in the Assistant's words. Nothing is read from what the model wrote.
 */

const say = (key: string, values?: Readonly<Record<string, string | number>>) => globalThis.t.text(key, values);
/** Steps that change something, or act outside: a failure or a doubt about one outlives the round. */
const MATTERS = new Set(["change", "file-change", "command", "start-command", "command-stop", "delegate", "delegate-follow-up", "delegate-stop", "deliver", "memory-keep", "memory-forget", "memory-erase", "browser-act", "computer-act", "child", "approval"]);
/** Where a read goes when it names no one thing: what it was about is said, never how many calls it took. */
const TALLY: Readonly<Record<string, string>> = {
  command: "workbench.assistant-reading.tally-commands",
  "start-command": "workbench.assistant-reading.tally-started",
  "command-output": "workbench.assistant-reading.tally-output",
  "await-commands": "workbench.assistant-reading.tally-wait",
  "file-change": "workbench.assistant-reading.tally-changed-files",
  "browser-list": "workbench.assistant-reading.tally-browser-list",
  "browser-look": "workbench.assistant-reading.tally-page",
  "browser-act": "workbench.assistant-reading.tally-browser",
  "computer-list": "workbench.assistant-reading.tally-desktop-list",
  "computer-look": "workbench.assistant-reading.tally-window",
  "computer-act": "workbench.assistant-reading.tally-computer",
};
const MATERIALS = "workbench.assistant-reading.tally-materials";

/** What a search through earlier conversations was for and how much came of it, where its record says so. */
function pastSearch({ capability_id, looked, state }: AssistantActivity): string | undefined {
  if (capability_id !== conversationActions.search.capability_id) return undefined;
  if (!looked) return state === "started" ? say("workbench.past.looking") : undefined;
  const { words, count } = looked;
  return say(words ? "workbench.past.looked-for" : "workbench.past.looked-latest", { count, ...(words ? { query: words } : {}) });
}

function tallyOf(item: AssistantActivity): ReadingStep["tally"] {
  const past = pastSearch(item);
  if (past) return { key: "past:" + past, say: () => past };
  if (item.verb === "read" || item.verb === "file-read") {
    const thing = item.read_material_id ?? item.read_listed_id ?? (item.subject ? subjectKey(item.subject) : item.verb === "file-read" ? item.target : undefined);
    if (thing) return { key: MATERIALS, thing, say: n => say(MATERIALS, { n }) };
    return item.provider ? { key: "from:" + item.provider, say: () => say("workbench.assistant-reading.tally-from", { from: item.provider! }) } : undefined;
  }
  if (item.verb === "file-list" || item.verb === "file-search") return { key: "files", say: () => say("workbench.assistant-reading.tally-folder") };
  // Its answer is the person's own words: the step has them whole, the line only says there was a question.
  if (item.verb === "ask") return { key: "asked", say: n => say("workbench.assistant-reading.tally-asked", { n }) };
  // A failed tool call can be a refusal before launch. Only a completed call confirms execution here.
  const key = TALLY[item.verb];
  return key ? { key, ...(item.verb === "file-change" ? { thing: item.target } : {}), say: n => say(key, { n }) } : undefined;
}

function outcomeOf(item: AssistantActivity, waiting: boolean): ReadingOutcome {
  if (item.state === "completed") return "done";
  if (item.state === "started") return waiting ? "waiting" : "running";
  if (item.state === "unknown") return "unknown";
  if (item.reason === "declined") return "declined";
  // It never began: the round was over first, or the platform stopped it for the person to say which goes first, which the round shows under its reply.
  if (item.reason === "interrupted" || item.error_code === "mainline.subject_in_use") return "not-run";
  return item.error_code === "CANCELLED" ? "stopped" : "failed";
}

/** What became of a step, in words. */
export const settledWords = (outcome: keyof typeof SETTLED, what: string): string => say(SETTLED[outcome], { what });
/** The same press as 「接着做」 on the board. */
export const goOnAction = () => ({ label: globalThis.t.text("common.board.go-on"), icon: "play" as const, attrs: { "data-word-go-on": "" } });

export type StepAnswer = "checking" | "no-word" | keyof typeof SETTLED;
export interface ReadingContext {
  readonly objects: readonly AssistantWorkObject[];
  /** The plugin an object lives in, as the person knows it. */
  readonly surface: (surface?: string | null) => string;
  readonly glyph: (object: { subject?: { kind: string } }) => string;
  /** Steps the person has asked about, by `run_id:call_id`: still being asked, nothing on record for them, or the answer, for a step whose record cannot keep it. */
  readonly asked: ReadonlyMap<string, StepAnswer>;
  /** How many of a round's changes to one thing were taken back since. */
  readonly undone: (run_id: string, subject: { kind: string; id: string }) => number;
  /** What a background sub-task reported, by the step that sent it. */
  readonly reports: ReadonlyMap<string, readonly string[]>;
  /** The project's AI reading was refused and the person chose to go on without it. */
  readonly dismissedAiRead: ReadonlySet<string>;
  /** How many of a round's writes a card at the end of the conversation asks about: the round does not ask of them as well. */
  readonly askedByCard?: (run_id: string) => number;
  /** What became of a write of this round was said just now, and the AI goes on only by the person's press: it stands with the sentence that says so. */
  readonly goesOn?: (run_id: string) => boolean;
}

/** The object a step was about, by name: what it made or changed, or what it was asked to act on. */
function objectOf(round: Round, item: AssistantActivity, context: ReadingContext): string | undefined {
  const made = round.made?.find(one => one.call_ids.includes(item.call_id));
  const subject = made?.subject ?? item.subject, known = subject && context.objects.find(object => subjectKey(object.subject) === subjectKey(subject));
  const title = known?.title || made?.title;
  return title && title !== subject?.id ? title : undefined;
}

function wordsOf(round: Round, item: AssistantActivity, context: ReadingContext): ReadingStep["words"] {
  if (!item.title) return { name: stepName(item), doing: activityLine({ ...item, state: "started" }), done: activityLine({ ...item, state: "completed" }), short: stepName(item) };
  const past = pastSearch(item);
  // The folded line has said how much was found; the step inside says what for.
  if (past) { const name = item.looked?.words ? say("workbench.past.look-for", { query: item.looked.words }) : item.looked ? past : say("workbench.past.look-there"); return { name, doing: say("workbench.past.looking"), done: name, short: item.title }; }
  const about = objectOf(round, item, context), values = { action: item.title, ...(about ? { name: about } : {}) };
  const name = say(about ? "workbench.assistant-reading.step-about" : "workbench.assistant-reading.step", values);
  return { name, doing: say(about ? "workbench.assistant-reading.doing-about" : "workbench.assistant-reading.doing", values), done: name, short: item.title };
}

/** How much of what a check said when it stopped a step stands in the step's own line. */
const SAID = 160;
/** What a check wrote, whole: it is bounded where it is kept. */
const written = (text: string) => `<pre class="mw-process__tail" translate="no" tabindex="0">${escapeHtml(text)}</pre>`;
/** Which check of the person's held a step back, and what it said or why it could not. */
function heldBack({ held_by }: AssistantActivity): { readonly reason: string; readonly detail?: string } | undefined {
  if (!held_by) return undefined;
  const { name, reason } = held_by, whole = held_by.said?.trim() ?? "", [first = ""] = whole.split("\n"), said = first.length > SAID ? `${first.slice(0, SAID)}…` : first;
  if (reason) return { reason: say("workbench.assistant-reading.held-not-run", { name, reason: checkReasonText(reason) }) };
  return { reason: said ? say("workbench.assistant-reading.held-by", { name, said }) : say("workbench.assistant-reading.held-by-bare", { name }), ...(whole !== said ? { detail: written(whole) } : {}) };
}
/** What the person's checks of the folder found amiss or did not look at, each a row under the answer. */
function checkRows({ run_id, checks }: Round): ReadingCheck[] {
  const row = (key: string, more: MwMadeRow): ReadingCheck => ({ ...more, told: true, attrs: { "data-reading-key": `check:${run_id}:${key}` } });
  return [...(checks?.amiss ?? []).map(({ check_id, name, state, reason, exit_code, output }) => row(check_id, { mark: state === "failed" ? "failed" : "verify", attention: true,
    name: say(state === "failed" ? "workbench.assistant-reading.check-failed" : state === "broke" ? "workbench.assistant-reading.check-broke" : "workbench.assistant-reading.check-not-run", { name }),
    meta: state === "not-run" ? checkReasonText(reason) : exit_code === undefined ? "" : say("workbench.assistant-reading.check-exit", { code: exit_code }),
    ...(output?.trim() ? { changes: { id: `check-output:${run_id}@${check_id}`, label: say("workbench.assistant-reading.check-output"), closeLabel: say("workbench.assistant-reading.check-hide-output"), html: written(output.trim()) } } : {}) })),
    ...(checks?.unseen ? [row("unseen", { mark: "idle", name: say("workbench.assistant-reading.checks-unseen", { count: checks.unseen }), meta: say("workbench.assistant-reading.checks-unseen-why") })] : []),
    ...(checks?.blind ? [row("blind", { mark: "idle", name: say("workbench.assistant-reading.checks-blind"), meta: say(checks.blind === "no-git" ? "workbench.assistant-reading.checks-blind-no-git" : checks.blind === "background" ? "workbench.assistant-reading.checks-blind-background" : "workbench.assistant-reading.checks-blind-unknown") })] : [])];
}

/** Where a person can go on from a refusal they can lift themselves. */
function nextStep(round: Round, item: AssistantActivity, context: ReadingContext): Pick<ReadingStep, "reason" | "action" | "alternative"> | undefined {
  if (item.state !== "failed") return undefined;
  if (item.error_code === WEB_SEARCH_QUOTA_EXHAUSTED) return { action: { label: say("workbench.assistant-process.choose-search-source"), href: ACTION_RECOVERY_SETTINGS.reconnect } };
  if (item.error_code !== "sessions.project_ai_read_off" || context.dismissedAiRead.has(round.run_id)) return undefined;
  return { reason: say("workbench.assistant-process.sessions-ai-read-prompt"), action: { label: say("workbench.assistant-process.sessions-ai-read-open"), attrs: { "data-sessions-open-scope": "project_ai_read" } },
    alternative: { label: say("workbench.assistant-process.sessions-ai-read-skip"), attrs: { "data-ai-permit-skip": round.run_id } } };
}

/**
 * What makes a later step the same thing done again. A file edited or a command run is told by its path or its line, where the record
 * holds it whole (it keeps 200 characters). A call that names no object (it creates one) is told apart from the next one by nothing on
 * record, so its failure stands, with one exception: a call the platform turned away before its owner heard of it, because its input was not in the
 * action's form. The AI writes that call again at once; when one of that action goes through afterwards, the slip was its own and not the person's to
 * read about. What an owner itself refuses is a failure, whatever kind it gives it.
 */
function sameThing(item: AssistantActivity, outcome: ReadingOutcome): string | undefined {
  if (item.verb === "file-change" || item.verb === "command") return item.target && item.target.length < 200 ? JSON.stringify([item.verb, item.target]) : undefined;
  if (!item.capability_id) return undefined;
  if (item.subject) return JSON.stringify([item.capability_id, subjectKey(item.subject)]);
  return outcome === "done" || outcome === "failed" && isMiswrittenCall(item) ? JSON.stringify([item.capability_id]) : undefined;
}

const SETTLED = { completed: "workbench.assistant-reading.checked-done", failed: "workbench.assistant-reading.checked-failed", "not-run": "workbench.assistant-reading.checked-not-run" };

/** The earlier conversations a search found, looked up again once the line is opened (`memory/past.ts`). */
const pastFound = ({ capability_id, state, looked }: AssistantActivity): string => capability_id === conversationActions.search.capability_id && state === "completed" && looked?.ids.length
  ? `<div class="memory-past" data-past-found-by="${escapeHtml(JSON.stringify([looked.words ?? "", ...looked.ids]))}"></div>` : "";

function stepOf(round: Round, item: AssistantActivity, waiting: boolean, shown: boolean, context: ReadingContext): ReadingStep {
  const words = wordsOf(round, item, context), outcome = outcomeOf(item, waiting), key = round.run_id + ":" + item.call_id;
  const reports = item.verb === "child" ? context.reports.get(item.call_id) ?? [] : [];
  const detail = reports.map(text => `<div class="assistant-msg assistant-msg--note">${escapeHtml(text)}</div>`).join("") + pastFound(item) + (heldBack(item)?.detail ?? ""); const next = nextStep(round, item, context), held = heldBack(item);
  const heard = context.asked.get(key), answer = item.settled && item.settled !== "pending" ? item.settled : heard === "checking" || heard === "no-word" ? undefined : heard;
  const settled = answer ? { happened: answer === "completed", text: say(SETTLED[answer], { what: words.short ?? words.name }) } : undefined;
  const tally = tallyOf(item), same = sameThing(item, outcome);
  return { id: `${item.sequence ?? ""}:${item.call_id}`, icon: stepIcon(item), outcome, words, ...(tally ? { tally } : {}),
    ...(MATTERS.has(item.verb) ? { matters: true } : {}), ...(shown ? { shown: true } : {}),
    ...(same ? { same } : {}),
    ...(item.child_run ? { outlives: true as const } : {}), ...(outcome === "failed" ? { reason: held?.reason ?? failureWords(item), ...next, ...(held || item.error_code === "ROOT_PATH_PROTECTED" ? { held: true as const } : {}) } : {}), ...(detail ? { detail } : {}),
    ...(outcome === "unknown" ? settled ? { checked: settled } : heard === "checking" ? { checked: heard } : { ...(heard === "no-word" ? { checked: heard } : {}), action: { label: say("workbench.assistant-reading.check"), attrs: { "data-check-step": item.call_id } } } : {}) };
}

/** Looking memories up is one thing with what came of it: once some did, `memoryStep` says how many and which. */
const saidByMemoryStep = (round: Round, item: AssistantActivity) => item.verb === "memory-list" && item.state === "completed" && !!round.memories_used?.used.length;

/** What the round was given of the person's memories, as one step: read like any other material, and only counted in the line. */
function memoryStep(round: Round): ReadingStep[] {
  const { used = [], omitted = [], uncertain = [], unverified, recording_error } = round.memories_used ?? {};
  if (!(used.length || omitted.length || uncertain.length || unverified || recording_error)) return [];
  // Those it was given are drawn there once the line is opened, and changed or forgotten there (`memory/looked.ts`); any other opens beside the conversation.
  const line = (item: AssistantRoundMemory) => `<p class="assistant-activity assistant-memory"><span class="assistant-memory-scope">${escapeHtml(memoryPlace(item.spaces))}</span><button type="button" class="assistant-memory-open" data-memory-open="${escapeHtml(item.memory_id)}">${escapeHtml(item.content_changed ? say("workbench.assistant-process.memory-updated-old-text-hidden") : item.text)}</button></p>`;
  const changed = used.flatMap(one => one.content_changed ? [one.memory_id] : []);
  const note = (key: string) => `<p class="assistant-memory-omitted">${escapeHtml(say(key))}</p>`;
  const detail = (used.length ? `<div class="memory-looked" data-memory-looked="${escapeHtml(used.map(one => one.memory_id).join(" "))}"${changed.length ? ` data-memory-changed="${escapeHtml(changed.join(" "))}"` : ""}></div>` : "") + (uncertain.length || unverified ? note("workbench.assistant-process.memory-delivery-unconfirmed") + uncertain.map(line).join("") : "")
    + (recording_error ? note("workbench.assistant-process.turn-reference-not-saved") : "")
    + (omitted.length ? note(omitted.every(item => item.reason === "budget") ? "workbench.assistant-process.left-out-length" : "workbench.assistant-process.left-out-length-count") + omitted.map(line).join("") : "");
  const name = (used.length || !uncertain.length && !unverified ? say("workbench.assistant-process.provided-n-n", { n: used.length }) : say("workbench.assistant-process.memory-list.bare")) + (omitted.length ? " · " + say("workbench.assistant-process.n-left-out", { n: omitted.length }) : "");
  return [{ id: "memories", icon: "sparkles", outcome: "done", words: { name, doing: name, done: name }, detail, ...(used.length ? { tally: { key: "memories", say: () => say("workbench.assistant-reading.tally-memories", { n: used.length }) } } : {}) }];
}

/** The Skills the round used, with what the person can do about each of them behind the step. */
function skillStep(round: Round): ReadingStep[] {
  const names = round.skills?.map(pick => pick.name) ?? [];
  if (!names.length || !round.skills_html) return [];
  const name = say("workbench.assistant-process.used", { skills: globalThis.format.list.text(names) });
  return [{ id: "skills", icon: "zap", outcome: "done", words: { name, doing: name, done: name }, detail: round.skills_html, tally: { key: "skills", say: () => name } }];
}

/** What the page says of one thing the round made, or nothing when its own step has to say it. */
function madeRow(round: Round, made: AssistantRoundResult, own: ReadonlySet<string>, context: ReadingContext): MwMadeRow | undefined {
  const key = subjectKey(made.subject), object = context.objects.find(one => one.relation === "result" && subjectKey(one.subject) === key);
  const gone = object?.state === "missing", taken = context.undone(round.run_id, made.subject), all = taken > 0 && taken >= made.call_ids.length;
  // Without a word for how the round came to it, a step of this round says what became of one that is gone. A sub-task's step cannot: it is not here.
  if (gone && !made.change && made.call_ids.every(call => own.has(call))) return undefined;
  const title = object?.title && object.title !== made.subject.id ? object.title : made.title ?? say("workbench.assistant-side-kit.item");
  // The work records its last edit. An earlier answer can point to an older version even when the work is current.
  const later = made.revision !== null && object?.current_revision != null && made.revision !== object.current_revision;
  const state = all ? say("workbench.assistant-island.undone") : gone ? say("workbench.assistant-side-kit.no-longer-exists") : object?.state === "moved" ? object.moved_to ? say("workbench.assistant-side-kit.moved-named", { title: object.moved_to.title }) : say("workbench.assistant-side-kit.another-project")
    : object?.state === "unavailable" ? say("workbench.assistant-side-kit.cannot-be-read-now") : taken ? say("workbench.assistant-reading.some-undone", { n: taken }) : later ? say("workbench.assistant-side-kit.changed-since") : "";
  const places = taken ? undefined : made.changed?.places, open = object?.open, at = { "data-made-kind": made.subject.kind, "data-made-id": made.subject.id };
  const id = `made:${round.run_id}:${made.subject.kind}:${made.subject.id}`;
  return { verb: madeVerb(made.change), icon: context.glyph(made) as PluginIconName, name: title,
    meta: [context.surface(open?.surface), places ? say("workbench.assistant-reading.places", { n: places }) : "", state].filter(Boolean).join(" · "), ...(state && !later && !taken ? { attention: true } : {}),
    ...(open ? { open: { "data-made-open": "", ...at }, more: { label: say("workbench.assistant-dock.more"), attrs: { "data-made-more": "", ...at } } } : {}),
    ...(made.changed && object && !gone && !all ? { changes: { id: `${id}@${made.revision ?? ""}:${taken}`, label: say("workbench.assistant-reading.see-changes"), closeLabel: say("workbench.assistant-reading.hide-changes") } } : {}),
    attrs: { "data-reading-key": id } };
}

const FILES_NAMED = 3;
/** The files the round wrote in its folder, in one row: they were changed without asking, so what was done to them is a press away. */
function filesRow(round: Round, wrote: readonly AssistantActivity[]): MwMadeRow[] {
  const paths = [...new Set(wrote.map(({ target }) => target.replace(/^(?:\.\/)+/u, "")))], last = (path: string) => path.slice(path.lastIndexOf("/") + 1);
  // Two of one name are told apart by where they are.
  const names = paths.map(path => paths.some(other => other !== path && last(other) === last(path)) ? path : last(path)), some = globalThis.format.list.text(names.slice(0, FILES_NAMED)), id = `files:${round.run_id}`;
  if (!round.folder || !names.length) return [];
  return [{ verb: madeVerb("updated"), icon: "code", name: names.length > FILES_NAMED ? say("workbench.assistant-reading.files-more", { names: some, n: names.length }) : some, meta: round.folder.name,
    changes: { id: `${id}@${wrote.length}`, label: say("workbench.assistant-reading.see-changes"), closeLabel: say("workbench.assistant-reading.hide-changes") }, attrs: { "data-reading-key": id } }];
}

const PHASE: Readonly<Record<string, ReadingTurn["phase"]>> = { "awaiting-review": "waiting", "awaiting-input": "waiting", paused: "paused", completed: "ended", stopped: "stopped", cancelled: "stopped", failed: "broken", "reconcile-required": "ended", unknown: "broken" };

/** A round as both ends read one. `activity` is its own steps with its background sub-tasks' latest word joined to them. */
function assistantTurn(round: Round, activity: readonly AssistantActivity[], context: ReadingContext): ReadingTurn {
  const phase = round.phase === "reconcile-required" && round.stop_reason_code === "person" ? "stopped" : round.phase === "stopped" && round.stop_reason_code === "host" ? "broken" : PHASE[round.phase] ?? "live";
  const over = phase === "ended" || phase === "stopped" || phase === "broken", own = new Set(activity.map(item => item.call_id));
  const made = (round.made ?? []).flatMap(item => { const row = madeRow(round, item, own, context); return row ? [{ item, row }] : []; });
  const wrote = activity.filter(item => item.verb === "file-change" && item.state === "completed" && item.target), files = filesRow(round, wrote);
  const shown = new Set([...made.flatMap(({ item }) => item.change ? item.call_ids : []), ...files.length ? wrote.map(item => item.call_id) : []]);
  const steps = activity.map(item => stepOf(round, item, phase === "waiting" && item === activity.at(-1), shown.has(item.call_id) && item.state === "completed", context));
  const seconds = round.ended_at ? (Date.parse(round.ended_at) - Date.parse(round.started_at)) / 1000 : undefined;
  return { id: round.run_id, phase, steps: [...memoryStep(round), ...skillStep(round), ...steps.filter((_, at) => !saidByMemoryStep(round, activity[at]!))], writing: round.turns.at(-1)?.kind === "assistant" && !activity.some(item => item.state === "started"),
    ...(over && seconds !== undefined && Number.isFinite(seconds) ? { seconds } : {}), made: [...made.map(({ row }) => row), ...files], ...(over ? { checks: checkRows(round) } : {}) };
}

/** The markup of a round's own parts, either empty when there is nothing to say, and whether one of its steps is still in doubt. */
export function drawRound(round: Round, activity: readonly AssistantActivity[], context: ReadingContext) {
  const turn = assistantTurn(round, activity, context), parts = readTurn(turn);
  // The round's own line says that it failed and why; with no step to tell of, saying it broke off as well is the same thing twice.
  const said = !turn.steps.length && (round.phase === "failed" || round.phase === "unknown");
  const open = parts.unsettled.filter(one => one.state === "open"), carded = open.length > 0 && open.length <= (context.askedByCard?.(round.run_id) ?? 0);
  const shown = carded ? parts.unsettled.filter(one => one.state !== "open") : parts.unsettled, told = context.goesOn?.(round.run_id) ? shown.filter(one => one.state === "settled").at(-1) : undefined;
  return { ...renderTurn({ ...parts, ...(said ? { process: null } : {}), unsettled: shown.map(one => one === told ? { ...one, action: goOnAction() } : one) }), unsettled: parts.unsettled.length > 0 };
}

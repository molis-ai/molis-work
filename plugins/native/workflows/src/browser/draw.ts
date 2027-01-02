import { escapeHtml as esc, icon, recurrenceTimingText, say, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { statusOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { RunStep, WorkflowRun } from "../run.js";
import { asText, isInternalHref, itemIdOf, OPEN_RUN_STATES, valueAt, type EachStep, type JudgeStep, type RunState, type WorkflowStep } from "../shape.js";
import { definitionAt, laneSteps, numberOf } from "../tree.js";
import { abilityFor, isUnsaved, type Ui, type WorkflowsPage } from "./page.js";
import { stopEffects } from "../stop-effects.js";
import { button, note, problem, when } from "./parts.js";
import { pickerHtml } from "./picker.js";
import { startHtml } from "./start.js";
import type { ItemView } from "../actions.js";
import { answersLeft, answerWords, heldBy, listFor, pathSentence, restSentence, stepSentence } from "./words.js";

const words = (ref: OwnedTextRef | undefined) => ref ? esc(say.text(ref)) : "";
const open = (state: RunState | undefined) => !!state && OPEN_RUN_STATES.includes(state);
/** The run shown now goes on or waits: the steps are read as they run, not edited. */
export const isLive = (ui: Ui) => open(ui.run?.run.state) && !ui.run!.imported;

const stopButton = (ui: Ui, run: WorkflowRun, label: string, look = "ghost") => ui.stopping === run.run_id
  ? `<span class="wf-low" role="status">${t("workflows.run.stopping")}</span>` : button(label, "stop", {}, look);

/** What stopping this run affects. A plain read, a future step or an undone change needs no notice. */
export function stopNotice(ui: Ui, shown: WorkflowRun | undefined): string {
  if (!shown || ui.past || !ui.run || ui.run.imported || !isLive(ui) && shown.state !== "stopped") return "";
  const effects = stopEffects(shown.steps), items = Object.values(ui.run.items).flat();
  const unconfirmed = (one: RunStep) => one.state === "waiting" && one.send && !one.attempted_at;
  const facts = [
    shown.state === "stopped" && t("workflows.run.stopped"),
    (effects.changed || items.some(one => one.changed)) && t("workflows.stop.changes"),
    (effects.changing || items.some(one => one.changing)) && t("workflows.stop.pending"),
    (shown.steps.some(one => one.sent) || items.some(one => one.letter === "sent")) && t("workflows.stop.sent"),
    (effects.sending || items.some(one => one.sending)) && t("workflows.stop.sending"),
    (shown.steps.some(unconfirmed) || items.some(one => one.steps.some(unconfirmed))) && t("workflows.stop.unconfirmed"),
  ].filter(Boolean);
  return facts.length ? note(facts.map(words => `<span>${words}</span>`).join("")) : "";
}

export function runWords(state: RunState): string {
  if (state === "running") return t.text("workflows.run.running");
  if (state === "waiting") return t.text("workflows.run.waiting");
  if (state === "checking") return t.text("workflows.run.checking");
  if (state === "held") return t.text("workflows.run.held");
  if (state === "done") return t.text("workflows.run.done");
  return state === "ended" ? t.text("workflows.run.ended") : t.text("workflows.run.stopped");
}

// ── The list ──

/** How a run came out, and that nobody pressed for it. */
const ranWords = ({ by, state }: Pick<WorkflowRun, "by" | "state">) => !by ? runWords(state) : by.kind === "time" ? t.text("workflows.start.ran-at-time", { state: runWords(state) }) : t.text("workflows.start.ran-on-change", { state: runWords(state) });

export function drawList(page: WorkflowsPage): void {
  const { ui, listEl } = page;
  if (!ui.loaded) return;
  if (!ui.list.length) {
    redrawList(listEl, `<div class="mw-empty wf-empty"><span class="mw-empty__mark">${icon("workflow")}</span><strong>${t("workflows.list.empty-title")}</strong><p>${t("workflows.list.empty-hint")}</p></div>`);
    return;
  }
  const rows = ui.list.map(flow => {
    const unsaved = isUnsaved(page, flow.workflow_id), title = page.held.get(flow.workflow_id)?.patch.title ?? flow.title, last = flow.last_run, here = ui.flow?.workflow_id === flow.workflow_id;
    const note = unsaved ? t.text("workflows.list.unsaved") : last && open(last.state) ? runWords(last.state) : flow.on && flow.start?.time ? recurrenceTimingText(flow.start.time) : flow.on && flow.start?.watch ? t.text("workflows.start.thing-changes", { thing: t.text("common.punctuation.quoted", { value: flow.start.watch.title }) }) : flow.turned_off ? t.text("workflows.start.turned-off") : last ? when(last.updated_at) : "";
    return `<button type="button" class="wf-row directory-list-row${here ? " is-selected" : ""}" data-wf-open="${esc(flow.workflow_id)}" data-frame-asset-title="${esc(title || t.text("workflows.flow.untitled"))}"${here ? ' aria-current="page"' : ""}>`
      + `<span class="wf-row__title">${esc(title || t.text("workflows.flow.untitled"))}</span><span class="wf-row__note"${unsaved || last && last.state !== "running" && open(last.state) ? " data-you" : ""}>${esc(note)}</span></button>`;
  }).join("");
  redrawList(listEl, `<nav class="mw-dir__list wf-rows" aria-label="${t("workflows.directory.name")}">${rows}</nav>${ui.listCursor ? button(t("workflows.page.more"), "more-list", {}, "ghost") : ""}`);
}

// ── What a step did, under it ──


/** A step that needs a text model where there is none: the way to the model settings, and back to this workflow. */
const noModel = () => `<div class="wf-nomodel" role="status"><span>${t("workflows.ready.no-model")}</span>${button(t("workflows.page.model-settings"), "model")}</div>`;

/** The rows a read brought back, a few of them, each as its own plain values. */
function rowsOf(output: unknown): readonly Record<string, unknown>[] | undefined {
  const found = Array.isArray(output) ? output : output && typeof output === "object" ? Object.values(output).find(Array.isArray) : undefined;
  return found?.every(item => item && typeof item === "object" && !Array.isArray(item)) ? found as Record<string, unknown>[] : undefined;
}
const ROWS = 5, CELLS = 3;
function resultRows(rows: readonly Record<string, unknown>[]): string {
  const cells = (row: Record<string, unknown>) => Object.values(row).filter(value => ["string", "number"].includes(typeof value) && String(value).trim()).slice(0, CELLS);
  return `<div class="wf-box">${rows.slice(0, ROWS).map(row => `<div class="wf-line">${cells(row).map((value, index) => `<span${index ? ' class="wf-low"' : ""}>${esc(value)}</span>`).join("")}</div>`).join("")}</div>`
    + (rows.length > ROWS ? note(t("workflows.result.more-rows", { count: rows.length - ROWS })) : "");
}

/** Which step a button is about, and of which thing when the step is done for each. */
const at = (run: WorkflowRun, step: RunStep): Record<string, string> => ({ step: step.step_id, ...(run.outer ? { item: run.outer.item.id } : {}) });
export const foldKey = (step: string, item?: string) => item === undefined ? step : `${item}\n${step}`;
/** One thing of a run, drawn by the rules for a run. */
const smallRun = (run: WorkflowRun, step: EachStep, one: Pick<ItemView, "id" | "title" | "state" | "steps">): WorkflowRun =>
  ({ ...run, definition: step.steps, steps: one.steps, state: one.state === "queued" ? "running" : one.state === "skipped" ? "stopped" : one.state, outer: { run, step, item: { value: undefined, updated_at: "", ...one } } });

/** The conversation a role did this step in. */
const talk = (run: WorkflowRun, step: RunStep) => button(t("workflows.work.open"), "talk", at(run, step), "link");

const written = (value: unknown) => (value ?? {}) as { title?: string; text?: string };

function textResult(page: WorkflowsPage, run: WorkflowRun, index: number): string {
  const { ui } = page, step = run.steps[index]!, { title, text } = written(step.output), definition = definitionAt(run, index);
  const parts = definition.type === "ai" ? (definition.parts ?? []).map(part => `<p><b>${esc(part.title)}</b> ${esc((step.output as Record<string, unknown> | null)?.[part.id] ?? "")}</p>`).join("") : "";
  // Once a later step shows it, the words fold to one line: the same text is not read twice down the page.
  const used = run.steps.slice(index + 1).some(later => later.state !== "queued"), shown = ui.folds[foldKey(step.step_id, run.outer?.item.id)] ?? !used;
  const head = used ? `<button type="button" class="wf-fold" data-wf="fold" data-step="${esc(step.step_id)}"${run.outer ? ` data-item="${esc(run.outer.item.id)}"` : ""} aria-expanded="${shown}">${icon(shown ? "chevron-down" : "chevron-right")}<span>${t("workflows.result.written", { title: title || asText(text) })}</span></button>` : "";
  const flags = step.flags?.truncated ? note(t("workflows.result.cut")) : step.flags?.json_invalid ? note(t("workflows.result.untidy")) : "";
  return head + (shown ? `<div class="wf-box wf-text">${title ? `<b>${esc(title)}</b>` : ""}<p>${esc(text ?? "")}</p>${parts}</div>` : "") + flags + (step.open ? note(talk(run, step)) : "");
}

/** What a letter had in it, blank by blank, once the platform's card is no longer there to show it. */
function letterHtml(ui: Ui, run: WorkflowRun, index: number): string {
  const definition = definitionAt(run, index), fields = definition.type === "ability" ? abilityFor(ui, definition)?.fields ?? [] : [], given = run.steps[index]!.send?.input ?? {};
  const rows = Object.entries(given).filter(([name, value]) => name !== "account" && asText(value).trim()).map(([name, value]) => `<p><b>${esc(fields.find(field => field.name === name)?.title ?? "")}</b> ${esc(asText(value))}</p>`);
  return rows.length ? `<div class="wf-box wf-text">${rows.join("")}</div>` : "";
}

/** A send that waits: the place where the platform draws what would go out, for the person to read, change and send (`openSend`). The page never draws it itself. */
const sendPlace = (ui: Ui, run: WorkflowRun, step: RunStep): string => `${step.problem ? `<p class="wf-warn" role="alert">${words(step.problem)}</p>` : ""}<div class="wf-send" data-wf-send="${esc([run.run_id, step.step_id, ...(run.outer ? [ui.run!.items[run.outer.step.step_id]!.findIndex(one => one.id === run.outer!.item.id)] : [])].join(":"))}"${run.outer ? ` data-step="${esc(run.outer.step.step_id)}" data-item="${esc(run.outer.item.id)}"` : ""} data-version="${esc(step.send?.version ?? 0)}"></div>`;

export const reviewKey = (run: string, step: string, item?: string, again = 0) => JSON.stringify([run, step, item, again]);
function reviewCard(page: WorkflowsPage, run: WorkflowRun, step: RunStep): string {
  const key = reviewKey(run.run_id, step.step_id, run.outer?.item.id, step.again);
  const { text } = written(step.output);
  return `<div class="wf-review" role="group" aria-label="${t("workflows.step.review")}"><textarea class="mw-input" data-fit data-wf-read="${esc(key)}" aria-label="${t("workflows.value.text")}">
${esc(asText(text))}</textarea>
    <div class="wf-go">${button(t("workflows.review.go-on"), "read", at(run, step), "primary")}${run.outer ? skip(run) : stopButton(page.ui, run, t("workflows.review.end"), "link")}</div></div>`;
}

/** An answer with no way on, shown to the person before the run ends there. */
const lookCard = (run: WorkflowRun, step: RunStep, definition: JudgeStep): string => problem(step.verdict?.choice && !step.verdict.needs_review ? t("workflows.path.look", { choice: answerWords(definition, step.verdict.choice) }) : t("workflows.path.look-unsure"),
  button(t("workflows.path.seen"), "read", at(run, step), "primary"));

/** Whether its owner has a page to open it on: the owners that list their own things say so. */
const opens = (ui: Ui, made: { readonly owner: string; readonly kind: string }) => ui.sources.some(source => source.owner === made.owner && source.kinds.some(one => one.kind === made.kind));

function doneResult(page: WorkflowsPage, run: WorkflowRun, index: number): string {
  const step = run.steps[index]!, definition = definitionAt(run, index), { ui } = page;
  if (definition.type === "ai") return textResult(page, run, index);
  if (definition.type === "review") return note(t("workflows.result.read"));
  if (definition.type === "judge") {
    const verdict = step.verdict;
    if (definition.paths && verdict?.choice && !verdict.needs_review) {
      const choice = answerWords(definition, verdict.choice);
      if (verdict.path) return note(t("workflows.result.path", { choice }));
      return note(t(run.outer ? "workflows.result.item-path-ended" : "workflows.result.path-ended", { choice }));
    }
    if (verdict?.passed) return note(verdict.choice ? t("workflows.result.passed-with", { choice: verdict.choice }) : t("workflows.result.passed"));
    if (verdict?.needs_review) return note(t(run.outer ? "workflows.result.item-unsure" : "workflows.result.unsure"));
    return note(t(run.outer ? "workflows.result.item-ended" : "workflows.result.ended"));
  }
  const ability = abilityFor(ui, definition), sends = ability?.effect === "external_send", rows = rowsOf(step.output), { presentation } = step;
  const link = presentation?.link
    ? isInternalHref(presentation.link.href)
      ? `<a class="wf-link" href="${esc(presentation.link.href)}">${esc(presentation.link.label)}</a>`
      : `<span class="wf-low">${esc(presentation.link.label ?? "")}</span>`
    : step.subject && opens(ui, step.subject) ? button(t("workflows.result.open"), "open-made", at(run, step), "link") : "";
  const back = step.undone_at ? `<span class="wf-low">${t("workflows.result.undone")}</span>` : step.undo_sent_at ? `${esc(t.text("workflows.error.undo-unconfirmed"))}${ui.run?.imported ? "" : button(t("workflows.result.undo-again"), "undo-step-again", at(run, step), "link")}`
    : step.undo && !ui.run?.imported ? button(t("workflows.result.undo"), "undo-step", at(run, step), "link") : "";
  if (rows && ability?.effect === "read") return rows.length ? resultRows(rows) : note(t("workflows.result.none"));
  const said = presentation?.title || presentation?.summary;
  return note(`${icon("check")}<span>${said ? esc(said) : sends ? t("workflows.result.sent", { time: when(step.ended_at ?? run.updated_at) }) : ability?.effect === "read" ? t("workflows.result.got") : t("workflows.result.did")}</span>${link}${back}`);
}

/** The run was stopped after something of this thing was done and before the rest was. */
const isHalf = ({ problem }: Pick<RunStep, "problem">) => !!problem && "key" in problem && problem.key === "workflows.each.half";
/** One thing of a stopped run can still be gone on with by itself; a run from another computer is only read. */
const canAnswer = (ui: Ui, run: WorkflowRun) => isLive(ui) || !!run.outer && !!ui.run && !ui.run.imported;
const skip = (run: WorkflowRun) => button(t("workflows.each.skip"), "each-answer", { step: run.outer!.step.step_id, item: run.outer!.item.id, answer: "skip" }, "ghost");

function result(page: WorkflowsPage, run: WorkflowRun, index: number): string {
  const step = run.steps[index]!, definition = definitionAt(run, index), here = canAnswer(page.ui, run), again = (label: string) => here ? button(label, "again", at(run, step)) : "";
  const stop = !here ? "" : run.outer ? skip(run) : stopButton(page.ui, run, t("workflows.page.stop"));
  if (step.state === "done") return doneResult(page, run, index);
  if (step.conversation && (step.state === "running" || step.state === "waiting")) return problem(step.state === "waiting" ? t("workflows.work.waiting") : t("workflows.work.running"), step.open ? talk(run, step) : "");
  if (step.state === "running") return definition.type === "ai" ? `<div class="wf-box wf-text wf-writing" aria-live="off"><span></span></div>` : note(t("workflows.result.working"), "data-working");
  if (step.state === "waiting" && here) return definition.type === "ability" ? sendPlace(page.ui, run, step) : definition.type === "review" ? reviewCard(page, run, step) : definition.type === "judge" ? lookCard(run, step, definition) : "";
  if (step.state === "checking") return `<div class="wf-box wf-unsure" role="group"><b>${step.send ? t("workflows.check.sent-title") : t("workflows.check.done-title")}</b><p>${step.send ? t("workflows.check.sent-hint") : t("workflows.check.done-hint")}</p>${letterHtml(page.ui, run, index)}
    ${here ? `<div class="wf-go">${button(step.send ? t("workflows.check.was-sent") : t("workflows.check.was-done"), "settled", at(run, step))}${button(step.send ? t("workflows.check.not-sent") : t("workflows.check.not-done"), "again", at(run, step))}</div>` : ""}</div>`;
  // Nothing went wrong: it is the person's to begin, and is done as them. In a run of the workflow's own that is this step alone.
  const { by } = run.outer?.run ?? run, itself = !!by && !by.taken;
  if ((step.state === "held" || step.state === "failed") && step.press) return problem(`${words(step.problem)} <span class="wf-low">${itself ? t("workflows.work.as-you") : t("workflows.work.as-you-on")}</span>`, again(t("workflows.work.begin")) + stop);
  if (step.state === "held" || step.state === "failed") return (step.problem && "key" in step.problem && step.problem.key === "workflows.ready.no-model" && !page.ui.ai ? noModel() : "") + problem((words(step.problem) || t("workflows.run.step-failed")) + (step.because ? ` <span class="wf-low">${words(step.because)}</span>` : ""), again(isHalf(step) ? t("workflows.each.go-on") : t("workflows.page.try-again")) + stop);
  // A send the person left.
  return step.state === "skipped" && step.send ? note(t("workflows.result.not-sent")) + letterHtml(page.ui, run, index) : "";
}

// ── The page ──

const MARK: Partial<Record<RunStep["state"], string>> = { done: "done", running: "running", waiting: "you", checking: "you", held: "you", failed: "you" };

/** What a list of steps is drawn from: all the steps, for the words that name another one, and the run beside them. */
interface Drawing { readonly page: WorkflowsPage; readonly steps: readonly WorkflowStep[]; /** The steps `run` goes through: all, or those done for one thing. */ readonly lane: readonly WorkflowStep[]; readonly run: WorkflowRun | undefined; readonly locked: boolean }

/** The ways on from a judge step, each with its own steps, under the sentence that decides. */
function pathsHtml(drawing: Drawing, step: JudgeStep): string {
  const { page: { ui }, run, locked } = drawing, verdict = run?.steps.find(one => one.step_id === step.step_id)?.verdict;
  if (!step.paths) return locked ? "" : `<button type="button" class="wf-split" data-wf="split" data-step="${esc(step.step_id)}">${icon("git-branch")}<span>${t("workflows.path.split")}</span></button>`;
  const read = (html: string) => locked ? still(html) : html;
  const ways = step.paths.map((path, index) => `<div class="wf-path" role="group" aria-label="${t("workflows.path.name", { path: index + 1 })}"${verdict && verdict.path !== path.path_id ? " data-aside" : ""}><div class="wf-say">${read(pathSentence(step, path))}</div>${listHtml(drawing, path.steps)}${locked ? ""
    : `<button type="button" class="wf-split" data-wf="add" data-inside="${esc(path.path_id)}" aria-haspopup="dialog">${icon("plus")}<span>${t("workflows.page.add")}</span></button>`}</div>`).join("");
  const rest = restSentence(ui, step);
  return `<div class="wf-paths">${ways}${rest ? `<div class="wf-path"${verdict?.path ? " data-aside" : ""}><div class="wf-say">${read(rest)}</div></div>` : ""}${locked || !answersLeft(ui, step).length ? "" : `<button type="button" class="wf-split" data-wf="path-add" data-step="${esc(step.step_id)}">${icon("git-branch")}<span>${t("workflows.path.add")}</span></button>`}</div>`;
}

/** How one thing stands, in a word. */
function itemWords(one: ItemView): string {
  const step = one.steps.find(step => step.state !== "done" && step.state !== "skipped");
  if (one.state === "queued") return t.text("workflows.item.queued");
  if (one.state === "running") return t.text("workflows.item.running");
  if (one.state === "waiting") return step?.send ? t.text("workflows.item.nod") : t.text("workflows.item.read");
  if (one.state === "checking") return t.text("workflows.item.checking");
  if (one.state === "held") return step && isHalf(step) ? t.text("workflows.item.half") : step?.press ? t.text("workflows.item.begin") : t.text("workflows.item.held");
  if (one.state === "done") return one.letter === "sent" ? t.text("workflows.item.sent") : t.text("workflows.item.done");
  if (one.state === "ended") return t.text("workflows.item.ended");
  if (one.state === "skipped" && one.letter) return one.letter === "sent" ? t.text("workflows.item.sent") : t.text("workflows.item.left");
  return one.state === "skipped" ? t.text("workflows.item.skipped") : t.text("workflows.item.stopped");
}
/** It stands still until the person does something about it. */
export const needsPerson = (one: Pick<ItemView, "state">) => one.state === "waiting" || one.state === "checking" || one.state === "held";
export const isOver = (one: Pick<ItemView, "state">) => one.state === "done" || one.state === "ended" || one.state === "skipped";
const SHOWN = 30;

/** The things of a list as the step before read them, by what tells them apart. */
function thingsOf(run: WorkflowRun | undefined, { uses: [use] }: EachStep): ReadonlyMap<string, unknown> {
  const from = run?.steps.find(one => one.step_id === use?.step), list = use && valueAt(from?.output, use.path), by = from?.items_by?.list === use?.path ? from?.items_by : undefined;
  const items = new Map<string, unknown>();
  // Execution keeps the first item for each ID. Its summary must show the same values.
  if (Array.isArray(list)) list.forEach((value: unknown, at) => {
    const id = by ? itemIdOf(by.id, value) : String(at + 1);
    if (!items.has(id)) items.set(id, value);
  });
  return items;
}
const MOMENT = /^\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:\d\d)$/u;
/** What a thing says beside its name, part by part, as its owner names them. A part without a name for people, an id, or records inside it is none of what it says. */
const factsOf = (ui: Ui, steps: readonly WorkflowStep[], step: EachStep, title: string, value: unknown) => heldBy(ui, steps, step).flatMap(({ path, title: name, type, unnamed, coded }) => {
  if (type === "object" || unnamed || coded || path.includes("[]")) return [];
  const held = valueAt({ item: value }, path), said = Array.isArray(held) && held.some(one => typeof one === "object") ? "" : asText(held).trim();
  return said && said !== title ? [{ name: path === "item" ? "" : name, said, words: type === "text" && !MOMENT.test(said) }] : [];
});
const factsHtml = (facts: ReturnType<typeof factsOf>): string => facts.length ? `<div class="wf-box wf-text wf-facts">${facts.map(({ name, said }) => `<p>${name && `<b>${esc(name)}</b> `}${esc(MOMENT.test(said) ? when(said) : said)}</p>`).join("")}</div>` : "";

function itemHtml(drawing: Drawing, step: EachStep, one: ItemView, position: number, value: unknown): string {
  const facts = factsOf(drawing.page.ui, drawing.steps, step, one.title, value), about = facts.filter(fact => fact.words).slice(0, 3).map(fact => fact.said).join(" · ");
  const { page: { ui }, run } = drawing, opened = ui.opened?.step === step.step_id && ui.opened.item === one.id, whole = one.whole ? one : opened ? ui.opened!.whole : undefined;
  const mark = needsPerson(one) ? "you" : one.state === "running" ? "running" : one.state === "done" || one.state === "ended" ? "done" : "", ids = { step: step.step_id, item: one.id };
  const inside = !opened ? "" : one.state === "queued" ? note(t("workflows.each.in-turn")) : one.state === "stopped" ? note(t("workflows.each.not-begun")) : !whole ? note(t("workflows.page.loading"))
    : factsHtml(facts) + listHtml({ ...drawing, lane: step.steps, run: smallRun(run!, step, { ...whole, state: one.state }), locked: true }, step.steps) + (isOver(one) && !ui.run!.imported ? `<div class="wf-go">${button(t("workflows.each.redo"), "each-answer", { ...ids, answer: "redo" }, "link")}</div>` : "");
  return `<li class="wf-item" data-wf-item="${esc(one.id)}"><button type="button" class="wf-item__row" data-wf="item" data-step="${esc(step.step_id)}" data-item="${esc(one.id)}" aria-expanded="${opened}"><span class="wf-node"${mark ? ` data-mark="${mark}"` : ""} aria-hidden="true">${mark === "done" ? icon("check") : ""}</span>`
    + `<span class="wf-item__title">${esc(one.title || t.text("workflows.each.nth", { position }))}${about ? `<small>${esc(about)}</small>` : ""}</span><span class="wf-item__state"${needsPerson(one) ? " data-you" : ""}>${esc(itemWords(one))}</span></button>${inside ? `<div class="wf-item__inside">${inside}</div>` : ""}</li>`;
}

/** What is done for each thing: the steps themselves, and beside a run one line for each thing, opened to see where it stands. */
function eachHtml(drawing: Drawing, step: EachStep): string {
  const { page: { ui }, steps, run, locked } = drawing, stands = run?.steps.find(one => one.step_id === step.step_id), id = step.step_id;
  const unknown = !step.all && step.uses.length && listFor(ui, steps, step)?.known === false ? note(t("workflows.each.unknown")) : "";
  const what = `<div class="wf-paths">${listHtml({ ...drawing, lane: step.steps, run: undefined }, step.steps)}${locked ? "" : `<button type="button" class="wf-split" data-wf="add" data-inside="${esc(id)}" aria-haspopup="dialog">${icon("plus")}<span>${t("workflows.page.add")}</span></button>`}</div>`;
  if (!run || !stands || stands.state === "queued" || !ui.run) return unknown + what;
  if (stands.asks !== undefined && stands.state === "waiting") return `<div class="wf-card" role="group" aria-label="${t("workflows.step.each")}"><p>${t("workflows.each.ask", { count: stands.asks })}</p>${isLive(ui) ? `<div class="wf-go">${button(t("workflows.each.ask-none"), "each-answer", { step: id, answer: "none" }, "primary")}${button(t("workflows.each.ask-all"), "each-answer", { step: id, answer: "all" })}</div>` : ""}</div>`;
  const things = thingsOf(run, step), items = ui.run.items[id] ?? [], all = ui.folds[foldKey(id, "items")] ?? false, first = new Set((all ? items : items.filter((one, index) => !isOver(one) || index < SHOWN || ui.opened?.item === one.id)).map(one => one.id)), rest = items.length - first.size;
  const shown = ui.folds[foldKey(id, "what")] ?? false, fold = `<button type="button" class="wf-fold" data-wf="each-fold" data-step="${esc(id)}" data-item="what" aria-expanded="${shown}">${icon(shown ? "chevron-down" : "chevron-right")}<span>${t("workflows.each.steps")}</span></button>${shown ? what : ""}`;
  const own = stands.state === "held" || stands.state === "failed" ? problem(words(stands.problem) || t("workflows.run.step-failed"), isLive(ui) ? button(t("workflows.page.try-again"), "again", { step: id }) + stopButton(ui, run, t("workflows.page.stop")) : "") : "";
  return (stands.found ? note(stands.found.todo ? t("workflows.each.found", { total: stands.found.total, count: stands.found.todo }) : t("workflows.each.nothing")) : "") + (stands.found?.unknown ? note(t("workflows.each.left-out", { count: stands.found.unknown })) : "") + own
    + (items.length ? `<ol class="wf-items">${items.map((one, index) => first.has(one.id) ? itemHtml(drawing, step, one, index + 1, things.get(one.id)) : "").join("")}</ol>` : "")
    + (rest ? `<button type="button" class="wf-split" data-wf="each-fold" data-step="${esc(id)}" data-item="items">${t("workflows.each.more", { count: rest })}</button>` : "") + fold;
}

/** The words of steps that are only read: no press, and no stop on the way for the keyboard. */
const still = (html: string) => html.replaceAll('<button type="button" class="wf-word', '<button type="button" tabindex="-1" aria-disabled="true" class="wf-word');
const listHtml = (drawing: Drawing, list: readonly WorkflowStep[], first = ""): string => list.length ? `<ol class="wf-steps"${drawing.locked ? " data-locked" : ""}>${first}${list.map((_, index) => stepHtml(drawing, list, index)).join("")}</ol>` : "";

function stepHtml(drawing: Drawing, list: readonly WorkflowStep[], at: number): string {
  const { page, steps, run, locked } = drawing, { ui } = page, step = list[at]!, index = laneSteps(drawing.lane).indexOf(step), number = numberOf(steps, step.step_id)!, state = run?.steps[index]?.state, lacks = !run || !locked ? ui.gaps[step.step_id] : undefined, mark = state && MARK[state];
  const skipped = run && (state === "skipped" || state === "queued" && !open(run.state));
  const label = mark === "done" ? t("workflows.mark.done", { step: number }) : mark === "running" ? t("workflows.mark.running", { step: number }) : mark === "you" ? t("workflows.mark.you", { step: number }) : "";
  const node = `<span class="wf-node"${mark ? ` data-mark="${mark}" role="img" aria-label="${label}"` : ""}>${mark === "done" ? icon("check") : mark === "you" ? "" : esc(number)}</span>`;
  const asks = step.type === "ai" ? `<div class="wf-ask" role="textbox" aria-multiline="true" aria-label="${t("workflows.ai.ask")}" data-wf-ask="${esc(step.step_id)}" data-placeholder="${t("workflows.ai.placeholder")}"${locked ? "" : ' contenteditable="plaintext-only"'}>${esc(step.instructions)}</div>` : "";
  const missing = lacks && !(locked && state && state !== "queued") && (ui.asked || !isBlank(step)) ? problem(esc(lacks), ui.undo && !locked ? button(t("workflows.page.undo"), "undo", {}, "link") : "") : "";
  const model = step.type === "ai" && !ui.ai && !(locked && state && state !== "queued") ? noModel() : "";
  return `<li class="wf-step" data-wf-step="${esc(step.step_id)}"${skipped ? " data-skipped" : ""}${state === "done" ? " data-done" : ""}>${node}<div class="wf-body"><div class="wf-say">${locked ? still(stepSentence(ui, steps, step)) : stepSentence(ui, steps, step)}</div>${asks}${missing}${model}${run && step.type !== "each" ? result(page, run, index) : ""}${step.type === "judge" ? pathsHtml(drawing, step) : step.type === "each" ? eachHtml(drawing, step) : ""}</div>`
    + (locked ? "" : `<button type="button" class="wf-dots" data-wf="step-menu" data-step="${esc(step.step_id)}" aria-haspopup="menu" aria-label="${t("workflows.page.step-menu", { step: number })}">${icon("more")}</button>`
      + (at < list.length - 1 ? `<button type="button" class="wf-between" data-wf="add" data-after="${esc(step.step_id)}" aria-label="${t("workflows.page.add-after", { step: number })}">${icon("plus")}</button>` : "")) + "</li>";
}
/** A step just added, with nothing chosen in it yet, is not told off before the person had a chance to fill it. */
const isBlank = (step: WorkflowStep) => step.type === "ability" ? !Object.keys(step.input).length : step.type === "ai" ? !step.instructions.trim() : !step.uses.length;

const toList = () => `<button type="button" class="mw-btn mw-btn--ghost mw-btn--icon-only" data-wf="list" aria-label="${t("workflows.page.list")}" title="${t("workflows.page.list")}">${icon("chevron-left")}</button>`;
const firstStep = ({ ui }: WorkflowsPage) => `<p class="wf-low wf-lead">${t("workflows.page.lead")}</p><div class="wf-picker" data-inline>${pickerHtml(ui, true)}</div>`;

export function drawFirstStep(page: WorkflowsPage): void {
  page.view.innerHTML = `<div class="wf-head">${toList()}<h1 class="wf-title">${t("workflows.page.new")}</h1></div>${firstStep(page)}`;
}

/** What was changed here did not get stored. A refusal says why, and the stored one can be had back; with no answer all there is to do is to try again. */
function unsavedHtml(page: WorkflowsPage, id: string): string {
  if (!isUnsaved(page, id)) return "";
  const { error, again } = page.held.get(id)!, status = statusOf(error) ?? 0, refused = status >= 400 && status < 500;
  return `<div data-wf-unsaved>${problem(t("workflows.page.unsaved") + (refused ? ` ${esc((error as Error).message)}` : ""),
    `<button type="button" class="mw-btn mw-btn--secondary mw-btn--sm" data-wf="save-again"${again ? ' aria-disabled="true"' : ""}>${t("workflows.page.save-again")}</button>${refused ? button(t("workflows.page.use-stored"), "use-stored", {}, "ghost") : ""}`)}</div>`;
}

export function drawFlow(page: WorkflowsPage): void {
  const { ui, view } = page, flow = ui.flow;
  if (!flow) return;
  const live = isLive(ui), locked = live || ui.past, run = ui.run?.run, steps = locked && run ? run.definition : flow.steps;
  // After an edit the last run no longer matches the steps, so it is only in the list below.
  const shown = run && (locked || sameSteps(run.definition, flow.steps)) ? run : undefined;
  const start = live ? stopButton(ui, run!, t("workflows.page.stop"), "secondary") : ui.past || !flow.steps.length ? "" : `<button type="button" class="mw-btn mw-btn--primary mw-btn--sm" data-wf="start"${ui.busy ? ' disabled aria-busy="true"' : ""}>${icon("play")}<span>${ui.starting ? t("workflows.page.starting") : shown ? t("workflows.page.again") : t("workflows.page.start")}</span></button>`;
  const past = ui.past && run ? `<div class="wf-past"><span>${t("workflows.page.that-run", { time: when(run.created_at) })}</span><span class="wf-low">${esc(ui.run!.imported ? t.text("workflows.error.run-other-device") : ranWords(run))}</span>${button(t("workflows.page.back"), "back")}</div>` : "";
  const list = steps.length ? `${listHtml({ page, steps, lane: steps, run: shown, locked }, steps, startHtml(page, ui.past))}${locked ? "" : `<button type="button" class="wf-add" data-wf="add" data-after="${esc(steps.at(-1)!.step_id)}"><span>${icon("plus")}</span>${t("workflows.page.add")}</button>`}`
    : firstStep(page);
  const runs = !locked && ui.runs.length ? `<section class="wf-runs"><h2>${t("workflows.page.past")}</h2>${ui.runs.map(one => `<button type="button" class="wf-row" data-wf="run" data-run="${esc(one.run_id)}"><span class="wf-row__title">${esc(when(one.created_at))}</span><span class="wf-row__note">${esc(ranWords(one))}</span></button>`).join("")}${ui.runsCursor ? button(t("workflows.page.more"), "more-runs", {}, "ghost") : ""}</section>` : "";
  const title = `<h1 class="wf-title" data-wf-title role="textbox" aria-label="${t("workflows.page.name")}" data-placeholder="${t("workflows.page.name")}"${locked ? "" : ' contenteditable="plaintext-only"'}>${esc(ui.past && run ? run.title : flow.title)}</h1>`;
  redraw(view, `<div class="wf-head">${toList()}${title}<div class="wf-head__go">${start}</div></div><div role="status">${stopNotice(ui, shown)}</div>${ui.past ? past : unsavedHtml(page, flow.workflow_id)}${list}${runs}`);
  // Keep the original as defaultValue so changing back to it clears the unsaved edit.
  if (live) for (const field of view.querySelectorAll<HTMLTextAreaElement>("[data-wf-read]")) {
    const key = field.dataset.wfRead!, edit = page.reviews.get(key);
    field.readOnly = page.reading === key;
    if (edit && field.value !== edit.text) field.value = edit.text;
  }
}

export const sameSteps = (left: readonly WorkflowStep[], right: readonly WorkflowStep[]) => JSON.stringify(left) === JSON.stringify(right);

/** Every attribute a drawing of this page has ever carried. One it never writes (the mark of an open menu's word, one the shell adds) is not its to compare or take away. */
const drawn = new Set<string>();
/** How a part stands, never which part it is: a run that begins or ends by itself puts these on and takes them off, and what is inside stays. */
const MARKS = ["data-locked", "data-done", "data-skipped", "data-aside", "data-you"];
function bare(node: Element): Element {
  const copy = node.cloneNode() as Element;
  for (const name of copy.getAttributeNames()) if (!drawn.has(name) || MARKS.includes(name)) copy.removeAttribute(name);
  return copy;
}
/** The platform's card, or the repeat editor, stands in this very place: it stays while the place is for the same thing. */
const placed = ({ dataset }: HTMLElement) => dataset.wfSend ?? dataset.wfGrant ?? dataset.wfKeep;
const samePlace = (old: Node, next: Node) => old instanceof HTMLElement && next instanceof HTMLElement && !!placed(old) && placed(old) === placed(next) && old.dataset.version === next.dataset.version;
/** Makes `shown` what `next` is and leaves alone every part that did not change, so a press under way on it still lands. `stays` is not touched where `at` stands for it. */
function renew(shown: ParentNode & Node, next: ParentNode & Node, stays?: { readonly node: Node; readonly at: Node }): void {
  const now = [...shown.childNodes], then = [...next.childNodes];
  then.forEach((node, index) => {
    const old = now[index];
    if (!old) shown.appendChild(node);
    else if (old.isEqualNode(node) || node === stays?.at && old === stays.node || samePlace(old, node)) return;
    else if (old instanceof Element && node instanceof Element && bare(old).isEqualNode(bare(node))) {
      for (const mark of MARKS) old.toggleAttribute(mark, node.hasAttribute(mark));
      renew(old, node, stays);
    }
    else old.replaceWith(node);
  });
  for (const extra of now.slice(then.length)) extra.remove();
}

function parsed(html: string): DocumentFragment {
  const next = document.createElement("template");
  next.innerHTML = html;
  for (const node of next.content.querySelectorAll("*")) for (const name of node.getAttributeNames()) drawn.add(name);
  return next.content;
}
const redrawList = (list: HTMLElement, html: string) => renew(list, parsed(html));

/** Draws the page again without taking the words from under the person: where they are typing keeps its text and its cursor. */
function redraw(view: HTMLElement, html: string): void {
  const active = document.activeElement, typing = active instanceof HTMLElement && view.contains(active) ? active : null;
  const key = typing && keyOf(typing), next = parsed(html);
  // The word whose menu is open keeps its mark even when it now says something else, so closing the menu leads back to it.
  const opened = view.querySelector<HTMLElement>("[data-open]"), again = opened && keyOf(opened);
  if (again) queueMicrotask(() => { if (!opened.isConnected) view.querySelector(again)?.setAttribute("data-open", ""); });
  if (typing && key && (typing.isContentEditable || typing instanceof HTMLInputElement && typing.type !== "checkbox" || typing instanceof HTMLTextAreaElement)) {
    const place = next.querySelector(key);
    // The very node stays: moving it keeps its selection, which writing its text again would lose.
    if (place && (!typing.isContentEditable || place.getAttribute("contenteditable") === typing.getAttribute("contenteditable"))) {
      const marker = document.createComment("");
      place.replaceWith(marker);
      const range = selectionIn(typing);
      renew(view, next, { node: typing, at: marker });
      if (typing.isConnected) return;
      marker.replaceWith(typing);
      typing.focus({ preventScroll: true });
      range?.();
      return;
    }
  }
  renew(view, next);
  if (key) view.querySelector<HTMLElement>(key)?.focus({ preventScroll: true });
}

const attribute = (name: string, value: string) => `[${name}="${CSS.escape(value)}"]`;
function keyOf(element: HTMLElement): string | undefined {
  const { wf, step, item, about, wfAsk, wfRead, after, inside, answer, run } = element.dataset;
  if (element.hasAttribute("data-wf-title")) return "[data-wf-title]";
  if (wfAsk) return attribute("data-wf-ask", wfAsk);
  if (wfRead) return attribute("data-wf-read", wfRead);
  if (!wf) return undefined;
  return attribute("data-wf", wf) + (step ? attribute("data-step", step) : "") + (about ? attribute("data-about", about) : "") + (after ? attribute("data-after", after) : "") + (inside ? attribute("data-inside", inside) : "") + (item ? attribute("data-item", item) : "") + (answer ? attribute("data-answer", answer) : "") + (run ? attribute("data-run", run) : "");
}

function selectionIn(element: HTMLElement): (() => void) | undefined {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    const { selectionStart: from, selectionEnd: to } = element;
    return from === null || to === null ? undefined : () => element.setSelectionRange(from, to);
  }
  const selection = getSelection(), range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined;
  return range && element.contains(range.startContainer) ? () => { selection!.removeAllRanges(); selection!.addRange(range); } : undefined;
}

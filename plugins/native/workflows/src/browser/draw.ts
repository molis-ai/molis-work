import { setHtmlIfChanged } from "@molis-ai/molis-work-plugin-sdk/browser";
import { dateArg, escapeHtml as esc, icon, say, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { OwnedTextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { RunStep, WorkflowRun } from "../run.js";
import { asText, OPEN_RUN_STATES, type JudgeStep, type ReviewStep, type RunState, type WorkflowStep } from "../shape.js";
import { definitionAt, flatSteps, numberOf } from "../tree.js";
import { abilityFor, type Ui, type WorkflowsPage } from "./page.js";
import { pickerHtml } from "./picker.js";
import { answersLeft, answerWords, pathSentence, restSentence, stepSentence } from "./words.js";

const button = (label: string, action: string, attrs: Record<string, string> = {}, look = "secondary") =>
  `<button type="button" class="mw-btn mw-btn--${look} mw-btn--sm" data-wf="${action}"${Object.entries(attrs).map(([name, value]) => ` data-${name}="${esc(value)}"`).join("")}>${label}</button>`;
const words = (ref: OwnedTextRef | undefined) => ref ? esc(say.text(ref)) : "";
export const when = (iso: string) => t.text("workflows.page.at", { time: dateArg(iso, "datetime") });
const open = (state: RunState | undefined) => !!state && OPEN_RUN_STATES.includes(state);
/** The run shown now goes on or waits: the steps are read as they run, not edited. */
export const isLive = (ui: Ui) => !ui.past && open(ui.run?.run.state) && !ui.run!.imported;

export function runWords(state: RunState): string {
  if (state === "running") return t.text("workflows.run.running");
  if (state === "waiting") return t.text("workflows.run.waiting");
  if (state === "checking") return t.text("workflows.run.checking");
  if (state === "held") return t.text("workflows.run.held");
  if (state === "done") return t.text("workflows.run.done");
  return state === "ended" ? t.text("workflows.run.ended") : t.text("workflows.run.stopped");
}

// ── The list ──

export function drawList({ ui, listEl }: WorkflowsPage): void {
  if (!ui.loaded) return;
  if (!ui.list.length) {
    setHtmlIfChanged(listEl, `<div class="mw-empty wf-empty"><span class="mw-empty__mark">${icon("workflow")}</span><strong>${t("workflows.list.empty-title")}</strong><p>${t("workflows.list.empty-hint")}</p>
      <button type="button" class="mw-btn mw-btn--secondary" data-wf="new">${icon("plus")}<span>${t("workflows.page.new")}</span></button></div>`);
    return;
  }
  const rows = ui.list.map(flow => {
    const title = flow.title || t.text("workflows.flow.untitled"), last = flow.last_run, here = ui.flow?.workflow_id === flow.workflow_id;
    const note = !last ? "" : open(last.state) ? runWords(last.state) : when(last.updated_at);
    return `<button type="button" class="wf-row directory-list-row${here ? " is-selected" : ""}" data-wf-open="${esc(flow.workflow_id)}" data-frame-asset-title="${esc(title)}"${here ? ' aria-current="page"' : ""}>`
      + `<span class="wf-row__title">${esc(title)}</span><span class="wf-row__note"${last && last.state !== "running" && open(last.state) ? " data-you" : ""}>${esc(note)}</span></button>`;
  }).join("");
  setHtmlIfChanged(listEl, `<nav class="mw-dir__list wf-rows" aria-label="${t("workflows.directory.name")}">${rows}</nav>${ui.listCursor ? button(t("workflows.page.more"), "more-list", {}, "ghost") : ""}`);
}

// ── What a step did, under it ──

const note = (html: string) => `<div class="wf-note">${html}</div>`;
const problem = (html: string, actions: string) => `<div class="wf-problem" role="status"><span>${html}</span>${actions}</div>`;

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

/** The conversation a role did this step in. */
const talk = (step: RunStep) => button(t("workflows.work.open"), "talk", { step: step.step_id }, "link");

const written = (value: unknown) => value as { title?: string; text?: string };

function textResult(page: WorkflowsPage, run: WorkflowRun, index: number): string {
  const { ui } = page, step = run.steps[index]!, { title, text } = written(step.output), definition = definitionAt(run, index);
  const parts = definition.type === "ai" ? (definition.parts ?? []).map(part => `<p><b>${esc(part.title)}</b> ${esc((step.output as Record<string, unknown> | null)?.[part.id] ?? "")}</p>`).join("") : "";
  // Once a later step shows it, the words fold to one line: the same text is not read twice down the page.
  const used = run.steps.slice(index + 1).some(later => later.state !== "queued"), shown = ui.folds[step.step_id] ?? !used;
  const head = used ? `<button type="button" class="wf-fold" data-wf="fold" data-step="${esc(step.step_id)}" aria-expanded="${shown}">${icon(shown ? "chevron-down" : "chevron-right")}<span>${t("workflows.result.written", { title: title || asText(text).slice(0, 60) })}</span></button>` : "";
  const flags = step.flags?.truncated ? note(t("workflows.result.cut")) : step.flags?.json_invalid ? note(t("workflows.result.untidy")) : "";
  return head + (shown ? `<div class="wf-box wf-text">${title ? `<b>${esc(title)}</b>` : ""}<p>${esc(text ?? "")}</p>${parts}</div>` : "") + flags + (step.conversation ? note(talk(step)) : "");
}

/** A send that waits: the place where the platform draws what would go out, for the person to read, change and send (`openSend`). The page never draws it itself. */
const sendPlace = (run: WorkflowRun, step: RunStep): string => `${step.problem ? `<p class="wf-warn" role="alert">${words(step.problem)}</p>` : ""}<div class="wf-send" data-wf-send="${esc(`${run.run_id}:${step.step_id}`)}" data-version="${step.send?.version ?? 0}"></div>`;

function reviewCard(step: RunStep, definition: ReviewStep): string {
  const { text } = written(step.output);
  return `<div class="wf-card" role="group" aria-label="${t("workflows.step.review")}"><textarea class="mw-input" data-fit data-wf-read="${esc(definition.step_id)}" aria-label="${t("workflows.value.text")}">${esc(asText(text))}</textarea>
    <div class="wf-go">${button(t("workflows.review.go-on"), "read", { step: step.step_id }, "primary")}${button(t("workflows.review.end"), "stop", {}, "ghost")}</div></div>`;
}

/** An answer with no way on, shown to the person before the run ends there. */
const lookCard = (step: RunStep, definition: JudgeStep): string => problem(step.verdict?.choice && !step.verdict.needs_review ? t("workflows.path.look", { choice: answerWords(definition, step.verdict.choice) }) : t("workflows.path.look-unsure"),
  button(t("workflows.path.seen"), "read", { step: step.step_id }, "primary"));

/** Whether its owner has a page to open it on: the owners that list their own things say so. */
const opens = (ui: Ui, made: { readonly owner: string; readonly kind: string }) => ui.sources.some(source => source.owner === made.owner && source.kinds.some(one => one.kind === made.kind));

function doneResult(page: WorkflowsPage, run: WorkflowRun, index: number): string {
  const step = run.steps[index]!, definition = definitionAt(run, index), { ui } = page;
  if (definition.type === "ai") return textResult(page, run, index);
  if (definition.type === "review") return note(t("workflows.result.read"));
  if (definition.type === "judge" && definition.paths && step.verdict?.choice && !step.verdict.needs_review) return note(step.verdict.path ? t("workflows.result.path", { choice: answerWords(definition, step.verdict.choice) })
    : t("workflows.result.path-ended", { choice: answerWords(definition, step.verdict.choice) }));
  if (definition.type === "judge") return note(step.verdict?.passed ? (step.verdict.choice ? t("workflows.result.passed-with", { choice: step.verdict.choice }) : t("workflows.result.passed"))
    : step.verdict?.needs_review ? t("workflows.result.unsure") : t("workflows.result.ended"));
  const ability = abilityFor(ui, definition), sends = ability?.effect === "external_send", rows = rowsOf(step.output), { presentation } = step;
  const link = presentation?.link ? `<a class="wf-link" href="${esc(presentation.link.href)}">${esc(presentation.link.label)}</a>` : step.subject && opens(ui, step.subject) ? button(t("workflows.result.open"), "open-made", { step: step.step_id }, "link") : "";
  const back = step.undone_at ? `<span class="wf-low">${t("workflows.result.undone")}</span>` : step.undo_sent_at ? `${esc(t.text("workflows.error.undo-unconfirmed"))}${button(t("workflows.result.undo-again"), "undo-step-again", { step: step.step_id }, "link")}`
    : step.undo ? button(t("workflows.result.undo"), "undo-step", { step: step.step_id }, "link") : "";
  if (rows && ability?.effect === "read") return rows.length ? resultRows(rows) : note(t("workflows.result.none"));
  const said = presentation?.title || presentation?.summary;
  return note(`${icon("check")}<span>${said ? esc(said) : sends ? t("workflows.result.sent", { time: when(step.ended_at ?? run.updated_at) }) : ability?.effect === "read" ? t("workflows.result.got") : t("workflows.result.did")}</span>${link}${back}`);
}

function result(page: WorkflowsPage, run: WorkflowRun, index: number): string {
  const step = run.steps[index]!, definition = definitionAt(run, index), here = isLive(page.ui), again = (label: string) => here ? button(label, "again", { step: step.step_id }) : "";
  const stop = here ? button(t("workflows.page.stop"), "stop", {}, "ghost") : "";
  if (step.state === "done") return doneResult(page, run, index);
  if (step.conversation && (step.state === "running" || step.state === "waiting")) return problem(step.state === "waiting" ? t("workflows.work.waiting") : t("workflows.work.running"), talk(step));
  if (step.state === "running") return definition.type === "ai" ? `<div class="wf-box wf-text wf-writing" aria-live="off"><span></span></div>` : note(t("workflows.result.working"));
  if (step.state === "waiting" && here) return definition.type === "ability" ? sendPlace(run, step) : definition.type === "review" ? reviewCard(step, definition) : definition.type === "judge" ? lookCard(step, definition) : "";
  if (step.state === "checking") return `<div class="wf-box wf-unsure" role="group"><b>${step.send ? t("workflows.check.sent-title") : t("workflows.check.done-title")}</b><p>${step.send ? t("workflows.check.sent-hint") : t("workflows.check.done-hint")}</p>
    ${here ? `<div class="wf-go">${button(step.send ? t("workflows.check.was-sent") : t("workflows.check.was-done"), "settled", { step: step.step_id })}${button(step.send ? t("workflows.check.not-sent") : t("workflows.check.not-done"), "again", { step: step.step_id })}</div>` : ""}</div>`;
  if (step.state === "held" || step.state === "failed") return (step.problem && "key" in step.problem && step.problem.key === "workflows.ready.no-model" && !page.ui.ai ? noModel() : "") + problem(words(step.problem) || t("workflows.run.step-failed"), again(t("workflows.page.try-again")) + stop);
  // A send the person left, in a run that is over.
  return step.state === "skipped" && step.send ? note(t("workflows.result.not-sent")) : "";
}

// ── The page ──

const MARK: Partial<Record<RunStep["state"], string>> = { done: "done", running: "running", waiting: "you", checking: "you", held: "you", failed: "you" };

/** What a list of steps is drawn from: all the steps, for the words that name another one, and the run beside them. */
interface Drawing { readonly page: WorkflowsPage; readonly steps: readonly WorkflowStep[]; readonly run: WorkflowRun | undefined; readonly locked: boolean }

/** The ways on from a judge step, each with its own steps, under the sentence that decides. */
function pathsHtml(drawing: Drawing, step: JudgeStep): string {
  const { page: { ui }, run, locked } = drawing, verdict = run?.steps.find(one => one.step_id === step.step_id)?.verdict;
  if (!step.paths) return locked ? "" : `<button type="button" class="wf-split" data-wf="split" data-step="${esc(step.step_id)}">${icon("git-branch")}<span>${t("workflows.path.split")}</span></button>`;
  const ways = step.paths.map((path, index) => `<div class="wf-path" role="group" aria-label="${t("workflows.path.name", { path: index + 1 })}"${verdict && verdict.path !== path.path_id ? " data-aside" : ""}><div class="wf-say">${pathSentence(step, path)}</div>${listHtml(drawing, path.steps)}${locked ? ""
    : `<button type="button" class="wf-split" data-wf="add" data-path="${esc(path.path_id)}" aria-haspopup="dialog">${icon("plus")}<span>${t("workflows.page.add")}</span></button>`}</div>`).join("");
  const rest = restSentence(ui, step);
  return `<div class="wf-paths">${ways}${rest ? `<div class="wf-path"${verdict?.path ? " data-aside" : ""}><div class="wf-say">${rest}</div></div>` : ""}${locked || !answersLeft(ui, step).length ? "" : `<button type="button" class="wf-split" data-wf="path-add" data-step="${esc(step.step_id)}">${icon("git-branch")}<span>${t("workflows.path.add")}</span></button>`}</div>`;
}

const listHtml = (drawing: Drawing, list: readonly WorkflowStep[]): string => list.length ? `<ol class="wf-steps"${drawing.locked ? " data-locked" : ""}>${list.map((_, index) => stepHtml(drawing, list, index)).join("")}</ol>` : "";

function stepHtml(drawing: Drawing, list: readonly WorkflowStep[], at: number): string {
  const { page, steps, run, locked } = drawing, { ui } = page, step = list[at]!, index = flatSteps(steps).indexOf(step), number = numberOf(steps, step.step_id)!, state = run?.steps[index]?.state, lacks = !run || !locked ? ui.gaps[step.step_id] : undefined, mark = state && MARK[state];
  const skipped = run && (state === "skipped" || state === "queued" && !open(run.state));
  const label = mark === "done" ? t("workflows.mark.done", { step: number }) : mark === "running" ? t("workflows.mark.running", { step: number }) : mark === "you" ? t("workflows.mark.you", { step: number }) : "";
  const node = `<span class="wf-node"${mark ? ` data-mark="${mark}" role="img" aria-label="${label}"` : ""}>${mark === "done" ? icon("check") : mark === "you" ? "" : esc(number)}</span>`;
  const asks = step.type === "ai" ? `<div class="wf-ask" role="textbox" aria-multiline="true" aria-label="${t("workflows.ai.ask")}" data-wf-ask="${esc(step.step_id)}" data-placeholder="${t("workflows.ai.placeholder")}"${locked ? "" : ' contenteditable="plaintext-only"'}>${esc(step.instructions)}</div>` : "";
  const missing = lacks && !(locked && state && state !== "queued") && (ui.asked || !isBlank(step)) ? problem(esc(lacks), ui.undo && !locked ? button(t("workflows.page.undo"), "undo", {}, "link") : "") : "";
  const model = step.type === "ai" && !ui.ai && !(locked && state && state !== "queued") ? noModel() : "";
  return `<li class="wf-step" data-wf-step="${esc(step.step_id)}"${skipped ? " data-skipped" : ""}${state === "done" ? " data-done" : ""}>${node}<div class="wf-body"><div class="wf-say">${stepSentence(ui, steps, step)}</div>${asks}${missing}${model}${run ? result(page, run, index) : ""}${step.type === "judge" ? pathsHtml(drawing, step) : ""}</div>`
    + (locked ? "" : `<button type="button" class="wf-dots" data-wf="step-menu" data-step="${esc(step.step_id)}" aria-haspopup="menu" aria-label="${t("workflows.page.step-menu", { step: number })}">${icon("more")}</button>`
      + (at < list.length - 1 ? `<button type="button" class="wf-between" data-wf="add" data-after="${esc(step.step_id)}" aria-label="${t("workflows.page.add-after", { step: number })}">${icon("plus")}</button>` : "")) + "</li>";
}
/** A step just added, with nothing chosen in it yet, is not told off before the person had a chance to fill it. */
const isBlank = (step: WorkflowStep) => step.type === "ability" ? !Object.keys(step.input).length : !step.uses.length || step.type === "ai" && !step.instructions.trim();

export function drawFlow(page: WorkflowsPage): void {
  const { ui, view } = page, flow = ui.flow;
  if (!flow) return;
  const live = isLive(ui), locked = live || ui.past, run = ui.run?.run, steps = locked && run ? run.definition : flow.steps;
  // After an edit the last run no longer matches the steps, so it is only in the list below.
  const shown = run && (locked || sameSteps(run.definition, flow.steps)) ? run : undefined;
  const start = ui.past || !flow.steps.length ? "" : live ? button(t("workflows.page.stop"), "stop") : `<button type="button" class="mw-btn mw-btn--primary mw-btn--sm" data-wf="start"${ui.busy ? " disabled" : ""}>${icon("play")}<span>${shown ? t("workflows.page.again") : t("workflows.page.start")}</span></button>`;
  const past = ui.past && run ? `<div class="wf-past"><span>${t("workflows.page.that-run", { time: when(run.created_at) })}</span><span class="wf-low">${esc(ui.run!.imported ? t.text("workflows.error.run-other-device") : runWords(run.state))}</span>${button(t("workflows.page.back"), "back")}</div>` : "";
  const list = steps.length ? `${listHtml({ page, steps, run: shown, locked }, steps)}${locked ? "" : `<button type="button" class="wf-add" data-wf="add" data-after="${esc(steps.at(-1)!.step_id)}"><span>${icon("plus")}</span>${t("workflows.page.add")}</button>`}`
    : `<p class="wf-low wf-lead">${t("workflows.page.lead")}</p><div class="wf-picker" data-inline>${pickerHtml(ui, true)}</div>`;
  const runs = !locked && ui.runs.length ? `<section class="wf-runs"><h2>${t("workflows.page.past")}</h2>${ui.runs.map(one => `<button type="button" class="wf-row" data-wf="run" data-run="${esc(one.run_id)}"><span class="wf-row__title">${esc(when(one.created_at))}</span><span class="wf-row__note">${esc(runWords(one.state))}</span></button>`).join("")}${ui.runsCursor ? button(t("workflows.page.more"), "more-runs", {}, "ghost") : ""}</section>` : "";
  const title = `<h1 class="wf-title" data-wf-title role="textbox" aria-label="${t("workflows.page.name")}" data-placeholder="${t("workflows.page.new")}"${locked ? "" : ' contenteditable="plaintext-only"'}>${esc(ui.past && run ? run.title : flow.title)}</h1>`;
  redraw(view, `<div class="wf-head">${title}<div class="wf-head__go">${start}</div></div>${past}${list}${runs}`);
}

export const sameSteps = (left: readonly WorkflowStep[], right: readonly WorkflowStep[]) => JSON.stringify(left) === JSON.stringify(right);

/** Every attribute a drawing of this page has ever carried. One it never writes (the mark of an open menu's word, one the shell adds) is not its to compare or take away. */
const drawn = new Set<string>();
function bare(node: Element): Element {
  const copy = node.cloneNode() as Element;
  for (const name of copy.getAttributeNames()) if (!drawn.has(name)) copy.removeAttribute(name);
  return copy;
}
/** The platform's card stands over this very place: it stays while the same send waits. */
const samePlace = (old: Node, next: Node) => old instanceof HTMLElement && next instanceof HTMLElement && !!old.dataset.wfSend && old.dataset.wfSend === next.dataset.wfSend && old.dataset.version === next.dataset.version;
/** Makes `shown` what `next` is and leaves alone every part that did not change, so a press under way on it still lands. `stays` is not touched where `at` stands for it. */
function renew(shown: ParentNode & Node, next: ParentNode & Node, stays?: { readonly node: Node; readonly at: Node }): void {
  const now = [...shown.childNodes], then = [...next.childNodes];
  then.forEach((node, index) => {
    const old = now[index];
    if (!old) shown.appendChild(node);
    else if (old.isEqualNode(node) || node === stays?.at && old === stays.node || samePlace(old, node)) return;
    else if (old instanceof Element && node instanceof Element && bare(old).isEqualNode(bare(node))) renew(old, node, stays);
    else old.replaceWith(node);
  });
  for (const extra of now.slice(then.length)) extra.remove();
}

/** Draws the page again without taking the words from under the person: where they are typing keeps its text and its cursor. */
function redraw(view: HTMLElement, html: string): void {
  const active = document.activeElement, typing = active instanceof HTMLElement && view.contains(active) ? active : null;
  const key = typing && keyOf(typing), next = document.createElement("template");
  next.innerHTML = html;
  for (const node of next.content.querySelectorAll("*")) for (const name of node.getAttributeNames()) drawn.add(name);
  // The word whose menu is open keeps its mark even when it now says something else, so closing the menu leads back to it.
  const opened = view.querySelector<HTMLElement>("[data-open]"), again = opened && keyOf(opened);
  if (again) queueMicrotask(() => { if (!opened.isConnected) view.querySelector(again)?.setAttribute("data-open", ""); });
  if (typing && key && (typing.isContentEditable || typing instanceof HTMLInputElement || typing instanceof HTMLTextAreaElement)) {
    const place = next.content.querySelector(key);
    // The very node stays: moving it keeps its selection, which writing its text again would lose.
    if (place) {
      const marker = document.createComment("");
      place.replaceWith(marker);
      const range = selectionIn(typing);
      renew(view, next.content, { node: typing, at: marker });
      if (typing.isConnected) return;
      marker.replaceWith(typing);
      typing.focus({ preventScroll: true });
      range?.();
      return;
    }
  }
  renew(view, next.content);
  if (key) view.querySelector<HTMLElement>(key)?.focus({ preventScroll: true });
}

const attribute = (name: string, value: string) => `[${name}="${CSS.escape(value)}"]`;
function keyOf(element: HTMLElement): string | undefined {
  const { wf, step, about, wfAsk, wfRead, after, path, run } = element.dataset;
  if (element.hasAttribute("data-wf-title")) return "[data-wf-title]";
  if (wfAsk) return attribute("data-wf-ask", wfAsk);
  if (wfRead) return attribute("data-wf-read", wfRead);
  if (!wf) return undefined;
  return attribute("data-wf", wf) + (step ? attribute("data-step", step) : "") + (about ? attribute("data-about", about) : "") + (after ? attribute("data-after", after) : "") + (path ? attribute("data-path", path) : "") + (run ? attribute("data-run", run) : "");
}

function selectionIn(element: HTMLElement): (() => void) | undefined {
  if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
    const { selectionStart: from, selectionEnd: to } = element;
    return from === null || to === null ? undefined : () => element.setSelectionRange(from, to);
  }
  const selection = getSelection(), range = selection?.rangeCount ? selection.getRangeAt(0).cloneRange() : undefined;
  return range && element.contains(range.startContainer) ? () => { selection!.removeAllRanges(); selection!.addRange(range); } : undefined;
}

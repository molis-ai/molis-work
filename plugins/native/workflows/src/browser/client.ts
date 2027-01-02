import { composing, isAbort, openAgentWork, placeOverlay, readStoredJson, statusOf, writeStoredJson, isCraftStill } from "@molis-ai/molis-work-plugin-sdk/browser";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { withItemBack } from "@molis-ai/molis-work-plugin-sdk/merge";
import { UI_ITEM_TITLE_LIMIT } from "@molis-ai/molis-work-contracts/platform/ui";
import type { Page as Paged, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { RunView } from "../actions.js";
import type { StepGaps } from "../uses.js";
import type { AutoView } from "../auto-actions.js";
import type { HandedValue } from "../catalog.js";
import type { RunItem, Workflow } from "../run.js";
import { isStepValue, namesOnly, resultName, TEST_OPERATORS, type AbilityStep, type EachStep, type JsonValue, type JudgeStep, type TestOperator, type ValueSource, type WorkflowStep } from "../shape.js";
import type { RunSummary, WorkflowSummary } from "../store.js";
import { changeInside, changeList, changeOne, flatSteps, insideOf, listsIn, stepsBefore } from "../tree.js";
import { drawFirstStep, drawFlow, drawList as drawRows, foldKey, isLive, isOver, needsPerson, reviewKey, sameSteps } from "./draw.js";
import { abilityFor, createPage, loadAbilities, loadObjects, seekObjects, loadRules, isUnsaved, mountWorkflows, withHeld, type Held, type Menu, type Patch, type WorkflowsHost, type WorkflowsPage } from "./page.js";
import { answersMenu, doingMenu, howMenu, moreMenu, onlyMenu, otherwiseMenu, outMenu, passMenu, pickerHtml, pickerRows, startMenu, stepMenu, valueMenu, whoMenu } from "./picker.js";
import { settleStart, startPressed, type StartHands } from "./start.js";
import { answersLeft, heldBy, listFor } from "./words.js";

const PAGE = 50;
const placeKey = (page: WorkflowsPage) => "molis-workflows:" + page.host.route("/");
const drawList = (page: WorkflowsPage) => page.settled(page.drawRows ??= () => drawRows(page));
const drawRun = (page: WorkflowsPage) => page.settled(page.drawOpen ??= () => drawOpen(page));
const draw = (page: WorkflowsPage) => { drawList(page); drawRun(page); tell(page); };

/** What waits for the person, thing by thing, in the order they are done. */
const waiting = (page: WorkflowsPage) => Object.entries(page.ui.run?.run.steps.some(step => step.asks !== undefined && step.state === "waiting") ? {} : page.ui.run?.items ?? {}).flatMap(([step, items]) => items.filter(needsPerson).map(one => ({ step, item: one.id, one })));
/** Opens the next thing that waits once the one that is open has come to its end. What the person opened to read stays open. */
function openNext(page: WorkflowsPage): void {
  const { ui } = page;
  // What was opened in another run says nothing of this one.
  if (ui.opened && ui.opened.run !== ui.run?.run.run_id) ui.opened = null;
  const needs = isLive(ui) ? waiting(page) : [], opened = ui.opened && ui.run?.items[ui.opened.step]?.find(one => one.id === ui.opened!.item);
  if (!needs.length || ui.opened && !ui.opened.asked || opened && !isOver(opened)) return;
  ui.opened = { run: ui.run!.run.run_id, step: needs[0]!.step, item: needs[0]!.item, asked: true };
}

/** Draws the run, and brings what has just come to need the person into view. What they have already seen stays where they scrolled it. */
function drawOpen(page: WorkflowsPage): void {
  // Skip, stop and redo can also come from another window. Leave other runs' drafts alone.
  const shown = page.ui.run;
  if (shown && page.reviews.size) {
    const id = shown.run.run_id, waiting = new Set<string>();
    const keep = (steps: RunItem["steps"], item?: string) => {
      for (const step of steps) if (step.state === "waiting") waiting.add(reviewKey(id, step.step_id, item, step.again));
    };
    keep(shown.run.steps);
    for (const items of Object.values(shown.items)) for (const one of items) if (one.whole) keep(one.steps, one.id);
    for (const [key, edit] of page.reviews) if (edit.run === id && !waiting.has(key)) page.reviews.delete(key);
    if (!page.reviews.size) tell(page);
  }
  openNext(page);
  const { ui } = page, run = isLive(ui) ? ui.run?.run : undefined, thing = run && ui.opened?.asked ? ui.opened : undefined, step = run?.steps.find(one => ["waiting", "checking", "held", "failed"].includes(one.state));
  const asks = thing ? `${run!.run_id}:${thing.step}:${thing.item}` : step ? `${run!.run_id}:${step.step_id}:${step.state}` : null, came = asks !== null && asks !== page.asks;
  drawFlow(page);
  openSend(page);
  settleStart(page, handsOf(page));
  page.asks = asks;
  if (came) page.view.querySelector(thing ? `[data-wf-item="${CSS.escape(thing.item)}"]` : `[data-wf-step="${CSS.escape(step!.step_id)}"]`)?.scrollIntoView({ block: "center", behavior: isCraftStill() ? "auto" : "smooth" });
}

/** What the Assistant is told this page shows. */
function tell({ root, host, ui, held, reviews }: WorkflowsPage): void {
  root.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: host.pluginId, surface_title: t.text("workflows.directory.name"),
    ...(ui.flow ? { object: { kind: "workflow", id: ui.flow.workflow_id, version: String(ui.flow.revision), title: ui.flow.title } } : {}),
    // The platform asks before the page is left.
    ...(reviews.size || [...held.values()].some(one => one.error !== undefined) ? { unsaved: true } : {}) }));
  // A tab opened with only an id is named after what it shows.
  if (ui.flow) {
    const title = ui.flow.title || t.text("workflows.flow.untitled");
    host.recordSelected?.(ui.flow.workflow_id, title.length <= UI_ITEM_TITLE_LIMIT ? title : t.text("workflows.definition.artifact"));
  }
}

function show(page: WorkflowsPage, open: boolean): void {
  page.space.hidden = !open;
  page.root.dataset.expanded = String(open);
  // What waits for the person's yes stands at the top of whichever of the two is shown.
  const under = open ? page.view : page.listEl;
  if (page.yes.nextElementSibling !== under) under.before(page.yes);
}

// ── Reading ──

async function readList(page: WorkflowsPage, more = false): Promise<void> {
  const { ui } = page, cursor = ui.listCursor, answer = await page.api<Paged<WorkflowSummary>>(`?page_size=${more ? PAGE : Math.max(PAGE, ui.list.length)}${more && ui.listCursor ? `&cursor=${encodeURIComponent(ui.listCursor)}` : ""}`);
  if (more && (!cursor || cursor !== ui.listCursor)) return;
  ui.list = more ? [...ui.list, ...answer.items] : answer.items; ui.listCursor = answer.next_cursor; ui.loaded = true;
}

const runsPage = (page: WorkflowsPage, id: string, size: number, cursor?: string | null) =>
  page.api<Paged<RunSummary>>(`/${encodeURIComponent(id)}/runs?page_size=${size}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
async function readRuns(page: WorkflowsPage, id: string, more = false): Promise<void> {
  const { ui, nav } = page, cursor = ui.runsCursor, answer = await runsPage(page, id, more ? 20 : Math.max(5, ui.runs.length), more ? ui.runsCursor : null);
  if (nav !== page.nav || more && (!cursor || cursor !== ui.runsCursor)) return;
  ui.runs = more ? [...ui.runs, ...answer.items] : answer.items; ui.runsCursor = answer.next_cursor;
}

/** One run. What its steps handed on is not asked for again where the page has it: a list can be long, and is read with every change of any of its things. */
async function readRun(page: WorkflowsPage, id: string): Promise<RunView> {
  const held = page.ui.run?.run.run_id === id ? page.ui.run.run.steps.filter((step, index) => page.ui.run!.run.definition[index]?.type === "ability" && step.output !== undefined) : [];
  const read = await page.api<RunView>(`/runs/${encodeURIComponent(id)}${held.length ? `?have=${encodeURIComponent(held.map(resultName).join(","))}` : ""}`), { same } = read;
  if (!same) return read;
  const outputs = new Map(held.map(step => [step.step_id, step.output]));
  return { ...read, run: { ...read.run, steps: read.run.steps.map(step => same.includes(step.step_id) ? { ...step, output: outputs.get(step.step_id) } : step) } };
}
/** The later of the run shown and the one read: answers may come in another order than they were asked for. */
function laterRun(shown: RunView | null, read: RunView | null): RunView | null {
  if (!shown || !read) return shown ?? read;
  const [now, then] = [read.run, shown.run];
  return (now.run_id === then.run_id ? now.updated_at >= then.updated_at : now.created_at > then.created_at) ? read : shown;
}

/** Takes in the runs read and one of them, unless the page already shows it further on. A run picked from the list stays, whatever ran after it. */
function took(ui: WorkflowsPage["ui"], runs: Paged<RunSummary>, read: RunView | null): void {
  const run = ui.past && read?.run.run_id !== ui.run?.run.run_id ? ui.run : laterRun(ui.run, read);
  if (ui.past || run === read) Object.assign(ui, { runs: runs.items, runsCursor: runs.next_cursor });
  ui.run = run;
}

interface Read { readonly workflow: Workflow; readonly gaps: StepGaps; readonly auto: AutoView | null }

/** Opens a workflow with its latest run under its steps, where one is under way or the steps have not changed since. */
async function openFlow(page: WorkflowsPage, id: string): Promise<void> {
  const { ui } = page, nav = ++page.nav, before = ui.rules;
  ui.busy = ui.starting = false;
  // What was changed here must be stored before it is read again.
  if (!await persisted(page, nav)) return;
  const { saving } = page;
  const same = () => ui.flow?.workflow_id === id;
  const [{ workflow: asStored, gaps, ai_available, auto }, runs] = await Promise.all([page.api<Read & { ai_available: boolean }>("/" + encodeURIComponent(id)),
    runsPage(page, id, same() ? Math.max(5, ui.runs.length) : 5), loadAbilities(page)]);
  if (nav !== page.nav) return;
  const last = runs.items[0], read = last ? await readRun(page, last.run_id) : null;
  if (nav !== page.nav) return;
  // Everything is read, and the page turns to it at once. Until now the person could still type in what was shown: that is saved where it belongs.
  if (!await persisted(page, nav)) return;
  if (saving === page.saving && page.held.get(id)?.read) page.held.delete(id);
  const workflow = withHeld(page, asStored);
  // Answers still on their way to that one are not shown here (`nav`).
  // Its title and words go with it: one that holds the cursor would otherwise be kept as the same field of the next.
  if (!same()) { page.nav++; closeMenu(page); page.view.replaceChildren(); Object.assign(ui, { past: false, asked: false, undo: null, folds: {}, opened: null, query: "", within: null, run: null, runs: [], runsCursor: null, flow: workflow, gaps, auto, asking: null, timing: false }); }
  // The page opens the same workflow again while it is already shown: what the person changed since then is newer than what was read.
  else if (saving === page.saving && workflow.revision >= ui.flow!.revision) Object.assign(ui, { flow: workflow, gaps, auto });
  ui.ai = ai_available;
  took(ui, runs, read);
  show(page, true); draw(page);
  writeStoredJson(placeKey(page), { workflow: id }, "session");
  if (before) renewRules(page);
  const shown = page.nav;
  if (!ui.objects) void loadObjects(page).then(() => { if (shown === page.nav) refreshPicker(page); }, () => undefined);
}

/** The menus that offer what a rule can answer. */
const BY_RULE: ReadonlySet<Menu["kind"]> = new Set(["answers", "pass", "how"]);
/** Has the words and the open menu of a judge step show the answers its rule gives now. What was read before stands while that cannot be read. */
function renewRules(page: WorkflowsPage): void {
  const { ui, nav } = page;
  if (!ui.flow || !flatSteps(ui.flow.steps).some(step => step.type === "judge" && step.rule)) return;
  void loadRules(page).then(changed => {
    if (!changed || nav !== page.nav) return;
    // What is being typed to compare with is left alone.
    if (ui.menu && BY_RULE.has(ui.menu.kind) && ![...page.pop.querySelectorAll("input")].some(input => input.value !== input.defaultValue)) {
      const inside = page.pop.contains(document.activeElement);
      page.pop.innerHTML = menuHtml(page, ui.menu);
      if (inside) focusMenu(page.pop);
    }
    drawRun(page);
  }, () => undefined);
}

/** Browsing the first-step choices is read-only. Create the workflow and its first step together. */
async function beginFlow(page: WorkflowsPage): Promise<void> {
  const nav = ++page.nav;
  if (!await persisted(page, nav)) return;
  if (page.ui.flow) clearFlow(page);
  closeMenu(page);
  show(page, true);
  drawFirstStep(page);
  page.view.querySelector<HTMLElement>("[data-wf-query]")?.focus();
  if (!page.ui.abilities) {
    await loadAbilities(page);
    if (page.nav !== nav) return;
    refreshPicker(page);
  }
  if (!page.ui.objects) {
    await loadObjects(page);
    if (page.nav === nav) refreshPicker(page);
  }
}

async function createFlow(page: WorkflowsPage, first?: WorkflowStep): Promise<void> {
  const { nav, view } = page;
  if (view.inert) return;
  view.inert = true;
  try {
    const { workflow } = await page.api<{ workflow: Workflow }>("", { title: "", steps: first ? [first] : [] });
    // The write succeeded. A failed read must not leave an invitation to create the same workflow again.
    if (nav !== page.nav) return;
    const here = ++page.nav;
    clearFlow(page);
    await readList(page);
    drawList(page);
    if (page.nav !== here) return;
    await openFlow(page, workflow.workflow_id);
    if (page.ui.flow?.workflow_id !== workflow.workflow_id) return;
    if (first) focusStep(page, first);
    else askAssistant(page, workflow);
  } finally {
    view.inert = false;
  }
}

async function closeFlow(page: WorkflowsPage, focusNew = false): Promise<void> {
  if (!await persisted(page, ++page.nav)) return;
  clearFlow(page);
  if (focusNew) page.root.querySelector<HTMLElement>('[data-wf="new"]')?.focus();
}

function clearFlow(page: WorkflowsPage): void {
  page.ui.busy = page.ui.starting = false;
  Object.assign(page.ui, { flow: null, auto: null, asking: null, timing: false, run: null, past: false, runs: [], menu: null });
  show(page, false); page.view.replaceChildren(); drawList(page); tell(page);
  writeStoredJson(placeKey(page), { workflow: null }, "session");
}

// ── Changing the steps ──

/** Saves what is on the page. The last thing typed wins; what comes back is only used while nothing newer was typed meanwhile. What does not go through is held, and the page says so until it does. */
function save(page: WorkflowsPage, id: string, patch: Patch): void {
  const gen = page.saveGen.get(id) ?? 0;
  const before = page.held.get(id);
  const keepRead = before?.read === true && !Object.keys(patch).length;
  const { read: _wasRead, ...restBefore } = before ?? {};
  page.held.set(id, { ...restBefore, patch: { ...before?.patch, ...patch }, ...(keepRead ? { read: true } : {}), again: before?.error !== undefined });
  page.saving = page.saving.catch(() => undefined).then(async () => {
    if ((page.saveGen.get(id) ?? 0) !== gen) return;
    const sent = page.held.get(id);
    // It went out with the save before this one.
    if (!sent) return;
    let reading: Held = sent;
    if (!sent.read) {
      let workflow: Workflow;
      try { ({ workflow } = await page.api<{ workflow: Workflow }>("/" + encodeURIComponent(id), { ...sent.patch })); }
      catch (error) {
        if (isAbort(error) && page.host.scope.signal.aborted) return;
        if ((page.saveGen.get(id) ?? 0) !== gen) return;
        const current = page.held.get(id);
        if (!current || current !== sent) return;
        page.held.set(id, { patch: sent.patch, error });
        draw(page);
        return;
      }
      if ((page.saveGen.get(id) ?? 0) !== gen) return;
      const { ui } = page;
      ui.list = ui.list.map(row => row.workflow_id === id ? { ...row, ...workflow } : row);
      if (ui.flow?.workflow_id === id) ui.flow = { ...ui.flow, revision: workflow.revision, updated_at: workflow.updated_at };
      const current = page.held.get(id);
      // Something newer goes out with the save that follows.
      if (current !== sent) {
        if (current) page.held.set(id, { patch: current.patch });
        return;
      }
      reading = { patch: {}, read: true };
      page.held.set(id, reading);
    }
    let read: Read;
    try { read = await page.api<Read>("/" + encodeURIComponent(id)); }
    catch (error) {
      if (isAbort(error) && page.host.scope.signal.aborted) return;
      if ((page.saveGen.get(id) ?? 0) !== gen) return;
      if (page.held.get(id) !== reading) return;
      page.held.set(id, { patch: {}, read: true, error });
      draw(page);
      return;
    }
    if ((page.saveGen.get(id) ?? 0) !== gen) return;
    if (page.held.get(id) !== reading) return;
    page.held.delete(id);
    const { ui } = page;
    ui.list = ui.list.map(row => row.workflow_id === id ? { ...row, ...read.workflow, on: read.auto?.on ?? false } : row);
    if (ui.flow?.workflow_id !== id) { drawList(page); tell(page); return; }
    ui.flow = { ...ui.flow, revision: read.workflow.revision, updated_at: read.workflow.updated_at }; Object.assign(ui, { gaps: read.gaps, auto: read.auto });
    draw(page);
  });
  page.saving.catch(page.failure);
}

/** Keep the original selection while its last edit settles. A refused patch travels with that workflow. */
async function persisted(page: WorkflowsPage, nav: number): Promise<boolean> {
  flush(page);
  const { saving } = page;
  try { await saving; } catch { return false; } // save already showed the failure
  return !page.host.scope.signal.aborted && nav === page.nav && saving === page.saving && !page.typed;
}

/** Whether all that was changed here is stored, after one more try at what is not. Otherwise the page says so, and what was asked for would be done with the workflow as it was before. */
async function stored(page: WorkflowsPage): Promise<boolean> {
  const id = page.ui.flow?.workflow_id;
  if (!id) return false;
  let retried = false;
  for (;;) {
    flush(page);
    if (page.host.scope.signal.aborted || page.ui.flow?.workflow_id !== id) return false;
    if (isUnsaved(page, id) && !page.held.get(id)!.again) {
      if (retried) {
        page.settled(() => page.view.querySelector("[data-wf-unsaved]")?.scrollIntoView({ block: "center", behavior: isCraftStill() ? "auto" : "smooth" }));
        return false;
      }
      retried = true;
      save(page, id, {});
    }
    if (!page.held.has(id) && !page.typed) return true;
    retried = true;
    const { saving } = page;
    await saving.catch(() => undefined);
    if (page.host.scope.signal.aborted || page.ui.flow?.workflow_id !== id) return false;
    if (saving === page.saving && page.held.has(id) && !page.typed) {
      if (isUnsaved(page, id)) page.settled(() => page.view.querySelector("[data-wf-unsaved]")?.scrollIntoView({ block: "center", behavior: isCraftStill() ? "auto" : "smooth" }));
      return false;
    }
  }
}
async function saveAgain(page: WorkflowsPage): Promise<void> {
  const held = page.view.contains(document.activeElement), saved = stored(page);
  drawRun(page);
  // The button they pressed goes with what it said.
  if (await saved && held) land(page, '[data-wf="start"]', '[data-wf="list"]');
}
/** Gives up what was refused, for the workflow as it is stored; one that is no longer there is left. */
async function useStored(page: WorkflowsPage): Promise<void> {
  const id = page.ui.flow?.workflow_id, held = id ? page.held.get(id) : undefined;
  if (!id || !held) return;
  cancelTyped(page);
  const gen = (page.saveGen.get(id) ?? 0) + 1;
  page.saveGen.set(id, gen);
  page.held.delete(id);
  try { await openFlow(page, id); }
  catch (error) {
    if (statusOf(error) === 404) await closeFlow(page);
    else if (page.saveGen.get(id) === gen && !page.held.has(id)) { page.held.set(id, held); draw(page); }
    throw error;
  }
}

/** Typing is saved once it pauses, and at once when the person goes elsewhere. */
function later(page: WorkflowsPage, run: () => void): void {
  if (page.typed) clearTimeout(page.typed.timer);
  page.typed = { run, timer: setTimeout(() => { page.typed = null; run(); }, 500) };
}
function cancelTyped(page: WorkflowsPage): void {
  if (!page.typed) return;
  clearTimeout(page.typed.timer); page.typed = null;
}
function flush(page: WorkflowsPage): void {
  const typed = page.typed;
  if (!typed) return;
  clearTimeout(typed.timer); page.typed = null; typed.run();
}

/** Answers whether the steps did change. */
function change(page: WorkflowsPage, next: readonly WorkflowStep[], { undo = true } = {}): boolean {
  const { ui } = page, flow = ui.flow;
  // While a run is shown the steps are only read; one that began elsewhere may find a menu open. Taking a change back is let through.
  if (!flow || undo && (ui.past || isLive(ui)) || sameSteps(flow.steps, next)) { closeMenu(page); return false; }
  flush(page);
  if (undo) ui.undo = flow.steps;
  ui.flow = { ...flow, steps: next };
  // Until the answer to this save, a step that was fine is not told off by an older one.
  ui.gaps = {}; ui.asking = null;
  closeMenu(page); draw(page); save(page, flow.workflow_id, { steps: next });
  return true;
}
const changeStep = (page: WorkflowsPage, id: string, next: (step: WorkflowStep) => WorkflowStep) =>
  change(page, changeOne(page.ui.flow!.steps, id, next));
const changeJudge = (page: WorkflowsPage, id: string, next: (step: JudgeStep) => JudgeStep) => changeStep(page, id, step => step.type === "judge" ? next(step) : step);
/** The list a step stands in: the workflow's own, or that of a path. */
function listOf(steps: readonly WorkflowStep[], id: string): readonly WorkflowStep[] {
  let found: readonly WorkflowStep[] = [];
  changeList(steps, id, list => found = list);
  return found;
}
const stepOf = (page: WorkflowsPage, id: string) => flatSteps(page.ui.flow!.steps).find(step => step.step_id === id);

const newId = () => crypto.randomUUID() as string;
/** The part a person most likely means: its name where the owner says which that is, else the first text with a name, and never an id while there is anything else. */
const likeliest = (values: readonly HandedValue[], name?: string) => {
  const own = values.filter(value => value.type !== "object" && !namesOnly(value.path)), said = own.filter(value => !value.unnamed);
  return values.find(value => value.path === name) ?? said.find(value => value.type === "text") ?? own.find(value => value.type === "text") ?? said[0] ?? values[0];
};
/** What the step before hands on that a new one most likely reads. `inside`: the new one is done for each thing, and starts from the thing at hand; writing reads the whole of it. */
function likely(page: WorkflowsPage, before: readonly WorkflowStep[], inside: EachStep | undefined, writes: boolean): readonly { step: string; path: string }[] {
  const last = before.at(-1), { ui } = page;
  if (!last) return [];
  if (last === inside) {
    const { steps } = ui.flow!, held = heldBy(ui, steps, inside), one = writes ? held[0] : likeliest(held, listFor(ui, steps, inside)?.title);
    return one ? [{ step: inside.step_id, path: one.path }] : [];
  }
  if (last.type === "judge" || last.type === "each") return likely(page, before.slice(0, -1), inside, writes);
  if (last.type === "ai" || last.type === "review") return [{ step: last.step_id, path: "text" }];
  const first = likeliest(abilityFor(ui, last)?.gives ?? []);
  return first ? [{ step: last.step_id, path: first.path }] : [];
}
/** The latest list before a step, which it is most likely to be done for each thing of. */
const latestList = (page: WorkflowsPage, before: readonly WorkflowStep[]) => [...before].reverse().flatMap(step => step.type === "ability" ? (abilityFor(page.ui, step)?.lists ?? []).map(list => ({ step: step.step_id, path: list.path })) : []).slice(0, 1);

/** Puts a new step where the open menu stands: in place of a step, after one, at the end inside a step, or at the end. `make` is given the steps that surely ran before it. */
function insert(page: WorkflowsPage, make: (before: readonly WorkflowStep[], inside?: EachStep) => WorkflowStep): void {
  const { ui } = page;
  if (!ui.flow) {
    void createFlow(page, make([])).catch(page.failure);
    return;
  }
  const steps = ui.flow.steps, menu = ui.menu;
  const within = (id: string) => flatSteps(steps).find((one): one is EachStep => one.type === "each" && (one.step_id === id || flatSteps(one.steps).some(inner => inner.step_id === id || inner.type === "judge" && inner.paths?.some(path => path.path_id === id))));
  let step: WorkflowStep;
  if (menu?.kind === "swap") {
    const outer = within(menu.step);
    step = { ...make(stepsBefore(steps, menu.step) ?? [], outer?.step_id === menu.step ? undefined : outer), step_id: menu.step };
    change(page, changeOne(steps, menu.step, () => step));
  } else if (menu?.kind === "add" && menu.inside) {
    const id = menu.inside, holder = flatSteps(steps).find(one => one.step_id === id || one.type === "judge" && one.paths?.some(path => path.path_id === id))!;
    step = make([...stepsBefore(steps, holder.step_id) ?? [], holder, ...insideOf(steps, id)], within(id));
    change(page, changeInside(steps, id, list => [...list, step]));
  } else {
    const after = menu?.kind === "add" ? menu.after : null, outer = after ? within(after) : undefined;
    step = make(after ? [...stepsBefore(steps, after) ?? [], stepOf(page, after)!] : steps, outer?.step_id === after ? undefined : outer);
    change(page, after ? changeList(steps, after, (list, index) => [...list.slice(0, index + 1), step, ...list.slice(index + 1)]) : [...steps, step]);
  }
  focusStep(page, step);
}

function focusStep(page: WorkflowsPage, step: WorkflowStep): void {
  // On to what the step still needs from the person: what AI is asked, then the first blank.
  requestAnimationFrame(() => {
    const row = page.view.querySelector(`[data-wf-step="${CSS.escape(step.step_id)}"]`);
    (row?.querySelector<HTMLElement>("[data-wf-ask]") ?? row?.querySelector<HTMLElement>("[data-empty]") ?? row?.querySelector<HTMLElement>(".wf-word"))?.focus();
  });
}

function chooseAbility(page: WorkflowsPage, capability: string, provider: string): void {
  const { ui } = page, ability = ui.abilities?.find(one => one.action.capability_id === capability && one.action.provider_id === provider), object = ui.within?.object;
  if (!ability?.available) return;
  const menu = ui.menu, before = menu?.kind === "swap" ? stepOf(page, menu.step) : undefined;
  insert(page, () => {
    const field = ability.fields.find(one => one.subject);
    // Swapping what a step does keeps the blanks the new one also has.
    const kept = before?.type === "ability" ? Object.fromEntries(Object.entries(before.input).filter(([name]) => ability.fields.some(one => one.name === name))) : {};
    const input: Record<string, ValueSource> = { ...kept, ...(object && field ? { [field.name]: { value: object.id, label: object.title } } : {}) };
    return { step_id: newId(), type: "ability", action: ability.action, title: ability.title, group: ability.group, input,
      ...(object ? { subject: { owner: object.owner, kind: object.kind, id: object.id, title: object.title } } : {}) } satisfies AbilityStep;
  });
}

const chooseOwn = (page: WorkflowsPage, kind: string) => insert(page, (before, inside) => {
  const uses = likely(page, before, inside, kind === "ai"), step_id = newId();
  if (kind === "each") return { step_id, type: "each", uses: latestList(page, before), steps: [] };
  return kind === "ai" ? { step_id, type: "ai", how: "write", instructions: "", uses } : kind === "review" ? { step_id, type: "review", uses } : { step_id, type: "judge", uses, test: { operator: "not_empty" } };
});

/** Fills one blank. The words an AI, judge or review step reads can come from several results: each press adds or takes away one. */
function fill(page: WorkflowsPage, menu: Extract<Menu, { kind: "value" }>, source: ValueSource): void {
  changeStep(page, menu.step, step => {
    if (step.type === "ability") return { ...step, input: { ...step.input, [menu.field]: source } };
    if (!isStepValue(source)) return step;
    const has = step.uses.some(use => use.step === source.step && use.path === source.path);
    // An each step and a comparison both read one value; writing and showing may read several.
    const uses = step.type === "each" || step.type === "judge" && step.test ? [source] : has ? step.uses.filter(use => use.step !== source.step || use.path !== source.path) : [...step.uses, source];
    return { ...step, uses };
  });
}

// ── Menus ──

function menuHtml(page: WorkflowsPage, menu: Menu): string {
  const { ui } = page, steps = ui.flow!.steps, step = "step" in menu ? stepOf(page, menu.step) : undefined;
  if (menu.kind === "start") return startMenu(ui);
  if (menu.kind === "add" || menu.kind === "swap" || menu.kind === "thing") return `<div class="wf-picker">${pickerHtml(ui)}</div>`;
  if (!step) return "";
  if (menu.kind === "value") return valueMenu(ui, steps, step, menu.field);
  if (menu.kind === "how") return howMenu(ui, step);
  if (menu.kind === "pass") return passMenu(ui, step);
  if (menu.kind === "answers") return answersMenu(ui, step, menu.path);
  if (menu.kind === "otherwise") return otherwiseMenu(step);
  if (menu.kind === "only") return onlyMenu(step);
  if (menu.kind === "who") return whoMenu(ui, step);
  if (menu.kind === "doing") return doingMenu(step);
  if (menu.kind === "out") return outMenu(step);
  return menu.kind === "more" ? moreMenu(ui, step) : stepMenu(listOf(steps, step.step_id), step);
}

function openMenu(page: WorkflowsPage, menu: Menu, anchor: HTMLElement): void {
  const { ui, pop } = page;
  ui.query = ""; ui.within = null;
  if (menu.kind === "swap") {
    // Changing what a step does starts where it is: among the things its own plugin can do.
    const step = stepOf(page, menu.step), ability = step && abilityFor(ui, step);
    if (ability) ui.within = { owner: ability.owner, group: ability.group };
  }
  ui.menu = menu;
  pop.innerHTML = menuHtml(page, menu);
  if (!pop.matches(":popover-open")) pop.showPopover();
  for (const word of page.view.querySelectorAll("[data-open]")) word.removeAttribute("data-open");
  anchor.setAttribute("data-open", "");
  placeOverlay(pop, anchor.getBoundingClientRect(), "below");
  focusMenu(pop);
  if (BY_RULE.has(menu.kind)) renewRules(page);
}
const focusMenu = (pop: HTMLElement) =>
  (pop.querySelector<HTMLElement>("[data-wf-query]") ?? pop.querySelector<HTMLElement>("[aria-current]") ?? pop.querySelector<HTMLElement>("button,input") ?? pop).focus({ preventScroll: true });

function closeMenu(page: WorkflowsPage): void {
  page.ui.menu = null; page.ui.within = null; page.ui.query = "";
  if (page.pop.matches(":popover-open")) page.pop.hidePopover();
}

/** The rows of whichever picker is showing: in the menu, or laid out on an empty workflow. */
function refreshPicker(page: WorkflowsPage, focusSearch = false): void {
  const { ui } = page, picker = ui.menu ? page.pop : page.view;
  const rows = picker.querySelector("[data-wf-rows]");
  if (!rows) return;
  const search = picker.querySelector<HTMLInputElement>("[data-wf-query]")!;
  const leavingRow = rows.contains(document.activeElement);
  if (search.value !== ui.query) search.value = ui.query;
  rows.innerHTML = pickerRows(ui);
  if (focusSearch || leavingRow) search.focus();
}

/** Returning from a group restores the search that found it, including one inside More. */
function enterGroup(page: WorkflowsPage, group: WorkflowsPage["ui"]["within"]): void {
  const { ui } = page, { within, query } = ui;
  ui.within = group ? { ...group, back: { within, query } } : within?.back?.within ?? null;
  ui.query = group ? "" : within?.back?.query ?? "";
  refreshPicker(page, true);
}

// ── Running ──

async function act(page: WorkflowsPage, run: () => Promise<RunView | undefined>,
  { starting = false, review }: { starting?: boolean; review?: HTMLTextAreaElement } = {},
): Promise<void> {
  const { ui, nav } = page, key = review?.dataset.wfRead;
  if (ui.busy || review?.readOnly) return;
  if (review) { page.reading = key; review.readOnly = true; }
  ui.busy = true; ui.starting = starting;
  try {
    if (starting) {
      flush(page);
      drawRun(page);
      window.molisAnnounce?.(t.text("workflows.page.starting"));
    }
    const answer = await run();
    if (answer && key && page.reviews.delete(key) && nav !== page.nav) tell(page);
    // A run just started is shown in place of one of before; an answer about that one leaves it on the page.
    if (answer && nav === page.nav) { ui.past &&= answer.run.run_id === ui.run?.run.run_id; ui.run = answer; }
  } catch (error) {
    if (isAbort(error) || nav !== page.nav) return;
    page.failure(error);
    // What it says no to may have moved on: the page shows where it stands now.
    const id = ui.run?.run.run_id, read = id && nav === page.nav ? await readRun(page, id).catch(() => null) : null;
    if (read && nav === page.nav) ui.run = read;
  } finally {
    if (nav === page.nav) ui.busy = ui.starting = false;
    if (nav === page.nav && ui.flow) {
      // The returned run can already be inspected or stopped while history is read.
      draw(page);
      await Promise.all([readRuns(page, ui.flow.workflow_id), readList(page)]).catch(error => {
        if (nav === page.nav && !isAbort(error)) page.failure(error);
      });
      // The page did not follow the run while this was on its way, so it may have moved on since the answer was written; what is done for each thing moves without the run's own time changing.
      const shown = nav === page.nav ? ui.run?.run : undefined, moved = shown && (ui.runs.find(one => one.run_id === shown.run_id)?.updated_at !== shown.updated_at || Object.keys(ui.run!.items).length > 0);
      const read = moved ? await readRun(page, shown.run_id).catch(() => null) : null;
      if (nav === page.nav) ui.run = laterRun(ui.run, read);
    }
    // Keep just this answer read-only while checking where a lost reply left it.
    if (key && page.reading === key) page.reading = undefined;
    // Another workflow may be open by now: it can be started again.
    if (nav === page.nav && ui.flow && !ui.busy) { draw(page); readItem(page); }
  }
}

/** Whether every step has what it needs, once all that was typed is saved. Where one does not, the page now says what. */
async function nothingMissing(page: WorkflowsPage): Promise<boolean> {
  const { ui } = page;
  if (!await stored(page) || ui.past || isLive(ui)) return false;
  if (!Object.keys(ui.gaps).length) return true;
  ui.asked = true; draw(page);
  page.settled(() => page.view.querySelector(".wf-steps [data-wf-step] .wf-problem")?.closest(".wf-step")?.scrollIntoView({ block: "center", behavior: isCraftStill() ? "auto" : "smooth" }));
  return false;
}

/** What the first line of the page, when the workflow starts, is given to work with. */
const handsOf = (page: WorkflowsPage): StartHands => ({
  change: (start, steps) => {
    const { ui } = page;
    if (!ui.flow || ui.past || isLive(ui)) return;
    flush(page);
    const { start: _before, ...flow } = ui.flow;
    const begins = start?.time || start?.watch ? start : null;
    ui.flow = { ...flow, ...(begins ? { start: begins } : {}), ...(steps ? { steps } : {}) };
    Object.assign(ui, { asking: null, timing: false, ...(steps ? { gaps: {}, undo: null } : {}) });
    closeMenu(page); draw(page); save(page, flow.workflow_id, { start: begins, ...(steps ? { steps } : {}) });
  },
  ready: () => nothingMissing(page),
  reread: async () => { const id = page.ui.flow?.workflow_id; if (id) await openFlow(page, id); await readList(page); drawList(page); },
  draw: () => drawRun(page),
});

async function start(page: WorkflowsPage): Promise<void> {
  const { ui, nav } = page, id = ui.flow!.workflow_id;
  await act(page, async () => {
    if (!await nothingMissing(page) || nav !== page.nav || ui.flow?.workflow_id !== id) return;
    ui.undo = null; ui.asking = null; ui.asked = false; ui.folds = {};
    return page.api<RunView>(`/${encodeURIComponent(id)}/runs`, {});
  }, { starting: true });
}

/** What is known of the thing that is open: whole while it waits for the person, else what was read when it was opened. */
const openedItem = ({ ui }: WorkflowsPage) => ui.opened && (ui.run?.items[ui.opened.step]?.find(one => one.id === ui.opened!.item && one.whole) ?? ui.opened.whole);
/** Opens or folds one thing. What it went through is read when it is opened, and again when it moved on. */
function openItem(page: WorkflowsPage, step: string, item: string): void {
  const { ui } = page, closes = ui.opened?.step === step && ui.opened.item === item, one = ui.run?.items[step]?.find(one => one.id === item);
  ui.opened = closes ? null : { run: ui.run!.run.run_id, step, item, ...(one && needsPerson(one) ? { asked: true } : {}) };
  page.picked = !closes;
  drawRun(page); readItem(page);
}
function readItem(page: WorkflowsPage): void {
  const { ui, nav } = page, { opened } = ui, one = opened && ui.run?.items[opened.step]?.find(one => one.id === opened.item);
  if (!opened || !one || one.whole || one.state === "queued" || one.state === "stopped") return;
  void page.api<{ item: RunItem }>(`/runs/${encodeURIComponent(ui.run!.run.run_id)}/item`, { step: opened.step, item: opened.item }).then(({ item }) => {
    if (nav !== page.nav || ui.opened !== opened || ui.run?.run.run_id !== opened.run) return;
    ui.opened = { ...opened, whole: item }; drawRun(page);
  }, error => { if (nav === page.nav && ui.opened === opened) page.failure(error); });
}

const answer = (page: WorkflowsPage, body: Record<string, unknown>, field?: HTMLTextAreaElement) =>
  act(page, () => page.api<RunView>(`/runs/${encodeURIComponent(page.ui.run!.run.run_id)}/answer`, body), { review: field });

/**
 * Hands the platform the place of a send that waits. The platform reads what would go out, and only the person's press on its card sends (C-08); the
 * page then reads what came of it, or stops the run when they do not want it sent.
 */
function openSend(page: WorkflowsPage): void {
  const places = [...page.view.querySelectorAll<HTMLElement>("[data-wf-send]")], { opened, asking } = page.ui, picked = page.picked && opened ? places.find(one => one.dataset.step === opened.step && one.dataset.item === opened.item) : undefined;
  // The one the person has just opened comes first; one that opened by itself waits for the one they are at.
  const place = asking ? undefined : picked ?? places.find(one => one === page.sending) ?? places[0];
  if (picked) page.picked = false;
  // The platform shows one at a time, and the one the person is at stays: any other says that it comes next.
  for (const other of places) if (other !== place) other.innerHTML = `<div class="wf-note">${t("workflows.page.send-next")}</div>`;
  if (!place) page.sending = undefined;
  if (!place || place === page.sending) return;
  place.textContent = "";
  page.sending = place;
  void page.host.sendCard(place, { action: "workflows.runs.send", request_id: place.dataset.wfSend!, drops: true }).then(({ status }) => {
    const id = page.ui.run?.run.run_id, { step, item } = place.dataset;
    if (page.sending !== place || !id || !place.dataset.wfSend!.startsWith(id + ":")) return;
    // Not wanted: a run that waits for this one send ends with it; one thing of many is only left out.
    return act(page, () => status === "decided" ? readRun(page, id) : item === undefined ? page.api<RunView>(`/runs/${encodeURIComponent(id)}/stop`, {}) : page.api<RunView>(`/runs/${encodeURIComponent(id)}/answer`, { step, item, answer: "skip" }));
  }, error => { if (page.sending === place && !isAbort(error)) page.failure(error); }).finally(() => { if (page.sending === place) page.sending = undefined; });
}

/** To the model settings and back: the platform brings the person back to this workflow, and the page asks again whether there is a model. */
function goForModel(page: WorkflowsPage): void {
  const id = page.ui.flow?.workflow_id;
  if (!id) return;
  stored(page).then(async saved => {
    if (!saved) return;
    const outcome = await page.host.returns.go({ kind: "model" }, { object: { kind: "workflow", id } });
    if (outcome.carry.object?.id === id) await openFlow(page, id);
  }).catch(error => { if (!isAbort(error)) page.failure(error); });
}

// ── The page ──

/** The presses that change the steps or open a menu that does. */
const CHANGES: ReadonlySet<string> = new Set(["word", "step-menu", "add", "split", "path-add", "when-done", "when-off", "auto-back"]);

function askAssistant(page: WorkflowsPage, flow: Workflow): void {
  document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { new: true, source: { surface: page.host.pluginId, title: t.text("workflows.directory.name") },
    object: { kind: "workflow", id: flow.workflow_id, title: flow.title || t.text("workflows.page.untitled"), version: String(flow.revision) } } }));
}

export function pressed(page: WorkflowsPage, button: HTMLElement): unknown {
  const { ui } = page, { wf, step = "", item } = button.dataset, menu = ui.menu, about = { step, ...(item === undefined ? {} : { item }) };
  /** The run a step stands in: the whole, or the small one of the thing that is open. */
  const place = item === undefined ? ui.run?.run : openedItem(page);
  if (button.getAttribute("aria-disabled") === "true") return;
  // While a run is shown the steps are only read, from the keyboard too.
  if ((ui.past || isLive(ui)) && CHANGES.has(wf ?? "")) return;
  const run = <T>(work: Promise<T>) => { work.catch(page.failure); };
  if (button.dataset.wfOpen) return run(openFlow(page, button.dataset.wfOpen));
  if (startPressed(page, button, handsOf(page))) return;
  switch (wf) {
    case "new": return run(beginFlow(page));
    case "list": return run(closeFlow(page, true));
    case "more-list": return run(readList(page, true).then(() => drawList(page)));
    case "more-runs": return run(readRuns(page, ui.flow!.workflow_id, true).then(() => drawRun(page)));
    case "start": return run(start(page));
    case "save-again": return run(saveAgain(page));
    case "use-stored": return run(useStored(page));
    case "stop": {
      if (!isLive(ui)) return;
      const id = ui.run!.run.run_id;
      return run(act(page, async () => {
        ui.stopping = id;
        try { drawRun(page); return await page.api<RunView>(`/runs/${encodeURIComponent(id)}/stop`, {}); }
        finally { ui.stopping = undefined; }
      }));
    }
    case "model": return goForModel(page);
    case "again": return run(answer(page, { ...about, answer: "again" }));
    case "settled": return run(answer(page, { ...about, answer: "done" }));
    case "each-answer": return run(answer(page, { ...about, answer: button.dataset.answer }));
    case "each-fold": { const key = foldKey(step, item); ui.folds = { ...ui.folds, [key]: !ui.folds[key] }; return drawRun(page); }
    case "item": return openItem(page, step, item!);
    case "read": {
      const current = place?.steps.find(one => one.step_id === step);
      if (!ui.run || current?.state !== "waiting") return;
      const field = button.closest(".wf-review")?.querySelector<HTMLTextAreaElement>("[data-wf-read]");
      if (field && field.dataset.wfRead !== reviewKey(ui.run.run.run_id, step, item, current.again)) return;
      // A judgment can ask for acknowledgement without offering any words to edit.
      if (!field && !current.verdict) return;
      return run(answer(page, { ...about, answer: "read", text: field?.value ?? "" }, field ?? undefined));
    }
    case "undo-step": case "undo-step-again": return run(act(page, () => page.api<RunView>(`/runs/${encodeURIComponent(ui.run!.run.run_id)}/undo-step`, { ...about, ...(wf === "undo-step-again" ? { again: true } : {}) })));
    case "open-made": { const made = place?.steps.find(one => one.step_id === step)?.subject; if (made) page.host.openItem(made.owner, made.id); return; }
    case "talk": { const open = place?.steps.find(one => one.step_id === step)?.open; if (open) openAgentWork(page.host, open); return; }
    // The conversation starts with this workflow in hand; what to build is the person's to say.
    case "ask-assistant": return ui.flow ? askAssistant(page, ui.flow) : run(createFlow(page));
    case "providers": {
      page.view.querySelector<HTMLElement>("[data-wf-providers] button")?.focus();
      return;
    }
    case "fold": ui.folds = { ...ui.folds, [foldKey(step, item)]: button.getAttribute("aria-expanded") !== "true" }; return drawFlow(page);
    case "run": return run((async () => {
      const nav = ++page.nav;
      ui.busy = ui.starting = false;
      if (!await persisted(page, nav)) return;
      const found = await readRun(page, button.dataset.run!);
      // A newer run may start while the pointer is down. Keep the person's choice of history.
      if (nav !== page.nav || page.typed) return;
      ui.run = found; ui.past = true; ui.opened = null; page.asks = null; drawRun(page);
      // What waits for the person was brought into view; without it the run is read from its beginning.
      page.settled(() => { if (!page.asks) page.space.scrollTo({ top: 0 }); });
    })());
    case "back": ui.past = false; ui.opened = null; return run(openFlow(page, ui.flow!.workflow_id));
    case "undo": if (ui.undo) { const before = ui.undo; ui.undo = null; change(page, before, { undo: false }); } return;
    case "word": {
      if (button.dataset.about === "when") return openTiming(page);
      if (button.dataset.about === "start" || button.dataset.about === "thing") return openMenu(page, { kind: button.dataset.about }, button);
      const about = button.dataset.about!, field = about.startsWith("value:") ? about.slice("value:".length) : undefined;
      if (about.startsWith("answers:")) return openMenu(page, { kind: "answers", step, path: about.slice("answers:".length) }, button);
      return openMenu(page, field === undefined ? { kind: about as "swap", step } : { kind: "value", step, field }, button);
    }
    case "step-menu": return openMenu(page, { kind: "step", step }, button);
    case "add": {
      if (button.dataset.inside) return openMenu(page, { kind: "add", after: null, inside: button.dataset.inside }, button);
      const after = button.dataset.after ?? null, place = page.pop.contains(button) ? page.view.querySelector<HTMLElement>(`[data-wf="step-menu"][data-step="${CSS.escape(after ?? "")}"]`) : button;
      return openMenu(page, { kind: "add", after }, place ?? button);
    }
    // What went on by itself becomes the first path; the answers that ended the run stay so until they are given one.
    case "split": {
      const first = newId();
      changeJudge(page, step, ({ pass = [], ...judge }) => {
        const on = { ...judge, paths: [{ path_id: first, when: judge.rule ? pass : ["yes"], steps: [] }] };
        return { ...on, paths: [...on.paths, { path_id: newId(), when: free(page, on), steps: [] }] };
      });
      return land(page, `[data-wf="add"][data-inside="${first}"]`);
    }
    case "path-add": return changeJudge(page, step, judge => ({ ...judge, paths: [...judge.paths ?? [], { path_id: newId(), when: free(page, judge), steps: [] }] }));
    case "within": return enterGroup(page, { owner: button.dataset.owner!, group: button.dataset.group! });
    case "within-more": return enterGroup(page, { owner: "", group: "", more: true });
    case "within-object": {
      const object = ui.objects?.find(one => one.owner === button.dataset.owner && one.kind === button.dataset.kind && one.id === button.dataset.object);
      if (object) enterGroup(page, { owner: object.owner, group: object.group, object });
      return;
    }
    case "within-none": return enterGroup(page, null);
    case "choose-ability": return chooseAbility(page, button.dataset.capability!, button.dataset.provider!);
    case "choose-own": return chooseOwn(page, button.dataset.own!);
    // On a time, or not: choosing one opens the editor for it in place.
    case "start-time": {
      if (!ui.flow?.start?.time) { closeMenu(page); return openTiming(page); }
      const { time: _time, ...rest } = ui.flow.start;
      return handsOf(page).change(rest);
    }
    case "start-watch": return openMenu(page, { kind: "thing" }, page.view.querySelector<HTMLElement>('[data-wf="word"][data-about="thing"], [data-wf="word"][data-about="start"]') ?? button);
    default: if (menu && "step" in menu) chosen(page, menu, button);
  }
}

function openTiming(page: WorkflowsPage): void { page.ui.timing = true; page.ui.asking = null; drawRun(page); }

/** The first answer nothing leads on from yet, for a new path to start with. */
const free = (page: WorkflowsPage, judge: JudgeStep) => answersLeft(page.ui, judge).slice(0, 1);

/** A press inside the menu of one step. */
function chosen(page: WorkflowsPage, menu: Exclude<Menu, { kind: "add" | "start" | "thing" }>, button: HTMLElement): unknown {
  const { ui } = page, data = button.dataset, steps = ui.flow!.steps;
  if (data.wf === "take" && menu.kind === "value") return fill(page, menu, { step: data.from!, path: data.path! });
  if (data.wf === "fix" && menu.kind === "value") return fill(page, menu, { value: JSON.parse(data.json!) as JsonValue, ...(data.label ? { label: data.label } : {}) });
  if (data.wf === "also") return changeStep(page, menu.step, step => step.type === "ability" ? { ...step, input: { ...step.input, [data.field!]: { value: "" } } } : step);
  if (data.wf === "test") return changeStep(page, menu.step, step => step.type === "judge" ? decided(step, { uses: step.uses.slice(0, 1), test: { operator: data.operator as TestOperator } }) : step);
  if (data.wf === "rule") {
    const rule = ui.rules?.find(one => one.action.capability_id === data.capability && one.action.provider_id === data.provider);
    // The rule it already decides by: nothing changes, and the answers chosen for it stay.
    if (rule) changeStep(page, menu.step, step => step.type === "judge" && !sameRule(step.rule, rule.action) ? decided(step, { uses: step.uses, rule: { ...rule.action, title: rule.title } }) : step);
    return;
  }
  if (data.wf === "pass") return changeStep(page, menu.step, step => step.type === "judge" && step.rule ? { ...step, pass: step.pass?.includes(data.choice!) ? step.pass.filter(one => one !== data.choice) : [...step.pass ?? [], data.choice!] } : step);
  if (data.wf === "path-answer" && menu.kind === "answers") return changeJudge(page, menu.step, judge => ({ ...judge, paths: judge.paths!.map(path => {
    const rest = path.when.filter(one => one !== data.answer);
    return path.path_id !== menu.path || path.when.includes(data.answer!) ? { ...path, when: rest } : { ...path, when: [...rest, data.answer!] };
  }) }));
  if (data.wf === "path-off" && menu.kind === "answers") return pathOff(page, menu.step, menu.path);
  if (data.wf === "only") return changeStep(page, menu.step, step => { if (step.type !== "each") return step; const { all: _all, ...rest } = step; return data.only === "all" ? { ...rest, all: true } : rest; });
  if (data.wf === "otherwise") return changeJudge(page, menu.step, ({ otherwise: _otherwise, ...judge }) => data.then === "show" ? { ...judge, otherwise: "show" } : judge);
  if (data.wf === "role") {
    return changeStep(page, menu.step, step => {
      if (step.type !== "ai") return step;
      const { role: _role, ...rest } = step, chosen = data.role === "" ? undefined : ui.roles?.[step.how][Number(data.role)];
      return chosen ? { ...rest, role: { ref: chosen.role, title: chosen.title } } : rest;
    });
  }
  if (data.wf === "doing") return changeStep(page, menu.step, step => step.type === "ai" ? { ...step, how: data.how === "work" ? "work" : "write" } : step);
  if (data.wf === "part-off") return changeStep(page, menu.step, step => step.type === "ai" ? { ...step, parts: step.parts?.filter(part => part.id !== data.part) ?? [] } : step);
  if (data.wf === "remove") return remove(page, menu.step);
  if (data.wf === "move") change(page, moved(steps, menu.step, Number(data.by)));
}

/** Takes a step off with all that is inside it, and offers it back. It comes back where it stood, whatever else was changed meanwhile. */
function remove(page: WorkflowsPage, id: string): void {
  const { steps } = page.ui.flow!, list = listOf(steps, id), at = list.findIndex(step => step.step_id === id), step = list[at];
  if (!step) return;
  // The list it stood in: the workflow's own, that of a path, or what is done for each thing.
  const holder = flatSteps(steps).find(one => listsIn(one).includes(list)), inside = holder?.type === "judge" ? holder.paths?.find(path => path.steps === list)?.path_id : holder?.step_id;
  const back = (now: readonly WorkflowStep[]) => backIn(now, step, list.slice(0, at), one => one.step_id);
  if (change(page, changeList(steps, id, without))) offer(page, t.text("workflows.page.removed-step"), now => inside ? changeInside(now, inside, back) : back(now));
}

function pathOff(page: WorkflowsPage, id: string, pathId: string): void {
  const judge = stepOf(page, id), paths = judge?.type === "judge" ? judge.paths ?? [] : [], at = paths.findIndex(path => path.path_id === pathId), path = paths[at];
  if (judge?.type !== "judge" || !path) return;
  const off = changeJudge(page, id, ({ paths: _paths, otherwise, ...rest }) => {
    const left = without(paths, at);
    // Without paths it only goes on or ends, so there is no other answer to stop for.
    return left.length ? { ...rest, paths: left, ...(otherwise ? { otherwise } : {}) } : { ...rest, ...(rest.rule ? { pass: [] } : {}) };
  });
  if (!off) return;
  land(page, `:is([data-wf="path-add"], [data-wf="split"])[data-step="${CSS.escape(id)}"]`, `[data-wf="word"][data-step="${CSS.escape(id)}"]`);
  offer(page, t.text("workflows.path.removed"), now => changeOne(now, id, step => {
    if (step.type !== "judge") return step;
    // Answers another path took meanwhile stay there, and those of another rule mean nothing here.
    const { pass: _pass, ...rest } = step, others = step.paths ?? [], taken = others.flatMap(one => one.when), same = sameRule(step.rule, judge.rule);
    return { ...rest, paths: backIn(others, { ...path, when: same ? path.when.filter(answer => !taken.includes(answer)) : [] }, paths.slice(0, at), one => one.path_id), ...(step.paths || !judge.otherwise ? {} : { otherwise: judge.otherwise }) };
  }));
}

const without = <T>(list: readonly T[], index: number) => list.filter((_, at) => at !== index);
/** An item taken out of a list, back after those that stood before it. */
const backIn = <T>(list: readonly T[], item: T, before: readonly T[], idOf: (item: T) => string): T[] =>
  withItemBack(list.map(node => ({ id: idOf(node), node })), { id: idOf(item), node: item }, before.map(idOf)).map(one => one.node);
/** Says what was taken off, with one press to have it back: on the page while the workflow is open, else in what is stored of it by then. */
function offer(page: WorkflowsPage, words: string, back: (steps: readonly WorkflowStep[]) => readonly WorkflowStep[]): void {
  const id = page.ui.flow!.workflow_id, at = "/" + encodeURIComponent(id);
  const here = () => {
    const { ui } = page;
    if (ui.flow?.workflow_id !== id) return false;
    ui.undo = null; change(page, back(ui.flow.steps), { undo: false });
    return true;
  };
  const put = async () => {
    if (here()) return;
    // The removal itself may still be on its way, and the person may be back by the time this is read.
    if (!await persisted(page, page.nav)) return;
    const { workflow } = await page.api<{ workflow: Workflow }>(at);
    if (here()) return;
    save(page, id, { steps: back(withHeld(page, workflow).steps) });
    await page.saving;
    if (page.ui.flow?.workflow_id === id) await openFlow(page, id);
    await readList(page); drawList(page);
  };
  page.host.showToast(words, { undo: () => { put().catch(page.failure); } });
}
/** Moves on to what stands where the pressed thing was, once it is drawn: the first of these there is. */
const land = (page: WorkflowsPage, ...selectors: readonly string[]): void => {
  requestAnimationFrame(() => selectors.map(one => page.view.querySelector<HTMLElement>(one)).find(Boolean)?.focus({ preventScroll: true }));
};
const sameRule = (left: JudgeStep["rule"] | undefined, right: Pick<NonNullable<JudgeStep["rule"]>, "capability_id" | "provider_id"> | undefined) => left?.capability_id === right?.capability_id && left?.provider_id === right?.provider_id;
/** The step moved up or down in its own list; at an end of it, where it was. */
const moved = (steps: readonly WorkflowStep[], id: string, by: number) => changeList(steps, id, (list, index) => index + by < 0 || index + by >= list.length ? list : [...without(list, index).slice(0, index + by), list[index]!, ...without(list, index).slice(index + by)]);

/** The judge step deciding another way. Its paths stay with their steps; the answers they were for are another's, so each is chosen again, a comparison's as before. */
function decided(step: JudgeStep, how: Pick<JudgeStep, "uses" | "rule" | "test">): JudgeStep {
  const kept = !!how.test && !!step.test;
  return { step_id: step.step_id, type: "judge", ...how, ...(step.paths ? { paths: kept ? step.paths : step.paths.map(path => ({ ...path, when: [] })) } : how.rule ? { pass: [] } : {}), ...(step.otherwise ? { otherwise: step.otherwise } : {}) };
}

function typed(page: WorkflowsPage, target: HTMLElement): void {
  const { ui } = page;
  if (target.matches("[data-wf-query]")) { ui.query = (target as HTMLInputElement).value; refreshPicker(page); if (ui.query.trim() && ui.rest.length) void seekObjects(page, () => refreshPicker(page)); return; }
  if (target.matches("[data-wf-title]")) { const title = target.textContent ?? "", flow = ui.flow = { ...ui.flow!, title }; drawList(page); later(page, () => save(page, flow.workflow_id, { title })); return; }
  if (target instanceof HTMLTextAreaElement && target.dataset.wfRead && !target.readOnly && ui.run) {
    const edited = !!page.reviews.size;
    if (target.value === target.defaultValue) page.reviews.delete(target.dataset.wfRead);
    else page.reviews.set(target.dataset.wfRead, { run: ui.run.run.run_id, text: target.value });
    if (edited !== !!page.reviews.size) tell(page);
    return;
  }
  const ask = target.dataset.wfAsk;
  if (ask) {
    // The step's own words change where they stand; the rest of the page is drawn again once they are saved.
    const steps = changeOne(ui.flow!.steps, ask, step => step.type === "ai" ? { ...step, instructions: target.innerText } : step);
    const flow = ui.flow = { ...ui.flow!, steps };
    later(page, () => save(page, flow.workflow_id, { steps }));
    return;
  }
}

function wire(page: WorkflowsPage): void {
  const { root, pop, host, ui } = page, { signal } = host.scope;
  root.addEventListener("click", event => {
    const button = (event.target as Element).closest<HTMLElement>("[data-wf],[data-wf-open]"); if (!button) return;
    // The switch shows what stands, not what was pressed: only the platform's card turns it on.
    if (button instanceof HTMLInputElement) event.preventDefault();
    pressed(page, button);
  }, { signal });
  root.addEventListener("input", event => typed(page, event.target as HTMLElement), { signal });
  root.addEventListener("focusout", event => { if ((event.target as HTMLElement).matches("[data-wf-title],[data-wf-ask]")) flush(page); }, { signal });
  root.addEventListener("submit", event => {
    event.preventDefault();
    const form = event.target as HTMLFormElement, data = new FormData(form), menu = ui.menu;
    if (form.matches("[data-wf-type]") && menu?.kind === "value") {
      const input = form.elements.namedItem("fixed") as HTMLInputElement;
      if (input.type === "number" && Number.isNaN(input.valueAsNumber)) return;
      fill(page, menu, { value: input.type === "number" ? input.valueAsNumber : input.value });
    }
    if (form.matches("[data-wf-part]") && menu?.kind === "out") {
      const title = String(data.get("part")).trim(), id = `part_${crypto.randomUUID().slice(0, 8)}`;
      if (title) changeStep(page, menu.step, step => step.type === "ai" ? { ...step, parts: [...step.parts ?? [], { id, title }] } : step);
    }
    if (form.matches("[data-wf-test]") && menu?.kind === "how") {
      const operator = String(data.get("operator")) as TestOperator;
      if (TEST_OPERATORS.includes(operator)) changeStep(page, menu.step, step => step.type === "judge" ? decided(step, { uses: step.uses.slice(0, 1), test: { operator, than: String(data.get("than")) } }) : step);
    }
  }, { signal });
  root.addEventListener("keydown", event => {
    if (composing(event)) return;
    const target = event.target as HTMLElement;
    if (event.key === "Escape" && !event.defaultPrevented && !ui.menu && !ui.flow && page.view.contains(target)) {
      event.preventDefault();
      if (ui.query) { ui.query = ""; refreshPicker(page, true); }
      else if (ui.within) enterGroup(page, null);
      else page.view.querySelector<HTMLButtonElement>('[data-wf="list"]')?.click();
      return;
    }
    if (event.key === "Enter" && target.matches("[data-wf-title]")) { event.preventDefault(); target.blur(); return; }
    const step = target.closest<HTMLElement>("[data-wf-step]")?.dataset.wfStep, by = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (event.altKey && by && step && ui.flow && !isLive(ui) && !ui.past) {
      event.preventDefault();
      return change(page, moved(ui.flow.steps, step, by));
    }
    // The rows of a menu are walked with the arrows, from its search field too.
    if (by && target.closest("[data-wf-pop],.wf-picker") && !target.matches("select")) {
      const rows = [...(target.closest("[data-wf-pop],.wf-picker") as HTMLElement).querySelectorAll<HTMLElement>(".wf-pick:not([aria-disabled])")], now = rows.indexOf(target);
      if (rows.length) { event.preventDefault(); rows[Math.max(0, Math.min(rows.length - 1, now + by))]!.focus(); }
    }
  }, { signal });
  // Pointing at a word that reads an earlier step lights that step's number.
  const light = (event: Event) => {
    const from = (event.target as Element).closest?.<HTMLElement>("[data-from]")?.dataset.from;
    for (const step of page.view.querySelectorAll<HTMLElement>("[data-wf-step]")) step.toggleAttribute("data-lit", step.dataset.wfStep === from);
  };
  for (const type of ["pointerover", "focusin"]) page.view.addEventListener(type, light, { signal });
  pop.addEventListener("toggle", event => {
    if ((event as ToggleEvent).newState !== "closed") return;
    const anchor = page.view.querySelector<HTMLElement>("[data-open]");
    anchor?.removeAttribute("data-open"); ui.menu = null; ui.within = null;
    if (document.activeElement === document.body || pop.contains(document.activeElement)) anchor?.focus({ preventScroll: true });
  }, { signal });
  document.addEventListener("molis-work:model-ready", () => { if (ui.flow) void openFlow(page, ui.flow.workflow_id).catch(page.failure); }, { signal });
}

/** A change told by the platform: the run moved, another page saved, a plugin was turned on or off. What is being typed or chosen is left alone. */
function follow(page: WorkflowsPage): void {
  const { host, ui } = page;
  const off = host.onRefresh?.(async ({ target }: RefreshEvent) => {
    const named = target?.subjects?.filter(subject => subject.kind === "workflow").map(subject => subject.id);
    if (target?.subjects?.length && !named?.length) return;
    await readList(page); drawList(page);
    const flow = ui.flow, nav = page.nav;
    if (!flow || ui.busy || named && !named.includes(flow.workflow_id)) return;
    const runs = await runsPage(page, flow.workflow_id, Math.max(5, ui.runs.length)), one = ui.past ? ui.run?.run.run_id : runs.items[0]?.run_id, read = one ? await readRun(page, one) : null;
    // What the person has just changed and is still on its way counts over what is stored.
    const { saving } = page;
    const failed = await saving.then(() => false, () => true);
    const saved = failed || page.typed || ui.menu ? undefined : await page.api<Read>("/" + encodeURIComponent(flow.workflow_id));
    if (nav !== page.nav || ui.busy) return;
    took(ui, runs, read);
    if (isLive(ui)) closeMenu(page);
    if (saved && saving === page.saving && !page.typed && !ui.menu && saved.workflow.revision >= ui.flow!.revision) {
      // What is asked before it is turned on is about the workflow as it was when it was asked.
      if (saved.workflow.revision !== ui.flow!.revision) ui.asking = null;
      Object.assign(ui, { flow: withHeld(page, saved.workflow), gaps: saved.gaps, auto: saved.auto });
    }
    drawRun(page); readItem(page);
    if (!isLive(ui)) renewRules(page);
  });
  if (off) host.scope.own(off);
}

export function workflowsClient(host: WorkflowsHost): void {
  host.bindDirectoryPage?.({ capability_id: "workflows.directory.list", title: t.text("workflows.directory.name"), nativeList: true });
  const { root, scope } = host;
  mountWorkflows(root);
  const page = createPage(host, root);
  wire(page); follow(page); tell(page);
  // A step done in another plugin asks the person the first time; the run stands still until they answer.
  void host.reviews.show(page.yes, { runIds: [], handing: true, limit: 0 }).catch(page.failure);
  let begun: Promise<void> | undefined, wanted: string | null | undefined;
  const select = async (id: string | null, quiet = false) => {
    if (!id) return closeFlow(page);
    const opening = openFlow(page, id), nav = page.nav;
    try { await opening; }
    catch (error) { if (isAbort(error) || page.nav !== nav) return; await closeFlow(page); if (!quiet || statusOf(error) === undefined) page.failure(error); }
  };
  /** The first time the page is shown: the list, then where the shell or this tab last was. */
  const begin = () => {
    if (root.hidden) return;
    begun ??= (async () => {
      await readList(page); drawList(page);
      // Read ahead of the first workflow opened: it draws with the names of every blank.
      void loadAbilities(page).catch(() => undefined);
      const place = wanted !== undefined ? wanted : readStoredJson<{ workflow?: string | null } | null>(placeKey(page), null, "session")?.workflow;
      if (place) await select(place, wanted === undefined);
    })().catch(error => { begun = undefined; page.failure(error); });
  };
  const observer = new MutationObserver(begin);
  observer.observe(root, { attributes: true, attributeFilter: ["hidden"] });
  scope.own(() => { observer.disconnect(); flush(page); });
  root.addEventListener("molis-work:select-item", event => {
    const detail = (event as CustomEvent<{ itemId?: string | null; quiet?: boolean } | undefined>).detail;
    event.preventDefault();
    wanted = detail?.itemId || null;
    if (!begun) { begin(); return; }
    const next = wanted;
    void begun.then(() => select(next, Boolean(detail?.quiet)));
  }, { signal: scope.signal });
  begin();
  // A trip that ended after the page was built anew comes back to the workflow it left from.
  void host.returns.arrived().then(outcome => { const back = outcome?.carry.object; if (back?.kind === "workflow") return (begun ?? Promise.resolve()).then(() => select(back.id, true)); }).catch(page.failure);
}

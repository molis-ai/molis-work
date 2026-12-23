import { composing, isAbort, placeOverlay, readStoredJson, statusOf, writeStoredJson } from "@molis-ai/molis-work-plugin-sdk/browser";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Page as Paged, RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { RunView, StepGaps } from "../actions.js";
import type { Workflow } from "../run.js";
import { isStepValue, TEST_OPERATORS, type AbilityStep, type JsonValue, type TestOperator, type ValueSource, type WorkflowStep } from "../shape.js";
import type { RunSummary, WorkflowSummary } from "../store.js";
import { drawFlow, drawList, isLive, sameSteps } from "./draw.js";
import { abilityFor, createPage, loadAbilities, loadObjects, mountWorkflows, type Menu, type WorkflowsHost, type WorkflowsPage } from "./page.js";
import { doingMenu, howMenu, moreMenu, outMenu, passMenu, pickerHtml, pickerRows, stepMenu, valueMenu, whoMenu } from "./picker.js";

const PAGE = 50;
const placeKey = (page: WorkflowsPage) => "molis-workflows:" + page.host.route("/");
const draw = (page: WorkflowsPage) => { drawList(page); drawRun(page); tell(page); };

/** Draws the run, and brings the step that has just come to need the person into view. A step they have already seen stays where they scrolled it. */
function drawRun(page: WorkflowsPage): void {
  const { ui } = page, run = isLive(ui) ? ui.run?.run : undefined, step = run?.steps.find(one => ["waiting", "checking", "held", "failed"].includes(one.state));
  const asks = step ? `${run!.run_id}:${step.step_id}:${step.state}` : null, came = asks !== null && asks !== page.asks;
  drawFlow(page);
  openSend(page);
  page.asks = asks;
  if (came) page.view.querySelector(`[data-wf-step="${CSS.escape(step!.step_id)}"]`)?.scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
}

/** What the Assistant is told this page shows. */
function tell({ root, host, ui }: WorkflowsPage): void {
  root.setAttribute("data-assistant-context", JSON.stringify({ plugin_id: host.pluginId, surface_title: t.text("workflows.directory.name"),
    ...(ui.flow ? { object: { kind: "workflow", id: ui.flow.workflow_id, version: String(ui.flow.revision), title: ui.flow.title } } : {}) }));
  // A tab opened with only an id is named after what it shows.
  if (ui.flow) host.recordSelected?.(ui.flow.workflow_id, ui.flow.title || t.text("workflows.flow.untitled"));
}

function show(page: WorkflowsPage, open: boolean): void {
  page.space.hidden = !open;
  page.root.dataset.expanded = String(open);
}

// ── Reading ──

async function readList(page: WorkflowsPage, more = false): Promise<void> {
  const { ui } = page, answer = await page.api<Paged<WorkflowSummary>>(`?page_size=${more ? PAGE : Math.max(PAGE, ui.list.length)}${more && ui.listCursor ? `&cursor=${encodeURIComponent(ui.listCursor)}` : ""}`);
  ui.list = more ? [...ui.list, ...answer.items] : answer.items; ui.listCursor = answer.next_cursor; ui.loaded = true;
}

async function readRuns(page: WorkflowsPage, id: string, more = false): Promise<void> {
  const { ui } = page, answer = await page.api<Paged<RunSummary>>(`/${encodeURIComponent(id)}/runs?page_size=${more ? 20 : Math.max(5, ui.runs.length)}${more && ui.runsCursor ? `&cursor=${encodeURIComponent(ui.runsCursor)}` : ""}`);
  ui.runs = more ? [...ui.runs, ...answer.items] : answer.items; ui.runsCursor = answer.next_cursor;
}

const readRun = (page: WorkflowsPage, id: string) => page.api<RunView>(`/runs/${encodeURIComponent(id)}`);

/** Opens a workflow with its latest run under its steps, where one is under way or the steps have not changed since. */
async function openFlow(page: WorkflowsPage, id: string): Promise<void> {
  const { ui } = page, nav = ++page.nav;
  flush(page);
  const [{ workflow, gaps, ai_available }] = await Promise.all([page.api<{ workflow: Workflow; gaps: StepGaps; ai_available: boolean }>("/" + encodeURIComponent(id)), loadAbilities(page)]);
  if (nav !== page.nav) return;
  const other = ui.flow?.workflow_id !== workflow.workflow_id;
  if (other) Object.assign(ui, { runs: [], runsCursor: null, run: null, past: false, asked: false, undo: null, folds: {}, query: "", within: null });
  Object.assign(ui, { flow: workflow, gaps, ai: ai_available });
  await readRuns(page, id);
  const last = ui.runs[0], run = last && !ui.past ? await readRun(page, last.run_id) : ui.run;
  if (nav !== page.nav) return;
  ui.run = run ?? null;
  show(page, true); draw(page);
  writeStoredJson(placeKey(page), { workflow: id }, "session");
  if (!ui.objects) void loadObjects(page).then(() => { if (nav === page.nav) refreshPicker(page); }, () => undefined);
}

function closeFlow(page: WorkflowsPage): void {
  page.nav++; flush(page);
  Object.assign(page.ui, { flow: null, run: null, past: false, runs: [], menu: null });
  show(page, false); page.view.replaceChildren(); drawList(page); tell(page);
  writeStoredJson(placeKey(page), { workflow: null }, "session");
}

// ── Changing the steps ──

/** Saves what is on the page. The last thing typed wins; what comes back is only used while nothing newer was typed meanwhile. */
function save(page: WorkflowsPage, patch: { title?: string; steps?: readonly WorkflowStep[] }): void {
  const id = page.ui.flow?.workflow_id;
  if (!id) return;
  page.saving = page.saving.catch(() => undefined).then(async () => {
    const { workflow } = await page.api<{ workflow: Workflow }>("/" + encodeURIComponent(id), { ...patch });
    const { gaps } = await page.api<{ gaps: StepGaps }>("/" + encodeURIComponent(id));
    const { ui } = page;
    if (ui.flow?.workflow_id !== id) return;
    ui.flow = { ...ui.flow, revision: workflow.revision, updated_at: workflow.updated_at }; ui.gaps = gaps;
    ui.list = ui.list.map(row => row.workflow_id === id ? { ...row, title: workflow.title } : row);
    draw(page);
  });
  page.saving.catch(page.failure);
}

/** Typing is saved once it pauses, and at once when the person goes elsewhere. */
function later(page: WorkflowsPage, run: () => void): void {
  if (page.typed) clearTimeout(page.typed.timer);
  page.typed = { run, timer: setTimeout(() => { page.typed = null; run(); }, 500) };
}
function flush(page: WorkflowsPage): void {
  const typed = page.typed;
  if (!typed) return;
  clearTimeout(typed.timer); page.typed = null; typed.run();
}

function change(page: WorkflowsPage, next: readonly WorkflowStep[], { undo = true } = {}): void {
  const { ui } = page, flow = ui.flow;
  if (!flow || sameSteps(flow.steps, next)) { closeMenu(page); return; }
  flush(page);
  if (undo) ui.undo = flow.steps;
  ui.flow = { ...flow, steps: next };
  // Until the answer to this save, a step that was fine is not told off by an older one.
  ui.gaps = {};
  closeMenu(page); draw(page); save(page, { steps: next });
}
const changeStep = (page: WorkflowsPage, id: string, next: (step: WorkflowStep) => WorkflowStep) =>
  change(page, page.ui.flow!.steps.map(step => step.step_id === id ? next(step) : step));

const newId = () => crypto.randomUUID() as string;
/** What the step before hands on that a new one most likely reads: the first text, else the first thing. */
function likely(page: WorkflowsPage, index: number): readonly { step: string; path: string }[] {
  const before = page.ui.flow!.steps[index - 1];
  if (!before) return [];
  if (before.type === "ai" || before.type === "review") return [{ step: before.step_id, path: "text" }];
  if (before.type === "judge") return likely(page, index - 1);
  const first = abilityFor(page.ui, before)?.gives[0];
  return first ? [{ step: before.step_id, path: first.path }] : [];
}

function insert(page: WorkflowsPage, make: (index: number) => WorkflowStep): void {
  const { ui } = page, steps = ui.flow!.steps, menu = ui.menu;
  const replaced = menu?.kind === "swap" ? steps.findIndex(step => step.step_id === menu.step) : -1;
  const at = replaced >= 0 ? replaced : menu?.kind === "add" && menu.after ? steps.findIndex(step => step.step_id === menu.after) + 1 : steps.length;
  const made = make(at), step = replaced >= 0 ? { ...made, step_id: steps[replaced]!.step_id } : made;
  change(page, [...steps.slice(0, at), step, ...steps.slice(replaced >= 0 ? at + 1 : at)]);
  // On to what the step still needs from the person: what AI is asked, then the first blank.
  requestAnimationFrame(() => {
    const row = page.view.querySelector(`[data-wf-step="${CSS.escape(step.step_id)}"]`);
    (row?.querySelector<HTMLElement>("[data-wf-ask]") ?? row?.querySelector<HTMLElement>("[data-empty]") ?? row?.querySelector<HTMLElement>(".wf-word"))?.focus();
  });
}

function chooseAbility(page: WorkflowsPage, capability: string, provider: string): void {
  const { ui } = page, ability = ui.abilities?.find(one => one.action.capability_id === capability && one.action.provider_id === provider), object = ui.within?.object;
  if (!ability?.available) return;
  const menu = ui.menu, before = menu?.kind === "swap" ? ui.flow!.steps.find(step => step.step_id === menu.step) : undefined;
  insert(page, () => {
    const field = ability.fields.find(one => one.subject);
    // Swapping what a step does keeps the blanks the new one also has.
    const kept = before?.type === "ability" ? Object.fromEntries(Object.entries(before.input).filter(([name]) => ability.fields.some(one => one.name === name))) : {};
    const input: Record<string, ValueSource> = { ...kept, ...(object && field ? { [field.name]: { value: object.id, label: object.title } } : {}) };
    return { step_id: newId(), type: "ability", action: ability.action, title: ability.title, group: ability.group, input,
      ...(object ? { subject: { owner: object.owner, kind: object.kind, id: object.id, title: object.title } } : {}) } satisfies AbilityStep;
  });
}

const chooseOwn = (page: WorkflowsPage, kind: string) => insert(page, index => {
  const uses = likely(page, index), step_id = newId();
  return kind === "ai" ? { step_id, type: "ai", how: "write", instructions: "", uses } : kind === "review" ? { step_id, type: "review", uses } : { step_id, type: "judge", uses, test: { operator: "not_empty" } };
});

/** Fills one blank. The words an AI, judge or review step reads can come from several results: each press adds or takes away one. */
function fill(page: WorkflowsPage, menu: Extract<Menu, { kind: "value" }>, source: ValueSource): void {
  changeStep(page, menu.step, step => {
    if (step.type === "ability") return { ...step, input: { ...step.input, [menu.field]: source } };
    if (!isStepValue(source)) return step;
    const has = step.uses.some(use => use.step === source.step && use.path === source.path);
    // A comparison reads one thing; writing and showing may read several.
    const uses = step.type === "judge" && step.test ? [source] : has ? step.uses.filter(use => use.step !== source.step || use.path !== source.path) : [...step.uses, source];
    return { ...step, uses };
  });
}

// ── Menus ──

function menuHtml(page: WorkflowsPage, menu: Menu): string {
  const { ui } = page, steps = ui.flow!.steps, step = "step" in menu ? steps.find(one => one.step_id === menu.step) : undefined;
  if (menu.kind === "add" || menu.kind === "swap") return `<div class="wf-picker">${pickerHtml(ui)}</div>`;
  if (!step) return "";
  if (menu.kind === "value") return valueMenu(ui, steps, step, menu.field);
  if (menu.kind === "how") return howMenu(ui, step);
  if (menu.kind === "pass") return passMenu(ui, step);
  if (menu.kind === "who") return whoMenu(ui, step);
  if (menu.kind === "doing") return doingMenu(step);
  if (menu.kind === "out") return outMenu(step);
  return menu.kind === "more" ? moreMenu(ui, step) : stepMenu(steps, step);
}

function openMenu(page: WorkflowsPage, menu: Menu, anchor: HTMLElement): void {
  const { ui, pop } = page;
  ui.query = ""; ui.within = null;
  if (menu.kind === "swap") {
    // Changing what a step does starts where it is: among the things its own plugin can do.
    const step = ui.flow!.steps.find(one => one.step_id === menu.step), ability = step && abilityFor(ui, step);
    if (ability) ui.within = { owner: ability.owner, group: ability.group };
  }
  ui.menu = menu;
  pop.innerHTML = menuHtml(page, menu);
  if (!pop.matches(":popover-open")) pop.showPopover();
  for (const word of page.view.querySelectorAll("[data-open]")) word.removeAttribute("data-open");
  anchor.setAttribute("data-open", "");
  placeOverlay(pop, anchor.getBoundingClientRect(), "below");
  (pop.querySelector<HTMLElement>("[data-wf-query]") ?? pop.querySelector<HTMLElement>("[aria-current]") ?? pop.querySelector<HTMLElement>("button,input") ?? pop).focus({ preventScroll: true });
}

function closeMenu(page: WorkflowsPage): void {
  page.ui.menu = null; page.ui.within = null; page.ui.query = "";
  if (page.pop.matches(":popover-open")) page.pop.hidePopover();
}

/** The rows of whichever picker is showing: in the menu, or laid out on an empty workflow. */
function refreshPicker(page: WorkflowsPage): void {
  for (const rows of page.root.querySelectorAll("[data-wf-rows]")) rows.innerHTML = pickerRows(page.ui);
}

// ── Running ──

async function act(page: WorkflowsPage, run: () => Promise<RunView | undefined>): Promise<void> {
  const { ui } = page, nav = page.nav;
  if (ui.busy) return;
  ui.busy = true;
  try {
    const answer = await run();
    if (answer && nav === page.nav) { ui.run = answer; ui.past = false; }
  } catch (error) {
    if (isAbort(error)) return;
    page.failure(error);
    // What it says no to may have moved on: the page shows where it stands now.
    const id = ui.run?.run.run_id;
    if (id && nav === page.nav) ui.run = await readRun(page, id).catch(() => ui.run);
  } finally {
    ui.busy = false;
    if (nav === page.nav && ui.flow) { await readRuns(page, ui.flow.workflow_id).catch(() => undefined); await readList(page).catch(() => undefined); draw(page); }
  }
}

async function start(page: WorkflowsPage): Promise<void> {
  const { ui } = page, flow = ui.flow!;
  flush(page);
  await page.saving.catch(() => undefined);
  if (Object.keys(ui.gaps).length) {
    ui.asked = true; draw(page);
    page.view.querySelector(".wf-problem")?.closest(".wf-step")?.scrollIntoView({ block: "center", behavior: "smooth" });
    return;
  }
  ui.undo = null; ui.asked = false; ui.folds = {};
  await act(page, () => page.api<RunView>(`/${encodeURIComponent(flow.workflow_id)}/runs`, {}));
}

const answer = (page: WorkflowsPage, body: Record<string, unknown>) => act(page, () => page.api<RunView>(`/runs/${encodeURIComponent(page.ui.run!.run.run_id)}/answer`, body));

/**
 * Hands the platform the place of a send that waits. The platform reads what would go out, and only the person's press on its card sends (C-08); the
 * page then reads what came of it, or stops the run when they do not want it sent.
 */
function openSend(page: WorkflowsPage): void {
  const place = page.view.querySelector<HTMLElement>("[data-wf-send]");
  if (!place || place === page.sending) return;
  page.sending = place;
  void page.host.sendCard(place, { action: "workflows.runs.send", request_id: place.dataset.wfSend! }).then(({ status }) => {
    const id = page.ui.run?.run.run_id;
    if (!id || !place.dataset.wfSend!.startsWith(id + ":")) return;
    return act(page, () => status === "decided" ? readRun(page, id) : page.api<RunView>(`/runs/${encodeURIComponent(id)}/stop`, {}));
  }, error => { if (!isAbort(error)) page.failure(error); }).finally(() => { if (page.sending === place) page.sending = undefined; });
}

/** To the model settings and back: the platform brings the person back to this workflow, and the page asks again whether there is a model. */
function goForModel(page: WorkflowsPage): void {
  const id = page.ui.flow?.workflow_id;
  if (!id) return;
  flush(page);
  page.host.returns.go({ kind: "model" }, { object: { kind: "workflow", id } }).then(outcome => outcome.carry.object?.id === id ? openFlow(page, id) : undefined)
    .catch(error => { if (!isAbort(error)) page.failure(error); });
}

// ── The page ──

function pressed(page: WorkflowsPage, button: HTMLElement): void {
  const { ui } = page, { wf, step = "" } = button.dataset, menu = ui.menu;
  if (button.getAttribute("aria-disabled") === "true") return;
  const run = <T>(work: Promise<T>) => { work.catch(page.failure); };
  if (button.dataset.wfOpen) return run(openFlow(page, button.dataset.wfOpen));
  switch (wf) {
    case "new": return run(page.api<{ workflow: Workflow }>("", { title: "", steps: [] }).then(async ({ workflow }) => { await readList(page); await openFlow(page, workflow.workflow_id); page.view.querySelector<HTMLElement>("[data-wf-query]")?.focus(); }));
    case "more-list": return run(readList(page, true).then(() => drawList(page)));
    case "more-runs": return run(readRuns(page, ui.flow!.workflow_id, true).then(() => drawFlow(page)));
    case "start": return run(start(page));
    case "stop": return run(act(page, () => page.api<RunView>(`/runs/${encodeURIComponent(ui.run!.run.run_id)}/stop`, {})));
    case "model": return goForModel(page);
    case "again": return run(answer(page, { step, answer: "again" }));
    case "settled": return run(answer(page, { step, answer: "done" }));
    case "read": return run(answer(page, { step, answer: "read", text: page.view.querySelector<HTMLTextAreaElement>(`[data-wf-read="${CSS.escape(step)}"]`)?.value ?? "" }));
    case "undo-step": case "undo-step-again": return run(act(page, () => page.api<RunView>(`/runs/${encodeURIComponent(ui.run!.run.run_id)}/undo-step`, { step, ...(wf === "undo-step-again" ? { again: true } : {}) })));
    case "open-made": { const made = ui.run?.run.steps.find(one => one.step_id === step)?.subject; if (made) page.host.openItem(made.owner, made.id); return; }
    case "talk": { const work_id = ui.run?.run.steps.find(one => one.step_id === step)?.conversation; if (work_id) document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id } })); return; }
    // The conversation starts with this workflow in hand; what to build is the person's to say.
    case "ask-assistant": { const flow = ui.flow!; document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { new: true, source: { surface: page.host.pluginId, title: t.text("workflows.directory.name") },
      object: { kind: "workflow", id: flow.workflow_id, title: flow.title || t.text("workflows.page.untitled"), version: String(flow.revision) } } })); return; }
    case "fold": ui.folds = { ...ui.folds, [step]: button.getAttribute("aria-expanded") !== "true" }; return drawFlow(page);
    case "run": return run(readRun(page, button.dataset.run!).then(found => { ui.run = found; ui.past = !isLive({ ...ui, past: false, run: found }); drawFlow(page); page.space.scrollTo({ top: 0 }); }));
    case "back": ui.past = false; return run(openFlow(page, ui.flow!.workflow_id));
    case "undo": if (ui.undo) { const before = ui.undo; ui.undo = null; change(page, before, { undo: false }); } return;
    case "word": {
      const about = button.dataset.about!, field = about.startsWith("value:") ? about.slice("value:".length) : undefined;
      return openMenu(page, field === undefined ? { kind: about as "swap", step } : { kind: "value", step, field }, button);
    }
    case "step-menu": return openMenu(page, { kind: "step", step }, button);
    case "add": {
      const after = button.dataset.after ?? null, place = page.pop.contains(button) ? page.view.querySelector<HTMLElement>(`[data-wf="step-menu"][data-step="${CSS.escape(after ?? "")}"]`) : button;
      return openMenu(page, { kind: "add", after }, place ?? button);
    }
    case "within": ui.within = { owner: button.dataset.owner!, group: button.dataset.group! }; ui.query = ""; return refreshPicker(page);
    case "within-more": ui.within = { owner: "", group: "", more: true }; ui.query = ""; return refreshPicker(page);
    case "within-object": {
      const object = ui.objects?.find(one => one.owner === button.dataset.owner && one.kind === button.dataset.kind && one.id === button.dataset.object);
      if (object) { ui.within = { owner: object.owner, group: object.group, object }; ui.query = ""; refreshPicker(page); }
      return;
    }
    case "within-none": ui.within = null; return refreshPicker(page);
    case "choose-ability": return chooseAbility(page, button.dataset.capability!, button.dataset.provider!);
    case "choose-own": return chooseOwn(page, button.dataset.own!);
    default: if (menu && "step" in menu) chosen(page, menu, button);
  }
}

/** A press inside the menu of one step. */
function chosen(page: WorkflowsPage, menu: Exclude<Menu, { kind: "add" }>, button: HTMLElement): void {
  const { ui } = page, data = button.dataset, steps = ui.flow!.steps, index = steps.findIndex(step => step.step_id === menu.step);
  if (data.wf === "take" && menu.kind === "value") return fill(page, menu, { step: data.from!, path: data.path! });
  if (data.wf === "fix" && menu.kind === "value") return fill(page, menu, { value: JSON.parse(data.json!) as JsonValue, ...(data.label ? { label: data.label } : {}) });
  if (data.wf === "also") return changeStep(page, menu.step, step => step.type === "ability" ? { ...step, input: { ...step.input, [data.field!]: { value: "" } } } : step);
  if (data.wf === "test") return changeStep(page, menu.step, step => step.type === "judge" ? { step_id: step.step_id, type: "judge", uses: step.uses.slice(0, 1), test: { operator: data.operator as TestOperator } } : step);
  if (data.wf === "rule") {
    const rule = ui.rules?.find(one => one.action.capability_id === data.capability && one.action.provider_id === data.provider);
    if (rule) changeStep(page, menu.step, step => step.type === "judge" ? { step_id: step.step_id, type: "judge", uses: step.uses, rule: { ...rule.action, title: rule.title }, pass: [] } : step);
    return;
  }
  if (data.wf === "pass") return changeStep(page, menu.step, step => step.type === "judge" && step.rule ? { ...step, pass: step.pass?.includes(data.choice!) ? step.pass.filter(one => one !== data.choice) : [...step.pass ?? [], data.choice!] } : step);
  if (data.wf === "role") {
    const role = data.role === "" ? undefined : ui.roles[Number(data.role)];
    return changeStep(page, menu.step, step => { if (step.type !== "ai") return step; const { role: _role, ...rest } = step; return role ? { ...rest, role: { ref: role.ref, title: role.title } } : rest; });
  }
  if (data.wf === "doing") return changeStep(page, menu.step, step => step.type === "ai" ? { ...step, how: data.how === "work" ? "work" : "write" } : step);
  if (data.wf === "part-off") return changeStep(page, menu.step, step => step.type === "ai" ? { ...step, parts: step.parts?.filter(part => part.id !== data.part) ?? [] } : step);
  if (data.wf === "remove") return change(page, steps.filter(step => step.step_id !== menu.step));
  if (data.wf === "move") {
    const to = index + Number(data.by), next = [...steps];
    if (to < 0 || to >= steps.length) return;
    next.splice(to, 0, ...next.splice(index, 1));
    change(page, next);
  }
}

function typed(page: WorkflowsPage, target: HTMLElement): void {
  const { ui } = page;
  if (target.matches("[data-wf-query]")) { ui.query = (target as HTMLInputElement).value; refreshPicker(page); return; }
  if (target.matches("[data-wf-title]")) { const title = target.textContent ?? ""; ui.flow = { ...ui.flow!, title }; drawList(page); later(page, () => save(page, { title })); return; }
  const ask = target.dataset.wfAsk;
  if (ask) {
    // The step's own words change where they stand; the rest of the page is drawn again once they are saved.
    const steps = ui.flow!.steps.map(step => step.step_id === ask && step.type === "ai" ? { ...step, instructions: target.innerText } : step);
    ui.flow = { ...ui.flow!, steps };
    later(page, () => save(page, { steps }));
    return;
  }
}

function wire(page: WorkflowsPage): void {
  const { root, pop, host, ui } = page, { signal } = host.scope;
  root.addEventListener("click", event => { const button = (event.target as Element).closest<HTMLElement>("[data-wf],[data-wf-open]"); if (button) pressed(page, button); }, { signal });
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
      if (TEST_OPERATORS.includes(operator)) changeStep(page, menu.step, step => step.type === "judge" ? { step_id: step.step_id, type: "judge", uses: step.uses.slice(0, 1), test: { operator, than: String(data.get("than")) } } : step);
    }
  }, { signal });
  root.addEventListener("keydown", event => {
    if (composing(event)) return;
    const target = event.target as HTMLElement;
    if (event.key === "Enter" && target.matches("[data-wf-title]")) { event.preventDefault(); target.blur(); return; }
    const step = target.closest<HTMLElement>("[data-wf-step]")?.dataset.wfStep, by = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    if (event.altKey && by && step && ui.flow && !isLive(ui) && !ui.past) {
      event.preventDefault();
      const steps = [...ui.flow.steps], index = steps.findIndex(one => one.step_id === step), to = index + by;
      if (to >= 0 && to < steps.length) { steps.splice(to, 0, ...steps.splice(index, 1)); change(page, steps); }
      return;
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
    await readRuns(page, flow.workflow_id);
    const run = ui.past ? ui.run : ui.runs[0] ? await readRun(page, ui.runs[0].run_id) : null;
    // What the person has just changed and is still on its way counts over what is stored.
    const { saving } = page;
    await saving.catch(() => undefined);
    const saved = page.typed || ui.menu ? undefined : await page.api<{ workflow: Workflow; gaps: StepGaps }>("/" + encodeURIComponent(flow.workflow_id));
    if (nav !== page.nav || ui.busy) return;
    ui.run = run;
    if (saved && saving === page.saving && !page.typed && !ui.menu && saved.workflow.revision >= ui.flow!.revision) { ui.flow = saved.workflow; ui.gaps = saved.gaps; }
    drawRun(page);
  });
  if (off) host.scope.own(off);
}

export function workflowsClient(host: WorkflowsHost): void {
  const { root, scope } = host;
  mountWorkflows(root);
  const page = createPage(host, root);
  wire(page); follow(page); tell(page);
  let begun: Promise<void> | undefined, wanted: string | null | undefined;
  const select = async (id: string | null, quiet = false) => {
    if (!id) { closeFlow(page); return; }
    try { await openFlow(page, id); }
    catch (error) { if (isAbort(error)) return; closeFlow(page); if (!quiet || statusOf(error) === undefined) page.failure(error); }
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

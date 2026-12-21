import { isAbort, setHtmlIfChanged, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { AutosaveState } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { RefreshEvent } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { WorkflowChain, WorkflowLink } from "../model.js";
import { DEFAULT_BODY_TOKEN, usesBriefPreset } from "../template-fields.js";
import {
  HOVER, MOD, MOVE, STAGGER, arrive, calm, copy, ico, insertStn, kindName, label, motion,
  moveStation, readyState, removeStn, required, settleMotion, stateKey, statusOf, stnMeta, toast,
  uid, when,
  type Chain, type Edit, type Flow, type FlowAnswer, type ListAnswer, type Patch, type RefreshWant,
  type RunAnswer, type RunsAnswer, type SaveAnswer, type Station, type StationInfo, type Ui,
  type WorkflowsPage,
} from "./page.js";
import { drawRun, runStatus } from "./run.js";

const uiText = globalThis.t;

/** How many rows the page asks for at a time; the server's default serves other callers. */
const PAGE_SIZE = 50;
const pageQuery = (size: number, cursor?: string | null) => `?page_size=${size}` + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
type Mode = "list" | "workflow" | "instance";

/**
 * The markup each row on screen was drawn from. The platform decorates rows after they are drawn (the state ring beside a name
 * with a run under way, the overflow fade), so a reread compares what it would draw with what was drawn, not with the live node.
 */
const drawn = new WeakMap<Element, string>();

/** A workflow's stations in order, joined by what hands each over. */
function chainText(page: WorkflowsPage, chain: WorkflowChain) {
  if (!chain.stations.length) return `<span class="wf-muted">${esc(uiText.text("workflows.chain.no-stations"))}</span>`;
  return chain.stations.map((station, index) => {
    const link = chain.links[index - 1];
    return (index ? `<i class="wf-mini-link" data-kind="${link!.kind}">${esc(kindName(link!.kind))}</i>` : "")
      + `<b>${esc(label(page, station))}</b>`;
  }).join("");
}

/** Picks up to three enabled content stations dynamically from the project's live station list (preferring the canonical feed -> inbox -> pages example when all three are enabled). */
export function exampleStations(stations: readonly StationInfo[]): StationInfo[] {
  const supported = stations.filter((info) => info.supported);
  if (!supported.length) return [];
  const byId = (id: string) => supported.find((info) => info.plugin === id);
  const classic = [byId("feed"), byId("inbox"), byId("pages")];
  if (classic.every((info): info is StationInfo => Boolean(info))) return classic;
  const first = supported.find((info) => info.receives === false) ?? supported[0]!;
  const receivers = supported.filter((info) => info.plugin !== first.plugin && info.receives !== false);
  return [first, ...receivers.slice(0, 2)];
}

function examplePreviewHtml(picked: readonly StationInfo[]): string {
  if (!picked.length) return "";
  const linkKinds = picked.length >= 3 ? [kindName("function"), kindName("ai")] : [kindName("ai")];
  return `<p class="wf-example">` + picked.map((info, index) =>
    (index ? `<i>${esc(linkKinds[index - 1]!)}</i>` : "") + `<b>${esc(info.label)}</b>`
  ).join("") + "</p>";
}

/** The button that reads the next page of a list. */
const moreHtml = (action: string) => `<button class="mw-btn mw-btn--ghost" type="button" data-wf-action="${action}">${esc(uiText.text("workflows.page.load-more"))}</button>`;

export function drawList(page: WorkflowsPage) {
  const { ui, listEl } = page;
  if (!ui.loaded) return;
  const picked = exampleStations(ui.stations);
  const html = !ui.workflows.length
    ? `<div class="mw-empty wf-empty"><span class="mw-empty__mark">${ico("workflow")}</span><strong>${esc(uiText.text("workflows.list.empty-title"))}</strong>`
      + `<p>${esc(uiText.text("workflows.list.empty-hint"))}</p>`
      + examplePreviewHtml(picked)
      + (picked.length
        ? `<button class="mw-btn mw-btn--secondary" type="button" data-wf-action="example">${ico("sparkles")}<span>${esc(uiText.text("workflows.list.example"))}</span></button></div>`
        : `<button class="mw-btn mw-btn--secondary" type="button" data-wf-action="new">${ico("plus")}<span>${esc(uiText.text("workflows.ui.new-flow"))}</span></button></div>`)
    : `<nav class="mw-dir__list wf-rows" aria-label="${esc(uiText.text("workflows.page.title"))}">` + ui.workflows.map((flow) => {
      const selected = ui.workflow?.workflow_id === flow.workflow_id;
      const runs = flow.instance_count ? uiText.text("workflows.list.run-count", { count: flow.instance_count }) + (flow.active_count ? " · " + uiText.text("workflows.list.active-count", { count: flow.active_count }) : "") : uiText.text("workflows.list.not-run");
      // A run under way shows as the platform's state ring beside the name (the count says how many where there is room for it).
      const live = flow.active_count ? `<span class="wf-row__live" data-mw-state="running" role="img" aria-label="${esc(uiText.text("workflows.list.active-count", { count: flow.active_count }))}"></span>` : "";
      const title = flow.title || uiText.text("workflows.flow.untitled");
      return `<button type="button" class="wf-row directory-list-row${selected ? " is-selected" : ""}" data-wf-open="${esc(flow.workflow_id)}" data-frame-asset-title="${esc(title)}"${selected ? ' aria-current="page"' : ""}>`
        + `<span class="wf-row__title"><span>${esc(title)}</span>${live}</span><span class="wf-row__chain" data-overflow-fade>${chainText(page, flow)}</span><span class="wf-row__meta">${esc(runs)}</span></button>`;
    }).join("") + "</nav>" + (ui.listCursor ? moreHtml("more-flows") : "");
  // A reread with nothing new keeps the very rows on screen, so a press under way when a refresh notice lands still ends on its button.
  const focus = document.activeElement;
  const id = focus instanceof HTMLElement && listEl.contains(focus) ? focus.dataset.wfOpen : undefined;
  const rows = listEl.querySelector<HTMLElement>(".wf-rows");
  if (rows && ui.workflows.length) {
    const next = listEl.ownerDocument.createElement("template");
    next.innerHTML = html;
    const nav = next.content.querySelector<HTMLElement>(".wf-rows")!;
    const existing = new Map([...rows.querySelectorAll<HTMLElement>("[data-wf-open]")].map(row => [row.dataset.wfOpen, row]));
    const incoming = [...nav.querySelectorAll<HTMLElement>("[data-wf-open]")];
    const wanted = new Set(incoming.map(row => row.dataset.wfOpen));
    for (const [key, row] of existing) if (!wanted.has(key)) row.remove();
    for (const [index, row] of incoming.entries()) {
      const prior = existing.get(row.dataset.wfOpen), markup = row.outerHTML;
      if (prior && drawn.get(prior) !== markup) prior.replaceWith(row);
      const keep = prior?.parentNode === rows ? prior : row;
      drawn.set(keep, markup);
      const at = rows.children.item(index);
      if (keep !== at) rows.insertBefore(keep, at);
    }
    const more = nav.nextElementSibling;
    if (!more) rows.nextElementSibling?.remove();
    else if (!rows.nextElementSibling?.isEqualNode(more)) {
      rows.nextElementSibling?.remove();
      rows.after(more);
    }
  } else if (setHtmlIfChanged(listEl, html)) for (const row of listEl.querySelectorAll("[data-wf-open]")) drawn.set(row, row.outerHTML);
  if (id && focus !== document.activeElement) listEl.querySelector<HTMLElement>('[data-wf-open="' + CSS.escape(id) + '"]')?.focus({ preventScroll: true });
}

/** The place the person was in, kept for this tab so a reload comes back to it. */
export function remember(page: WorkflowsPage) {
  const { ui } = page;
  try { sessionStorage.setItem(stateKey(page), JSON.stringify({ workflow: ui.workflow?.workflow_id || null, instance: ui.instance?.instance_id || null, step: ui.step })); } catch { /* A tab that cannot keep it simply opens on the list. */ }
}

export function recalled(page: WorkflowsPage): { workflow?: string | null; instance?: string | null; step?: number } | null {
  try { return JSON.parse(sessionStorage.getItem(stateKey(page)) || "null"); } catch { return null; }
}

/** What the Assistant is told this page shows: the open workflow, or the one a run belongs to. */
function emitCtx(page: WorkflowsPage) {
  const { root, ui } = page;
  const mode = root.dataset.wfMode;
  const flow = mode === "workflow" ? ui.workflow : null;
  const runOf = mode === "instance" && ui.instance ? { id: ui.instance.workflow_id, title: ui.instanceWorkflowTitle } : null;
  const context: { plugin_id: string; surface_title: string; object?: { kind: "workflow"; id: string; version?: string; title: string }; unsaved?: boolean } = { plugin_id: page.host.pluginId, surface_title: uiText.text("workflows.page.title") };
  if (flow) {
    context.object = { kind: "workflow", id: flow.workflow_id, version: String(flow.revision), title: flow.title };
    context.unsaved = Boolean(Object.keys(page.edits.get(flow.workflow_id)?.patch || {}).length);
  } else if (runOf?.id) context.object = { kind: "workflow", id: runOf.id, title: runOf.title || "" };
  root.setAttribute("data-assistant-context", JSON.stringify(context));
}

export function setMode(page: WorkflowsPage, mode: Mode) {
  const { root, pop, space, view } = page;
  flushSave(page);
  page.ui.busy = null; page.ui.handoff = null;
  if (pop.matches(":popover-open")) pop.hidePopover();
  if (mode !== "workflow") unwatchSave(page);
  if (mode === "list") view.replaceChildren();
  root.dataset.wfMode = mode;
  const expanded = mode !== "list";
  root.dataset.expanded = expanded ? "true" : "false";
  space.hidden = !expanded;
  emitCtx(page);
  // Leaving a view ends what was in progress there (a handoff, an open popover): a change told meanwhile is read now.
  void settle(page);
}

export async function loadList(page: WorkflowsPage) {
  try { adoptList(page, await readList(page)); }
  catch (error) {
    if (isAbort(error)) return;
    const line = document.createElement("p");
    line.className = "wf-error";
    molisWorkRequest.show(line, error, uiText.text("workflows.error.request"), { retry: () => void loadList(page) });
    page.listEl.replaceChildren(line);
  }
}

/** The list from its start again, at least as many rows as already shown, so reading again never takes rows away. */
export const readList = (page: WorkflowsPage) => page.api<ListAnswer>(pageQuery(Math.max(PAGE_SIZE, page.ui.workflows.length)));

export function adoptList(page: WorkflowsPage, answer: ListAnswer) {
  const { ui } = page;
  ui.workflows = answer.items; ui.listCursor = answer.next_cursor; ui.ai = answer.ai_available;
  ui.stations = answer.stations.map(info => info.provider?.title_text ? { ...info, label: globalThis.say.text(info.provider.title_text) } : info);
  ui.loaded = true;
  drawList(page);
}

/** The next page of the list, after the rows already shown. */
export async function moreList(page: WorkflowsPage) {
  const { ui } = page;
  const cursor = ui.listCursor;
  if (!cursor) return;
  const answer = await page.api<ListAnswer>(pageQuery(PAGE_SIZE, cursor));
  if (ui.listCursor !== cursor) return;
  const shown = new Set(ui.workflows.map((flow) => flow.workflow_id));
  ui.workflows = [...ui.workflows, ...answer.items.filter((flow) => !shown.has(flow.workflow_id))]; ui.listCursor = answer.next_cursor;
  drawList(page);
}

/** A workflow's runs from the newest, at least as many as already shown when it is the open one. */
export const readRuns = (page: WorkflowsPage, id: string) =>
  page.api<RunsAnswer>("/" + id + "/instances" + pageQuery(Math.max(PAGE_SIZE, page.ui.workflow?.workflow_id === id ? page.ui.instances.length : 0)));

export function adoptRuns(ui: Ui, answer: RunsAnswer) {
  ui.instances = answer.items; ui.runsCursor = answer.next_cursor; ui.runsTotal = answer.total;
}

/** The open workflow's next page of runs, after the ones already shown. */
export async function moreRuns(page: WorkflowsPage) {
  const { ui } = page;
  const flow = ui.workflow, cursor = ui.runsCursor;
  if (!flow || !cursor) return;
  const answer = await page.api<RunsAnswer>("/" + flow.workflow_id + "/instances" + pageQuery(PAGE_SIZE, cursor));
  if (ui.workflow !== flow || ui.runsCursor !== cursor) return;
  const shown = new Set(ui.instances.map((run) => run.instance_id));
  ui.instances = [...ui.instances, ...answer.items.filter((run) => !shown.has(run.instance_id))]; ui.runsCursor = answer.next_cursor; ui.runsTotal = answer.total;
  drawFlow(page);
}

/** The text model came or went: the list and open page read it again. Callers refresh any open link popover. */
export function onModelReady(page: WorkflowsPage) {
  const { root } = page;
  return readList(page).then((answer) => {
    adoptList(page, answer);
    if (root.dataset.wfMode === "instance") drawRun(page); else if (root.dataset.wfMode === "workflow") drawFlow(page);
  });
}

/** The workflow can no longer be read: back to the list, with a note saying why when there is one. */
export function leaveUnreadable(page: WorkflowsPage, id: string, error: unknown) {
  const { ui, root } = page;
  root.dispatchEvent(new CustomEvent("molis-work:item-unreadable", { bubbles: true, detail: { itemId: id } }));
  ui.workflow = null; ui.instance = null; ui.returnTo = null; remember(page); setMode(page, "list"); drawList(page);
  if (error) { const el = required(root, "[data-wf-gone]"); molisWorkRequest.show(el, error, uiText.text("workflows.flow.gone")); el.hidden = false; }
}

export async function showFlow(page: WorkflowsPage, id: string, { keepInstance = false, revision = ++page.navId } = {}): Promise<Flow | undefined> {
  const { ui, root } = page;
  flushSave(page); required(root, "[data-wf-gone]").hidden = true;
  const [answer, runs] = await Promise.all([page.api<FlowAnswer>("/" + id), readRuns(page, id)]);
  if (revision !== page.navId) return undefined;
  if (ui.workflow?.workflow_id !== id) page.undos.length = 0;
  ui.workflow = adoptFlow(page, answer.workflow); adoptRuns(ui, runs); ui.ai = answer.ai_available;
  if (ui.returnTo && ui.returnTo.workflow !== id) ui.returnTo = null;
  if (!keepInstance) ui.instance = null;
  remember(page);
  setMode(page, "workflow"); drawList(page); drawFlow(page);
  return ui.workflow;
}

export async function openRun(page: WorkflowsPage, id: string, step?: number, revision = ++page.navId) {
  const { ui } = page;
  const answer = await page.api<RunAnswer>("/instances/" + id);
  if (revision !== page.navId) return;
  ui.instance = answer.instance; ui.instanceWorkflowTitle = answer.workflow_title; ui.ai = answer.ai_available;
  ui.step = step !== undefined && Number.isInteger(step) ? Math.min(step, answer.instance.steps.length - 1) : answer.instance.current;
  ui.handoff = null; ui.returnTo = null;
  remember(page);
  setMode(page, "instance"); drawRun(page);
}

/**
 * How the page learns of changes made elsewhere (another tab, the Assistant, MCP, a run that failed after it wrote): the host's refresh
 * notice. The list is read again; the open workflow or run only when the notice names its workflow or names nothing.
 */
export function wireRefresh(page: WorkflowsPage) {
  const off = page.host.onRefresh?.(({ target, signal }: RefreshEvent) => {
    const subjects = target?.subjects;
    const named = subjects?.filter((subject) => subject.kind === "workflow").map((subject) => subject.id);
    // Only other kinds: a station's own page embedded in a run changed, and that page reads its change itself.
    if (subjects?.length && !named?.length) return;
    page.refreshWant = merged(page.refreshWant, { signal, whole: !named, workflows: new Set(named) });
    return settle(page);
  });
  if (off) page.host.scope.own(off);
  const { signal } = page.host.scope;
  page.pop.addEventListener("toggle", () => { void settle(page); }, { signal });
  page.dlg.addEventListener("close", () => { void settle(page); }, { signal });
}

const merged = (previous: RefreshWant | null, next: RefreshWant): RefreshWant => !previous ? next
  : { signal: next.signal, whole: previous.whole || next.whole, workflows: new Set([...previous.workflows, ...next.workflows]) };

/** Something a reread would disturb: an edit not saved yet, a handoff on its way or being written, an open dialog, popover or drag. */
function busy(page: WorkflowsPage): boolean {
  const { ui } = page;
  return page.pendingEdits.size > 0 || [...page.edits.values()].some((edit) => edit.pending > 0) || ui.busy !== null || ui.handoff !== null
    || page.dlg.open || page.pop.matches(":popover-open") || page.dragging !== null;
}

/** Reads what a notice asked for, unless the person is in the middle of something: then once that settles (each of those calls this). */
export async function settle(page: WorkflowsPage): Promise<void> {
  const want = page.refreshWant;
  if (!want) return;
  // Before the first read the page has nothing to refresh; that read is current.
  if (!page.started || want.signal.aborted) { page.refreshWant = null; return; }
  if (busy(page)) return;
  page.refreshWant = null;
  try { await reread(page, want); }
  catch { /* What is shown stays; the next notice reads again. */ }
}

async function reread(page: WorkflowsPage, want: RefreshWant) {
  const { ui, root } = page;
  const { signal } = want, navigation = page.navId, mode = root.dataset.wfMode;
  const flow = mode === "workflow" ? ui.workflow : null, run = mode === "instance" ? ui.instance : null;
  const named = (id: string) => want.whole || want.workflows.has(id);
  const readFlow = flow && named(flow.workflow_id)
    ? Promise.all([page.api<FlowAnswer>("/" + flow.workflow_id), readRuns(page, flow.workflow_id)]).catch((error: unknown) => ({ error }))
    : null;
  const [list, opened, ran] = await Promise.all([readList(page), readFlow,
    run && named(run.workflow_id) ? page.api<RunAnswer>("/instances/" + run.instance_id) : null]);
  if (signal.aborted || page.navId !== navigation) return;
  // Something started while reading: it is read again once that settles, over what the person did meanwhile.
  if (busy(page)) { page.refreshWant = merged(want, page.refreshWant ?? want); return; }
  adoptList(page, list);
  if (opened && ui.workflow === flow && flow) {
    if ("error" in opened) {
      const status = statusOf(opened.error);
      if (status === 404 || status === 403) leaveUnreadable(page, flow.workflow_id, opened.error);
      return;
    }
    const [answer, runs] = opened;
    ui.workflow = adoptFlow(page, answer.workflow); adoptRuns(ui, runs); ui.ai = answer.ai_available;
    drawFlow(page);
  }
  const shown = ui.instance;
  // Never back to an older run than the one shown (a write of this page that answered while the read was on its way).
  if (ran && shown && run && shown.instance_id === run.instance_id && ran.instance.updated_at >= shown.updated_at) {
    const following = ui.step === shown.current;
    ui.instance = ran.instance; ui.instanceWorkflowTitle = ran.workflow_title; ui.ai = ran.ai_available;
    ui.step = following ? ran.instance.current : Math.min(ui.step, ran.instance.steps.length - 1);
    remember(page); drawRun(page);
  }
}

const draftId = (page: WorkflowsPage) => stateKey(page) + ":drafts";
const configured = (link: WorkflowLink) => link.kind !== "function"
  || Boolean(link.title_template.trim() || (link.body_template.trim() && link.body_template.trim() !== DEFAULT_BODY_TOKEN) || link.instructions.trim() || usesBriefPreset(link));
const applyPatch = (flow: Flow, patch: { chain?: Chain; title?: string }) => Object.assign(flow, patch.chain || {}, patch.title === undefined ? {} : { title: patch.title });

/** Keeps what is not saved yet in this tab, so a reload does not lose it. */
function retain(page: WorkflowsPage) {
  try {
    const drafts = [...page.edits].filter(([, edit]) => Object.keys(edit.patch).length);
    sessionStorage.setItem(draftId(page), JSON.stringify(drafts.map(([id, { flow, patch, error }]) => [
      id, { flow, patch, error: { callId: (error as { callId?: string } | null)?.callId, recovery: stepOf(error) } },
    ])));
  }
  catch { /* The live editor still retains its draft if session storage is unavailable. */ }
}

export function restoreDrafts(page: WorkflowsPage) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(draftId(page)) || "[]") as [string, Pick<Edit, "flow" | "patch" | "error">][];
    for (const [id, edit] of saved) page.edits.set(id, { ...edit, pending: 0 });
  } catch { /* An unreadable saved draft does not prevent opening the stored workflow. */ }
}

function draftOf(page: WorkflowsPage, flow: Flow): Edit {
  let edit = page.edits.get(flow.workflow_id);
  if (!edit) { edit = { flow, patch: {}, pending: 0, error: null }; page.edits.set(flow.workflow_id, edit); }
  return edit;
}

/** The workflow as the Host sent it, with whatever this tab has not saved yet laid back on top. */
function adoptFlow(page: WorkflowsPage, row: Flow): Flow {
  const edit = page.edits.get(row.workflow_id);
  if (!edit) return row;
  if (!edit.pending && row.revision >= edit.flow.revision) applyPatch(Object.assign(edit.flow, row), edit.patch);
  return edit.flow;
}

/** The save line beside the title: nothing at rest, then unsaved, saving (past 250ms), saved (a flash that fades) or failed. */
function paintSave(page: WorkflowsPage, el: HTMLElement, id: string, state: AutosaveState, error?: unknown) {
  el.dataset.state = state;
  if (state === "idle") { el.removeAttribute("data-mw-state"); el.replaceChildren(); return; }
  el.dataset.mwState = state === "error" ? "failed" : state === "dirty" ? "unsaved" : state;
  if (state === "error") {
    const edit = page.edits.get(id);
    const retry = () => retrySave(page);
    const check = () => { void showFlow(page, id).catch(page.failure); };
    molisWorkRequest.show(el, error ?? edit?.error, uiText.text("workflows.save.failed"), { retry, retry_save: retry, check_result: check });
    const step = stepOf(error ?? edit?.error);
    if (step !== "retry" && step !== "retry_save") {
      const button = document.createElement("button");
      button.type = "button"; button.className = "mw-btn mw-btn--link"; button.dataset.wfAction = "retry-save";
      button.textContent = uiText.text("workflows.save.retry");
      el.append(button);
    }
    return;
  }
  const words = document.createElement("span");
  words.textContent = uiText.text(state === "saving" ? "workflows.save.saving" : state === "dirty" ? "workflows.save.unsaved" : "workflows.save.saved");
  el.replaceChildren(words);
}

/**
 * The open editor's save line follows the platform's five states (`window.molisAutosave`, UXP-03): a save is "the changes waiting
 * out their delay, sent, and every write queued before it answered"; it fails when this workflow kept an error (its draft stays).
 */
export function watchSave(page: WorkflowsPage) {
  const flow = page.ui.workflow, el = page.view.querySelector<HTMLElement>(".wf-editor [data-wf-save-state]");
  if (!flow || !el) return;
  const id = flow.workflow_id;
  page.autosave?.controller.dispose();
  page.autosave = null;
  // The plugin frame always loads the platform's feedback helpers (plugin-document-shell).
  const controller = window.molisAutosave!(el, async () => {
    flushSave(page);
    await page.queue;
    const error = page.edits.get(id)?.error;
    if (error) throw error;
  }, {
    // The page's own delay (`debounce`) sends a change first; this only says the change is waiting.
    debounceMs: 1000,
    onStateChange: (state, error) => { if (el.isConnected) paintSave(page, el, id, state, error); },
  });
  page.autosave = { id, controller };
  const edit = page.edits.get(id);
  if (edit?.error || edit?.pending || [...page.pendingEdits.values()].some(pending => pending.flow.workflow_id === id)) void controller.flush();
}

/** Lets the save line go with its editor. */
function unwatchSave(page: WorkflowsPage) {
  page.autosave?.controller.dispose();
  page.autosave = null;
}

/** Sends the changes waiting out their delay now. */
export function flushSave(page: WorkflowsPage) {
  const waiting = [...page.pendingEdits.values()]; page.pendingEdits.clear();
  for (const edit of waiting) { clearTimeout(edit.timer); saveFlow(page, edit.patch, edit.flow); }
}

export function debounce(page: WorkflowsPage, flow: Flow, patch: Patch, field: string, delay: number) {
  clearTimeout(page.pendingEdits.get(field)?.timer);
  const edit = { flow, patch: copy(patch), timer: setTimeout(() => { page.pendingEdits.delete(field); saveFlow(page, edit.patch, flow); }, delay) };
  page.pendingEdits.set(field, edit);
  if (page.autosave?.id === flow.workflow_id) page.autosave.controller.markDirty();
}

export function undo(page: WorkflowsPage) {
  const { ui, pop } = page;
  const flow = ui.workflow, last = page.undos.pop();
  if (!flow || !last || last.id !== flow.workflow_id) { page.undos.length = 0; return false; }
  if (pop.matches(":popover-open")) pop.hidePopover();
  saveFlow(page, { chain: last.chain, title: last.title }); toast(page, uiText.text("workflows.toast.undone"));
  return true;
}

export function saveFlow(page: WorkflowsPage, patch: Patch, flow: Flow | null = page.ui.workflow) {
  const { ui } = page;
  if (!flow) return;
  flushSave(page);
  if (patch.chain && patch.undoable) {
    page.undos.push({ id: flow.workflow_id, chain: copy({ stations: flow.stations, links: flow.links }) });
    if (page.undos.length > 30) page.undos.shift();
  }
  const lost = patch.chain && patch.undoable ? flow.links.filter(configured).length - patch.chain.links.filter(configured).length : 0;
  applyPatch(flow, patch);
  const body = copy({ ...(patch.chain ? { chain: patch.chain } : {}), ...(patch.title === undefined ? {} : { title: patch.title }) });
  const edit = draftOf(page, flow); Object.assign(edit.patch, copy(body)); retain(page);
  if (!edit.error) edit.pending += 1;
  if (ui.workflow === flow) {
    drawFlow(page); drawList(page);
    if (patch.announce) toast(page, patch.announce, () => undo(page));
    else if (lost > 0) toast(page, uiText.text("workflows.toast.back-to-manual", { count: lost }), () => undo(page));
  }
  const saving = () => { if (page.autosave?.id === flow.workflow_id) void page.autosave.controller.flush(); };
  if (edit.error) { saving(); return; }
  page.queue = page.queue.then(async () => {
    try {
      if (edit.error) return;
      const answer = await page.api<SaveAnswer>("/" + flow.workflow_id, { ...body, revision: flow.revision });
      flow.revision = answer.workflow.revision;
      if (answer.previous && ui.workflow === flow) {
        const prior = answer.previous;
        page.undos.push({ id: flow.workflow_id, ...(body.title !== undefined ? { title: prior.title } : {}),
          ...(body.chain ? { chain: copy({ stations: prior.stations, links: prior.links }) } : {}) });
        toast(page, uiText.text("workflows.toast.other-edit"), () => undo(page));
        if (edit.pending === 1 && !page.pendingEdits.size) {
          Object.assign(flow, answer.workflow);
          drawFlow(page);
        }
      }
      const row = ui.workflows.find((item) => item.workflow_id === flow.workflow_id);
      if (row) { Object.assign(row, answer.workflow); drawList(page); }
      if (edit.pending === 1) edit.patch = {};
    } catch (error) {
      if (isAbort(error)) return;
      edit.error = error; retain(page);
      try { const answer = await page.api<SaveAnswer>("/" + flow.workflow_id); applyPatch(Object.assign(flow, answer.workflow), edit.patch); }
      catch { /* Keep the original save error and local edits when the owner cannot be reloaded. */ }
      if (ui.workflow === flow) drawFlow(page);
    } finally {
      edit.pending -= 1; retain(page);
      if (ui.workflow === flow) emitCtx(page);
      void settle(page);
    }
  });
  saving();
}

export function retrySave(page: WorkflowsPage) {
  const { ui } = page;
  const flow = ui.workflow, edit = flow && page.edits.get(flow.workflow_id);
  if (!flow || !edit?.error || edit.pending) return;
  edit.error = null; saveFlow(page, edit.patch, flow);
}

export const chainOf = (page: WorkflowsPage): Chain => ({ stations: [...page.ui.workflow!.stations], links: [...page.ui.workflow!.links] });

export async function removeAt(page: WorkflowsPage, index: number, { keyboard = false } = {}) {
  const { ui, view, root } = page;
  const flow = ui.workflow; if (!flow) return;
  const station = flow.stations[index]!;
  const leaving = motion(view.querySelector(`[data-wf-chain] [data-wf-station="${index}"]`), [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "scale(.88)" }], { duration: HOVER, fill: "forwards" });
  if (leaving) await Promise.race([leaving.finished.catch(() => undefined), new Promise((resolve) => setTimeout(resolve, HOVER() + 50))]);
  if (ui.workflow !== flow || root.dataset.wfMode !== "workflow") return;
  const at = flow.stations.findIndex((item) => item.station_id === station.station_id);
  if (at < 0) return;
  if (keyboard) { const next = flow.stations[at + 1] || flow.stations[at - 1]; page.focusNext = next ? next.station_id : null; }
  saveFlow(page, { chain: removeStn(chainOf(page), at), undoable: true, announce: uiText.text("workflows.toast.removed", { plugin: label(page, flow.stations[at]!) }) });
}

export function insertAt(page: WorkflowsPage, gap: number, plugin: string, { focus = false } = {}) {
  const id = uid();
  if (focus) page.focusNext = id;
  saveFlow(page, { chain: insertStn(chainOf(page), stnMeta(page, plugin).receives === false ? 0 : gap, plugin, id), undoable: true });
}

export function moveTo(page: WorkflowsPage, from: number, gap: number, { focus = false } = {}) {
  const station = page.ui.workflow!.stations[from];
  if (focus && station) page.focusNext = station.station_id;
  saveFlow(page, { chain: moveStation(chainOf(page), from, gap), undoable: true });
}

function chainIssues(page: WorkflowsPage, chain: Flow) {
  return chain.links.map((link, index) => ({ index, link, state: readyState(page, link) })).filter((item) => !item.state.ready);
}

function stationHtml(page: WorkflowsPage, station: Station, index: number, count: number) {
  const info = stnMeta(page, station.plugin), name = label(page, station);
  const away = station.availability?.available === false ? station.availability : null;
  // A station whose plugin is switched off or gone steps back; its tools (move, remove) keep their strength.
  return `<div class="wf-station" role="listitem" tabindex="0" draggable="true" data-wf-station="${index}" data-station-id="${esc(station.station_id)}"${away ? " data-dimmed" : ""}`
    + ` aria-label="${esc(uiText.text("workflows.station.label", { plugin: name, n: index + 1 }))}" aria-description="${esc(uiText.text("workflows.station.hint", { mod: MOD === "⌘" ? "⌥" : "Alt +" }))}">`
    + `<span class="wf-station__icon">${ico(info.icon)}</span>`
    + (station.action ? `<button type="button" class="wf-station__name wf-station__edit" tabindex="-1" data-wf-action="edit-step" data-index="${index}" title="${esc(uiText.text("workflows.station.edit-step"))}">${esc(name)}`
      + (station.action.group ? `<small>${esc(station.action.group)}</small>` : "") + "</button>" : `<span class="wf-station__name">${esc(name)}</span>`)
    + (away ? `<span class="wf-station__warning" role="img" aria-label="${esc(away.reason)}" title="${esc(away.reason)}">${ico("alert")}</span>` : "")
    + '<span class="wf-station__tools">'
    + (index > 0 ? `<button type="button" class="wf-tool" tabindex="-1" data-wf-action="move" data-from="${index}" data-gap="${index - 1}" aria-label="${esc(uiText.text("workflows.station.move-earlier"))}" title="${esc(uiText.text("workflows.station.move-earlier"))}">${ico("chevron-left")}</button>` : "")
    + (index < count - 1 ? `<button type="button" class="wf-tool" tabindex="-1" data-wf-action="move" data-from="${index}" data-gap="${index + 2}" aria-label="${esc(uiText.text("workflows.station.move-later"))}" title="${esc(uiText.text("workflows.station.move-later"))}">${ico("chevron-right")}</button>` : "")
    + `<button type="button" class="wf-tool wf-tool--danger" tabindex="-1" data-wf-action="remove" data-index="${index}" aria-label="${esc(uiText.text("workflows.station.remove"))}" title="${esc(uiText.text("workflows.station.remove"))}">${ico("x")}</button>`
    + "</span></div>";
}

function linkHtml(page: WorkflowsPage, flow: Flow, index: number) {
  const { ui } = page;
  const link = flow.links[index]!, ready = readyState(page, link);
  const from = flow.stations[index]!, to = flow.stations[index + 1]!;
  const between = label(page, from) + " → " + label(page, to);
  const open = ui.openLink === index;
  return `<div class="wf-link${ui.openGap === index + 1 ? " is-picking" : ""}" data-wf-gap="${index + 1}" data-link-key="${esc(from.station_id + ">" + to.station_id)}" data-kind="${link.kind}" data-ready="${ready.ready}">`
    + '<span class="wf-link__line" aria-hidden="true"></span>'
    + `<button type="button" class="wf-link__pill${open ? " is-open" : ""}" data-wf-action="link" data-link="${index}" aria-haspopup="dialog" aria-expanded="${open}" aria-label="${esc(between + " · " + kindName(link.kind) + (ready.ready ? "" : " · " + uiText.text("workflows.link.not-connected")))}">`
    + (ready.ready ? "" : ico("alert")) + `<span>${esc(kindName(link.kind))}</span></button>`
    + `<button type="button" class="wf-add" data-wf-action="gap" data-gap="${index + 1}" aria-label="${esc(uiText.text("workflows.gap.between", { a: label(page, from), b: label(page, to) }))}" title="${esc(uiText.text("workflows.gap.here"))}">${ico("plus")}</button>`
    + '<span class="wf-link__line" aria-hidden="true"></span></div>';
}

function chainBody(page: WorkflowsPage, flow: Flow) {
  const { ui } = page;
  if (!flow.stations.length) {
    return `<div class="wf-drop${ui.openGap === 0 ? " is-picking" : ""}" data-wf-gap="0"><span class="wf-drop__mark">${ico("workflow")}</span>`
      + `<button type="button" class="mw-btn mw-btn--ghost" data-wf-action="gap" data-gap="0">${ico("plus")}<span>${esc(uiText.text("workflows.gap.first"))}</span></button><span class="wf-muted">${esc(uiText.text("workflows.gap.drag-here"))}</span></div>`;
  }
  const end = (gap: number, name: string) => `<div class="wf-end${ui.openGap === gap ? " is-picking" : ""}" data-wf-gap="${gap}"><button type="button" class="wf-add" data-wf-action="gap" data-gap="${gap}" aria-label="${esc(name)}" title="${esc(name)}">${ico("plus")}</button></div>`;
  const parts = [end(0, uiText.text("workflows.gap.at-start"))];
  flow.stations.forEach((station, index) => {
    parts.push(stationHtml(page, station, index, flow.stations.length));
    if (index < flow.links.length) parts.push(linkHtml(page, flow, index));
  });
  parts.push(end(flow.stations.length, uiText.text("workflows.gap.at-end")));
  return parts.join("");
}

function faultHtml(page: WorkflowsPage, flow: Flow) {
  const issues = chainIssues(page, flow);
  if (!issues.length) return "";
  return `<p class="wf-issues" role="status">${ico("alert")}<span>${esc(uiText.text("workflows.issues.count", { count: issues.length }))}` + issues.map((item) => {
    const message = esc(label(page, flow.stations[item.index]!) + " → " + label(page, flow.stations[item.index + 1]!)) +
      ' · <span' + (item.state.raw ? ' translate="no"' : '') + '>' + esc(item.state.reason) + '</span>';
    if (flow.stations.slice(item.index, item.index + 2).some((station) => station.availability?.available === false)) return `<span>${message}</span>`;
    return `<button type="button" class="wf-issue" data-wf-action="link" data-link="${item.index}">${message}</button>`;
  }).join('<span aria-hidden="true">' + esc(uiText.text("common.punctuation.semicolon")) + "</span>") + "</span></p>";
}

function runsHtml(page: WorkflowsPage, flow: Flow) {
  const { ui } = page;
  const absent = flow.stations.find((station) => station.availability?.available === false);
  const failed = page.edits.get(flow.workflow_id)?.error;
  const canStart = flow.stations.length >= 2 && !absent && !failed;
  const startReason = failed ? uiText.text("workflows.save.failed") : absent ? absent.availability?.reason ?? "" : uiText.text("workflows.run.need-two");
  const head = `<div class="wf-section__head"><h2>${esc(uiText.text("workflows.run.heading"))}</h2><span class="wf-muted">${esc(ui.runsTotal ? uiText.text("workflows.list.run-count", { count: ui.runsTotal }) : "")}</span>`
    + `<button class="mw-btn mw-btn--primary" type="button" data-wf-action="start"${canStart ? "" : ` disabled title="${esc(startReason)}"`}>${ico("play")}<span>${esc(uiText.text("workflows.run.start"))}</span></button></div>`;
  if (!ui.instances.length) {
    return head + `<p class="wf-muted wf-runs-empty">${esc(absent ? uiText.text("workflows.run.restore-first") : canStart ? uiText.text("workflows.run.none-yet", { plugin: label(page, flow.stations[0]!) }) : uiText.text("workflows.run.arrange-first"))}</p>`;
  }
  return head + '<div class="wf-runs">' + ui.instances.map((run) => {
    const status = runStatus(page, run);
    // A run that went to its end or was ended steps back; its row still opens it.
    return `<button type="button" class="wf-run-row" data-wf-open-instance="${esc(run.instance_id)}"${run.status === "active" ? "" : " data-dimmed"}><span class="wf-run-row__title">${esc(run.title || uiText.text("workflows.flow.untitled"))}</span>`
      + `<span class="mw-status mw-status--${status.tone} mw-status--plain" data-mw-state="${status.state}">${esc(status.text)}</span><span class="wf-muted">${esc(when(run.updated_at))}</span></button>`;
  }).join("") + "</div>" + (ui.runsCursor ? moreHtml("more-runs") : "");
}

function returnHtml(page: WorkflowsPage) {
  const { ui } = page;
  if (!ui.returnTo) return "";
  return `<button class="mw-btn mw-btn--ghost wf-return" type="button" data-wf-action="return-to-run">${ico("back")}<span>${esc(uiText.text("workflows.return.back", { title: ui.returnTo.title }))}</span></button>`;
}

function paletteHtml(page: WorkflowsPage) {
  const { ui } = page;
  const joinable = ui.stations.filter((info) => info.supported), others = ui.stations.filter((info) => !info.supported);
  return joinable.map((info) => `<button type="button" class="wf-chip" draggable="true" data-wf-plugin="${esc(info.plugin)}" data-wf-action="append" title="${esc(uiText.text("workflows.palette.chip-hint"))}">${ico(info.icon)}<span>${esc(info.label)}</span></button>`).join("")
    + `<button type="button" class="wf-chip wf-chip--action" data-wf-action="add-step" title="${esc(uiText.text("workflows.palette.action-hint"))}">${ico("zap")}<span>${esc(uiText.text("workflows.palette.add-action"))}</span></button>`
    + (others.length ? `<span class="wf-palette__others" title="${globalThis.format.list(others.map((info) => info.label))}">${esc(uiText.text("workflows.palette.others", { count: others.length }))}</span>` : "");
}

export function drawFlow(page: WorkflowsPage) {
  const { ui, view } = page;
  const flow = ui.workflow;
  if (!flow) return;
  emitCtx(page);
  const current = view.querySelector<HTMLElement>(".wf-editor");
  // The editor drawn for this workflow keeps its save line (and its controller); only its contents are brought up to date.
  if (current && current.dataset.id === flow.workflow_id) { patchFlowRow(page, current); return; }
  view.innerHTML = `<article class="wf-editor" data-id="${esc(flow.workflow_id)}">`
    + `<header class="plugin-stage-detail-bar wf-editor__bar"><button class="plugin-stage-back" type="button" data-wf-action="back" aria-label="${esc(uiText.text("workflows.editor.back"))}" title="${esc(uiText.text("workflows.editor.back"))}">${ico("chevron-right")}</button>`
    + `<input class="mw-input wf-title-input" data-wf-title data-inline-title placeholder="${esc(uiText.text("workflows.flow.untitled"))}" value="${esc(flow.title)}" aria-label="${esc(uiText.text("workflows.editor.name"))}">`
    + `<span class="wf-return-slot" data-wf-return>${returnHtml(page)}</span>`
    + '<span class="wf-save-state" data-wf-save-state data-state="idle" aria-live="polite"></span>'
    + `<button class="mw-btn mw-btn--ghost wf-danger" type="button" data-wf-action="delete">${ico("trash")}<span>${esc(uiText.text("workflows.editor.delete"))}</span></button></header>`
    + '<div class="wf-editor__scroll">'
    + `<section class="wf-section"><h2>${esc(uiText.text("workflows.chain.heading"))}</h2><p class="wf-hint">${esc(uiText.text("workflows.chain.hint"))}</p>`
    + `<div class="wf-chain${flow.stations.length ? "" : " is-empty"}" data-wf-chain${flow.stations.length ? ' role="list"' : ""} aria-label="${esc(uiText.text("workflows.chain.label"))}">${chainBody(page, flow)}</div>`
    + `<div class="wf-issues-slot" data-wf-issues>${faultHtml(page, flow)}</div>`
    + `<div class="wf-palette" aria-label="${esc(uiText.text("workflows.palette.label"))}"><span class="wf-palette__label">${esc(uiText.text("workflows.palette.plugins"))}</span>${paletteHtml(page)}</div></section>`
    + `<section class="wf-section" data-wf-runs>${runsHtml(page, flow)}</section></div></article>`;
  arrive(view.querySelector<HTMLElement>(".wf-editor"));
  watchSave(page);
}

function patchFlowRow(page: WorkflowsPage, editor: HTMLElement) {
  const flow = page.ui.workflow!;
  const title = editor.querySelector<HTMLInputElement>("[data-wf-title]");
  if (title && document.activeElement !== title && title.value !== flow.title) title.value = flow.title;
  required(editor, "[data-wf-return]").innerHTML = returnHtml(page);
  patchChain(page, required(editor, "[data-wf-chain]"));
  const issues = required(editor, "[data-wf-issues]");
  const hadIssues = Boolean(issues.firstElementChild);
  issues.innerHTML = faultHtml(page, flow);
  if (!hadIssues && issues.firstElementChild) settleMotion(issues.firstElementChild);
  required(editor, "[data-wf-runs]").innerHTML = runsHtml(page, flow);
}

/** Draws the chain again and moves what was there to where it now stands. */
function patchChain(page: WorkflowsPage, chainEl: HTMLElement) {
  const flow = page.ui.workflow!;
  const before = new Map<string, DOMRect>();
  for (const node of chainEl.querySelectorAll<HTMLElement>("[data-station-id]")) before.set(node.dataset.stationId!, node.getBoundingClientRect());
  const links = new Map<string, string>();
  for (const node of chainEl.querySelectorAll<HTMLElement>("[data-link-key]")) links.set(node.dataset.linkKey!, node.dataset.kind + ":" + node.dataset.ready);
  const focused = document.activeElement?.closest<HTMLElement>("[data-station-id]");
  const focusId = page.focusNext || (focused && chainEl.contains(focused) ? focused.dataset.stationId : null);
  page.focusNext = null;
  const empty = !flow.stations.length;
  chainEl.classList.toggle("is-empty", empty);
  if (empty) chainEl.removeAttribute("role"); else chainEl.setAttribute("role", "list");
  chainEl.innerHTML = chainBody(page, flow);
  let arrived: HTMLElement | null = null;
  for (const node of chainEl.querySelectorAll<HTMLElement>("[data-station-id]")) {
    const was = before.get(node.dataset.stationId!);
    if (!was) {
      arrived = node;
      motion(node, [{ opacity: 0, transform: "scale(.88)" }, { opacity: 1, transform: "none" }], { duration: MOVE });
      continue;
    }
    const dx = was.left - node.getBoundingClientRect().left;
    if (Math.abs(dx) > 1) motion(node, [{ transform: `translateX(${dx}px)` }, { transform: "none" }], { duration: MOVE });
  }
  for (const node of chainEl.querySelectorAll<HTMLElement>("[data-link-key]")) {
    const was = links.get(node.dataset.linkKey!);
    const now = node.dataset.kind + ":" + node.dataset.ready;
    if (was === undefined) motion(node, [{ opacity: 0 }, { opacity: 1 }], { duration: HOVER, delay: STAGGER, fill: "backwards" });
    else if (was !== now) motion(node.querySelector(".wf-link__pill"), [{ transform: "scale(.86)", opacity: 0.4 }, { transform: "none", opacity: 1 }], { duration: MOVE });
  }
  if (arrived) (arrived as HTMLElement).scrollIntoView({ block: "nearest", inline: "nearest", behavior: calm() ? "auto" : "smooth" });
  if (focusId) chainEl.querySelector<HTMLElement>(`[data-station-id="${CSS.escape(focusId)}"]`)?.focus({ preventScroll: true });
}

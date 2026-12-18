import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { required } from "./dom.js";
import { drawFlow } from "./flow.js";
import { drawList } from "./list.js";
import type { WorkflowsPage } from "./page.js";
import { checkReady } from "./link.js";
import { drawRun } from "./run.js";
import { adoptFlow, flushSave, unwatchSave } from "./save.js";
import { settle } from "./refresh.js";
import { stateKey } from "./state.js";
import type { Flow, FlowAnswer, ListAnswer, RunAnswer, RunsAnswer, Ui } from "./types.js";

const uiText = globalThis.t;

/** How many rows the page asks for at a time; the server's default serves other callers. */
const PAGE_SIZE = 50;
const pageQuery = (size: number, cursor?: string | null) => `?page_size=${size}` + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");

export type Mode = "list" | "workflow" | "instance";

/** The place the person was in, kept for this tab so a reload comes back to it. */
export function remember(page: WorkflowsPage) {
  const { ui } = page;
  try { sessionStorage.setItem(stateKey(page), JSON.stringify({ workflow: ui.workflow?.workflow_id || null, instance: ui.instance?.instance_id || null, step: ui.step })); } catch { /* A tab that cannot keep it simply opens on the list. */ }
}

export function recalled(page: WorkflowsPage): { workflow?: string | null; instance?: string | null; step?: number } | null {
  try { return JSON.parse(sessionStorage.getItem(stateKey(page)) || "null"); } catch { return null; }
}

/** What the Assistant is told this page shows: the open workflow, or the one a run belongs to. */
export function emitCtx(page: WorkflowsPage) {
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

/** The text model came or went: the list, the open page and an open link read it again. */
export function onModelReady(page: WorkflowsPage) {
  const { ui, root } = page;
  return readList(page).then((answer) => {
    adoptList(page, answer);
    if (root.dataset.wfMode === "instance") drawRun(page); else if (root.dataset.wfMode === "workflow") drawFlow(page);
    if (ui.openLink !== null) checkReady(page, ui.openLink);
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

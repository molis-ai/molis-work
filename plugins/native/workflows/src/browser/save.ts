import { isAbort, stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import type { AutosaveState } from "@molis-ai/molis-work-plugin-sdk/page-globals";
import type { WorkflowLink } from "../model.js";
import { HOVER, copy, motion, uid } from "./dom.js";
import { drawFlow } from "./flow.js";
import { drawList } from "./list.js";
import { emitCtx, showFlow } from "./nav.js";
import { settle } from "./refresh.js";
import type { WorkflowsPage } from "./page.js";
import { DEFAULT_BODY_TOKEN, usesBriefPreset } from "../template-fields.js";
import { insertStn, moveStation, removeStn } from "./chain.js";
import { label, stateKey, stnMeta } from "./state.js";
import { toast } from "./toast.js";
import type { Chain, Edit, Flow, Patch, SaveAnswer } from "./types.js";

const uiText = globalThis.t;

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
export function adoptFlow(page: WorkflowsPage, row: Flow): Flow {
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
export function unwatchSave(page: WorkflowsPage) {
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

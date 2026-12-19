import { scheduleRows } from "./workbench.js";
import { detailOf } from "./dom.js";
import { keepReschedule, settleReschedule } from "./reschedule.js";
import type { SchedulePage } from "./page.js";
import type { RowKind } from "./types.js";
import { post } from "./request.js";

const uiText = globalThis.t;

const expand = ({ workbench: shell }: SchedulePage, expanded: boolean) => {
  const workspace = shell.querySelector<HTMLElement>("[data-schedule-stage-workspace]");
  shell.dataset.expanded = expanded ? "true" : "false";
  if (workspace) workspace.hidden = !expanded;
};

/** The task on screen, for the Assistant and the placement bar (a conversation task is what the Assistant can read). */
function publishContext(page: SchedulePage, taskId: string | null): void {
  const { workbench } = page;
  const context: { plugin_id: string; surface_title: string; object?: { kind: string; id: string; title: string } } = { plugin_id: page.host.pluginId, surface_title: uiText.text("schedule.directory.name") };
  if (taskId) context.object = { kind: "schedule_task", id: taskId, title: detailOf(workbench, taskId)?.querySelector("h1")?.textContent?.trim() ?? "" };
  workbench.setAttribute("data-assistant-context", JSON.stringify(context));
}

/** No row is selected and no detail shown; the new/edit form is put away too. */
function clearSelection(page: SchedulePage): void {
  const { workbench, list } = page;
  list.querySelectorAll<HTMLElement>("[data-schedule-row]").forEach(row => {
    row.classList.remove("is-selected"); row.setAttribute("aria-selected", "false"); row.tabIndex = -1;
  });
  workbench.querySelectorAll<HTMLElement>("[data-schedule-detail]").forEach(detail => { detail.hidden = true; });
  const empty = workbench.querySelector<HTMLElement>("[data-schedule-detail-empty]");
  if (empty) empty.hidden = true;
  page.pane.hidden = true;
}

/** Nothing is open: the list is shown without a selected row. */
export function collapse(page: SchedulePage): void {
  publishContext(page, null);
  expand(page, false);
  clearSelection(page);
}

/** The new/edit form takes the detail pane: no row is selected while it is on show. */
export function showForm(page: SchedulePage): void {
  publishContext(page, null);
  clearSelection(page);
  page.pane.hidden = false;
  expand(page, true);
}

/** Puts the form away and shows what it replaced: the task it edited, or nothing. */
export function closeForm(page: SchedulePage, taskId: string | null): void {
  if (taskId) select(page, taskId, "task"); else collapse(page);
}

/** Opens one row's detail; the person opening a task also marks it read (best effort), a redraw of what is open does not. */
export function select(page: SchedulePage, id: string | null | undefined, kind: RowKind, markRead = true): void {
  if (!id) { collapse(page); return; }
  const { workbench, list, host } = page;
  list.querySelectorAll<HTMLElement>("[data-schedule-row]").forEach(row => {
    const selected = kind === "task" ? row.dataset.scheduleTaskId === id : row.dataset.scheduleJobId === id;
    row.classList.toggle("is-selected", selected); row.setAttribute("aria-selected", String(selected)); row.tabIndex = selected ? 0 : -1;
  });
  workbench.querySelectorAll<HTMLElement>("[data-schedule-detail]").forEach(detail => { detail.hidden = detail.dataset.scheduleDetail !== id; });
  if (kind === "job") settleReschedule(detailOf(workbench, id));
  const empty = workbench.querySelector<HTMLElement>("[data-schedule-detail-empty]");
  if (empty) empty.hidden = true;
  page.pane.hidden = true;
  expand(page, true);
  publishContext(page, kind === "task" ? id : null);
  // Marking a task read is a courtesy: when it does not go through, nothing the person did is lost.
  if (kind === "task" && markRead) void post(host, "/tasks/" + encodeURIComponent(id) + "/open", {}, "", page.scope).catch(() => undefined);
}

/** What is open on the page: a row (by its kind and id), the new/edit form, or nothing. */
export function openNow(page: SchedulePage): { readonly id?: string; readonly kind: RowKind | "form" | "none" } {
  if (!page.pane.hidden) return { kind: "form" };
  const row = page.list.querySelector<HTMLElement>("[data-schedule-row].is-selected");
  if (!row) return { kind: "none" };
  return row.dataset.scheduleKind === "task" ? { id: row.dataset.scheduleTaskId, kind: "task" } : { id: row.dataset.scheduleJobId, kind: "job" };
}

/**
 * Reads the page again and swaps the list and the details in place, then opens `openId` (or none). When the person opened something
 * else while the page was read, that stays open instead: a late answer does not take their choice away. With `preserveConfirmation`
 * a failure is thrown to the caller (a dialog keeps its review on show); otherwise it is a toast. Without `markRead` (a redraw the
 * person did not ask for), the task opened again is not marked read.
 *
 * Reads are numbered: one started later (the person's change while a background read was under way, or the other way round) is
 * newer than any answer of an earlier one, so an earlier read that answers after it draws nothing and ends as the later one does.
 */
export function refreshStage(page: SchedulePage, openId?: string, kind: RowKind = "task", preserveConfirmation = false, markRead = true, signal?: AbortSignal, defer?: () => boolean): Promise<boolean> {
  const turn = ++page.refreshing;
  const next = drawStage(page, turn, openId, kind, preserveConfirmation, markRead, signal, defer);
  page.latestRefresh = next;
  return next;
}

/** What a read the page has gone past ends with: the later read's outcome, said the way this read's caller asked for. */
async function superseded(page: SchedulePage, preserveConfirmation: boolean): Promise<boolean> {
  const drawn = await page.latestRefresh!.catch(() => false);
  if (!drawn && preserveConfirmation) throw new Error(uiText.text("schedule.error.refresh"));
  return drawn;
}

async function drawStage(page: SchedulePage, turn: number, openId: string | undefined, kind: RowKind, preserveConfirmation: boolean, markRead: boolean, signal?: AbortSignal, defer?: () => boolean): Promise<boolean> {
  const { list, workbench, host } = page;
  try {
    const asked = openNow(page);
    // A directory jump can extend the list while a refresh is in flight. Keep the old rows on screen
    // until the update covers the new range, including the detail the person just opened.
    const extent = () => page.extended ? list.querySelectorAll("[data-schedule-row]").length : 0;
    let shown, answer;
    do {
      shown = extent();
      answer = await host.view.readData({ ...shown ? { input: { page_size: String(shown) } } : {}, ...signal ? { signal } : {} });
      if (turn !== page.refreshing) return superseded(page, preserveConfirmation);
      if (signal?.aborted || !page.scope.alive || defer?.()) return false;
    } while (extent() > shown);
    const scrollTop = list.scrollTop;
    const { list: nextList, workspace: nextWorkspace } = scheduleRows(answer, host.pluginId);
    const now = openNow(page), moved = now.kind !== asked.kind || now.id !== asked.id;
    const workspace = workbench.querySelector("[data-schedule-stage-workspace]");
    if (!workspace) throw new Error(uiText.text("schedule.error.refresh"));

    const chrome = list.querySelector(".plugin-stage-chrome");
    const incoming = [...nextList.childNodes];
    list.replaceChildren(...(chrome ? [chrome, ...incoming] : incoming));
    const empty = workspace.querySelector("[data-schedule-detail-empty]");
    const target = moved ? now : { id: openId, kind: openId ? kind : "none" as const };
    keepReschedule(workspace, nextWorkspace);
    workspace.querySelectorAll("[data-schedule-detail]").forEach(detail => detail.remove());
    nextWorkspace.querySelectorAll("[data-schedule-detail]").forEach(detail => { if (empty) workspace.insertBefore(detail, empty); else workspace.append(detail); });
    list.scrollTop = scrollTop;
    // What was to be opened may be gone from the new page (deleted meanwhile, while a later read took an earlier one's place): nothing is open then.
    if ((target.kind === "task" || target.kind === "job") && target.id && detailOf(workspace, target.id)) select(page, target.id, target.kind, markRead);
    else if (target.kind === "task" || target.kind === "job") collapse(page);
    else if (target.kind === "none") collapse(page);
    return true;
  } catch (error) {
    if (signal?.aborted || !page.scope.alive) return false;
    // A read that failed after a later one began says nothing of its own: the later read draws the page, or says it could not.
    if (turn !== page.refreshing) return superseded(page, preserveConfirmation);
    if (preserveConfirmation) throw error;
    page.failure(error, uiText.text("schedule.error.refresh"), { retry: () => void refreshStage(page, openId, kind, false, false) });
    return false;
  }
}

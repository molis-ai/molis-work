import { isAbort, motionDuration } from "@molis-ai/molis-work-plugin-sdk/browser";
import { iconSvg } from "./dom.js";
import { undoOf } from "./page.js";
import type { ItemPayload, TodoPage } from "./types.js";

const uiText = globalThis.t;

const still = () => document.documentElement.hasAttribute("data-craft-still") || matchMedia("(prefers-reduced-motion: reduce)").matches;
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/** The animations under `box` have run (or were cut short); a stuck one does not hold the list. */
async function settled(box: Element): Promise<void> {
  const motions = box.getAnimations({ subtree: true }).map(motion => motion.finished.then(() => undefined, () => undefined));
  if (motions.length) await Promise.race([Promise.all(motions), pause(motionDuration() * 3)]);
}

/**
 * Ticking a todo done (or back open) from its row (UXP-21, the checklist rhythm in batches/91b.md「各表面要借鉴的微交互」):
 * the mark answers at once; once Todo has the change, the row leaves a view it no longer answers and its neighbours close up,
 * the keyboard moves to the row that took its place, and the counts follow the rows. If Todo refuses, the row is put back as it
 * was, says so, and can be ticked again.
 */
export function installComplete(page: TodoPage): void {
  const { el, state } = page;
  const inFlight = new Set<string>();

  const paintMark = (row: HTMLElement, done: HTMLButtonElement, title: string, on: boolean, closedBefore: boolean) => {
    done.classList.toggle("is-done", on);
    done.innerHTML = iconSvg(on ? "check" : "circle");
    done.setAttribute("aria-label", uiText.text(on ? "todo.row.reopen" : "todo.row.complete", { title }));
    if (on || closedBefore) row.setAttribute("data-dimmed", ""); else row.removeAttribute("data-dimmed");
    row.dataset.todoStatus = on ? "done" : "open";
  };

  /** The row goes; its neighbours close up; the keyboard stays in the list. */
  const stepOut = async (id: string, row: HTMLElement) => {
    // The tick is seen before the row moves.
    if (!still()) await pause(motionDuration("--dur-arrive", 320));
    if (!row.isConnected) return;
    // Read after the pause: another row may have left meanwhile.
    const all = [...el.rowsEl.querySelectorAll<HTMLElement>("[data-todo-row]")];
    const at = all.indexOf(row);
    const following = all[at + 1] ?? all[at - 1];
    const active = document.activeElement;
    const hadFocus = active instanceof HTMLElement && row.contains(active);
    const onDone = hadFocus && active.matches("[data-todo-done]");
    const group = row.closest<HTMLElement>(".todo-group");
    const lastInGroup = Boolean(group && group.querySelectorAll("[data-todo-row]").length === 1);
    const box = lastInGroup || !group ? el.rowsEl : group;
    const change = () => {
      (lastInGroup && group ? group : row).remove();
      if (group && !lastInGroup) {
        const count = group.querySelector(".todo-group-head .mw-num");
        if (count) count.textContent = String(group.querySelectorAll("[data-todo-row]").length);
      }
      if (!hadFocus) return;
      // The keyboard stays where the person was working: the next row's same control, or the view itself once the list is empty.
      const next = following ? (onDone ? following.querySelector<HTMLElement>("[data-todo-done]") : following)
        : el.bench.querySelector<HTMLElement>('[data-todo-view][aria-pressed="true"]');
      next?.focus({ preventScroll: true });
    };
    if (window.molisReflow && !still()) window.molisReflow(box, change); else change();
    // The counts say what the list now shows, before the list is read again.
    state.items = state.items.filter(item => item.id !== id);
    if (state.counts[state.view]) state.counts[state.view] = state.counts[state.view]! - 1;
    if (state.listTotal) state.listTotal -= 1;
    page.paintListChrome();
    await settled(box);
  };

  page.completeRow = async (id) => {
    const item = state.items.find(entry => entry.id === id);
    const row = el.rowsEl.querySelector<HTMLElement>(`[data-todo-row="${CSS.escape(id)}"]`);
    const done = row?.querySelector<HTMLButtonElement>("[data-todo-done]");
    if (!item || !row || !done || inFlight.has(id)) return;
    inFlight.add(id);
    const finishing = item.status !== "done";
    const closedBefore = item.status === "cancelled" || item.archived_at !== null;
    const status = finishing ? "done" : "open";
    paintMark(row, done, item.title, finishing, closedBefore);
    if (finishing) done.classList.add("is-ticking");
    done.setAttribute("aria-busy", "true");
    try {
      let payload: ItemPayload;
      try {
        payload = await page.request<ItemPayload>("POST", `/items/${encodeURIComponent(id)}/status`, { status });
      } catch (error) {
        // Put back as it was: still a todo, and the same mark ticks it again.
        paintMark(row, done, item.title, !finishing, closedBefore);
        if (!isAbort(error)) {
          page.showFailure(error, uiText.text(finishing ? "todo.error.complete" : "todo.error.reopen", { title: item.title }));
        }
        return;
      }
      if (finishing && !still()) window.molisCraft?.celebrate(done);
      // A done todo leaves every view but 已完成 and a search; one opened again leaves 已完成.
      const leaves = !state.query && (finishing ? state.view !== "closed" : state.view === "closed");
      if (leaves) await stepOut(id, row);
      await page.load();
      if (state.selected?.id === id) await page.openDetail(id, true);
      const title = payload.item.title;
      page.showNote(uiText.text(finishing ? "todo.note.completed" : "todo.note.reopened", { title }), { undo: undoOf(payload) });
    } finally {
      inFlight.delete(id);
      done.classList.remove("is-ticking");
      done.removeAttribute("aria-busy");
    }
  };
}

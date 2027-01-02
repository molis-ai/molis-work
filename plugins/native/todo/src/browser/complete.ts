import { isAbort, isCraftStill, motionDuration, reflow, stepOf, waitForMotion } from "@molis-ai/molis-work-plugin-sdk/browser";
import { completedNote, iconSvg, showAfterChange, undoOf, type ItemPayload, type TodoPage } from "./page.js";

const uiText = globalThis.t;

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

/**
 * Ticking a todo done (or back open) from its row (UXP-21, the checklist rhythm in batches/91b.md「各表面要借鉴的微交互」):
 * the mark answers at once; once Todo has the change, the row leaves a view it no longer answers and its neighbours close up,
 * the keyboard moves to the row that took its place, and the counts follow the rows. If Todo refuses, the row is put back as it
 * was, says so, and can be ticked again.
 */
export function installComplete(page: TodoPage): void {
  const { el, state } = page;
  const inFlight = new Set<string>();
  /** How many ticks were refused so far. */
  let refused = 0;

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
    if (!isCraftStill()) await pause(motionDuration("--dur-arrive", 320));
    // Its neighbours do not move from under a press either. A page that is gone draws nothing, and its press is over.
    const { signal } = page.host.scope;
    await new Promise<void>(resolve => {
      const over = () => { signal.removeEventListener("abort", over); resolve(); };
      signal.addEventListener("abort", over);
      if (signal.aborted) over(); else page.settled(over);
    });
    if (!page.host.scope.alive || !row.isConnected) return;
    // Read after the pause: another row may have left meanwhile.
    const all = [...el.rowsEl.querySelectorAll<HTMLElement>("[data-todo-row]")];
    const at = all.indexOf(row);
    const following = all[at + 1] ?? all[at - 1];
    const active = document.activeElement;
    const hadFocus = active instanceof HTMLElement && row.contains(active);
    const onDone = hadFocus && active.matches("[data-todo-done]");
    const group = row.closest<HTMLElement>(".todo-group:not([data-todo-closed])");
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
    reflow(box, change);
    // The counts say what the list now shows, before the list is read again.
    if (state.items.some(item => item.id === id)) {
      state.items = state.items.filter(item => item.id !== id);
      if (state.counts[state.view]) state.counts[state.view] = state.counts[state.view]! - 1;
      if (state.listTotal) state.listTotal -= 1;
    }
    page.paintListChrome();
    if (state.picked.has(id)) page.paintPicks();
    await waitForMotion(box);
    if (!page.host.scope.alive) return;
  };

  page.completeRow = async (id) => {
    const item = page.rowOf(id);
    const row = el.rowsEl.querySelector<HTMLElement>(`[data-todo-row="${CSS.escape(id)}"]`);
    const done = row?.querySelector<HTMLButtonElement>("[data-todo-done]");
    if (!page.host.scope.alive || !item || !row || !done || inFlight.has(id)) return;
    inFlight.add(id);
    const finishing = item.status !== "done";
    const closedBefore = item.status === "cancelled" || item.archived_at !== null;
    const status = finishing ? "done" : "open", refusedBefore = refused;
    paintMark(row, done, item.title, finishing, closedBefore);
    done.setAttribute("aria-busy", "true");
    try {
      let payload: ItemPayload;
      try {
        payload = await page.request<ItemPayload>("POST", `/items/${encodeURIComponent(id)}/status`, { status });
      } catch (error) {
        // Put back as it was: still a todo, and the same mark ticks it again.
        if (page.host.scope.alive) paintMark(row, done, item.title, !finishing, closedBefore);
        if (page.host.scope.alive && !isAbort(error)) {
          refused++;
          // Only a refusal says the todo is as it was; without an answer it may have changed.
          page.showFailure(error, stepOf(error) === "check_result" ? "" : uiText.text(finishing ? "todo.error.complete" : "todo.error.reopen", { title: item.title }));
        }
        return;
      }
      if (!page.host.scope.alive) return;
      if (finishing && !isCraftStill()) window.molisCraft?.celebrate(done);
      // A done todo leaves every view but 已完成 and a search; one opened again leaves 已完成.
      const leaves = !state.query && (finishing ? state.view !== "closed" : state.view === "closed" || row.closest("[data-todo-closed]") !== null);
      if (leaves) await stepOut(id, row);
      else {
        // A search keeps the row. Its next click must use the confirmed status even if reloading fails.
        const index = state.items.findIndex(entry => entry.id === id && entry.revision === item.revision);
        if (index >= 0) state.items[index] = { ...state.items[index]!, status: payload.item.status };
      }
      if (!page.host.scope.alive) return;
      const result = finishing ? completedNote(payload) : uiText.text("todo.note.reopened", { title: payload.item.title });
      // A refused tick on another row must remain visible if this read finishes later.
      await showAfterChange(page, result, undoOf(payload), [id], () => refused === refusedBefore);
    } finally {
      inFlight.delete(id);
      done.removeAttribute("aria-busy");
    }
  };
}

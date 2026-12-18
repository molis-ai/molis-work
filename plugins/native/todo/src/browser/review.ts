import type { TodoBatch } from "../contract.js";
import { arrive, make } from "./dom.js";
import { readTodoPages } from "./request.js";
import { renderBatchSection } from "./review-cards.js";
import type { TodoPage } from "./types.js";

const uiText = globalThis.t;

/** Organizing results waiting for the person: each candidate with its evidence, what applying it would do, and the choices to make. */
export function installReview(page: TodoPage): void {
  const { el, state } = page;
  page.renderReview = () => {
    el.reviewEl.replaceChildren();
    if (!state.batches.length) {
      const none = make("div", "mw-empty");
      none.append(make("strong", "", uiText.text("todo.review.none-title")), make("p", "", uiText.text("todo.review.none-text")));
      el.reviewEl.append(none);
      return;
    }
    for (const batch of state.batches) el.reviewEl.append(renderBatchSection(page, batch));
    if (state.focusBatch) {
      const target = el.reviewEl.querySelector<HTMLElement>(`[data-todo-batch-review="${CSS.escape(state.focusBatch)}"]`);
      if (target) { target.scrollIntoView({ block: "start" }); arrive(target); }
      state.focusBatch = "";
    }
  };
  page.loadBatches = async (signal) => {
    const seq = ++state.batchSeq;
    const batches = await readTodoPages<TodoBatch>(page.request, "/organize", signal);
    if (seq !== state.batchSeq || signal?.aborted) return;
    const redraw = !signal || state.focusBatch || JSON.stringify(batches) !== JSON.stringify(state.batches);
    state.batches = batches;
    const waiting = state.batches.reduce((sum, batch) => sum + batch.candidates.filter((candidate) => !candidate.decision).length, 0);
    el.reviewToggle.hidden = !state.batches.length && state.view !== "review";
    el.reviewToggle.textContent = (el.reviewToggle.dataset.todoViewLabel ?? "") + (waiting ? ` ${waiting}` : "");
    if (state.view === "review" && redraw) page.renderReview();
  };
}


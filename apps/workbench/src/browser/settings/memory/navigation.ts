import type { MemoryPage } from "./page.js";
import { readText } from "./labels.js";

export const unread = () => readText("workbench.settings-memory.reading-did-not-finish-reload-try-again");

export function paintSelection({ root, part, state }: MemoryPage) {
  const { selected, batchPositions, busy, reading } = state;
  // Nothing chosen: no greyed batch buttons to wonder about (POLISH-32); they appear with the first choice.
  part("batch").hidden = Boolean(state.session) || !selected.size;
  part("selection-reset").disabled = !selected.size || busy;
  part("selected").textContent = readText("workbench.settings-memory.selected") + " " + selected.size;
  root.querySelectorAll<HTMLElement>("[data-memory-selection-index]").forEach((node) => {
    const id = node.closest<HTMLElement>("[data-memory-id]")!.dataset.memoryId!;
    const index = selected.has(id) ? [...selected.keys()].indexOf(id) + 1 : batchPositions.get(id);
    node.hidden = !index;
    node.textContent = index ? readText("workbench.settings-memory.batch-item-index", { n: index }) : "";
  });
  root.querySelectorAll<HTMLButtonElement>("[data-memory-batch-action]").forEach((node) => {
    node.disabled = !selected.size || busy || reading;
  });
}

export function paintNavigation(page: MemoryPage) {
  const {
    part,
    state: { data, reading, readFailed, previous },
  } = page;
  paintSelection(page);
  part("list").setAttribute("aria-busy", String(reading));
  part("list").inert = reading || readFailed;
  part("previous").disabled = reading || readFailed || !previous.length;
  const next = part("next");
  next.disabled = reading || readFailed || !data?.cursor || data.exhausted;
  // One page only: no page turning to show (POLISH-30). 重新读取 and the count stay.
  part("previous").hidden = next.hidden =
    !reading && !readFailed && !!data && !previous.length && (!data.cursor || data.exhausted);
  next.textContent = readText(
    data && !data.items.length && !data.exhausted
      ? "workbench.settings-memory.continue-searching"
      : "workbench.settings-memory.next-page",
  );
  part("reload").disabled = reading;
  part("page-status").textContent = reading
    ? readText("workbench.settings-memory.loading")
    : readFailed
      ? unread()
      : !data
        ? ""
        : readText("workbench.settings-memory.shown-page") +
          " " +
          data.items.length +
          " · " +
          readText(
            data.exhausted
              ? "workbench.settings-memory.search-complete"
              : "workbench.settings-memory.search-not-finished-continue-check-more-memories",
          );
}

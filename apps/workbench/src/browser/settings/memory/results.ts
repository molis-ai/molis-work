import type {
  MemoryBatchResult,
  MemoryClearResult,
  MemorySessionClearItem,
  MemoryImportResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import { readText } from "./labels.js";
import { el, toast, type MemoryPage } from "./page.js";

const BATCH_STATES = {
  completed: "workbench.settings-memory.done",
  "already-absent": "workbench.settings-memory.removed",
  conflict: "workbench.settings-memory.version-conflicts",
  "not-executed": "workbench.settings-memory.not-run-yet",
  unknown: "workbench.settings-memory.outcome-unknown",
};
export function paintSessionResults({ part }: MemoryPage, items: MemorySessionClearItem[]) {
  const list = part("batch-results");
  list.replaceChildren();
  list.hidden = !items.length;
  for (const [index, item] of items.entries()) {
    const row = el(
      "li",
      "settings-muted",
      readText("workbench.settings-memory.batch-item-index", { n: index + 1 }) +
        " · " +
        readText(
          item.kind === "memory-candidate"
            ? "workbench.settings-memory.pending-candidate"
            : "workbench.settings-memory.saved-memory",
        ) +
        " · " +
        readText(BATCH_STATES[item.outcome]) +
        " · " +
        readText(
          item.forgetting === "accepted"
            ? "workbench.settings-memory.forgetting-accepted"
            : "workbench.settings-memory.forgetting-not-accepted",
        ) +
        " · " +
        readText(
          item.cleanup === "complete"
            ? "workbench.settings-memory.cleanup-complete"
            : item.cleanup === "pending"
              ? "workbench.settings-memory.cleanup-pending"
              : "workbench.settings-memory.needs-checking",
        ),
    );
    row.dataset.memorySessionItem =
      item.kind + ":" + (item.kind === "memory-candidate" ? item.candidate_id : item.memory_id);
    list.append(row);
  }
}
export function paintBatchResults({ part, state: { batchPositions } }: MemoryPage, items: MemoryBatchResult["items"]) {
  batchPositions.clear();
  items.forEach((item, index) => batchPositions.set(item.memory_id, index + 1));
  const list = part("batch-results");
  list.replaceChildren();
  list.hidden = !items.length;
  for (const [index, item] of items.entries())
    list.append(
      el(
        "li",
        "settings-muted",
        readText("workbench.settings-memory.batch-item-index", { n: index + 1 }) +
          " · " +
          readText(
            BATCH_STATES[item.outcome] ? BATCH_STATES[item.outcome] : "workbench.settings-memory.needs-checking",
          ) +
          (item.cleanup === "needs-reconcile" ? " · " + readText("workbench.settings-memory.needs-checking") : ""),
      ),
    );
}

export function showImportResult(result: MemoryImportResult) {
  toast(
    readText("workbench.settings-memory.imported-count", { count: result.written }) +
      (result.skipped ? " · " + readText("workbench.settings-memory.skipped-n", { n: result.skipped }) : "") +
      (result.refused ? " · " + readText("workbench.settings-memory.not-imported-n", { n: result.refused }) : ""),
  );
}

export function showClear({ part }: MemoryPage, message: string) {
  const status = part("clear-status");
  status.textContent = message;
  status.hidden = false;
}

export function showClearResult(page: MemoryPage, done: MemoryClearResult) {
  if (done.complete) {
    showClear(page, readText("workbench.settings-memory.clear-done-count", { count: done.removed }));
    toast(page.part("clear-status").textContent!);
  } else {
    const count = (outcome: MemoryClearResult["items"][number]["outcome"]) =>
      done.items.filter((item) => item.outcome === outcome).length;
    showClear(
      page,
      readText("workbench.settings-memory.clear-incomplete-retrying-only-handles-confirmed-memories") +
        " · " +
        readText("workbench.settings-memory.deleted-n", { n: done.removed }) +
        " · " +
        readText("workbench.settings-memory.version-conflicts-n", { n: count("conflict") }) +
        " · " +
        readText("workbench.settings-memory.outcome-unknown-n", { n: count("unknown") }) +
        " · " +
        readText("workbench.settings-memory.not-run-yet-n", { n: count("not-executed") }),
    );
  }
}

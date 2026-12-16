import { dispatch, run } from "./commands.js";
import { readText } from "./labels.js";
import { button, el, type MemoryPage } from "./page.js";
import { restoreCommands } from "./pending.js";

export function paintRetries(page: MemoryPage) {
  const { part, state, api, root, fail } = page;
  const { pendingCommands, operationsCursor } = state;
  part("retries").hidden = !pendingCommands.size && !operationsCursor;
  part("retries").querySelector("h2")!.textContent = readText(
    pendingCommands.size
      ? "workbench.settings-memory.operations-waiting-retry"
      : "workbench.settings-memory.check-original-operations",
  );
  const list = part("retry-list");
  const existing = new Map(
    [...list.querySelectorAll<HTMLElement>("[data-memory-command]")].map((row) => [row.dataset.memoryCommand, row]),
  );
  for (const command of pendingCommands.values()) {
    const retained = existing.get(command.id);
    if (retained) {
      retained.querySelector("strong")!.textContent = command.title;
      retained
        .querySelector("button")!
        .setAttribute(
          "aria-label",
          readText("workbench.settings-memory.retry-operation-named", { title: command.title }),
        );
      existing.delete(command.id);
      continue;
    }
    const row = el("li", "memory-row"),
      copy = el("strong", "memory-row-copy", command.title);
    const retry = button(
      readText("workbench.settings-memory.retry-operation"),
      "mw-btn--secondary",
      readText("workbench.settings-memory.retry-operation-named", { title: command.title }),
    );
    retry.dataset.memoryRetry = "";
    retry.addEventListener("click", () =>
      run(
        page,
        () => dispatch(page, command),
        command.path === "/import" || command.path === "/clear"
          ? undefined
          : "workbench.settings-memory.operation-completed",
      ),
    );
    row.dataset.memoryCommand = command.id;
    row.append(copy, retry);
    list.append(row);
  }
  for (const row of existing.values()) row.remove();
  list.querySelector("[data-memory-more-operations]")?.remove();
  if (operationsCursor) {
    const more = button(readText("workbench.settings-memory.find-more-original-operations"), "mw-btn--secondary");
    more.dataset.memoryMoreOperations = "";
    more.addEventListener("click", async () => {
      more.disabled = true;
      try {
        const result = await api.operations(state.scope, operationsCursor);
        if (root.isConnected) restoreCommands(page, result, false);
      } catch (failure) {
        if (root.isConnected) fail(failure);
      } finally {
        more.disabled = false;
      }
    });
    list.append(more);
  }
}

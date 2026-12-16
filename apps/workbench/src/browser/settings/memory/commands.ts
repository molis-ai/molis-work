import type {
  MemoryBatchResult,
  MemoryChangeResult,
  MemoryClearResult,
  MemoryImportResult,
  MemorySessionClearResult,
  MemoryWriteResult,
} from "@molis-ai/molis-work-contracts/services/memory";
import { readText } from "./labels.js";
import { paintSelection } from "./navigation.js";
import { toast, type MemoryPage } from "./page.js";
import { newCommand, type Decision } from "./pending.js";
import { invalidateRead, load } from "./reading.js";
import { paintBatchResults, paintSessionResults, showClear, showClearResult, showImportResult } from "./results.js";
import type { Command } from "./state.js";

const unfinished = () => readText("workbench.settings-memory.operation-unfinished-continue-original-operation");

// A completed write may offer undo. An incomplete batch can also contain individual successful changes.
async function deliver(page: MemoryPage, command: Command): Promise<{ complete: boolean; undo?: string[] }> {
  const { api, state } = page;
  switch (command.path) {
    case "/import":
      showImportResult(await api.send<MemoryImportResult>(command));
      break;
    case "/batch": {
      const result = await api.send<MemoryBatchResult>(command);
      paintBatchResults(page, result.items);
      return {
        complete: result.complete,
        undo: result.items.flatMap((item) => (item.change_id ? [item.change_id] : [])),
      };
    }
    case "/clear": {
      showClear(page, unfinished());
      if (state.session || command.base) {
        const result = await api.send<MemorySessionClearResult>(command);
        paintSessionResults(page, result.items);
        showClear(
          page,
          readText(
            result.complete
              ? "workbench.settings-memory.session-memory-cleanup-complete"
              : "workbench.settings-memory.clear-incomplete-retrying-only-handles-confirmed-memories",
          ),
        );
        return { complete: result.complete };
      }
      const result = await api.send<MemoryClearResult>(command);
      showClearResult(page, result);
      return { complete: result.complete };
    }
    case "/items": {
      const result = await api.send<MemoryWriteResult>(command);
      if (
        result.change_id &&
        result.memory?.source === "manual" &&
        (result.outcome === "written" || result.outcome === "replaced")
      ) {
        return { complete: true, undo: [result.change_id] };
      }
      break;
    }
    default: {
      const { change } = await api.send<Partial<Pick<MemoryChangeResult, "change">>>(command);
      if (change?.undoable) return { complete: true, undo: [change.change_id] };
    }
  }
  return { complete: true };
}

export async function dispatch(page: MemoryPage, original: Command) {
  const { state, paintRetries } = page;
  const command = state.pendingCommands.get(original.id) || original;
  if (command.removal) {
    state.removing = true;
    state.pendingCommands.set(command.id, command);
    invalidateRead(page);
  }
  try {
    const result = await deliver(page, command);
    if (!result.complete) {
      state.pendingCommands.set(command.id, command);
      if (command.path === "/batch") page.fail(new Error(unfinished()));
    } else {
      state.pendingCommands.delete(command.id);
      state.discovered.delete(command.id);
    }
    paintRetries();
    return result.undo;
  } catch (failure) {
    state.pendingCommands.set(command.id, command);
    paintRetries();
    if (command.path === "/clear") showClear(page, unfinished());
    throw failure;
  } finally {
    if (command.removal) {
      state.removing = false;
      invalidateRead(page);
    }
  }
}

/** Each editor owns its decision. Changing its input is a new operation, retrying the same input is not. */
export function mutation(page: MemoryPage) {
  let previous: { input: string; command: Command } | undefined;
  return (...decision: Decision) => {
    const input = JSON.stringify(decision);
    if (!previous || previous.input !== input || !page.state.pendingCommands.has(previous.command.id)) {
      previous = { input, command: newCommand(page.state.data, decision) };
    }
    return dispatch(page, previous.command);
  };
}

export async function run(page: MemoryPage, work: () => Promise<string[] | void>, message?: string): Promise<void> {
  const { state, fail } = page;
  if (state.busy) return;
  state.busy = true;
  page.part("error").hidden = true;
  try {
    const changes = await work();
    await load(page);
    if (changes?.length && window.molisToast) {
      window.molisToast(message ? readText(message) : readText("workbench.settings-memory.operation-completed"), {
        tone: "success",
        undo: () =>
          run(
            page,
            async () => {
              for (const id of changes) await mutation(page)(`/changes/${encodeURIComponent(id)}/undo`, {});
            },
            "workbench.settings-memory.undo-done",
          ),
      });
    } else if (message) toast(readText(message));
  } catch (failure) {
    if ([...state.pendingCommands.values()].some((command) => command.removal)) await load(page).catch(fail);
    fail(failure);
  } finally {
    state.busy = false;
    paintSelection(page);
  }
}

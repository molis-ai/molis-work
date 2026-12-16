import type {
  MemoryChangeRequest,
  MemoryOperationsPage,
  MemoryWriteRequest,
} from "@molis-ai/molis-work-contracts/services/memory";
import { targetBase } from "./api.js";
import { readText } from "./labels.js";
import type { MemoryPage } from "./page.js";
import type { Command, CommandPath, MemoryData } from "./state.js";

export type Decision =
  | [path: "/change", payload: MemoryChangeRequest]
  | [path: "/items", payload: MemoryWriteRequest]
  | [path: "/import", payload: { scope: string; package: unknown }]
  | [path: `/candidates/${string}/${"accept" | "discard"}`, payload: { expected_version: number; text?: string }]
  | [path: `/changes/${string}/undo`, payload: Record<string, never>];

const actions: Record<string, string> = {
  renew: "workbench.settings-memory.renew-expiry",
  reclassify: "workbench.settings-memory.correct-classification",
  update: "workbench.settings-memory.edit",
  disable: "workbench.settings-memory.switch-off",
  enable: "workbench.settings-memory.switch",
  remove: "workbench.settings-memory.delete",
  move: "workbench.settings-memory.moved",
  restore: "workbench.settings-memory.went-back-earlier-version",
  items: "workbench.settings-memory.add",
  import: "workbench.settings-memory.imported",
  undo: "workbench.settings-memory.undo",
  accept: "workbench.settings-memory.accepted-2",
  discard: "workbench.settings-memory.no",
};

// Preserve the original body and decision id across retries. The HTTP helper still issues a fresh delivery key.
export function newCommand(data: MemoryData | undefined, [path, payload]: Decision, base?: string): Command {
  const action = path === "/change" ? payload.action : path.split("/").at(-1)!;
  const shortTitle = readText(actions[action]);
  const subject =
    action === "remove"
      ? undefined
      : ("text" in payload && payload.text) ||
        data?.items.find((item) => "memory_id" in payload && item.memory_id === payload.memory_id)?.text ||
        data?.candidates?.find((item) => path.startsWith("/candidates/" + encodeURIComponent(item.candidate_id) + "/"))
          ?.text;
  const title = subject
    ? readText("workbench.settings-memory.named-subject", { title: shortTitle, subject })
    : shortTitle;
  const id = crypto.randomUUID();
  return {
    id,
    base,
    path,
    body: JSON.stringify({ ...payload, operation_id: id }),
    title,
    shortTitle,
    removal: action === "remove",
  };
}

export function restoreCommands(
  { state, api, fail, paintRetries }: MemoryPage,
  page: MemoryOperationsPage,
  replace: boolean,
  titles = state.data?.plugin_titles,
) {
  const { pendingCommands, discovered, session } = state;
  if (replace) {
    for (const id of discovered) pendingCommands.delete(id);
    discovered.clear();
  }
  for (const item of page.items) {
    const path: CommandPath = item.kind === "batch" ? "/batch" : item.kind === "remove" ? "/change" : "/clear";
    const input =
      item.kind === "session-clear"
        ? {}
        : item.kind === "scope-clear"
          ? { scope: item.scope }
          : item.batch || item.request;
    const payload = input && { ...input, operation_id: item.operation_id };
    if (item.cleanup === "needs-reconcile" || !payload) {
      fail(new Error(readText("workbench.settings-memory.original-operation-needs-reconciliation-cleanup-unfinished")));
      continue;
    }
    const commandBase = item.kind === "session-clear" ? targetBase(item.target) : undefined;
    const commandProvider = item.kind === "session-clear" ? item.target.provider_id || null : undefined;
    const held =
      item.kind === "session-clear" &&
      [...pendingCommands.values()].find(
        (command) =>
          command.path === path &&
          command.body === JSON.stringify(payload) &&
          (command.base || api.base) === commandBase,
      );
    const id = held ? held.id : item.operation_id;
    const baseTitle = readText(
      item.forgetting === "accepted"
        ? "workbench.settings-memory.forgetting-accepted-continue-cleanup"
        : "workbench.settings-memory.continue-original-memory-operation",
    );
    const ownerName =
      item.kind === "session-clear" && !session && item.target.plugin_id
        ? titles?.[item.target.plugin_id] || item.target.plugin_id
        : "";
    const title = ownerName
      ? readText("workbench.settings-memory.session-retry-owner", { title: baseTitle, owner: ownerName })
      : baseTitle;
    if (!pendingCommands.has(id))
      pendingCommands.set(id, {
        id,
        path,
        ...(commandBase ? { base: commandBase, provider: commandProvider } : {}),
        body: JSON.stringify(payload),
        shortTitle: item.kind === "remove" ? readText("workbench.settings-memory.delete") : undefined,
        title,
        removal: item.kind !== "batch" || item.action === "remove",
      });
    discovered.add(id);
  }
  state.operationsCursor = page.cursor;
  paintRetries();
}

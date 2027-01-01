import type { BackgroundTaskRow } from "@molis-ai/molis-work-contracts/services/mainline";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { attentionStore } from "../attention-store.js";
import { toastFailure } from "../browser-utils.js";
import { openPageDialog } from "../page-dialog.js";
import type { Pane, Tab, TabOps, WorkspaceState } from "./ports.js";

type Ending = { readonly task: BackgroundTaskRow; readonly command: BackgroundTaskRow["commands"][number] };

/**
 * What ends with these tabs: the objects that are open nowhere else, and whose owner says something is under way in them that closing them ends
 * (`BackgroundTaskCommand.role: "end"`). One beside the page or in the other half still shows the same work, so nothing ends with this tab.
 */
export function endingWith(state: Pick<WorkspaceState, "panes" | "side">, closing: readonly Tab[], tasks: readonly BackgroundTaskRow[]): Ending[] {
  const gone = new Set(closing), left = state.panes.flatMap(pane => pane.tabs).filter(tab => !gone.has(tab));
  const elsewhere = (plugin: string, item: string) => left.some(tab => tab.kind === "item" && tab.plugin === plugin && tab.itemId === item)
    || state.side.blocks.some(block => block.kind === "pane" && block.plugin === plugin && block.item === item);
  return tasks.flatMap(task => {
    const { open } = task, command = task.commands.find(one => one.role === "end");
    if (!command || open?.kind !== "item" || open.id === null || elsewhere(open.surface, open.id)) return [];
    return closing.some(tab => tab.kind === "item" && tab.plugin === open.surface && tab.itemId === open.id) ? [{ task, command }] : [];
  });
}

/** The tabs that go when the person closes this one: a plugin's own tab takes its whole group. */
export const closedWith = (ops: Pick<TabOps, "pluginGroup">, pane: Pane, tab: Tab): Tab[] => tab.kind === "plugin" ? ops.pluginGroup(pane, tab.plugin) : [tab];

/** Tabs the person agreed to close, whose work is being stopped: pressed again, they are not asked about again. */
const stopping = new WeakSet<Tab>();

/**
 * The person closes a tab. What is under way in it and is open nowhere else stops with it, so they are asked first (§5.9, 32); with nothing under
 * way the tab just closes. One that could not be stopped stays open: it would go on with nobody seeing it.
 */
export function closeAsked(state: WorkspaceState, ops: Pick<TabOps, "pluginGroup">, host: { route(path: string): string; say?(words: string): void }, pane: Pane | undefined, tab: Tab | undefined, close: () => void): void {
  if (tab && stopping.has(tab)) return;
  const ending = pane && tab ? endingWith(state, closedWith(ops, pane, tab), attentionStore().read().tasks?.tasks ?? []) : [];
  if (!ending.length || !tab) { close(); return; }
  void (async () => {
    const agreed = await openPageDialog({
      title: ending.length === 1 ? t.text("workbench.tab-workspace-menus.close-working", { title: ending[0]!.task.title }) : t.text("workbench.tab-workspace-menus.close-working-many", { count: ending.length }),
      body: t.text("workbench.tab-workspace-menus.close-working-note"), confirmLabel: t.text("workbench.tab-workspace-menus.close-working-confirm"),
    });
    if (agreed !== true) return;
    stopping.add(tab);
    // Stopping waits for what is running to let go, which can take seconds: say so once it is not immediate.
    const slow = setTimeout(() => host.say?.(t.text("common.run-state.stopping")), 300);
    try {
      await Promise.all(ending.map(({ task, command }) => molisWorkRequest(host.route("/api/mainline/tasks/command"), { body: { source: task.source, subject: task.subject, command } })));
    } catch (error) {
      // It may have ended by itself while the person was asked: then there is nothing left to stop, and the tab may close.
      if ((error as { code?: string }).code !== "mainline.task_changed") { toastFailure(error); return; }
    } finally { clearTimeout(slow); stopping.delete(tab); }
    close();
  })();
}

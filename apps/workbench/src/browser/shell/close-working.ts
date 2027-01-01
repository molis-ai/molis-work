import { actionSubjectKey } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BackgroundTaskRow, BackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { attentionStore } from "../attention-store.js";
import { toastFailure } from "../browser-utils.js";
import { pageConfirm } from "../page-dialog.js";
import type { WorkspaceState } from "./ports.js";

/** An object a plugin shows in a tab, or beside the page. */
interface Opened { readonly plugin: string; readonly item: string }
interface Ending { readonly task: BackgroundTaskRow; readonly command: BackgroundTaskRow["commands"][number] }
export interface CloseHost {
  route(path: string): string;
  say?(words: string): void;
  confirm?: typeof pageConfirm;
}

const keyOf = ({ plugin, item }: Opened) => JSON.stringify([plugin, item]);
const openedIn = ({ panes, side }: Pick<WorkspaceState, "panes" | "side">): Opened[] => [
  ...panes.flatMap(pane => pane.tabs).flatMap(({ kind, plugin, itemId }) => kind === "item" && itemId ? [{ plugin, item: itemId }] : []),
  ...side.blocks.flatMap(({ kind, plugin, item }) => kind === "pane" && item ? [{ plugin, item }] : [])];

/**
 * The objects nobody has open any more once this is closed: what the close itself would take away, whichever way it is pressed (a tab, a group, the
 * block beside the page). One that stands in the other half or beside the page is still open.
 */
export function goesWith(state: WorkspaceState, close: (after: WorkspaceState) => unknown): Opened[] {
  const after = structuredClone(state);
  close(after);
  const left = new Set(openedIn(after).map(keyOf));
  return [...new Map(openedIn(state).map(one => [keyOf(one), one])).values()].filter(one => !left.has(keyOf(one)));
}

/** How long a tab waits to hear whether something is under way in it. */
const READ_MS = 3_000;
const readTasks = (host: CloseHost) => molisWorkRequest<BackgroundTasksReadResult>(host.route("/api/mainline/tasks"), { body: {}, signal: AbortSignal.timeout(READ_MS) });
/** The plugins with tasks of their own, by the provider that answers for them; nothing while the page has not been told. */
const providers = () => attentionStore().read().line?.slices?.filter(slice => slice.tasks);

/** What the page was last told of this object, by its own row or by the row of whoever had it done. It is shown for the matter in hand alone, and can be behind: it only counts when nobody can be asked. */
const lastKnown = ({ plugin, item }: Opened): boolean => {
  const { tasks, background_tasks } = attentionStore().read();
  return [...tasks?.tasks ?? [], ...background_tasks?.tasks ?? []].some(({ open, carried_in }) => open?.surface === plugin && open.id === item || carried_in?.plugin_id === plugin && carried_in.id === item);
};

/** What is under way in these, as their owners say now, and what would end it (`BackgroundTaskCommand.role: "end"`). An owner speaks for its own objects only. */
async function underWay(gone: readonly Opened[], host: CloseHost): Promise<Ending[]> {
  const unsaid = (error: unknown) => { if (gone.some(lastKnown)) throw error; return []; };
  let read: BackgroundTasksReadResult;
  try { read = await readTasks(host); } catch (error) { return unsaid(error); }
  const silent = new Set(read.issues.map(({ source }) => source.provider_id));
  if (providers()?.some(({ plugin_uuid, provider_id }) => silent.has(provider_id) && gone.some(({ plugin }) => plugin === plugin_uuid))) unsaid(new Error("The owner of this work did not answer"));
  const keys = new Set(gone.map(keyOf));
  return read.tasks.flatMap(task => {
    const { open, origin } = task, command = task.commands.find(one => one.role === "end");
    return command && open?.kind === "item" && open.id !== null && origin.surface === open.surface && keys.has(keyOf({ plugin: open.surface, item: open.id })) ? [{ task, command }] : [];
  });
}

/** Ends one. What it offers can have changed while the person was asked: what it offers now ends it, and one that offers nothing has come to its end. */
async function end({ task, command }: Ending, host: CloseHost, again = 2): Promise<void> {
  try { await molisWorkRequest(host.route("/api/mainline/tasks/command"), { body: { source: task.source, subject: task.subject, command } }); }
  catch (error) {
    if ((error as { code?: string }).code !== "mainline.task_changed") throw error;
    const read = await readTasks(host), now = read.tasks.find(row => row.source.provider_id === task.source.provider_id && actionSubjectKey(row.subject) === actionSubjectKey(task.subject))?.commands.find(one => one.role === "end");
    if (!now && !read.issues.some(({ source }) => source.provider_id === task.source.provider_id)) return;
    if (!now || !again) throw error;
    await end({ task, command: now }, host, again - 1);
  }
}

/** What is being closed just now, from the press until it is closed or stays: pressed again, it is not asked about again. */
const closing = new Set<string>();

/**
 * The person closes what nobody has open after it (`gone`). What is under way in it stops with it, so they are asked first
 * (specs/slimming-and-unified-permissions §5.9, 32); with nothing under way it just closes. One that could not be stopped, or of which nobody can
 * say any more what the page last saw at work, stays open: it would go on with nobody seeing it. Settles once it is closed or stays.
 */
export function closeAsked(gone: readonly Opened[], host: CloseHost, close: () => void): Promise<void> | undefined {
  const keys = gone.map(keyOf), known = providers();
  if (keys.some(key => closing.has(key))) return undefined;
  if (!gone.length || known && !gone.some(({ plugin }) => known.some(({ plugin_uuid }) => plugin_uuid === plugin))) { close(); return undefined; }
  for (const key of keys) closing.add(key);
  return (async () => {
    const ending = await underWay(gone, host);
    if (ending.length) {
      if (!await (host.confirm ?? pageConfirm)({
        title: ending.length === 1 ? t.text("workbench.tab-workspace-menus.close-working", { title: ending[0]!.task.title }) : t.text("workbench.tab-workspace-menus.close-working-many", { count: ending.length }),
        body: t.text("workbench.tab-workspace-menus.close-working-note"), confirmLabel: t.text("workbench.tab-workspace-menus.close-working-confirm"),
      })) return;
      // Stopping waits for what is running to let go, which can take seconds: say so once it is not immediate.
      const slow = setTimeout(() => host.say?.(t.text("common.run-state.stopping")), 300);
      const failed = (await Promise.allSettled(ending.map(one => end(one, host)))).find(one => one.status === "rejected");
      clearTimeout(slow);
      if (failed) throw failed.reason;
    }
    close();
  })().catch(error => toastFailure(error)).finally(() => { for (const key of keys) closing.delete(key); });
}

import { actionSubjectKey } from "@molis-ai/molis-work-contracts/platform/actions";
import { WORK_LINE_UNDER_WAY_STATES, type BackgroundTaskRow, type BackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { attentionStore, type AttentionRead } from "../attention-store.js";
import { toastFailure } from "../browser-utils.js";
import { pageConfirm } from "../page-dialog.js";
import type { WorkspaceState } from "./ports.js";

/** An object a plugin shows in a tab, or beside the page. */
interface Opened { readonly plugin: string; readonly item: string }
interface Ending { readonly task: BackgroundTaskRow; readonly command: BackgroundTaskRow["commands"][number] }
export interface CloseHost {
  route(path: string): string;
  say?(words: string, failed?: boolean): void;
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
/** The plugins with tasks of their own; nothing while the page has not been told. */
const sources = () => attentionStore().read().line?.slices?.filter(slice => slice.tasks);

/** What these plugins have under way in the whole project, as they say now. Each is asked by itself: one that is slow holds up its own alone. */
async function readTasks(plugins: ReadonlySet<string>, host: CloseHost): Promise<BackgroundTasksReadResult> {
  const signal = AbortSignal.timeout(READ_MS), slices = sources()?.filter(slice => plugins.has(slice.plugin_uuid));
  if (!slices) return molisWorkRequest<BackgroundTasksReadResult>(host.route("/api/mainline/tasks"), { body: {}, signal, readOnly: true });
  const tables = await Promise.all(slices.map(async ({ plugin_uuid, partition_id }) => {
    const { line } = await molisWorkRequest<AttentionRead>(`${host.route("/api/attention")}?${new URLSearchParams({ line_source: plugin_uuid, line_partition: partition_id ?? "", line_at: new Date().toISOString() })}`, { signal });
    if (!line) throw new Error("The tasks were not read");
    return line.table;
  }));
  return { tasks: tables.flatMap(({ tasks }) => tasks), issues: tables.flatMap(({ issues }) => issues) };
}

const ofTask = ({ open, origin }: BackgroundTaskRow): string | undefined => open?.kind === "item" && open.id !== null && origin.surface === open.surface ? keyOf({ plugin: open.surface, item: open.id }) : undefined;
const endOf = (task: BackgroundTaskRow) => task.commands.find(one => one.role === "end");

/**
 * What the page last saw at work in one of these, by its own row or by the row of whoever had it done. It is shown for the matter in hand alone, and
 * can be behind: it only counts when nobody can be asked.
 */
function lastSeen(gone: readonly Opened[]): string | undefined {
  const { tasks, background_tasks } = attentionStore().read(), keys = new Set(gone.map(keyOf)), own = (task: BackgroundTaskRow) => keys.has(ofTask(task) ?? "");
  const handed = ({ carried_in }: BackgroundTaskRow) => carried_in !== undefined && keys.has(keyOf({ plugin: carried_in.plugin_id, item: carried_in.id }));
  return (tasks?.tasks.find(task => own(task) && endOf(task)) ?? [...tasks?.tasks ?? [], ...background_tasks?.tasks ?? []].find(task => WORK_LINE_UNDER_WAY_STATES.includes(task.state) && (own(task) || handed(task))))?.title;
}

/** What is under way in these and what would end it (`BackgroundTaskCommand.role: "end"`), or the name of one the page saw at work of which nobody can say it now. An owner speaks for its own objects only. */
async function underWay(gone: readonly Opened[], host: CloseHost): Promise<Ending[] | string> {
  const unsaid = (of: readonly Opened[]) => lastSeen(of) ?? [];
  let read: BackgroundTasksReadResult;
  try { read = await readTasks(new Set(gone.map(({ plugin }) => plugin)), host); } catch { return unsaid(gone); }
  const keys = new Set(gone.map(keyOf)), rows = read.tasks.filter(task => keys.has(ofTask(task) ?? "")), told = new Set(rows.map(ofTask));
  // A plugin that answered in part has still said what it did say.
  const silent = read.issues.length ? unsaid(gone.filter(one => !told.has(keyOf(one)))) : [];
  return typeof silent === "string" ? silent : rows.flatMap(task => { const command = endOf(task); return command ? [{ task, command }] : []; });
}

/** Ends one. What it offers can have changed while the person was asked: what it offers now ends it, and one that offers nothing has come to its end. */
async function end({ task, command }: Ending, host: CloseHost, again = 2): Promise<void> {
  try { await molisWorkRequest(host.route("/api/mainline/tasks/command"), { body: { source: task.source, subject: task.subject, command } }); }
  catch (error) {
    if ((error as { code?: string }).code !== "mainline.task_changed") throw error;
    // Not read either, what is said is why it could not be ended.
    const read = await readTasks(new Set([task.origin.surface]), host).catch(() => { throw error; }), row = read.tasks.find(one => one.source.provider_id === task.source.provider_id && actionSubjectKey(one.subject) === actionSubjectKey(task.subject)), now = row && endOf(row);
    if (!now && (row || !read.issues.length)) return;
    if (!now || !again) throw error;
    await end({ task, command: now }, host, again - 1);
  }
}

/** What is being closed just now, from the press until it is closed or stays: pressed again, it is not asked about again. */
const closing = new Set<string>();

/**
 * The person closes what nobody has open after it (`going`: as it is when asked). What is under way in it stops with it, so they are asked first
 * (specs/slimming-and-unified-permissions §5.9, 32); with nothing under way it just closes. One that could not be stopped, or of which nobody can
 * say any more what the page last saw at work, stays open: it would go on with nobody seeing it. Settles once it is closed or stays.
 */
export function closeAsked(going: () => readonly Opened[], host: CloseHost, close: () => void): Promise<void> | undefined {
  const gone = going(), keys = gone.map(keyOf), known = sources();
  if (keys.some(key => closing.has(key))) return undefined;
  if (!gone.length || known && !gone.some(({ plugin }) => known.some(({ plugin_uuid }) => plugin_uuid === plugin))) { close(); return undefined; }
  for (const key of keys) closing.add(key);
  return (async () => {
    const ending = await underWay(gone, host);
    if (typeof ending === "string") { host.say?.(t.text("workbench.tab-workspace-menus.close-working-unread", { title: ending }), true); return; }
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
      // Something that came into it meanwhile goes with it too: it was not asked about.
      if (going().some(one => !keys.includes(keyOf(one)))) { for (const key of keys) closing.delete(key); await closeAsked(going, host, close); return; }
    }
    close();
  })().catch(error => toastFailure(error)).finally(() => { for (const key of keys) closing.delete(key); });
}

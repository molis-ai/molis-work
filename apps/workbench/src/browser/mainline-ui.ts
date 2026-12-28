import type { ActionSubject, OpenTarget } from "@molis-ai/molis-work-contracts/platform/actions";
import type { BackgroundTaskRow, Mainline, MainlineCounts, MainlineItemSource } from "@molis-ai/molis-work-contracts/services/mainline";
import { itemDisplayTitle } from "./mainline-names.js";
import { ordersNow } from "@molis-ai/molis-work-contracts/services/work-line";
import type * as sdk from "@molis-ai/molis-work-plugin-sdk/ui";

type Renderers = Pick<typeof sdk, "escapeHtml" | "icon" | "renderAlert" | "renderBadge" | "renderButton" | "renderPopover" | "renderStatusMark" | "t">;

// The former split bundles each included their own SDK, text and state-ring runtime.
// The shell supplies its existing renderer before initializing either workbench surface.
export let escapeHtml: Renderers["escapeHtml"];
export let icon: Renderers["icon"];
export let renderAlert: Renderers["renderAlert"];
export let renderBadge: Renderers["renderBadge"];
export let renderButton: Renderers["renderButton"];
export let renderPopover: Renderers["renderPopover"];
export let renderStatusMark: Renderers["renderStatusMark"];
export let t: Renderers["t"];
export function installRenderers(renderers: Renderers) {
  ({ escapeHtml, icon, renderAlert, renderBadge, renderButton, renderPopover, renderStatusMark, t } = renderers);
}

export interface MainlineResolvedItem {
  readonly item_id: string;
  readonly state: "ok" | "missing" | "denied";
  readonly title: string;
  readonly light: boolean;
  readonly source: ActionSubject | null;
  readonly presentation?: { readonly markup: string; readonly done: boolean };
  readonly plugin_title: string | null;
  readonly open: OpenTarget | null;
}

export interface MainlineSourceView extends MainlineItemSource {
  readonly label: string;
  /** What making one is called, in its plugin's own words. */
  readonly create_title?: string;
}

export interface MainlineViewResponse {
  readonly mainline: Mainline;
  readonly sources: readonly MainlineSourceView[];
  readonly counts: MainlineCounts;
  readonly resolved: Readonly<Record<string, MainlineResolvedItem>>;
  readonly task_items: Readonly<Record<string, { readonly item_id: string; readonly name: string }>>;
  /** The one open item each held or bound object is in, by `kind:id`. */
  readonly subject_items: Readonly<Record<string, string>>;
  /** What the plugins here make from a name alone, straight into an item (`placement.create`). */
  readonly makes: readonly { readonly station: string; readonly label: string; readonly icon: string }[];
}

export interface MainlineContentEntryView {
  readonly made?: true;
  readonly subject: ActionSubject;
  readonly origin: "held" | "related" | "association";
  readonly removable: boolean;
  readonly state: "ok" | "missing" | "denied";
  readonly title: string;
  readonly kind_label: string;
  readonly presentation?: { readonly markup: string; readonly done: boolean };
  readonly plugin_title: string | null;
  readonly open: { readonly surface: string; readonly id: string; readonly title: string } | null;
}

export interface WorkItemSummary {
  readonly item_id: string;
  readonly name: string;
  readonly state: "ok" | "missing" | "denied";
  readonly group_id: string | null;
  readonly completed: boolean;
  readonly waiting: number;
  readonly running: number;
  readonly source: ActionSubject | null;
  readonly light: boolean;
}

export interface WorkItemChangedDetail {
  readonly item_id: string | null;
  readonly item_name: string | null;
  readonly previous_id: string | null;
  readonly first_entry: boolean;
  readonly source: ActionSubject | null;
  readonly other_waiting: number;
  readonly sources: readonly MainlineSourceView[];
  readonly items: readonly WorkItemSummary[];
  readonly task_items: Readonly<Record<string, { readonly item_id: string; readonly name: string }>>;
  /** What is in a matter that waits for another one (`behindAnother`), by `kind:id`. */
  readonly behind: readonly string[];
  /** What is in a matter whose turn has just come: it waits for the person from now on. */
  readonly turned: readonly string[];
}

/** Matters that wait for another one, as the person put them. What is in them does not wait for the person until then, but for the one thing they chose to do first all the same (`chosen`). */
function behindAnother({ mainline, subject_items, task_items }: MainlineViewResponse): { matters: ReadonlySet<string>; chosen?: { key: string; item_id: string } } {
  const { first } = mainline, matters = new Set(ordersNow(mainline).waits.keys()), key = first ? `${first.kind}:${first.id}` : "", item_id = subject_items[key] ?? task_items[key]?.item_id;
  return { matters, ...(item_id !== undefined && matters.has(item_id) ? { chosen: { key, item_id } } : {}) };
}
/** What is in these matters, by `kind:id`. */
export const subjectsIn = ({ subject_items, task_items }: MainlineViewResponse, matters: ReadonlySet<string>): string[] => matters.size
  ? [...Object.entries(subject_items), ...Object.entries(task_items).map(([key, { item_id }]) => [key, item_id] as const)].flatMap(([key, id]) => matters.has(id) ? [key] : []) : [];
export function subjectsBehind(view: MainlineViewResponse): string[] {
  const { matters, chosen } = behindAnother(view);
  return subjectsIn(view, matters).filter(key => key !== chosen?.key);
}
/** The matters whose turn has come since it was read before, each with the one that is done now. */
export function turnedSince(before: Pick<MainlineViewResponse, "mainline">, now: Pick<MainlineViewResponse, "mainline">): { first: string; then: string }[] {
  const { waits } = ordersNow(before.mainline);
  return [...ordersNow(now.mainline).turns].flatMap(([then, first]) => waits.has(then) ? [{ first, then }] : []);
}

export function otherItemsWaitingCount(view: MainlineViewResponse, currentId: string | null): number {
  if (!currentId) return 0;
  let total = 0;
  for (const group of view.mainline.groups) {
    for (const entry of group.items) {
      if (entry.item_id === currentId) continue;
      total += view.counts.items[entry.item_id]?.waiting ?? 0;
    }
  }
  return total;
}

/**
 * The matters as they are counted for the person, from what the bar counts: a question they put off (`quiet`) does not wait for them until its day, and
 * something that stopped for them with no task behind it (`stopped`: a decision, a failed round) does. A matter behind another one waits for nobody yet.
 */
export function countedForPerson(view: MainlineViewResponse, quiet: readonly Pick<BackgroundTaskRow, "subject" | "waiting">[], stopped: readonly ActionSubject[]): MainlineViewResponse {
  const by = new Map<string, number>();
  const count = (subject: ActionSubject, one: number) => { const key = `${subject.kind}:${subject.id}`, id = view.subject_items[key] ?? view.task_items[key]?.item_id; if (id) by.set(id, (by.get(id) ?? 0) + one); };
  for (const { subject, waiting } of quiet) if (waiting) count(subject, -1);
  for (const subject of stopped) count(subject, 1);
  const { matters, chosen } = behindAnother(view);
  for (const id of matters) { const { waiting = 0 } = view.counts.items[id] ?? {}; by.set(id, (chosen?.item_id === id ? Math.min(1, waiting) : 0) - waiting); }
  if (!by.size) return view;
  const changed = (before: { waiting: number; running: number } | undefined, more: number) => ({ waiting: Math.max(0, (before?.waiting ?? 0) + more), running: before?.running ?? 0 });
  return { ...view, counts: { ...view.counts,
    items: { ...view.counts.items, ...Object.fromEntries([...by].map(([id, more]) => [id, changed(view.counts.items[id], more)])) },
    groups: Object.fromEntries(view.mainline.groups.map(group => [group.group_id, changed(view.counts.groups[group.group_id], group.items.reduce((sum, entry) => sum + (by.get(entry.item_id) ?? 0), 0))])) } };
}

export function buildWorkItemSummaries(view: MainlineViewResponse): WorkItemSummary[] {
  const groupOf = new Map<string, string>();
  for (const group of view.mainline.groups) {
    for (const entry of group.items) groupOf.set(entry.item_id, group.group_id);
  }
  const doneSet = new Set(view.mainline.completed);
  return view.mainline.items.map((item) => {
    const res = view.resolved[item.item_id];
    const counts = view.counts.items[item.item_id] ?? { waiting: 0, running: 0 };
    return {
      item_id: item.item_id,
      name: itemDisplayTitle(res, item.name),
      state: res?.state ?? "ok",
      group_id: groupOf.get(item.item_id) ?? null,
      completed: doneSet.has(item.item_id) || Boolean(res?.presentation?.done),
      waiting: counts.waiting,
      running: counts.running,
      source: item.source ?? null,
      light: !item.source,
    };
  });
}

/** Says what was done with 「撤销」 beside it; without the workbench's card, the plain toast. */

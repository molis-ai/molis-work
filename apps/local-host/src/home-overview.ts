import type { HostAuthorizationAccess, HostPluginReach } from "./project-host-ports.js";
import { spaceName } from "./personal-space.js";
import { pageCaller } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, answersModel, isSearchEntriesSource, readsWithout, BACKGROUND_TASK_DONE_STATES, BACKGROUND_TASKS_OUTPUT_TYPE, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext, type ActionSubject, assertCallerCurrent } from "@molis-ai/molis-work-contracts/platform/actions";
import { excludedKnowledgeCards, isOrPart, type ExcludedKnowledgeCard } from "@molis-ai/molis-work-service-knowledge";
import { STATE_RING_FAMILIES, type StateRingState } from "@molis-ai/molis-work-contracts/platform/ui";
import type { OverviewIndexRow, OverviewKind, OverviewOpen, OverviewReadResult, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { Page, PageRequest } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { BackgroundTasksReadResult, HomeBackgroundTaskRow, HomeBackgroundTasksReadResult } from "@molis-ai/molis-work-contracts/services/mainline";
import { toldOnce } from "@molis-ai/molis-work-contracts/services/work-line";
import { installIdentity } from "@molis-ai/molis-work-plugin-runtime";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pluginHomeFor, projectFixtureEntries } from "./home-side.js";
import { isHomePluginStoreRefusal } from "./home-plugin-store.js";
import { pluginReachDirectory } from "./effective-plugin-manifests.js";
import { isAvailableInstallState } from "./installed-release.js";
import { installedManifestMatches } from "./installed-stage-identity.js";
import { ATTENTION_OVERVIEW_SOURCE, attentionOverviewLibrary, partitionOverviewLibraries, runningPartitionPlatformServices } from "./partition-platform-services.js";
import { overviewReach, type OverviewGrant, type OverviewLibrary } from "@molis-ai/molis-work-service-search";
import type { MolisWorkLocalHost } from "./project-host.js";
import { readBackgroundTasks } from "@molis-ai/molis-work-service-mainline";
import { matchingActions } from "./local-host-project-line.js";
import { localOwnerContext } from "./local-web-actions.js";
import { projectStandingOf } from "./project-standing.js";
import { pluginDisplayName } from "./ui-text-provider.js";

/**
 * The Home's two lists across partitions, 「后台任务」 and 「定时运行」, read from the overview index alone (specs/unified-partition-plugins §6.1
 * 「主库摘要表」, V17, batch 108). Every row was written by its plugin with the business write it sums up, in the partition's own library or
 * in the platform's table in the partition's main database; here they are read read-only, the person's own read, and no partition is opened
 * or woken. What the Home keeps itself (when this Host started, what the person was last told about expired runs) is applied on top.
 */

/** A partition as the Home names it. */
export interface HomeOverviewPartition { readonly project_id: string; readonly display_name: string }

/**
 * Where the Home reads: its directory, and which plugins each partition has enabled now (the catalog's judgement, as a project's actions
 * are judged: `MolisWorkLocalHost.projectPluginReach`). A plugin not enabled in a partition contributes nothing there.
 */
export interface HomeOverviewSource {
  readonly home: string;
  readable?(caller: ActionCallContext, candidates: readonly string[]): readonly string[];
  currentReach?(partitionId: string): ((pluginId: string) => boolean | undefined) | undefined;
  reach(partitionId: string): Promise<(pluginId: string) => boolean | undefined>;
  /** Live AI-exclusion check (with `isOrPart` and `sameContent`) when the Host runs knowledge cards. */
  keptFromAi?(partitionId: string, subject: ActionSubject): boolean;
}

/** The Home's source as this Host serves it, or undefined before its catalog is bound. */
export function hostOverviewSource(host: Pick<HostAuthorizationAccess & HostPluginReach, "overviewHome" | "projectPluginReach"> & Partial<Pick<HostAuthorizationAccess & HostPluginReach, "overviewReadable" | "currentProjectPluginReach"> & { readonly search?: { keptFromAi(projectId: string, subject: ActionSubject): boolean } }>): HomeOverviewSource | undefined {
  const home = host.overviewHome();
  return home ? { home, currentReach: host.currentProjectPluginReach?.bind(host), readable: host.overviewReadable?.bind(host), reach: partitionId => host.projectPluginReach(partitionId),
    ...(host.search ? { keptFromAi: (partitionId, subject) => host.search!.keptFromAi(partitionId, subject) } : {}) } : undefined;
}

export const overviewPerson: ActionCallContext = { actor_id: LOCAL_PERSON_ACTOR_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: null, permissions: [] };

/** The Manifests that may write rows of these kinds: shipped plugins, declared per-partition plugins, and active Home-installed packages (read-only, zero wakes). */
function overviewManifests(home: string, kinds: readonly OverviewKind[]): { readonly manifests: Map<string, PluginManifest>; readonly installIds: Map<string, string>; readonly attentionTellsOf: Map<string, readonly string[]> } {
  const manifests = new Map<string, PluginManifest>(), installIds = new Map<string, string>(), attentionTellsOf = new Map<string, readonly string[]>();
  const notifications = kinds.includes("notification");
  const noteAttention = (manifest: PluginManifest) => {
    if (notifications && manifest.attention?.tells_of?.length) attentionTellsOf.set(manifest.plugin_uuid, manifest.attention.tells_of);
  };
  const offer = (manifest: PluginManifest, installId?: string) => {
    noteAttention(manifest);
    if (!manifest.overview_projection?.kinds.some(kind => kinds.includes(kind))) return;
    manifests.set(manifest.plugin_uuid, manifest);
    if (installId) installIds.set(manifest.plugin_uuid, installId);
  };
  try {
    const directory = pluginReachDirectory(home);
    for (const { manifest, record } of directory.values()) {
      if (manifest) noteAttention(manifest);
      if (manifest && (!record || isAvailableInstallState(record) && installedManifestMatches(record, manifest))) offer(manifest, record?.install_id);
    }
    for (const { definition } of projectFixtureEntries(home)) {
      if (!directory.has(definition.manifest.plugin_uuid)) offer(definition.manifest);
    }
  } catch (error) {
    if (!isHomePluginStoreRefusal(error)) throw error;
  }
  return { manifests, installIds, attentionTellsOf };
}

type ProjectedOverview = OverviewReadResult & { readonly manifests: ReadonlyMap<string, PluginManifest>; readonly unavailable?: readonly string[]; readonly refreshing?: readonly string[]; currentPage(page?: PageRequest): Page<OverviewIndexRow> };

/** Optional live recheck hooks for `overviewRowsFor` so mid-read partition deletion or revocation is caught before delivery. */
export interface OverviewRowsOptions {
  /** Synchronous live readable partition IDs consulted on every pass of `OverviewService.read`. */
  readonly readable?: () => readonly string[];
  /** Live partition list checked before the final synchronous membership, grant and index read. */
  readonly recheckPartitions?: () => Promise<readonly HomeOverviewPartition[]>;
}

/**
 * The rows of `kinds` in every partition, as the person may read them, with the Manifest of each row's plugin; null while this Host runs no
 * partition services (a command-line tool). A plugin not enabled in a partition contributes nothing there.
 */
export async function homeOverviewRows(source: HomeOverviewSource, partitions: readonly HomeOverviewPartition[], kinds: readonly OverviewKind[]):
  Promise<ProjectedOverview | null> {
  return overviewRowsFor(source, overviewPerson, partitions, () => [], { kinds });
}


function manifestSubjectKinds(manifest: PluginManifest | undefined): readonly string[] {
  if (!manifest?.actions?.length) return [];
  const kinds = new Set<string>();
  for (const definition of manifest.actions) {
    if (isSearchEntriesSource(definition.action)) {
      for (const entry of definition.action.search_source?.kinds ?? []) kinds.add(entry.kind);
    }
    for (const kind of definition.action.subject_kinds) kinds.add(kind);
  }
  return [...kinds];
}

function overviewExcludedFilter(
  home: string,
  keptFromAi: HomeOverviewSource["keptFromAi"],
  manifests: ReadonlyMap<string, PluginManifest>,
): (row: OverviewIndexRow) => boolean {
  const byPartition = new Map<string, readonly ExcludedKnowledgeCard[]>();
  const kindsByPlugin = new Map<string, readonly string[]>();
  const excludedIn = (partitionId: string): readonly ExcludedKnowledgeCard[] => {
    let entries = byPartition.get(partitionId);
    if (!entries) {
      entries = excludedKnowledgeCards(home, partitionId);
      byPartition.set(partitionId, entries);
    }
    return entries;
  };
  const pluginKinds = (pluginId: string): readonly string[] => {
    let kinds = kindsByPlugin.get(pluginId);
    if (!kinds) {
      kinds = manifestSubjectKinds(manifests.get(pluginId));
      kindsByPlugin.set(pluginId, kinds);
    }
    return kinds;
  };
  return row => {
    const excluded = excludedIn(row.partition_id);
    if (!excluded.length) return false;
    const open = openOf(row);
    const ids = open ? [row.row_id, open.id] : [row.row_id];
    if (row.install_id === ATTENTION_OVERVIEW_SOURCE) {
      const sourcePlugin = stringField(row, "source") ?? open?.surface;
      if (excluded.some(card => isOrPart(row.row_id, card.id)
        || (open !== undefined && isOrPart(open.id, card.id) && (!sourcePlugin || card.plugin_id === sourcePlugin)))) return true;
      // Same-content check catches newly-admitted attention entries before Inbox re-indexes them.
      if (keptFromAi?.(row.partition_id, { kind: "", id: row.row_id })) return true;
      return false;
    }
    if (excluded.some(card => card.plugin_id === row.plugin_id && ids.some(id => isOrPart(id, card.id)))) return true;
    if (keptFromAi) {
      for (const kind of pluginKinds(row.plugin_id)) {
        if (ids.some(id => keptFromAi(row.partition_id, { kind, id }))) return true;
      }
    }
    return false;
  };
}

/**
 * The overview rows `caller` may read now in `partitions` (`overview-readers`): the libraries of the plugins enabled in each partition, and
 * each partition's "waiting on you" entries when notifications are asked for (R13). `grants` and live partition membership are checked
 * again before the rows are handed over. Rows the index still holds of an installation turned off since are not handed over. Null while this
 * Host runs no partition services.
 */
export async function overviewRowsFor(source: HomeOverviewSource, caller: ActionCallContext, partitions: readonly HomeOverviewPartition[],
  grants: () => readonly OverviewGrant[], query: PageRequest & { readonly kinds: readonly OverviewKind[] },
  options: OverviewRowsOptions = {}):
  Promise<ProjectedOverview | null> {
  const { home } = source, services = runningPartitionPlatformServices(home);
  if (!services) return null;
  const rechecked = options.recheckPartitions ? new Set((await options.recheckPartitions()).map(partition => partition.project_id)) : undefined;
  const ids = partitions.map(partition => partition.project_id).filter(id => !rechecked || rechecked.has(id));
  const readableNow = () => {
    assertCallerCurrent(caller);
    const live = source.readable?.(caller, ids) ?? ids;
    if (!options.readable) return live;
    const readable = new Set(options.readable());
    return live.filter(id => readable.has(id));
  };
  const initial = new Set(readableNow());
  const partitionsToRead = partitions.filter(partition => initial.has(partition.project_id));
  const fallbacks = await Promise.all(partitionsToRead.map(({ project_id }) => source.reach(project_id).catch(() => () => false)));
  const { manifests, installIds, attentionTellsOf } = overviewManifests(home, query.kinds);
  const attention = query.kinds.includes("notification");
  const libraries: OverviewLibrary[] = partitionsToRead.flatMap((partition, index) => {
    const reaches = source.currentReach?.(partition.project_id) ?? fallbacks[index]!;
    const attentionLibraries: OverviewLibrary[] = [];
    if (attention) {
      try { attentionLibraries.push(attentionOverviewLibrary(home, partition.project_id)); }
      catch (error) { if (!(error instanceof ActionError && error.code === "actions.forbidden")) throw error; }
    }
    return [...partitionOverviewLibraries(home, [{ partition_id: partition.project_id,
      plugins: [...manifests.values()].flatMap(manifest => {
        const allowed = reaches(manifest.plugin_uuid), installed = installIds.get(manifest.plugin_uuid);
        if (allowed !== true) return [];
        return [{ install_id: installed ?? installIdentity(manifest), manifest }];
      }) }]),
      ...attentionLibraries];
  });
  const enabled = new Set(libraries.map(library => `${library.partition_id}\u0000${library.install_id}`));
  const access = () => ({ readable: readableNow(), grants: grants() });
  const read = services.readOverview(caller, libraries, access, query);
  const excluded = answersModel(caller) ? overviewExcludedFilter(home, source.keptFromAi, manifests) : undefined;
  // The background tasks and waiting notifications here follow what their owners declared: whoever may not read what they tell of gets none of those rows.
  const goesWithout = (row: OverviewIndexRow) => {
    if (!caller.reads_without?.length) return false;
    if (row.kind === "background_task") {
      return manifests.get(row.plugin_id)?.actions?.some(({ action }) => action.output_type === BACKGROUND_TASKS_OUTPUT_TYPE && readsWithout(caller, action)) === true;
    }
    if (row.kind === "notification") {
      const owner = row.install_id === ATTENTION_OVERVIEW_SOURCE ? (stringField(row, "source") ?? openOf(row)?.surface) : row.plugin_id;
      const tellsOf = owner ? attentionTellsOf.get(owner) : undefined;
      return tellsOf !== undefined && readsWithout(caller, { permissions: [], tells_of: tellsOf });
    }
    return false;
  };
  const planned = (row: OverviewIndexRow) => enabled.has(`${row.partition_id}\u0000${row.install_id}`) && !excluded?.(row) && !goesWithout(row);
  // A joined HTTP response may wait for other sources. Read the clean index and held membership again at delivery, opening no source library.
  const currentPage = (request: PageRequest = query) => {
    const reach = new Map(partitionsToRead.map(({ project_id }, index) => [project_id, source.currentReach?.(project_id) ?? fallbacks[index]!]));
    const page = services.overview.read(() => overviewReach(caller, access()), { ...query, ...request }, pageCaller(caller));
    const currentExcluded = answersModel(caller) ? overviewExcludedFilter(home, source.keptFromAi, manifests) : undefined;
    return { ...page, items: page.items.filter(row => enabled.has(`${row.partition_id}\u0000${row.install_id}`)
      && !currentExcluded?.(row) && !goesWithout(row)
      && (row.install_id === ATTENTION_OVERVIEW_SOURCE || reach.get(row.partition_id)?.(row.plugin_id) === true)) };
  };
  return { ...read, items: read.items.filter(planned), manifests, currentPage };
}

/** Home-wide counts and schedules need every page, including pages reached past an empty filtered page. */
function allOverviewRows(read: ProjectedOverview, first: Page<OverviewIndexRow>): OverviewIndexRow[] {
  const rows = [...first.items];
  let cursor = first.next_cursor;
  while (cursor !== null) {
    const page = read.currentPage({ cursor });
    for (const row of page.items) rows.push(row);
    cursor = page.next_cursor;
  }
  return rows;
}

const FAMILY_WORD: Record<string, string> = {
  running: "common.presentation.running",
  done: "common.presentation.done",
  answer: "common.presentation.state.answer",
  archived: "common.presentation.state.archived",
  blocked: "common.presentation.state.blocked",
  connected: "common.presentation.state.connected",
  disconnected: "common.presentation.state.disconnected",
  failed: "common.presentation.state.failed",
  idle: "common.presentation.state.idle",
  interrupted: "common.presentation.state.interrupted",
  partial: "common.presentation.state.partial",
  paused: "common.presentation.state.paused",
  read: "common.presentation.state.read",
  retrying: "common.presentation.state.retrying",
  stale: "common.presentation.state.stale",
  syncing: "common.presentation.state.syncing",
  trashed: "common.presentation.state.trashed",
  unread: "common.presentation.state.unread",
  unsaved: "common.presentation.state.unsaved",
  verify: "common.presentation.state.verify",
  waiting: "common.presentation.state.waiting",
};
const familyOf = new Map<string, string>(STATE_RING_FAMILIES.flatMap(family => family.states.map(state => [state, family.key] as const)));
/** The states of a task being done or taking its turn: work a restart cuts short, and a reason not to put the project to sleep. */
const UNDER_WAY = new Set(["running", "waiting", "syncing", "retrying"]);
const underWay = (task: { readonly state: StateRingState }) => UNDER_WAY.has(familyOf.get(task.state) ?? "");
/** The states that hold only while this Host process runs: a row in one written before it started was cut off. */
const PROCESS_BOUND = new Set(["running", "answer", "paused"]);
/** How long an ended task that reports to the Assistant stays listed after it ended (`reports_to`). */
export const REPORTED_ENDED_SHOWN_MS = 10 * 60_000;

const stringField = (row: OverviewIndexRow, field: string): string | undefined => typeof row.fields[field as never] === "string" ? row.fields[field as never] as string : undefined;
const openOf = (row: OverviewIndexRow): OverviewOpen | undefined => {
  const open = row.fields.open as OverviewOpen | null | undefined;
  return open && typeof open.surface === "string" && typeof open.id === "string" ? open : undefined;
};
/** The state ring's word for a state, in the reader's language: the row's step, since the plugin's own words stay in its partition. */
function stateWord(state: string): { text: string } | undefined {
  const family = familyOf.get(state);
  if (!family) return undefined;
  const key = FAMILY_WORD[family];
  if (!key) return undefined;
  try {
    const text = uiText.text(FAMILY_WORD[family]!);
    return text && text !== key ? { text } : undefined;
  } catch {
    return undefined;
  }
}
const iconOf = (manifest: PluginManifest): string => {
  for (const view of manifest.ui?.views ?? []) {
    if (typeof view.icon === "string") return view.icon;
  }
  return typeof manifest.ui?.icon === "string" ? manifest.ui.icon : "apps";
};

/**
 * One `background_task` row as the Home lists it, or null when it is not listed: ended well, or ended and reported more than
 * {@link REPORTED_ENDED_SHOWN_MS} ago. A row under way from before `startedAt` (this Host's start) was cut off and reads as interrupted.
 */
export function homeBackgroundTaskOf(row: OverviewIndexRow, manifest: PluginManifest, partition: HomeOverviewPartition, startedAt: string | undefined, now: number): HomeBackgroundTaskRow | null {
  const title = stringField(row, "title"), updatedAt = stringField(row, "updated_at"), stored = stringField(row, "state");
  if (!title || !updatedAt || !stored) return null;
  const family = familyOf.get(stored) ?? "";
  const cutOff = startedAt !== undefined && PROCESS_BOUND.has(family) && updatedAt < startedAt;
  const state = (cutOff ? "interrupted" : stored) as StateRingState;
  if (BACKGROUND_TASK_DONE_STATES.has(state)) return null;
  const reportsTo = row.fields.reports_to === "assistant";
  if (reportsTo && (state === "failed" || state === "interrupted") && !(now - Date.parse(updatedAt) <= REPORTED_ENDED_SHOWN_MS)) return null;
  const subject = { kind: row.plugin_id, id: row.row_id }, open = openOf(row), startedField = stringField(row, "started_at");
  const surface = open?.surface ?? manifest.plugin_uuid;
  const pluginLabel = pluginDisplayName(manifest, null);
  const projectName = partition.project_id === PERSONAL_SPACE_PROJECT_ID ? uiText.text("workbench.project-arrival-http.personal-space") : partition.display_name;
  return {
    id: `${row.install_id}:${row.row_id}`, subject, title, state, ...(stateWord(state) ? { step: stateWord(state)! } : {}), details: [], waiting: !cutOff && row.fields.waiting === true,
    ...(startedField ? { started_at: startedField } : {}), updated_at: updatedAt,
    executor: { kind: "plugin", label: pluginLabel }, serves: [subject], scope: partition.project_id === PERSONAL_SPACE_PROJECT_ID ? "personal" : "project",
    commands: [], decisions: [], open: open ? { kind: "item", surface: open.surface, id: open.id, title, label: title } : null,
    ...(reportsTo ? { reports_to: "assistant" as const } : {}),
    source: { capability_id: "", provider_id: row.install_id }, origin: { surface, title: pluginLabel, icon: iconOf(manifest) },
    project_id: partition.project_id, project_name: projectName,
  };
}

const byUpdated = (a: HomeBackgroundTaskRow, b: HomeBackgroundTaskRow) => b.updated_at.localeCompare(a.updated_at) || a.project_id.localeCompare(b.project_id);

type CollectedBackgroundTasks = HomeBackgroundTasksReadResult & { readonly refreshing?: readonly string[]; readonly currentTasks?: () => HomeBackgroundTaskRow[] };

/** The background tasks of every partition, newest first: what is being done or waits on the person (PG-043, V17). */
export async function homeBackgroundTasks(source: HomeOverviewSource, partitions: readonly HomeOverviewPartition[], now = Date.now()): Promise<CollectedBackgroundTasks> {
  const read = await homeOverviewRows(source, partitions, ["background_task"]);
  if (!read) return { tasks: [], issues: [] };
  const names = new Map(partitions.map(partition => [partition.project_id, partition])), startedAt = pluginHomeFor(source.home).startedAt;
  const tasksOf = (rows: readonly OverviewIndexRow[]) => rows.flatMap(row => {
    const manifest = read.manifests.get(row.plugin_id), partition = names.get(row.partition_id);
    const task = manifest && partition ? homeBackgroundTaskOf(row, manifest, partition, startedAt, now) : null;
    return task ? [task] : [];
  });
  return { tasks: tasksOf(allOverviewRows(read, read)).sort(byUpdated), currentTasks: () => tasksOf(allOverviewRows(read, read.currentPage())), issues: (read.unavailable ?? []).map(project_id => ({ project_id, source: null, code: "actions.plugin_unavailable" })), ...(read.refreshing && { updating: true, refreshing: read.refreshing }) };
}

/**
 * The Home's list of background tasks as this Host serves it: every partition's overview rows, and the tasks of the Host's own providers
 * (the Assistant's work: not a plugin, so not in the overview, V17 point 5), asked as before in each project open now and never opening
 * one. Nothing before the Home catalog is bound. One that stands as it did when it had nothing under way is not asked again: a page that shows
 * this list asks at every change, and each time every open project was asked.
 */
const systemTasks = new WeakMap<MolisWorkLocalHost, Map<string, { readonly stood: string; readonly read: BackgroundTasksReadResult }>>();
async function collectBackgroundTasks(host: MolisWorkLocalHost): Promise<CollectedBackgroundTasks> {
  const source = hostOverviewSource(host);
  if (!source) return { tasks: [], issues: [] };
  const partitions = await host.partitions(), names = new Map(partitions.map(partition => [partition.project_id, spaceName(partition)]));
  const opened = host.projects().filter(row => row.state !== "closing");
  const readable = new Set(host.overviewReadable(overviewPerson, opened.map(row => row.project_id)));
  const known = systemTasks.get(host) ?? new Map<string, { stood: string; read: BackgroundTasksReadResult }>(), standing = projectStandingOf(host);
  systemTasks.set(host, known);
  for (const id of known.keys()) if (!opened.some(row => row.project_id === id)) known.delete(id);
  const [overview, own] = await Promise.all([homeBackgroundTasks(source, partitions), Promise.all(opened.filter(row => readable.has(row.project_id)).map(async (reference): Promise<HomeBackgroundTasksReadResult> => {
    // A source that could not be read stays in the answer as an issue (QEA-14): an empty list alone never says there is no work.
    const stood = standing(reference), kept = known.get(reference.project_id);
    let read: BackgroundTasksReadResult;
    try {
      // Quietly: looking at this list must not keep every open project awake.
      read = kept?.stood === stood ? kept.read : await host.quietly(() => host.withProject(reference, async () => {
        const caller = await localOwnerContext(host, reference), client = host.actionClient(reference);
        const views = await matchingActions(client, { ...caller, query_only: true }, ({ action }, provider) => provider.kind === "system" && action.output_type === BACKGROUND_TASKS_OUTPUT_TYPE);
        return readBackgroundTasks(caller, client, views);
      }));
      if (read.issues.length || read.tasks.some(underWay)) known.delete(reference.project_id); else known.set(reference.project_id, { stood, read });
    } catch (error) {
      known.delete(reference.project_id);
      return { tasks: [], issues: [{ project_id: reference.project_id, source: null, code: error instanceof ActionError ? error.code : "actions.execution_failed" }] };
    }
    return {
      tasks: read.tasks.filter(row => !BACKGROUND_TASK_DONE_STATES.has(row.state))
        .map((row): HomeBackgroundTaskRow => ({ ...row, project_id: reference.project_id, project_name: names.get(reference.project_id) ?? reference.project_id })),
      issues: read.issues.map(issue => ({ project_id: reference.project_id, source: issue.source, code: issue.code })),
    };
  }))]);
  const ownTasks = own.flatMap(part => part.tasks);
  return { tasks: [...overview.tasks, ...ownTasks].sort(byUpdated),
    currentTasks: () => [...(overview.currentTasks?.() ?? overview.tasks), ...ownTasks].sort(byUpdated),
    ...(overview.refreshing && { updating: true, refreshing: overview.refreshing }), issues: [...overview.issues, ...own.flatMap(part => part.issues)] };
}

/** What a plugin does for the Assistant is listed once here too. A plugin's overview row goes by the plugin and the row's own id. */
export function homeTasksToldOnce(tasks: readonly HomeBackgroundTaskRow[]): HomeBackgroundTaskRow[] {
  const told = new Set([...new Set(tasks.map(task => task.project_id))].flatMap(project => toldOnce({ events: [],
    tasks: tasks.filter(task => task.project_id === project).map(row => ({ ...row, row, ...(row.carried_in ? { carried_in: { ...row.carried_in, kind: row.carried_in.plugin_id } } : {}) })) }).tasks.map(({ row }) => row)));
  return tasks.filter(task => told.has(task));
}

/** Other attention sources can still be pending after the task providers answered. Apply live access at delivery. */
function currentBackgroundTasks(host: HostAuthorizationAccess, result: CollectedBackgroundTasks): HomeBackgroundTasksReadResult {
  const { issues, refreshing = [] } = result, tasks = result.currentTasks?.() ?? result.tasks;
  const ids = new Set([...refreshing, ...[...tasks, ...issues].map(row => row.project_id)]);
  if (!ids.size) return { tasks, issues };
  const allowed = new Set(host.overviewReadable(overviewPerson, [...ids]));
  return { tasks: homeTasksToldOnce(tasks.filter(row => allowed.has(row.project_id))), issues: issues.filter(row => allowed.has(row.project_id)),
    ...(refreshing.some(id => allowed.has(id)) && { updating: true }) };
}

export async function hostBackgroundTasks(host: MolisWorkLocalHost): Promise<HomeBackgroundTasksReadResult> {
  return currentBackgroundTasks(host, await collectBackgroundTasks(host));
}

export function backgroundTaskAttention(host: MolisWorkLocalHost) {
  return { backgroundTasks: () => collectBackgroundTasks(host), currentBackgroundTasks: (result: HomeBackgroundTasksReadResult) => currentBackgroundTasks(host, result) };
}

/**
 * Whether something in the partition is under way, asked before it is put to sleep: the same rows the Home lists, for that partition
 * alone. Reading them opens nothing, so asking never keeps a partition awake by itself.
 */
export async function backgroundWorkUnderWay(source: HomeOverviewSource, partition: HomeOverviewPartition): Promise<boolean> {
  const { tasks, updating } = await homeBackgroundTasks(source, [partition]);
  return updating === true || tasks.some(underWay);
}

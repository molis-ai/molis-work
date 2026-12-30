import { pluginsBehind, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectLocalPerson, WORK_RECORDS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { ObservationUse } from "@molis-ai/molis-work-contracts/services/observation";
import { assertDirectLocalPerson, sqlPlaceholders } from "@molis-ai/molis-work-plugin-sdk";
import { observationErrors } from "./queries.js";
import { usesViewOf, type StoredObservationSettings } from "./management-state.js";
import type { ObservationEnvironment } from "./records.js";

export function isPersonCaller(caller: ActionCallContext): boolean {
  return isDirectLocalPerson(caller);
}

/** Assert the caller is the local person themselves (never delegated, never a scene or runtime audience). */
export function assertPersonCaller(caller: ActionCallContext): void {
  assertDirectLocalPerson(caller, () => observationErrors.forbidden("Observation management requires the direct user", { key: "workbench.observation.error.manage-person-only" }));
}

/** The plugins a read is made by, came through or answers, whatever the audience: its own call, a round it started, one the Assistant does for it, a call handed on. */
export const readingPlugins = (caller: ActionCallContext): readonly string[] => [...new Set([...pluginsBehind(caller), ...(caller.answers_plugins ?? [])])];

/**
 * The plugin whose own reports are all this read sees (S-observation-records ⑭, decision 109): undefined when no plugin is behind it, or
 * when each one behind it holds `work-records:read` in this project now and the call does not go without it. Two plugins have no report in common, so theirs is refused.
 */
function narrowedTo(env: ObservationEnvironment, caller: ActionCallContext): string | undefined {
  const plugins = readingPlugins(caller), { project_id } = caller;
  if (project_id !== null && !caller.reads_without?.includes(WORK_RECORDS_READ_PERMISSION) && plugins.every(plugin => env.readsProjectRecords?.(plugin, project_id))) return undefined;
  if (plugins.length > 1) throw observationErrors.forbidden("Work records are not shared between plugins", { key: "common.error.forbidden" });
  return plugins[0];
}

const isPersonReader = (caller: ActionCallContext): boolean => !readingPlugins(caller).length && isPersonCaller(caller);

/**
 * Resolve and check `use` against the person's switches (OCL-11, contract-design §16.3.2).
 * Non-`user` audiences default to `"assistant"` and may never claim `"lookback"` or `"statistics"` (the person's own views); a disabled use
 * is immediately refused. A plugin reads for `"assistant"` only: naming another use would step around the person's switch.
 */
export function authorizeObservationUse(caller: ActionCallContext, requested: ObservationUse | undefined, stored: StoredObservationSettings): ObservationUse {
  const isPerson = isPersonReader(caller);
  const effective: ObservationUse = requested ?? (isPerson ? "lookback" : "assistant");
  if (!isPerson && effective === "lookback") {
    throw observationErrors.forbidden("Local lookback requires the direct user", { key: "workbench.observation.error.lookback-person-only" });
  }
  if (!isPerson && effective === "statistics") {
    throw observationErrors.forbidden("Usage statistics are the direct user's own view", { key: "common.error.forbidden" });
  }
  if (effective !== "assistant" && readingPlugins(caller).length) {
    throw observationErrors.forbidden("Plugins read work records only for the assistant use", { key: "common.error.forbidden" });
  }
  const uses = usesViewOf(stored);
  if (!uses[effective]) {
    const keys = {
      lookback: "common.error.forbidden",
      assistant: "workbench.observation.error.assistant-disabled",
      evaluation: "workbench.observation.error.evaluation-disabled",
      export: "workbench.observation.error.export-disabled",
      statistics: "workbench.observation.error.statistics-disabled",
    } as const satisfies Record<ObservationUse, string>;
    throw observationErrors.use_disabled(`Observation use disabled: ${effective}`, { key: keys[effective] });
  }
  return effective;
}

type AuthorizedProjectScope =
  | { readonly kind: "home_only" }
  /** `plugin`: only what this plugin reported itself. */
  | { readonly kind: "single"; readonly project_id: string; readonly plugin?: string }
  | { readonly kind: "projects_and_home"; readonly project_ids: readonly string[] }
  | { readonly kind: "unrestricted_all" };

export function assertProjectReadable(
  readable: ReadonlySet<string> | undefined,
  projectId: string,
  message = "Selected project missing or closing",
): void {
  if (readable && !readable.has(projectId)) {
    throw observationErrors.forbidden(message, { key: "workbench.observation.error.project-unavailable" });
  }
}

export async function resolveLiveReadableProjects(env: ObservationEnvironment, use?: ObservationUse): Promise<ReadonlySet<string> | undefined> {
  const ids = await env.readableProjects?.();
  // Statistics must reconcile with the live picker. Without a project list, only Home records are in scope.
  return ids || use === "statistics" ? new Set(ids) : undefined;
}

/**
 * Enforce S-observation-records cross-project boundaries on `records.query@1` and `coverage.get@1` (contract-design §16.3.1, §16.3.6):
 * - Non-person callers never get `all_projects`; in a project they read only `caller.project_id`; in Home context (`project_id === null`)
 *   they cannot ask for any project and see Home-only (`project_id IS NULL`) rows at most. A plugin without `work-records:read` reads only its own reports there.
 * - The local person may read a single live project, Home-only (`project_id: null`), or across live projects (`all_projects: true`).
 */
export async function authorizeObservationScope(
  env: ObservationEnvironment,
  caller: ActionCallContext,
  input: { readonly project_id?: string | null; readonly all_projects?: boolean; readonly use?: ObservationUse },
): Promise<AuthorizedProjectScope> {
  const isPerson = isPersonReader(caller);
  const readable = await resolveLiveReadableProjects(env, input.use);

  if (!isPerson) {
    if (input.all_projects === true) {
      throw observationErrors.forbidden("Cross-project observation reads require the direct user", { key: "workbench.observation.error.cross-project-person-only" });
    }
    if (caller.project_id === null) {
      throw observationErrors.forbidden("Observation read requires a project", { key: "common.error.forbidden" });
    }
    if (input.project_id !== undefined && input.project_id !== caller.project_id) {
      throw observationErrors.forbidden("Observation read outside caller project", { key: "workbench.observation.error.outside-project" });
    }
    assertProjectReadable(readable, caller.project_id, "Current project closing or unreadable");
    const plugin = narrowedTo(env, caller);
    return { kind: "single", project_id: caller.project_id, ...(plugin === undefined ? {} : { plugin }) };
  }

  // Local person:
  if (input.project_id === null) {
    return { kind: "home_only" };
  }
  if (typeof input.project_id === "string") {
    assertProjectReadable(readable, input.project_id);
    return { kind: "single", project_id: input.project_id };
  }
  if (input.all_projects === true || caller.project_id === null) {
    return readable ? { kind: "projects_and_home", project_ids: [...readable] } : { kind: "unrestricted_all" };
  }
  assertProjectReadable(readable, caller.project_id, "Current project closing or unreadable");
  return { kind: "single", project_id: caller.project_id };
}

/**
 * A plugin that may not read the project's records opens the evidence of its own reports only (S-observation-records ⑭), and so does one whose call
 * goes without anything: what was read by that before stands in the content of any record since, a call's answer or an AI's words, and none says so.
 */
export function assertEvidenceOwner(env: ObservationEnvironment, caller: ActionCallContext, records: readonly { readonly owner_kind: string; readonly owner_id: string | null }[]): void {
  const plugins = readingPlugins(caller), plugin = caller.reads_without?.length ? plugins.length === 1 ? plugins[0]! : null : narrowedTo(env, caller);
  if (plugin !== undefined && records.some(record => record.owner_kind !== "plugin" || record.owner_id !== plugin)) {
    throw observationErrors.forbidden("Evidence reported by another owner", { key: "common.error.forbidden" });
  }
}

/** Before an answer read earlier leaves: what the read may see has not narrowed since (C-09). */
export function assertReachCurrent(env: ObservationEnvironment, caller: ActionCallContext, scope: AuthorizedProjectScope): void {
  if (narrowedTo(env, caller) !== pluginOf(scope)) throw observationErrors.forbidden("Work record access changed during the read", { key: "common.error.forbidden" });
}

/**
 * Enforce S-observation-records on `observation.evidence.get@1` after looking up the target record's `project_id` (reviewer P2 #1 & #2).
 */
export async function authorizeRecordProject(
  env: ObservationEnvironment,
  caller: ActionCallContext,
  recordProjectId: string | null,
  use?: ObservationUse,
): Promise<void> {
  const isPerson = isPersonReader(caller);
  const readable = await resolveLiveReadableProjects(env, use);
  if (!isPerson) {
    if (caller.project_id === null || recordProjectId === null || recordProjectId !== caller.project_id) {
      throw observationErrors.forbidden("Evidence requested outside caller project", { key: "workbench.observation.error.outside-project" });
    }
    assertProjectReadable(readable, caller.project_id, "Current project closing or unreadable");
    return;
  }
  if (recordProjectId !== null) assertProjectReadable(readable, recordProjectId, "Record project deleted or closing");
}

interface ScopeFilter { readonly sql: string; readonly params: readonly (string | number)[] }

function projectScopeSql(scope: AuthorizedProjectScope, homeSql: string, includeHomeInSingle: boolean): ScopeFilter {
  switch (scope.kind) {
    case "home_only":
      return { sql: homeSql, params: [] };
    case "single":
      return { sql: includeHomeInSingle ? `(project_id = ? OR ${homeSql})` : "project_id = ?", params: [scope.project_id] };
    case "unrestricted_all":
      return { sql: "", params: [] };
    case "projects_and_home":
      if (scope.project_ids.length === 0) return { sql: homeSql, params: [] };
      return { sql: `(${homeSql} OR project_id IN (${sqlPlaceholders(scope.project_ids.length)}))`, params: scope.project_ids };
  }
}

const pluginOf = (scope: AuthorizedProjectScope): string | undefined => scope.kind === "single" ? scope.plugin : undefined;

/** Build SQL predicate over `records` (`project_id` is nullable) for an authorized scope: its projects and, for a plugin, its own reports. */
export function recordsScopeFilter(scope: AuthorizedProjectScope): ScopeFilter {
  const projects = expiryScopeFilter(scope), plugin = pluginOf(scope);
  return plugin === undefined ? projects : { sql: `${projects.sql} AND owner_kind = 'plugin' AND owner_id = ?`, params: [...projects.params, plugin] };
}

/** The projects alone: until when records were cleared is the same for every reader of a project (`recordingStateOf`). */
export const expiryScopeFilter = (scope: AuthorizedProjectScope): ScopeFilter => projectScopeSql(scope, "project_id IS NULL", false);

/**
 * Build SQL predicate over `coverage` / `coverage_gaps` (where Home-level is stored as `""`); `projectOnly` leaves Home-level rows out of
 * a single project's.
 */
export function coverageScopeFilter(scope: AuthorizedProjectScope, projectOnly = false): ScopeFilter {
  const projects = projectScopeSql(scope, "project_id = ''", !projectOnly), owner = coverageOwner(scope);
  return owner === undefined ? projects : { sql: `${projects.sql} AND owner = ?`, params: [...projects.params, owner] };
}

/** The one owner whose coverage a plugin sees; undefined for every other reader. */
export function coverageOwner(scope: AuthorizedProjectScope): string | undefined {
  const plugin = pluginOf(scope);
  return plugin === undefined ? undefined : `plugin:${plugin}`;
}

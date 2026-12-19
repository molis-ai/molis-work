import { LOCAL_PERSON_ACTOR_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { ObservationUse } from "@molis-ai/molis-work-contracts/services/observation";
import { observationErrors } from "./errors.js";
import { usesViewOf, type StoredObservationSettings } from "./management-state.js";
import type { ObservationEnvironment } from "./records.js";

export function isPersonCaller(caller: ActionCallContext): boolean {
  return (
    caller.audience === "user"
    && caller.actor_id === LOCAL_PERSON_ACTOR_ID
    && isDirectHuman(caller)
    && !caller.host_plugin
    && !caller.calling_plugin_uuid
  );
}

/** Assert the caller is the local person themselves (never delegated, never a scene or runtime audience). */
export function assertPersonCaller(caller: ActionCallContext): void {
  if (!isPersonCaller(caller)) {
    throw observationErrors.forbidden("Observation management requires the direct user", { key: "workbench.observation.error.manage-person-only" });
  }
}

/**
 * Resolve and check `use` against the person's switches (OCL-11, contract-design §16.3.2).
 * Non-`user` audiences default to `"assistant"` and may never claim `"lookback"` or `"statistics"` (the person's own views); a disabled use
 * is immediately refused.
 */
export function authorizeObservationUse(caller: ActionCallContext, requested: ObservationUse | undefined, stored: StoredObservationSettings): ObservationUse {
  const isPerson = isPersonCaller(caller);
  const effective: ObservationUse = requested ?? (isPerson ? "lookback" : "assistant");
  if (!isPerson && effective === "lookback") {
    throw observationErrors.forbidden("Local lookback requires the direct user", { key: "workbench.observation.error.lookback-person-only" });
  }
  if (!isPerson && effective === "statistics") {
    throw observationErrors.forbidden("Usage statistics are the direct user's own view", { key: "common.error.forbidden" });
  }
  const uses = usesViewOf(stored);
  if (!uses[effective]) {
    const keys = {
      lookback: "common.error.forbidden",
      assistant: "workbench.observation.error.assistant-disabled",
      evaluation: "workbench.observation.error.evaluation-disabled",
      export: "workbench.observation.error.export-disabled",
      upload: "workbench.observation.error.upload-disabled",
      statistics: "workbench.observation.error.statistics-disabled",
    } as const satisfies Record<ObservationUse, string>;
    throw observationErrors.use_disabled(`Observation use disabled: ${effective}`, { key: keys[effective] });
  }
  return effective;
}

export type AuthorizedProjectScope =
  | { readonly kind: "home_only" }
  | { readonly kind: "single"; readonly project_id: string }
  | { readonly kind: "projects_and_home"; readonly project_ids: readonly string[] }
  | { readonly kind: "unrestricted_all" };

export async function resolveLiveReadableProjects(env: ObservationEnvironment, use?: ObservationUse): Promise<ReadonlySet<string> | undefined> {
  const ids = await env.readableProjects?.();
  // Statistics must reconcile with the live picker. Without a project list, only Home records are in scope.
  return ids || use === "statistics" ? new Set(ids) : undefined;
}

/**
 * Enforce S-observation-records cross-project boundaries on `records.query@1` and `coverage.get@1` (contract-design §16.3.1, §16.3.6):
 * - Non-person callers never get `all_projects`; in a project they read only `caller.project_id`; in Home context (`project_id === null`)
 *   they cannot ask for any project and see Home-only (`project_id IS NULL`) rows at most.
 * - The local person may read a single live project, Home-only (`project_id: null`), or across live projects (`all_projects: true`).
 */
export async function authorizeObservationScope(
  env: ObservationEnvironment,
  caller: ActionCallContext,
  input: { readonly project_id?: string | null; readonly all_projects?: boolean; readonly use?: ObservationUse },
): Promise<AuthorizedProjectScope> {
  const isPerson = isPersonCaller(caller);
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
    if (readable && !readable.has(caller.project_id)) {
      throw observationErrors.forbidden("Current project closing or unreadable", { key: "workbench.observation.error.project-unavailable" });
    }
    return { kind: "single", project_id: caller.project_id };
  }

  // Local person:
  if (input.project_id === null) {
    return { kind: "home_only" };
  }
  if (typeof input.project_id === "string") {
    if (readable && !readable.has(input.project_id)) {
      throw observationErrors.forbidden("Selected project missing or closing", { key: "workbench.observation.error.project-unavailable" });
    }
    return { kind: "single", project_id: input.project_id };
  }
  if (input.all_projects === true || caller.project_id === null) {
    return readable ? { kind: "projects_and_home", project_ids: [...readable] } : { kind: "unrestricted_all" };
  }
  if (readable && !readable.has(caller.project_id)) {
    throw observationErrors.forbidden("Current project closing or unreadable", { key: "workbench.observation.error.project-unavailable" });
  }
  return { kind: "single", project_id: caller.project_id };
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
  const isPerson = isPersonCaller(caller);
  const readable = await resolveLiveReadableProjects(env, use);
  if (!isPerson) {
    if (caller.project_id === null || recordProjectId === null || recordProjectId !== caller.project_id) {
      throw observationErrors.forbidden("Evidence requested outside caller project", { key: "workbench.observation.error.outside-project" });
    }
    if (readable && !readable.has(caller.project_id)) {
      throw observationErrors.forbidden("Current project closing or unreadable", { key: "workbench.observation.error.project-unavailable" });
    }
    return;
  }
  if (recordProjectId !== null && readable && !readable.has(recordProjectId)) {
    throw observationErrors.forbidden("Record project deleted or closing", { key: "workbench.observation.error.project-unavailable" });
  }
}

/** Build SQL predicate over `records.project_id` (nullable) for an authorized scope. */
export function recordsProjectFilter(scope: AuthorizedProjectScope): { readonly sql: string; readonly params: readonly (string | number)[] } {
  switch (scope.kind) {
    case "home_only":
      return { sql: "project_id IS NULL", params: [] };
    case "single":
      return { sql: "project_id = ?", params: [scope.project_id] };
    case "unrestricted_all":
      return { sql: "", params: [] };
    case "projects_and_home":
      if (scope.project_ids.length === 0) return { sql: "project_id IS NULL", params: [] };
      return {
        sql: `(project_id IS NULL OR project_id IN (${scope.project_ids.map(() => "?").join(", ")}))`,
        params: scope.project_ids,
      };
  }
}

/** Build SQL predicate over `coverage.project_id` / `coverage_gaps.project_id` (where Home-level is stored as `""`). */
export function coverageProjectFilter(scope: AuthorizedProjectScope): { readonly sql: string; readonly params: readonly (string | number)[] } {
  switch (scope.kind) {
    case "home_only":
      return { sql: "project_id = ''", params: [] };
    case "single":
      return { sql: "(project_id = ? OR project_id = '')", params: [scope.project_id] };
    case "unrestricted_all":
      return { sql: "", params: [] };
    case "projects_and_home":
      if (scope.project_ids.length === 0) return { sql: "project_id = ''", params: [] };
      return {
        sql: `(project_id = '' OR project_id IN (${scope.project_ids.map(() => "?").join(", ")}))`,
        params: scope.project_ids,
      };
  }
}

import type { ActionCallContext, ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { homeTransaction } from "@molis-ai/molis-work-storage";
import type {
  ObservationCleanupPreview,
  ObservationCleanupResult,
  ObservationCleanupScopeInput,
  ObservationSettingsUpdateInput,
  ObservationSettingsView,
  ObservationSpaceView,
} from "@molis-ai/molis-work-contracts/services/observation";
import { assertPersonCaller, resolveLiveReadableProjects } from "./access.js";
import { applyCleanup, previewCleanup } from "./cleanup.js";
import { observationErrors } from "./errors.js";
import { computeEvaluationHoldsSummary } from "./holds.js";
import {
  readStoredSettings,
  settingsViewOf,
  writeStoredSettings,
  type StoredObservationSettings,
} from "./management-state.js";
import type { ObservationEnvironment } from "./records.js";
import { computeObservationSpace } from "./space.js";
import type { ObservationWriter } from "./writer.js";

export interface ManagementActionDeps {
  readonly env: ObservationEnvironment;
  readonly writer: ObservationWriter;
  readonly flowOwners?: ReadonlySet<string> | (() => ReadonlySet<string>);
}

const resolveFlowOwners = (value: ManagementActionDeps["flowOwners"]): ReadonlySet<string> | undefined =>
  typeof value === "function" ? value() : value;

export async function handleSettingsGet(deps: ManagementActionDeps, caller: ActionCallContext): Promise<ObservationSettingsView> {
  assertPersonCaller(caller);
  const readable = await resolveLiveReadableProjects(deps.env);
  const nowIso = deps.env.now().toISOString();
  return deps.writer.withDatabaseForAction(db => settingsViewOf(db, readStoredSettings(db), readable, computeEvaluationHoldsSummary(db, nowIso, readable)));
}

export async function handleSettingsSet(
  deps: ManagementActionDeps,
  caller: ActionExecutionContext,
  input: ObservationSettingsUpdateInput,
): Promise<ObservationSettingsView> {
  assertPersonCaller(caller);
  if (Object.hasOwn(input, "retention_mode") || Object.hasOwn(input, "space_reminder_bytes"))
    throw observationErrors.setting_invalid("Retention and alerts require a versioned preferences write", { key: "workbench.observation.error.save-preferences" });
  const readable = await resolveLiveReadableProjects(deps.env);
  await caller.beforeEffect();
  caller.assert_authority_current?.();
  caller.signal?.throwIfAborted();
  // Flush queued records BEFORE applying a pause so everything that occurred prior to pausing is preserved.
  return deps.writer.withDatabaseForAction(db => {
    const now = deps.env.now();
    const nowIso = now.toISOString();
    const previous = readStoredSettings(db);

    const nextPaused = input.paused !== undefined ? input.paused : previous.paused;
    const nextPausedAt = nextPaused
      ? (previous.paused ? previous.paused_at ?? nowIso : nowIso)
      : undefined;

    const next: StoredObservationSettings = {
      paused: nextPaused,
      ...(nextPausedAt ? { paused_at: nextPausedAt } : {}),
      uses: {
        assistant: input.uses?.assistant !== undefined ? input.uses.assistant : previous.uses.assistant,
        evaluation: input.uses?.evaluation !== undefined ? input.uses.evaluation : previous.uses.evaluation,
        export: input.uses?.export !== undefined ? input.uses.export : previous.uses.export,
        statistics: input.uses?.statistics !== undefined ? input.uses.statistics : previous.uses.statistics,
      },
      retention_mode: previous.retention_mode,
      space_reminder_bytes: previous.space_reminder_bytes,
      ...(previous.last_cleanup ? { last_cleanup: previous.last_cleanup } : {}),
    };

    homeTransaction(db, () => {
      writeStoredSettings(db, next);
      if (previous.paused && !nextPaused) {
        db.prepare(
          "INSERT INTO coverage_gaps (owner, fact, entry, project_id, state, started_at, ended_at, count, reason) VALUES ('observation', '*', 'workbench', '', 'by_rule', ?, ?, 0, 'recording_paused')",
        ).run(previous.paused_at ?? nowIso, nowIso);
      }
    }, "horizontal/observation");

    deps.writer.setPaused(nextPaused);

    return settingsViewOf(db, readStoredSettings(db), readable, computeEvaluationHoldsSummary(db, nowIso, readable));
  });
}

export function handleSpaceGet(deps: ManagementActionDeps, caller: ActionCallContext): ObservationSpaceView {
  assertPersonCaller(caller);
  const flowOwners = resolveFlowOwners(deps.flowOwners);
  return deps.writer.withDatabaseForAction(db => computeObservationSpace(db, flowOwners));
}

export async function handleCleanupPreview(
  deps: ManagementActionDeps,
  caller: ActionCallContext,
  input: ObservationCleanupScopeInput,
): Promise<ObservationCleanupPreview> {
  assertPersonCaller(caller);
  if (typeof input.project_id === "string") {
    const readable = await resolveLiveReadableProjects(deps.env);
    if (readable && !readable.has(input.project_id)) {
      throw observationErrors.forbidden("Selected project missing or closing", { key: "workbench.observation.error.project-unavailable" });
    }
  }
  const flowOwners = resolveFlowOwners(deps.flowOwners);
  return deps.writer.withDatabaseForAction(db => previewCleanup(db, input, deps.env.now(), flowOwners));
}

export async function handleCleanupApply(
  deps: ManagementActionDeps,
  caller: ActionExecutionContext,
  input: ObservationCleanupScopeInput,
): Promise<ObservationCleanupResult> {
  assertPersonCaller(caller);
  if (typeof input.project_id === "string") {
    const readable = await resolveLiveReadableProjects(deps.env);
    if (readable && !readable.has(input.project_id)) {
      throw observationErrors.forbidden("Selected project missing or closing", { key: "workbench.observation.error.project-unavailable" });
    }
  }
  await caller.beforeEffect?.();
  caller.assert_authority_current?.();
  caller.signal?.throwIfAborted();
  const flowOwners = resolveFlowOwners(deps.flowOwners);
  const result = deps.writer.withDatabaseForAction(db => applyCleanup(db, input, deps.env.now(), flowOwners));
  if (result.deleted_records > 0) deps.writer.clearFolds();
  return result;
}

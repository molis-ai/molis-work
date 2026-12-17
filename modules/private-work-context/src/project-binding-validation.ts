import { createHash } from "node:crypto";
import type { RuntimeWorkContext, NormalizedRuntimeWorkContext, RuntimeWorkspaceContext, NormalizedRuntimeWorkspaceContext } from "@molis-ai/molis-work-contracts/modules/private-work-context";
import { bindingErrors } from "./binding-errors.js";
import { projectCatalogErrors } from "@molis-ai/molis-work-contracts/modules/projects";
interface RuntimeProjectBindingValidationPorts {
  normalizeProjectWorkspace(input: RuntimeWorkspaceContext | null | undefined): NormalizedRuntimeWorkspaceContext | undefined;
}

/** Preserve host-declared identity, exact workspace normalization and explicit-confirmation validation. */
export function createRuntimeProjectBindingValidation({ normalizeProjectWorkspace }: RuntimeProjectBindingValidationPorts) {
function normalizeRuntimeWorkContext(input: RuntimeWorkContext): NormalizedRuntimeWorkContext {
  const runtimeId = requiredRuntimeId(input.runtime_id);
  const stableWorkContextId = input.host_declares_stable === true
    && typeof input.stable_work_context_id === "string"
    ? input.stable_work_context_id.trim() || null
    : null;
  const workspace = normalizeRuntimeWorkspaceContext(input.workspace);
  return {
    runtime_id: runtimeId,
    stable_work_context_id: stableWorkContextId,
    ...(workspace ? { workspace } : {}),
  };
}

function normalizeRuntimeWorkspaceContext(
  input: RuntimeWorkspaceContext | null | undefined,
): NormalizedRuntimeWorkspaceContext | undefined {
  return normalizeProjectWorkspace(input);
}

function requireStableRuntimeWorkContext(input: RuntimeWorkContext): NormalizedRuntimeWorkContext {
  const normalized = normalizeRuntimeWorkContext(input);
  if (!normalized.stable_work_context_id) {
    throw bindingErrors.stable_identity_required("Runtime has no stable binding identity", { key: "workbench.private-work-context.error.entry-unstable" });
  }
  return normalized;
}

function requireRoutableRuntimeWorkContext(input: RuntimeWorkContext): NormalizedRuntimeWorkContext {
  const normalized = normalizeRuntimeWorkContext(input);
  if (!normalized.stable_work_context_id && !normalized.workspace) {
    throw bindingErrors.stable_identity_required("No session ID or usable workspace for binding", { key: "workbench.private-work-context.error.entry-unstable" });
  }
  return normalized;
}

function runtimeContextPersistenceId(context: NormalizedRuntimeWorkContext): string {
  if (context.stable_work_context_id) return context.stable_work_context_id;
  // Callers hold a context that passed requireRoutableRuntimeWorkContext: without a Session id it has a workspace. The key is the path's
  // hash: a request key only, never a folder id (§3 「路径到行」).
  return `workspace-request:workspace-${createHash("sha256").update(context.workspace!.canonical_path).digest("hex").slice(0, 24)}`;
}

function requiredName(value: string): string {
  const name = value.trim();
  if (!name) throw projectCatalogErrors.invalid_name("Missing project name", { key: "workbench.project-settings.project-name-cannot-be-empty" });
  return name;
}

function requiredProjectId(value: string): string {
  const projectId = value.trim();
  if (!projectId) {
    throw projectCatalogErrors.project_not_found("Project ID is empty", { key: "common.error.not-found" });
  }
  return projectId;
}

function requiredRuntimeId(value: string): string {
  const runtimeId = value.trim();
  if (!runtimeId) {
    throw bindingErrors.stable_identity_required("Runtime ID is empty", { key: "common.error.invalid" });
  }
  return runtimeId;
}

function requiredActorId(value: string): string {
  const actorId = value.trim();
  if (!actorId) {
    throw bindingErrors.actor_required("Missing binding actor", { key: "common.error.invalid" });
  }
  return actorId;
}

function requiredContextIdempotencyKey(value: string): string {
  const key = value.trim();
  if (!key) {
    throw bindingErrors.idempotency_key_required("Project creation requires an idempotency key", { key: "common.error.invalid" });
  }
  return key;
}
  return { normalizeRuntimeWorkContext, normalizeRuntimeWorkspaceContext, requireStableRuntimeWorkContext, requireRoutableRuntimeWorkContext, runtimeContextPersistenceId, requiredName, requiredProjectId, requiredRuntimeId, requiredActorId, requiredContextIdempotencyKey };
}
export type RuntimeProjectBindingValidation = ReturnType<typeof createRuntimeProjectBindingValidation>;

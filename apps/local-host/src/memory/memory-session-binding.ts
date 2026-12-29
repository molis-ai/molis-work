import { actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import type { HostActionClients, HostActionDirectory, HostProjects } from "../project-host-ports.js";
import { isDeepStrictEqual } from "node:util";
import type { ActionCallContext, ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentSessionWriteObservation } from "@molis-ai/molis-work-contracts/services/agent-host";
import { isMemorySessionBindingAction, type MemorySessionBinding, type MemorySessionTarget } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryErrors } from "@molis-ai/molis-work-service-memory";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { installedPluginManifest } from "../installed-stage-identity.js";
import { pluginMemoryScene } from "./memory-plugin-scene.js";
import { isMemorySessionScene } from "@molis-ai/molis-work-contracts/services/memory";

export interface AssistantMemoryBindingProjection {
  session_id: string | null; project_ref: LocalHostProjectReference; archived: boolean;
  /** The plugin's own conversation that carries the work now: what is said and kept is said and kept there. */
  carried_by?: { plugin_id: string; session_id: string };
}
export type AssistantMemoryBindingReader = (id: string) => AssistantMemoryBindingProjection;
export interface MemorySessionOwnerView {
  readonly kind: MemorySessionTarget["kind"];
  readonly id: string;
  readonly plugin_id: string | null;
  readonly provider_id: string | null;
  readonly title: string | null;
}
type Grant = NonNullable<ActionCallContext["memory_session"]>;

const validSelectorId = (value: string | undefined): value is string =>
  typeof value === "string" && value.trim().length > 0 && value.length <= 200;

function validateSessionSelector(input: {
  caller: ActionCallContext; kind: string; id: string; pluginId?: string; providerId?: string; projectRef?: LocalHostProjectReference;
}): { kind: MemorySessionTarget["kind"]; project_id: string } {
  const { caller } = input;
  if (!isDirectLocalPerson(caller))
    throw memoryErrors.forbidden("Session memory requires a direct human caller", { key: "workbench.memory.error.session-only" });
  if (!isMemorySessionScene(input.kind) || !validSelectorId(input.id))
    throw memoryErrors.invalid("Session memory requires a business session", { key: "common.error.invalid" });
  const kind = input.kind as MemorySessionTarget["kind"], project_id = input.projectRef?.project_id;
  if (!project_id || caller.project_id !== project_id) throw memoryErrors.scope("Session belongs to a different project", { key: "workbench.memory.error.session-project" });
  if (kind === "assistant") {
    if (input.pluginId !== undefined || input.providerId !== undefined)
      throw memoryErrors.invalid("Assistant session cannot specify a plugin provider", { key: "common.error.invalid" });
  } else {
    if (!validSelectorId(input.pluginId) || (input.providerId !== undefined && !validSelectorId(input.providerId)))
      throw memoryErrors.invalid("Missing plugin session provider", { key: "common.error.invalid" });
  }
  return { kind, project_id };
}

async function resolvePluginBindingAction(input: {
  localHost: HostActionClients & HostActionDirectory & HostProjects; projectRef: LocalHostProjectReference; caller: ActionCallContext;
  kind: MemorySessionTarget["kind"]; pluginId: string; providerId?: string;
}): Promise<ActionView> {
  const projectId = input.projectRef.project_id;
  const candidates = (await input.localHost.actionClient(input.projectRef).discover(input.caller)).filter(view =>
    isMemorySessionBindingAction(view)
    && view.provider.plugin_id === input.pluginId
    && (input.providerId === undefined || view.provider.provider_id === input.providerId)
    && view.provider.project_id === projectId
    && view.availability.available);
  const choices: ActionView[] = [];
  for (const view of candidates) {
    const pluginId = view.provider.plugin_id!;
    const declaredScene = view.provider.plugin_install_id
      ? await input.localHost.withProject(input.projectRef, runtime => installedPluginManifest(runtime.store.db, view.provider.plugin_install_id!)?.manifest.memory_scene)
      : undefined;
    if (pluginMemoryScene(pluginId, declaredScene, projectId) === input.kind) choices.push(view);
  }
  if (choices.length !== 1 || !choices[0]!.provider.plugin_install_id || !choices[0]!.provider.plugin_id)
    throw memoryErrors.unavailable("Session owner is unavailable", { key: "common.error.unavailable" });
  return choices[0]!;
}

/** One request's original business owner and canonical Session. Never a Session registry or a creation path. */
export async function bindMemorySession(input: {
  localHost: HostActionClients & HostActionDirectory & HostProjects; agentHost: AgentHost; projectRef?: LocalHostProjectReference;
  caller: ActionCallContext; kind: string; id: string; pluginId?: string; providerId?: string;
  mode: "read" | "write" | "delete";
  assistantBinding?: AssistantMemoryBindingReader; acceptedPlan?(binding: MemorySessionBinding): boolean; assertBusiness(): void;
}): Promise<{ context: Grant; owner: MemorySessionOwnerView; dispose(): void }> {
  const { caller } = input;
  const { kind, project_id } = validateSessionSelector(input);
  const client = input.projectRef ? input.localHost.actionClient(input.projectRef) : input.localHost.homeActionClient();
  let pinned: ActionView | undefined, observation: AgentSessionWriteObservation | undefined, closed = false;
  const assertCurrent = () => {
    input.assertBusiness();
    caller.signal?.throwIfAborted();
    if (closed) throw memoryErrors.unavailable("Session memory call ended", { key: "common.error.unavailable" });
    if (pinned) {
      const current = input.localHost.inspectActionMetadata(caller, input.projectRef).find(view => view.capability_id === pinned!.capability_id && view.provider.provider_id === pinned!.provider.provider_id);
      // The original live registration must remain, including removal/re-registration with the same public names.
      if (!current || current.provider !== pinned.provider)
        throw memoryErrors.forbidden("Session provider registration changed", { key: "workbench.memory.error.session-changed" });
      if (!caller.assert_authority_current) throw memoryErrors.unavailable("Missing synchronous session authorization check", { key: "common.error.unavailable" });
      requireSynchronous(caller.assert_authority_current({ capability_id: pinned.capability_id, 
        provider_id: pinned.provider.provider_id }, pinned.action.permissions), "Session authorization check must be synchronous");
    }
    observation?.assert_current();
  };
  const business = async () => {
    assertCurrent();
    if (kind !== "assistant") {
      if (!input.projectRef) throw memoryErrors.scope("Session requires its original project", { key: "workbench.memory.error.session-project" });
      if (!pinned) pinned = await resolvePluginBindingAction({
        localHost: input.localHost, projectRef: input.projectRef, caller, kind, pluginId: input.pluginId!,
        ...(input.providerId !== undefined ? { providerId: input.providerId } : {}),
      });
      const value = await client.invoke(caller, actionReferenceOf(pinned), { session_id: input.id }) as {
        session_id: string; project_id: string; runtime: { runtime_id: string; session_id: string } | null; archived: boolean;
      };
      assertCurrent();
      if (value.session_id !== input.id || value.project_id !== project_id) throw memoryErrors.scope("Session binding belongs to another project", { key: "workbench.memory.error.session-project" });
      return { session: value.runtime, archived: value.archived, plugin_id: pinned.provider.plugin_id!, provider_id: pinned.provider.provider_id,
        title: pinned.provider.title || pinned.provider.plugin_id!, install_id: pinned.provider.plugin_install_id!, owner_project: project_id };
    }
    if (!input.assistantBinding) throw memoryErrors.unavailable("Original assistant session owner is unavailable", { key: "common.error.unavailable" });
    const value = input.assistantBinding(input.id);
    if (value.project_ref.project_id !== project_id) throw memoryErrors.scope("Session belongs to a different project", { key: "workbench.memory.error.session-project" });
    return { session: value.session_id ? { runtime_id: "prologue", session_id: value.session_id } : null, archived: value.archived,
      plugin_id: ASSISTANT_PLUGIN_ID, provider_id: null, title: null, install_id: ASSISTANT_INSTALL_ID, owner_project: project_id };
  };
  const first = await business();
  if (!first.session || first.session.runtime_id !== "prologue") throw memoryErrors.unavailable("No matching runtime session for memory management", { key: "workbench.memory.error.session-missing" });
  const target: MemorySessionTarget = kind === "assistant"
    ? Object.freeze({ kind, id: input.id, project_id })
    : Object.freeze({ kind, id: input.id, project_id, plugin_id: first.plugin_id, provider_id: first.provider_id! });
  const ownerView: MemorySessionOwnerView = Object.freeze({
    kind, id: input.id,
    plugin_id: kind === "assistant" ? null : first.plugin_id,
    provider_id: kind === "assistant" ? null : first.provider_id,
    title: first.title,
  });
  const session = Object.freeze({ ...first.session }), lifecycle = input.agentHost.adapter(session.runtime_id).sessionLifecycle;
  if (!lifecycle?.observeWrites) throw memoryErrors.unavailable("Runtime cannot verify the session binding", { key: "common.error.unavailable" });
  const refresh = async () => {
    assertCurrent();
    observation?.dispose();
    observation = lifecycle.observeWrites!([session]);
    const fresh = await business();
    if (!isDeepStrictEqual(fresh.session, session) || fresh.plugin_id !== first.plugin_id
      || fresh.provider_id !== first.provider_id || fresh.install_id !== first.install_id || fresh.owner_project !== first.owner_project)
      throw memoryErrors.conflict("Session execution binding changed", { key: "workbench.memory.error.session-changed" });
    let current: Awaited<ReturnType<typeof lifecycle.read>>, usingOwnerFallback = false;
    try { current = await lifecycle.read(session); }
    catch {
      const binding = { session, current_scene: kind, target };
      if (input.mode !== "delete" || !input.acceptedPlan?.(binding) || !lifecycle.readOwner)
        throw memoryErrors.conflict("Cannot verify the original session for cleanup", { key: "workbench.settings-memory.original-operation-needs-reconciliation-cleanup-unfinished" }, { cleanup: "needs-reconcile" });
      let owner: Awaited<ReturnType<NonNullable<typeof lifecycle.readOwner>>>;
      try { owner = await lifecycle.readOwner(session); }
      catch { assertCurrent(); throw memoryErrors.conflict("Cannot verify the original session owner for cleanup", { key: "workbench.settings-memory.original-operation-needs-reconciliation-cleanup-unfinished" }, { cleanup: "needs-reconcile" }); }
      assertCurrent();
      if (!owner) throw memoryErrors.conflict("Cannot verify the original session owner for cleanup", { key: "workbench.settings-memory.original-operation-needs-reconciliation-cleanup-unfinished" }, { cleanup: "needs-reconcile" });
      current = { owner } as typeof current;
      usingOwnerFallback = true;
    }
    const owner = current.owner;
    if (owner.actor_id !== caller.actor_id || owner.project_id !== first.owner_project || owner.plugin_id !== first.plugin_id || owner.install_id !== first.install_id)
      throw memoryErrors.forbidden("Runtime session owner mismatch", { key: "common.error.forbidden" }, usingOwnerFallback ? { cleanup: "needs-reconcile" } : undefined);
    if (input.mode === "write" && (fresh.archived || current.view.state !== "active")) throw memoryErrors.conflict("Archived session memory is read-only", { key: "workbench.memory.error.session-archived" });
    assertCurrent();
  };
  const dispose = () => { closed = true; observation?.dispose(); observation = undefined; };
  try {
    await refresh();
    return { context: Object.freeze({ session, current_scene: kind, target, beforeEffect: refresh, assertCurrent }), owner: ownerView, dispose };
  } catch (error) { dispose(); throw error; }
}

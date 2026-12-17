import { ActionError, requireSynchronous, LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { AgentMemoryExecutionControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { MemoryService, memoryErrors, type MemoryBackendPort, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { holdAssetEditPermission, type RevocationTrackedPermissionService } from "../board-permission.js";
import { pluginMemoryScene } from "./memory-plugin-scene.js";

/** A nested action is performed by the delegating plugin named by the Host. */
export function memoryPrincipal(context: ActionCallContext): ActionCallContext["principal"] {
  return isPluginUuid(context.delegated_by) ? { kind: "plugin", plugin_uuid: context.delegated_by } : context.principal;
}

/** What an edit of one memory is asked as: `destructive` when it cannot be taken back (an erase). */
export type MemoryEditEffect = "local_write" | "destructive";

/**
 * Who may change one memory, answered by the Host's one permission service and nothing else: the person's own calls, a grant the person
 * gave, and what the person asks the Assistant to do (`ASSISTANT_ON_REQUEST`). Every caller of a memory edit asks this one function, the
 * directory's actions and the Assistant's own memory tools alike; only an `allow` lets it through.
 */
export function memoryEditCheck(permissions: RevocationTrackedPermissionService, context: ActionCallContext): (id: string, effect: MemoryEditEffect) => void {
  const principal = memoryPrincipal(context);
  // Capture revocation epoch at call entry so a revoke -> immediate re-grant during async work still refuses this in-flight write (C-09).
  const hold = holdAssetEditPermission(permissions, "memory", permissions.revocationEpoch?.());
  const held = new Map<string, () => boolean>();
  return (id, effect) => {
    if (context.actor_id !== LOCAL_PERSON_ACTOR_ID || (principal.kind === "human" && !isMemoryPerson(context)))
      throw memoryErrors.forbidden("Caller cannot edit this memory", { key: "workbench.memory.error.edit-forbidden" });
    const key = `${effect}\u0000${id}`;
    let check = held.get(key);
    if (!check) {
      check = hold(id, context, effect, principal);
      held.set(key, check);
    }
    if (!check()) throw memoryErrors.forbidden("Caller cannot edit this memory", { key: "workbench.memory.error.edit-forbidden" });
  };
}

/** Binds a memory command to the assets it edits, checked now and again at every SDK and ledger write fence. */
export function memoryEditBinding(assertEdit: (id: string, effect: MemoryEditEffect) => void) {
  let targets: readonly string[] = [], effect: MemoryEditEffect = "local_write";
  const check = () => { for (const id of targets) assertEdit(id, effect); };
  return { check, bindEditTargets: (ids: readonly string[], next: MemoryEditEffect = "local_write") => { targets = ids; effect = next; check(); } };
}

export function isMemoryPerson(context: ActionCallContext): boolean {
  return context.audience === "user" && context.actor_id === LOCAL_PERSON_ACTOR_ID && isDirectHuman(context);
}

export function memoryCaller(context: ActionCallContext, work?: { work_id: string; title: string } | null): MemoryCaller {
  const agent = context.audience === "agent" || (context.audience === "user" && context.principal.kind !== "human"), run = agent ? context.runtime_memory : undefined;
  if (agent && (!run || !context.runtime_session_id)) throw new ActionError("memory.unavailable", "Run memory permissions are unavailable", { text_key: "workbench.memory.error.run-expired" });
  if (context.memory_context_selection) {
    if (!agent || !run || !context.runtime_session_id) throw new ActionError("memory.unavailable", "Memory selection requires an active run", { text_key: "common.error.unavailable" });
    context.memory_context_selection.assert_current();
  }
  const consumer = agent ? "agent" : context.audience === "plugin" ? "plugin" : context.audience === "mcp" ? "mcp" : context.audience === "user" && context.principal.kind === "human" ? "ui" : "agent";
  const person = isMemoryPerson(context);
  const session = context.memory_session;
  if (session && !person)
    throw new ActionError("memory.forbidden", "Session memory management requires the original human caller", { text_key: "workbench.memory.error.session-only" });
  session?.assertCurrent();
  const pluginId = run?.plugin_id ?? context.host_plugin?.plugin_id ?? null;
  const declaredScene = context.host_plugin?.declaration.manifest.memory_scene;
  const principal = memoryPrincipal(context);
  const by = principal.kind === "human" ? (person ? "person" : "unknown") : principal.kind === "system" ? "policy"
    : principal.kind === "assistant" ? "assistant" : principal;
  return { by, actor_id: LOCAL_PERSON_ACTOR_ID, project_id: context.project_id, consumer, plugin_id: pluginId, work: work ?? null,
    ...(pluginId ? { current_scene: pluginMemoryScene(pluginId, declaredScene, context.project_id) } : {}),
    ...(session ? { session_id: session.session.session_id, memory_session: structuredClone({ session: session.session, current_scene: session.current_scene, target: session.target }),
      current_scene: session.current_scene, purpose: "management" as const } : {}),
    ...(context.memory_context_selection ? { context_selection: true } : {}),
    ...(run ? { session_id: context.runtime_session_id, purpose: "task" as const, current_scene: run.current_scene, class_restrictions: structuredClone(run.class_restrictions) } : {}),
    ...(context.memory_operation_id ?? context.call_id ? { operation_id: context.memory_operation_id ?? context.call_id } : {}),
    ...(context.signal ? { signal: context.signal } : {}),
    person };
}

/** The HTTP replay key protects one transport request; this identity belongs to one unchanged Memory command. */
export function memoryCommandBody(input: Record<string, unknown>): { body: Record<string, unknown>; operation_id?: string } {
  const { operation_id, ...body } = input;
  if (operation_id === undefined) return { body };
  if (!isUuid(operation_id)) {
    throw new ActionError("memory.invalid", "Invalid memory operation ID", { text_key: "common.error.invalid" });
  }
  return { body, operation_id };
}

function memoryExecutionControl(context: ActionExecutionContext, alive: () => boolean): AgentMemoryExecutionControl {
  const assert_current = () => {
    if (!alive()) throw new ActionError("actions.expired", "Memory service closed", { text_key: "common.error.conflict" });
    context.signal?.throwIfAborted();
    context.memory_context_selection?.assert_current();
    context.memory_session?.assertCurrent();
    requireSynchronous(context.assert_authority_current?.(), "Memory authorization check must be synchronous");
  };
  return { beforeEffect: async () => { await context.beforeEffect(); await context.memory_session?.beforeEffect(); assert_current(); }, assert_current };
}

/** Each ledger operation checks this invocation. Queued proposals use the same checked methods when they reach the SDK and SQL. */
function controlledMemoryLedger(ledger: MemoryLedgerPort, control: AgentMemoryExecutionControl): MemoryLedgerPort {
  return new Proxy(ledger, { get(target, key) {
    if (key === "forgetting") return {
      read: () => { control.assert_current(); return target.forgetting.read(); },
      accept: (selection: Parameters<MemoryLedgerPort["forgetting"]["accept"]>[0]) => { control.assert_current(); return target.forgetting.accept(selection); },
    };
    const value: unknown = Reflect.get(target, key);
    if (typeof value !== "function") return value;
    return (...args: unknown[]) => { control.assert_current(); return Reflect.apply(value, target, args); };
  } });
}

export function memoryCallService(context: ActionExecutionContext, ports: ConstructorParameters<typeof MemoryService>[0],
  backend: (control: AgentMemoryExecutionControl) => MemoryBackendPort, alive: () => boolean,
  assertEdit: (id: string, effect: MemoryEditEffect) => void): MemoryService {
  const { check: checkTargets, bindEditTargets } = memoryEditBinding(assertEdit);
  const control = memoryExecutionControl(context, alive);
  return controlledMemoryService({ ...ports, bindEditTargets }, backend, { beforeEffect: async () => { await control.beforeEffect(); checkTargets(); },
    assert_current: () => { control.assert_current(); checkTargets(); } });
}

/** A trusted background invocation restores its own source checks, never an expired HTTP call's authority. */
export function controlledMemoryService(ports: ConstructorParameters<typeof MemoryService>[0],
  backend: (control: AgentMemoryExecutionControl) => MemoryBackendPort, control: AgentMemoryExecutionControl): MemoryService {
  return new MemoryService({ ...ports, beforeEffect: () => control.beforeEffect(), assertCurrent: () => control.assert_current(), backend: backend(control), ledger: controlledMemoryLedger(ports.ledger, control) });
}

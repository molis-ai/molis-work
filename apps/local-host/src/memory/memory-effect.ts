import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { ActionError, requireSynchronous, LOCAL_PERSON_ACTOR_ID, type ActionExecutionContext, type ActionCallContext, errorCode } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { memoryStorePlace, type AgentMemoryCandidateEntry, type AgentMemoryCapability, type AgentMemoryEntry, type AgentMemoryExecutionControl } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { isUnreadableRow, MemoryService, memoryErrors, purgeProjectMemories, type MemoryBackendPort, type MemoryCaller } from "@molis-ai/molis-work-service-memory";
import { hasStorageBusinessFiles } from "@molis-ai/molis-work-storage";
import { agentRuntimeDirectory } from "../agent-runtime-paths.js";
import { holdAssetEditPermission, type RevocationTrackedPermissionService } from "../board-permission.js";
import { ProjectDeletedDeferred, projectDeletedRegistrar } from "../project-deleted-hooks.js";
import { MEMORY_OWNER, memoryOwnerWithoutService } from "../project-deletion-service.js";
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
  return isDirectLocalPerson(context);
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
    ...(run ? { session_id: context.runtime_session_id, purpose: "task" as const, current_scene: run.current_scene, spaces: [...run.spaces], ...(run.skipped ? { skipped: [...run.skipped] } : {}), ...(run.character ? { character: run.character } : {}) } : {}),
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

// --- Prologue Memory backend adapter ---

/**
 * Prologue Memory of the runtime as the memory service's store. All of a person's memories are in one place of it (`memoryStorePlace`),
 * named here and nowhere else; who reads one is the spaces it carries.
 */
export function prologueMemoryBackend(source: () => Promise<AgentMemoryCapability>, control?: AgentMemoryExecutionControl, caller?: MemoryCaller): MemoryBackendPort {
  const store = async () => {
    if (!caller) throw memoryErrors.off("Memory backend requires a trusted caller", { key: "common.error.invalid" });
    const memory = (await source()).withCaller({ actor_id: caller.actor_id, project_id: caller.project_id, consumer: caller.consumer,
      ...(caller.plugin_id ? { plugin_id: caller.plugin_id } : {}), ...(caller.for_plugin ? { for_plugin: caller.for_plugin } : {}), ...(caller.person !== undefined ? { person: caller.person } : {}),
      ...(caller.session_id ? { session_id: caller.session_id } : {}),
      ...(caller.memory_session ? { memory_session: structuredClone(caller.memory_session) } : {}),
      ...(caller.context_selection ? { run_explicit: true } : {}),
      ...(caller.source_use ? { source_use: caller.source_use } : {}),
      ...(caller.candidate_access ? { candidate_access: structuredClone(caller.candidate_access) } : {}),
      ...(caller.spaces ? { spaces: [...caller.spaces] } : {}), ...(caller.facts ? { facts: structuredClone(caller.facts) } : {}), ...(caller.screened ? { screened: true as const } : {}),
      ...(caller.character ? { character_id: caller.character.id } : {}),
      ...(caller.change ? { change: caller.change } : {}), ...(caller.erase_target ? { erase_target: caller.erase_target } : {}),
      current_scene: caller.current_scene ?? (caller.plugin_id ? pluginMemoryScene(caller.plugin_id, undefined, caller.project_id) : caller.consumer === "assistant" ? "assistant" : "common"), purpose: caller.purpose ?? "management" });
    if (!control) return memory;
    if (!memory.withExecution) throw memoryErrors.off("Memory backend lacks execution control", { key: "common.error.invalid" });
    return memory.withExecution(control);
  };
  const place = () => memoryStorePlace(caller!.actor_id);
  const placed = <T extends object>(input: T) => ({ ...input, ...place() });
  const view = ({ scope: _scope, owner: _owner, ...entry }: AgentMemoryEntry) => entry;
  const candidateView = ({ scope: _scope, owner: _owner, ...entry }: AgentMemoryCandidateEntry) => entry;
  return {
    previewSessionPurge: async input => {
      const memory = await store();
      if (!memory.previewSessionPurge) throw memoryErrors.unavailable("Session purge preview is unavailable", { key: "common.error.unavailable" });
      const page = await memory.previewSessionPurge(input), here = place();
      // What an earlier version kept under another name is never read, nor cleared by this.
      return { ...page, items: page.items.filter(item => item.scope === here.scope && item.owner === here.owner).map(({ scope: _scope, owner: _owner, ...item }) => item) };
    },
    purgeSessionTarget: async input => {
      const memory = await store();
      if (!memory.purgeSessionTarget) throw memoryErrors.unavailable("Session purge cannot resume from the original decision", { key: "common.error.unavailable" });
      return memory.purgeSessionTarget(placed(input));
    },
    withCaller: ({ signal, ...identity }) => prologueMemoryBackend(source, control, Object.freeze({ ...structuredClone(identity), ...(signal ? { signal } : {}) })),
    observeWrites: async () => (await store()).observeWrites(),
    list: async () => { const { scope, owner } = place(); return (await (await store()).list(scope, owner)).map(view); },
    page: async input => {
      const page = await (await store()).page(placed(input));
      return { ...page, items: page.items.map(view) };
    },
    history: async input => {
      const { scope: _scope, owner: _owner, ...page } = await (await store()).history(placed(input));
      return page;
    },
    write: async input => view(await (await store()).write(placed(input))),
    update: async input => view(await (await store()).update(placed(input))),
    restore: async input => view(await (await store()).restore(placed(input))),
    renew: async input => view(await (await store()).renew(placed(input))),
    setMeta: async input => view(await (await store()).setMeta(placed(input))),
    disable: async input => view(await (await store()).disable(placed(input))),
    resume: async input => view(await (await store()).resume(placed(input))),
    previewMutation: async input => (await store()).previewMutation(placed(input)),
    tombstone: async input => view(await (await store()).tombstone(placed(input))),
    remove: async input => (await store()).remove(placed(input)),
    screen: async text => { const memory = await source(); if (!memory.screen) throw memoryErrors.off("Memory screening is unavailable", { key: "common.error.invalid" }); return memory.screen(text); },
    previewBatch: async input => (await store()).previewBatch(placed(input)),
    applyBatch: async input => (await store()).applyBatch(input),
    candidates: {
      form: async ({ slots, ...input }) => (await store()).candidates.form({ ...input, ...(slots ? { slots: slots.map(placed) } : {}) }),
      propose: async input => candidateView(await (await store()).candidates.propose(placed(input))),
      list: async () => { const { scope, owner } = place(); return (await (await store()).candidates.list(scope, owner)).map(candidateView); },
      get: async input => {
        const memory = await store();
        const found = await memory.candidates.get(placed(input)).catch((error: unknown) => {
          // Proposal intake checks ledger IDs omitted by the candidate list. Keep that scan's bad-row isolation
          // for those lookups only. Management and formation receipts still report a corrupt record.
          if (caller?.candidate_access?.purpose === "proposal-check" && isUnreadableRow(error)) return undefined;
          throw error;
        });
        return found ? candidateView(found) : undefined;
      },
      accept: async input => view(await (await store()).candidates.accept(placed(input))),
      promote: async input => view(await (await store()).candidates.promote(placed(input))),
      settleInto: async input => view(await (await store()).candidates.settleInto(placed(input))),
      close: async input => (await store()).candidates.close(placed(input)),
    },
  };
}

// --- Project deletion hook for Memory ---

/** The existing project-deletion receipt owns this exception to a project's normal live-owner check. */
export function registerMemoryProjectDeletion(ports: {
  homeDirectory: string; backend: MemoryBackendPort; ledger: MemoryLedgerPort;
  alive(): boolean; executes(): boolean; ready(): Promise<void>; started?(): Promise<void>;
  projectExists?(projectId: string): Promise<boolean | null>;
}): { deletingProject(): string | undefined; dispose(): void } {
  const deleting = new AsyncLocalStorage<{ project: string; active: boolean }>();
  let runtimeHere = false;
  void ports.started?.().then(() => { runtimeHere = true; }).catch(() => undefined);
  const executes = () => ports.executes() || runtimeHere;
  const runtimeExists = () => hasStorageBusinessFiles(agentRuntimeDirectory(ports.homeDirectory));
  const elsewhere = memoryOwnerWithoutService(ports.homeDirectory);
  const whileRuntimeIsOurs = async <T>(work: () => Promise<T>): Promise<T> => {
    try { return await work(); }
    catch (error) {
      if (errorCode(error) === "agent.storage_busy") throw new ProjectDeletedDeferred("Another process holds the agent store for project memory cleanup");
      throw error;
    }
  };
  const dispose = projectDeletedRegistrar(ports.homeDirectory).register({ ...MEMORY_OWNER, alive: ports.alive,
    check: () => executes() ? (runtimeExists() ? whileRuntimeIsOurs(() => ports.ready()) : undefined) : elsewhere.check?.(),
    clear: async (projectId, receipt) => {
      if (receipt && (receipt.project_id !== projectId || !receipt.deletion_id.trim())) throw memoryErrors.forbidden("Project deletion receipt is outside the cleanup scope", { key: "common.error.forbidden" });
      if (!executes()) return elsewhere.clear(projectId, receipt);
      await whileRuntimeIsOurs(async () => {
        const hasRuntime = runtimeExists();
        if (hasRuntime) await ports.ready();
        const saved = ports.ledger.task("project-delete", LOCAL_PERSON_ACTOR_ID, projectId)?.body as { operation_id?: string; complete?: boolean } | undefined;
        if (!receipt && await ports.projectExists?.(projectId) !== true) throw memoryErrors.forbidden("Memory cleanup requires a current project deletion receipt", { key: "common.error.forbidden" });
        const operation = receipt?.deletion_id ?? (saved?.complete === false && saved.operation_id ? saved.operation_id : `memory-project-delete:${randomUUID()}`);
        const record = (complete: boolean) => { if (!receipt) ports.ledger.saveTask("project-delete", LOCAL_PERSON_ACTOR_ID, projectId, { operation_id: operation, complete }, new Date().toISOString()); };
        record(false);
        const frame = { project: projectId, active: true };
        try {
          await deleting.run(frame, () => purgeProjectMemories({ backend: hasRuntime ? ports.backend : null, ledger: ports.ledger,
            caller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: projectId, consumer: "ui", person: true,
              current_scene: "common", purpose: "management", operation_id: operation } }, projectId));
          record(true);
        } finally { frame.active = false; }
      });
    } });
  return { deletingProject: () => { const frame = deleting.getStore(); return frame?.active ? frame.project : undefined; }, dispose };
}

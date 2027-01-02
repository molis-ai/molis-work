import { DatabaseSync } from "node:sqlite";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { characterRoleActions, type CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import type { PluginAgentRole, PluginAgentStartInput, PluginAgentWork, PluginExecutionControl, PluginNotificationClient, PluginNotificationPost } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionService, assertActionInput } from "@molis-ai/molis-work-kernel";
import { ActionError, type ActionAvailability, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionReference, type BoundActionClient, type WorkflowPayload } from "@molis-ai/molis-work-contracts/platform/actions";
import { unattendedWorkId } from "@molis-ai/molis-work-contracts/platform/permissions";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createWorkflowsActionHandlers, lent, workflowsManifest, WorkflowsStore, WORKFLOWS_DATABASE, type WorkflowRun, type WorkflowsActionPorts } from "@molis-ai/molis-work-plugin-workflows";

export const noWorkflowModel = { available: false, code: "actions.model_required", reason: "No text model configured", text_key: "common.error.model-required" } as const;

/** Publishing has its own tests; these never fix a version. */
const noFixedVersions = new Proxy({}, { get: () => () => { throw new Error("not under test"); } }) as WorkflowsActionPorts["fixedVersions"];

/** What the Runtime gives the handlers that a test replaces. */
export interface WorkflowsPortOptions {
  readonly textModel?: ActionAvailability;
  readonly complete?: WorkflowsActionPorts["complete"];
  /** Hears every saved change of a run. */
  readonly moved?: (run: WorkflowRun) => void;
  /** What a write waits for before its caller hears that it was made, as in the product, where the plugin and the database are in different processes. */
  readonly heard?: () => Promise<void>;
  /** What the platform keeps for workflows that start by themselves (`autoPlatform`). */
  readonly auto?: AutoPlatform;
}

/** The person's grants, the times and the notices, as the platform keeps them for one project; the Host's own have their own tests. */
export interface AutoPlatform { /** The person holds back what runs by itself until then. */ held?: string; /** The platform would not have it done just now. */ refuses?: true; readonly grants: Map<string, { version: string; since: string }>; readonly times: Map<string, unknown>; readonly missed: { entry_key: string; due_at: string }[]; readonly notices: PluginNotificationPost[]; /** The workflows whose notices were taken down, each time. */ readonly settled: string[]; /** Says and takes down in place of the two lists above. */ notifications?: PluginNotificationClient }
export const autoPlatform = (): AutoPlatform => ({ grants: new Map(), times: new Map(), missed: [], notices: [], settled: [] });

/** The AI that steps hand work to, as a test has it answer (`agentsOf`). The Host's own, which lets only what the person pressed do so, has its own tests. */
export interface WorkflowsAgents { start(work: PluginAgentStartInput, caller: ActionCallContext): Promise<{ id: string }>; read(id: string): Promise<Omit<PluginAgentWork, "open"> & Partial<Pick<PluginAgentWork, "open">>>; stop?(id: string): Promise<void>; /** Left out: everyone in the catalog takes work. */ roles?(): Promise<readonly PluginAgentRole[]> }
const agents = new WeakMap<ActionClient, WorkflowsAgents>();
export const agentsOf = (service: ActionClient, serve: WorkflowsAgents): void => { agents.set(service, serve); };

/** A store over a library of its own, as the Runtime opens one for a partition. */
export function memoryWorkflowsStore(db = new DatabaseSync(":memory:")): WorkflowsStore {
  db.exec(WORKFLOWS_DATABASE.schema);
  return new WorkflowsStore({ get: (sql, values = []) => db.prepare(sql).get(...values) as Record<string, unknown> | undefined,
    all: (sql, values = []) => db.prepare(sql).all(...values) as Record<string, unknown>[], run: (sql, values = []) => db.prepare(sql).run(...values) }, () => db.close());
}

/**
 * The ports the plugin builds from the Runtime's services, over a store a test opened and an action service it registered other plugins on. A
 * nested call is the original caller's under the workflow audience, handed on by this plugin, which is what the delegation service does; one
 * from the background carries no proof that the person pressed anything, as the Runtime's background scope does not (`source`).
 */
export function workflowsTestPorts(store: WorkflowsStore, service: ActionClient, caller: () => ActionCallContext, options: WorkflowsPortOptions = {}) {
  const running = new Set<Promise<unknown>>(), background = new WeakSet<object>();
  // By what a control checks with, which stays the same on a copy that also says which work it is for.
  const itself = new WeakMap<object, ActionCallContext>();
  const nested = (control: PluginExecutionControl): ActionCallContext => ({ ...(itself.get(control.beforeEffect) ?? caller()), ...(control.signal ? { signal: control.signal } : {}), audience: "workflow",
    delegated_by: workflowsManifest.plugin_uuid, delegated_audience: (itself.get(control.beforeEffect) ?? caller()).audience, ...(background.has(control.beforeEffect) || itself.has(control.beforeEffect) ? {} : { delegated_from_person: true as const }) });
  /** Set while the platform calls a command as a workflow the person turned on: what it starts goes on as that workflow. */
  let acting: ActionCallContext | undefined;
  const { auto } = options;
  const platform: Partial<WorkflowsActionPorts> = !auto ? {} : {
    unattended: { standing: id => auto.grants.get(id) ?? null, withdraw: async id => { auto.grants.delete(id); },
      run: async (id, version, command, input) => {
        if (auto.refuses || auto.grants.get(id)?.version !== version) throw new ActionError("actions.forbidden", "not on", { text_key: "" });
        acting = { actor_id: `workflow:${id}`, project_id: caller().project_id, audience: "workflow", principal: { kind: "workflow", workflow_id: unattendedWorkId(workflowsManifest.plugin_uuid, id) }, permissions: caller().permissions } as ActionCallContext;
        try { return await service.invoke(acting, command, input) as never; } finally { acting = undefined; }
      } },
    due: { register: entry => { auto.times.set(entry.entry_key, entry.due_at); return { ...entry, ...(auto.held && entry.work ? { held_until: auto.held } : {}) }; }, repeat: (entry_key, timing) => { auto.times.set(entry_key, timing); return { entry_key, due_at: "" }; }, watch: (entry_key, watch) => { auto.times.set(entry_key, watch); }, cancel: key => auto.times.delete(key),
      trackUntilMissed() { throw new Error("Unexpected missed-time tracking"); }, confirmUnmissed() { throw new Error("Unexpected missed-time check"); },
      list: () => ({ items: [], next_cursor: null }), missed: page => ({ items: auto.missed.filter(one => one.entry_key === page?.entry_key), next_cursor: null }) },
    notifications: auto.notifications ?? { send: async input => { auto.notices.push(input); return { notification_id: input.key, outcome: "new" }; }, settle: async ({ id, key_prefix }) => { if (key_prefix === undefined) auto.settled.push(id); } },
  };
  const own = ownPartitionStores<WorkflowsStore>(run => run(store)), { heard } = options;
  const ports: WorkflowsActionPorts = { ...platform, ...own, ...(heard ? { write: async (run, more) => { const made = await own.write(run, more); await heard(); return made; } } : {}), fixedVersions: noFixedVersions,
    background: { async start(work, { signal } = {}) {
      const control: PluginExecutionControl = { ...(signal ? { signal } : {}), beforeEffect: async () => { signal?.throwIfAborted(); }, assert_authority_current: () => signal?.throwIfAborted() };
      background.add(control.beforeEffect);
      if (acting) itself.set(control.beforeEffect, acting);
      const result = Promise.resolve().then(() => work(control));
      running.add(result); void result.finally(() => running.delete(result)).catch(() => undefined);
      return { result, cancel: () => undefined };
    } },
    reach: control => ({
      discover: async () => service.discover(nested(control)),
      find: async reference => (await service.discover(nested(control))).find(row => row.capability_id === reference.capability_id && (!reference.provider_id || row.provider.provider_id === reference.provider_id)),
      invoke: (reference, input) => service.invoke(nested(control), reference, input),
      check: async (reference: ActionReference, input: unknown) => {
        const view = (await service.discover(nested(control))).find(row => row.capability_id === reference.capability_id && (!reference.provider_id || row.provider.provider_id === reference.provider_id));
        if (!view) throw new ActionError("actions.dependency_missing", "Action unavailable", { text_key: "common.error.unavailable" });
        assertActionInput(view.action.input_schema, input);
      },
      hand: async work => {
        const by = nested(control);
        if (by.principal.kind !== "human") throw new ActionError("actions.person_required", "Only the person has work done outside the plugin", { text_key: "" });
        return agents.get(service)!.start(work, by);
      },
      workers: async () => await agents.get(service)?.roles?.() ?? lent(await service.invoke(caller(), characterRoleActions.list, {}) as CharacterRoleCatalog),
    }),
    textModel: () => options.textModel ?? noWorkflowModel, moved: run => options.moved?.(run), report: async () => undefined,
    // As the platform answers it: with `after`, once the work stands otherwise.
    agents: { read: async (id, change) => {
      for (;;) {
        const at = { open: null, ...await agents.get(service)!.read(String(id)) };
        if (at.state !== change?.after) return at;
        await new Promise(resolve => setTimeout(resolve, 5));
        change.signal?.throwIfAborted();
      }
    }, stop: async id => { await agents.get(service)!.stop?.(String(id)); } },
    ...(options.complete ? { complete: options.complete } : {}) };
  return { ports, /** Waits until nothing is carried on any more. */ settled: async () => { while (running.size) await Promise.allSettled([...running]); } };
}

/** A fresh action service with the Workflows actions registered over `store`, for a project. */
export function workflowsTestService(store: WorkflowsStore, projectId: string, caller: () => ActionCallContext, options: WorkflowsPortOptions = {}) {
  // The Host's permission service has its own tests; here every plugin this one hands a call to is allowed.
  const service = new ActionService(undefined, { pluginPermits: () => true }), { ports, settled } = workflowsTestPorts(store, service, caller, options);
  service.registerProvider({ provider: { provider_id: workflowsManifest.plugin_uuid, plugin_id: workflowsManifest.plugin_uuid, title: workflowsManifest.name, kind: "plugin", project_id: projectId },
    definitions: workflowsManifest.actions!, handlers: createWorkflowsActionHandlers(projectId, ports) });
  return { service, settled };
}

/** Read through the same cursors the step picker uses. */
export async function workflowChoices<T>(get: (cursor: string | null) => Promise<Page<T>>): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | null = null;
  do {
    const page: Page<T> = await get(cursor);
    rows.push(...page.items);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return rows;
}

/** Hands text to a content station the way a step does: through the receiver it declares, under the delivery's own request. */
export async function deliverTo(actions: BoundActionClient, station: string, payload: { title: string; body: string; url?: string | null; source?: string | null }, request_id: string): Promise<{ readonly item_id: string; readonly title: string }> {
  const receive = (await actions.discover()).find(view => view.action.workflow_content?.id === station && view.action.workflow_content.role === "receive" && view.availability.available);
  if (!receive) throw new Error(`No station receives as ${station}`);
  const { subject, title } = await actions.invoke({ capability_id: receive.capability_id, provider_id: receive.provider.provider_id } as ActionDefinition<WorkflowPayload & { request_id: string }, { subject: { id: string }; title: string }>, { ...payload, request_id });
  return { item_id: subject.id, title };
}

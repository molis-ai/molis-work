import { callingWork, pressedByPerson, type SetBy, type AssistantProjectLive, purgeAssistantWorks, assistantRoundActions, actionKey, assistantErrors, AssistantStore, ASSISTANT_STORE_NAME, type StoredWork, ASSISTANT_HOME_TABLES, workPartition, AssistantRelations, assertPersonDecisionProject, type AssistantPersonDecision, type PersonActions, type ExecutorHanded } from "@molis-ai/molis-work-service-assistant";
import { partitionHeldUntil } from "../partition-platform-services.js";
import { HostAssistantStore, relationsLedger } from "./assistant-host-store.js";
import { isExactAction, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostPersonEntry, HostPluginReach, HostProjects } from "../project-host-ports.js";
import { activeLocale } from "@molis-ai/molis-work-host-base";
import { projectActionLocaleReaders } from "../web-mcp-action-settings.js";
import { resolveActionLibraryWords } from "../action-words.js";
import { type WorkExecutorTelling, type ActionCallContext, type ActionView, type ExactActionReference, LOCAL_PERSON_ACTOR_ID, requireSynchronous, ActionError, exactBoundActionView, bindActionClient, exactActionView, undoesHere, workExecutorRoleOf, type ActionDefinition, type ActionNamedSkills, type BoundActionClient, type HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference, HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { openHomeSqliteDatabase, homeSqlitePath, openHomeBlockDatabase, registerHomeTables } from "@molis-ai/molis-work-storage";
import { ASSISTANT_PLUGIN_ID, ASSISTANT_INSTALL_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { changeArrivedChecker, type PrologueNodeAdapterOptions, type RelayedWords, type TaskPromptDelivery } from "@molis-ai/molis-work-service-agent-host";
import {
  connectorManagementActions, connectorReadyChecker, connectorSetupChecker, type ConnectorSetupCheckScope, type ManagedConnectorView,
} from "@molis-ai/molis-work-service-connectors";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import { activePermissionService } from "../permission-host.js";
import { existsSync } from "node:fs";
import { CONTEXT_LEDGER_HOME_TABLES } from "@molis-ai/molis-work-module-context-ledger";
import { ProjectDeletedDeferred } from "../project-deleted-hooks.js";
import type { OwnedPrompt, PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { matchingActions } from "../local-host-project-line.js";
import { localWebActionContext } from "../local-web-actions.js";
import { AUTOMATION_ADOPTION_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { withAutomationCardDecision } from "../automation-adoption.js";

const metadataCaller = (reference: LocalHostProjectReference): ActionCallContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID, project_id: reference.project_id, audience: "agent", principal: { kind: "assistant" }, permissions: [],
});

type Metadata = Omit<ActionView, "availability">;

function policyOf(view: Metadata, policies: ReturnType<AssistantStore["policies"]["read"]>, words: ReturnType<typeof resolveActionLibraryWords<Metadata>>) {
  const action = actionReferenceOf(view);
  const key = actionKey(action), reversible = view.operation === "command" && undoesHere(view) && Boolean(view.action.undo || view.action.nothing_to_undo);
  return { ...action, ...policies.forAction(key), reversible,
    provider: words.providers.get(view) ?? view.provider.title, title: words.titles.get(view) ?? view.action.title,
    description: words.descriptions.get(view) ?? view.action.description,
    operation: view.operation, effect: view.action.effect, scope: view.action.scope };
}

/**
 * What the Assistant may use here. A plugin this project does not reach (taken out of it, BL-088) keeps its actions registered so a call
 * is refused as off here; they are not offered (S-72): the same judgement actions use (`projectPluginReach`).
 */
async function reachable(host: HostActionDirectory & HostHomeParts & HostPluginReach & HostProjects, reference: LocalHostProjectReference): Promise<(view: Metadata) => boolean> {
  const reaches = await host.projectPluginReach(reference.project_id);
  return view => !view.provider.plugin_id || reaches(view.provider.plugin_id) !== false;
}

export async function assistantActionPolicies(host: HostActionDirectory & HostHomeParts & HostPluginReach & HostProjects, store: AssistantStore, reference: LocalHostProjectReference) {
  const catalog = await host.inspectPreparedActionMetadata(metadataCaller(reference), reference);
  const listed = await reachable(host, reference);
  const visible = catalog.filter(listed);
  const words = resolveActionLibraryWords(visible, { host, projectReaders: await projectActionLocaleReaders(host, reference) });
  const policies = store.policies.read(LOCAL_PERSON_ACTOR_ID);
  return visible.map(view => policyOf(view, policies, words));
}

export async function assistantActionPolicyView(host: HostActionDirectory & HostHomeParts & HostPluginReach & HostProjects, store: AssistantStore, reference: LocalHostProjectReference,
  action: ExactActionReference) {
  const caller = metadataCaller(reference), matches = (view: Metadata) => isExactAction(view, action);
  const selected = (await host.inspectPreparedActionMetadata(caller, reference)).find(matches);
  // Read and switched the way it is listed: a plugin this project does not reach has none of its actions here.
  if (!selected || !(await reachable(host, reference))(selected)) return undefined;
  const assertCurrent = () => {
    const current = host.inspectActionMetadata(caller, reference).find(matches);
    if (!current || current.action !== selected.action || current.provider !== selected.provider) throw assistantErrors.conflict("Action or provider changed", { key: "workbench.assistant.error.action-changed" });
  };
  const words = resolveActionLibraryWords([selected], { host, projectReaders: await projectActionLocaleReaders(host, reference) });
  assertCurrent();
  return { ...policyOf(selected, store.policies.read(LOCAL_PERSON_ACTOR_ID), words), assertCurrent };
}

export async function changeAssistantActionPolicy(host: HostActionDirectory & HostHomeParts & HostPluginReach & HostProjects, store: AssistantStore, reference: LocalHostProjectReference,
  action: ExactActionReference, input: { expected: string; enabled?: boolean; confirm_always?: boolean }, control: { beforeEffect(): void | Promise<void>; assertCurrent(): void }) {
  const selected = await assistantActionPolicyView(host, store, reference, action);
  if (!selected) throw assistantErrors.not_found("Action missing from the directory", { key: "workbench.assistant.error.action-gone" });
  return writeAssistantActionPolicy(store, selected, input, control);
}

export async function writeAssistantActionPolicy(store: AssistantStore, selected: NonNullable<Awaited<ReturnType<typeof assistantActionPolicyView>>>,
  input: { expected: string; enabled?: boolean; confirm_always?: boolean }, control: { beforeEffect(): void | Promise<void>; assertCurrent(): void }) {
  if (input.confirm_always !== undefined && !selected.reversible) throw assistantErrors.invalid("Action confirmation policy is fixed", { key: "workbench.assistant.error.confirmation-fixed" });
  await control.beforeEffect();
  return store.policies.change(LOCAL_PERSON_ACTOR_ID, actionKey(selected), input, () => {
    control.assertCurrent(); selected.assertCurrent();
  });
}

/** Restores only permission to read this session's own setup state, never an old round's general action grant. */
async function withConnectionActions<T>(home: string, localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts, scope: ConnectorSetupCheckScope, required: typeof connectorManagementActions.authorization | typeof connectorManagementActions.list, read: (actions: AgentActionClient, work: StoredWork) => Promise<T>): Promise<T> {
  const db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME);
  try {
    const store = new HostAssistantStore(db, undefined, () => activePermissionService(home));
    const work = scopedWork(store, scope);
    const grants = () => JSON.stringify([...store.disabledActions(scope.actor_id)].sort()), expectedGrants = grants();
    const nonDraftState = ({ revision: _r, draft_revision: _dr, updated_at: _u, draft: _d, draft_base: _db, draft_view_base: _dvb, held_drafts: _hd, question_drafts: _qd, ...rest }: StoredWork) => rest;
    const expectedState = nonDraftState(work);
    // Pure draft saves do not alter work authority or state; any non-draft work change or grant change still fences the check.
    const current = () => {
      if (!isDeepStrictEqual(nonDraftState(store.get(scope.actor_id, work.work_id)), expectedState) || grants() !== expectedGrants) {
        throw new ActionError("actions.conflict", "Work or grants changed during wait", { text_key: "workbench.assistant.error.work-permissions-changed" });
      }
    };
    // The role this work carries is the round's own: its pinned version is checked by the round's guards, not again here.
    const authority = assistantRoundActions(localHost, work);
    const actions = await authority.actions!("prologue", { validate: current });
    const expected = required;
    const available = !!(await exactBoundActionView(actions, { ...expected, provider_id: "system.connectors" }))?.availability.available;
    current();
    if (!available) throw new ActionError("actions.forbidden", "Assistant cannot read connection status", { text_key: "workbench.assistant.error.connection-forbidden" });
    const result = await read(actions, work); current(); return result;
  } finally { db.close(); }
}

/** Whose conversation a look is for, as the Assistant's own record has it: one that is put away, stopped or not its own waits for nothing. */
function scopedWork(store: AssistantStore, scope: ConnectorSetupCheckScope): StoredWork {
  const work = store.list(scope.actor_id, { limit: Number.MAX_SAFE_INTEGER }).find(row => row.session_id === scope.session_id);
  if (scope.plugin_id !== ASSISTANT_PLUGIN_ID || !work || work.archived || work.continuation_hold === "stopped" || work.executor.kind !== "assistant" || work.reply_target
    || workPartition(work) !== scope.project_id) throw new ActionError("actions.forbidden", "Original assistant work unavailable", { text_key: "workbench.assistant.error.work-unavailable" });
  return work;
}

/** `molis.change-arrived` (S-27): reads only the answer the Assistant keeps for that wait of that very conversation. It calls no action and no model, and needs no service running. */
const assistantChangeChecker = (home: string) => changeArrivedChecker({ async kept(scope, change_id) {
  let db: ReturnType<typeof openHomeSqliteDatabase> | undefined;
  try {
    db = openHomeSqliteDatabase(home, ASSISTANT_STORE_NAME);
    const store = new HostAssistantStore(db, undefined, () => activePermissionService(home)), work = scopedWork(store, scope), wait = store.changeWaits.get(change_id);
    if (wait?.work_id !== work.work_id) throw new ActionError("actions.forbidden", "This conversation has no such wait", { text_key: "common.error.forbidden" });
    // While the person holds back what runs by itself it is not there yet, so that nothing else the conversation goes on from takes it along.
    return partitionHeldUntil(home, scope.project_id) === null ? wait.answer?.outcome : undefined;
  } catch (error) {
    // A library that cannot be read just now says no to nobody: this look tells nothing, and the next one reads it again.
    if (error instanceof ActionError && error.code === "actions.forbidden") throw error;
    throw new ActionError("actions.conflict", "What is kept of the wait cannot be read now", { text_key: "common.error.unavailable", cause: error });
  } finally { db?.close(); }
} });

/** The factory is shared by the composition root and isolated integration verification. */
export function assistantConnectionCheckers(home: string, localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts): NonNullable<NonNullable<PrologueNodeAdapterOptions["checks"]>["owned"]> {
  return [assistantChangeChecker(home), connectorSetupChecker(home, scope => withConnectionActions(home, localHost, scope, connectorManagementActions.authorization, async () => undefined)),
    connectorReadyChecker((scope, signal) => withConnectionActions(home, localHost, scope, connectorManagementActions.list, async (actions, work) => {
      const result = await actions.invoke({ capability_id: connectorManagementActions.list.capability_id, provider_id: "system.connectors" }, {}, signal) as { connections: ManagedConnectorView[] };
      return { connections: result.connections, paused: work.continuation_hold === "paused" || work.continuation_hold === "input" };
    }))];
}

/** Removes what the Assistant keeps of a project that is gone; `live` is the running Assistant, without which a project with works waits for it. */
export async function purgeAssistantProject(home: string, projectId: string, live?: AssistantProjectLive): Promise<number> {
  if (!existsSync(homeSqlitePath(home, ASSISTANT_HOME_TABLES.block))) return 0;
  registerHomeTables(CONTEXT_LEDGER_HOME_TABLES);
  const db = openHomeBlockDatabase(home, ASSISTANT_HOME_TABLES);
  try {
    return await purgeAssistantWorks({ home, db, relations: new AssistantRelations(options => relationsLedger(db, options)),
      live: () => { if (!live) throw new ProjectDeletedDeferred("Assistant cleanup awaits the running service", true); return live; } }, projectId);
  } finally { db.close(); }
}

// Host-only origin on the authenticated caller, never a JSON field, a permission, or part of the task.
const delivery = Symbol("Host work executor input");

interface ExecutorDelivery {
  install_id: string;
  capability_id: string;
  role: "run.start" | "run.control";
  pageInstruction?: OwnedPrompt;
  task?: TaskPromptDelivery;
  supplement?: { text: string; roles: readonly PromptUse[] };
  relayed?: RelayedWords;
  tells?: ExecutorHanded["tells"];
}

/**
 * Who set off the plugin's action that is running and asks for this: the person on that plugin's own page, or their Assistant in a conversation. Nobody the platform
 * would take for them where another plugin, its Agent, an external tool, a workflow or a time that came stands behind it (C-11).
 */
export function whoSetIt(): SetBy | undefined {
  const caller = currentPluginInvocation()?.caller;
  if (!caller || caller.delegated_by !== undefined || caller.enclosing_plugins?.length || caller.answers_plugins?.length || caller.judgment_use) return undefined;
  const work_id = caller.principal?.kind === "assistant" ? callingWork(caller) : null;
  return work_id !== null ? { work_id } : pressedByPerson(caller) && caller.audience === "user" ? "person" : undefined;
}

type ExecutorCaller = ActionCallContext & { [delivery]?: ExecutorDelivery };

export function executorDelivery(caller?: HostPluginCaller) {
  const invocation = currentPluginInvocation();
  if (!caller || !invocation || !("definition" in invocation) || invocation.install_id !== caller.install_id) return;
  const stamp = (invocation.caller as ExecutorCaller)[delivery];
  if (stamp && stamp.install_id === caller.install_id && stamp.capability_id === invocation.definition.capability_id
    && workExecutorRoleOf(invocation.definition.action) === stamp.role) return stamp;
}

/** The call that starts a round of work handed to a plugin: what whoever hands it over tells the person of it itself. The Host's to say, for this one call. */
export function roundHanded(caller: ActionCallContext, { capability_id, install_id }: { readonly capability_id: string; readonly install_id: string }, tells: readonly WorkExecutorTelling[]): ActionCallContext {
  const handed: ExecutorCaller = { ...caller, [delivery]: { install_id, role: "run.start", capability_id, tells } };
  return handed;
}

/**
 * The person's client for one dispatch to the selected executor. The Host alone stamps, once each, what it hands over: a protected send's
 * personal original, or the words a page wrote for them, on the executor's steer (`run.control`), and the named Skills on its `run.start`, each bound to that executor's
 * installation and exact action. The `run.start` of a part the Assistant has go on by itself says that its words are the Host's. Every other call, and a second one, carries none of them.
 */
export function executorInputActions(host: HostPersonEntry, project: LocalHostProjectReference, permissions: readonly string[],
  handed: ExecutorHanded, pluginId: string): BoundActionClient {
  const original = handed.original && Object.freeze({ ...handed.original }), skills = handed.skills?.length ? structuredClone([...handed.skills]) : undefined;
  const client = host.actionClient(project), current = localWebActionContext(host, project, permissions).then(caller => ({ ...caller, ...(handed.pieces_of_work?.length ? { pieces_of_work: handed.pieces_of_work } : {}), ...handed.given }));
  const used = { original: false, start: false };
  /** The executor's own installation behind this action, found again in the directory: another plugin's action takes nothing. */
  const installOf = async (definition: ActionDefinition, refusal: string) => {
    const target = definition.provider_id ? await exactActionView(client, await current, definition) : undefined;
    if (target?.provider.plugin_id !== pluginId || workExecutorRoleOf(target.action) !== workExecutorRoleOf(definition.action) || !target.provider.plugin_install_id) {
      throw new ActionError("actions.forbidden", refusal, { text_key: "common.error.forbidden" });
    }
    return target.provider.plugin_install_id;
  };
  const exact = (definition: ActionDefinition) => ({ capability_id: definition.capability_id, provider_id: definition.provider_id! });
  return {
    discover: async () => client.discover(await current),
    discoverOne: async reference => client.discoverOne(await current, reference),
    invoke: async (definition, input, control, transport) => {
      const caller = await current, role = workExecutorRoleOf(definition.action);
      if (role === "run.start" && (skills || handed.pageInstruction || handed.roles || handed.tells || handed.own_words !== undefined) && !used.start) {
        const install_id = await installOf(definition, "Round executor installation mismatch");
        if (used.start) throw new ActionError("actions.forbidden", "Executor already received this round", { text_key: "common.error.forbidden" });
        used.start = true;
        const named: ActionNamedSkills | undefined = skills && { install_id, action: exact(definition), from: "host", refs: skills };
        const written: HostOfferedOriginalInput | undefined = handed.own_words === undefined ? undefined
          : { input_id: randomUUID(), text: handed.own_words, written_by: "host", occurred_at: new Date().toISOString(), install_id, action: exact(definition) };
        const context: ExecutorCaller = { ...caller, ...(named ? { named_skills: named } : {}), ...(written ? { original_input: written } : {}),
          [delivery]: { install_id, role, capability_id: definition.capability_id, task: handed.roles?.start(),
            ...(handed.pageInstruction ? { pageInstruction: handed.pageInstruction } : {}), ...(handed.tells ? { tells: handed.tells } : {}) } };
        return bindActionClient(client, () => context).invoke(definition, input, control, transport);
      }
      if (role !== "run.control" || (input as { kind?: string })?.kind !== "steer") return bindActionClient(client, () => caller).invoke(definition, input, control, transport);
      if (!original && handed.relayed && !used.original && (input as { key?: string }).key === handed.relayed.key) {
        const install_id = await installOf(definition, "Supplement executor installation mismatch");
        used.original = true;
        const context: ExecutorCaller = { ...caller, [delivery]: { install_id, role, capability_id: definition.capability_id, relayed: handed.relayed } };
        return bindActionClient(client, () => context).invoke(definition, input, control, transport);
      }
      if (!original || used.original || original.install_id !== ASSISTANT_INSTALL_ID || original.written_by !== "person"
        || (input as { key?: string }).key !== `send.${original.input_id}`) throw new ActionError("actions.forbidden", "Supplement original does not match this send", { text_key: "common.error.forbidden" });
      const install_id = await installOf(definition, "Supplement executor installation mismatch");
      if (used.original) throw new ActionError("actions.forbidden", "Supplement original does not match this send", { text_key: "common.error.forbidden" });
      used.original = true;
      const stamp: HostOfferedOriginalInput = { ...original, use: "supplement", install_id, action: exact(definition) };
      const context: ExecutorCaller = { ...caller, original_input: stamp };
      if (handed.roles) {
        context[delivery] = { install_id, role, capability_id: definition.capability_id,
          supplement: { text: (input as { text: string }).text, roles: handed.roles.uses } };
      }
      return bindActionClient(client, () => context).invoke(definition, input, control, transport);
    },
  };
}

const REUSE_MS = 2_000;

const scopeKey = (reference: LocalHostProjectReference | undefined) =>
  JSON.stringify([reference?.project_id ?? "", activeLocale()]);

/** Keep an initiating operation's check on this invocation alone, including the final check before writing. */
function forInvocation(context: ActionCallContext, as: Parameters<PersonActions["invoke"]>[2]): ActionCallContext {
  const { assertCurrent, ...origin } = as ?? {};
  if (!assertCurrent) return { ...context, ...origin };
  return { ...context, ...origin, assert_authority_current(reference, permissions) {
    requireSynchronous(context.assert_authority_current?.(reference, permissions));
    requireSynchronous(assertCurrent());
  } };
}

/** Several reads can share the person's directory snapshot. A confirmed operation binds only its own current request. */
export function assistantPersonActions(localHost: HostActionClients,
  makeContext: (reference: LocalHostProjectReference | undefined, decision?: AssistantPersonDecision, signal?: AbortSignal) => Promise<ActionCallContext>) {
  const contexts = new Map<string, { at: number; context: Promise<ActionCallContext> }>();
  const directories = new Map<string, { at: number; views: Promise<readonly ActionView[]> }>();
  const personContext = (reference: LocalHostProjectReference | undefined): Promise<ActionCallContext> => {
    const key = scopeKey(reference), hit = contexts.get(key), now = Date.now();
    if (hit && now - hit.at < REUSE_MS) return hit.context;
    const context = makeContext(reference);
    contexts.set(key, { at: now, context });
    context.catch(() => { if (contexts.get(key)?.context === context) contexts.delete(key); });
    return context;
  };
  const personClient = (reference: LocalHostProjectReference | undefined, decision?: AssistantPersonDecision, workId?: string, signal?: AbortSignal): PersonActions => {
    const client = reference ? localHost.actionClient(reference) : localHost.homeActionClient();
    // An in-flight preview belongs to a single page and cannot share another page's cancellation or grants.
    if (decision || signal) {
      const context = makeContext(reference, decision, signal);
      return {
        discover: async select => select ? matchingActions(client, await context, select) : client.discover(await context),
        discoverOne: async action => client.discoverOne(await context, action),
        invoke: async (action, input, as) => {
          const person = forInvocation(await context, as);
          if (!decision) return client.invoke(person, action, input);
          const caller = { ...person, user_action: decision.entry };
          await decision.beforeEffect();
          if (action.provider_id !== AUTOMATION_ADOPTION_PROVIDER_ID) return client.invoke(caller, action, input);
          assertPersonDecisionProject(caller.project_id, decision);
          return withAutomationCardDecision(decision.entry!, { project_id: caller.project_id!, work_id: workId, action, input,
            assertCurrent: decision.assertCurrent, receipt: decision.receipt }, () => client.invoke(caller, action, input));
        },
      };
    }
    const key = scopeKey(reference);
    return {
      discover: select => {
        if (select) return personContext(reference).then(context => matchingActions(client, context, select));
        const hit = directories.get(key), now = Date.now();
        if (hit && now - hit.at < REUSE_MS) return hit.views;
        const views = personContext(reference).then(context => client.discover(context));
        directories.set(key, { at: now, views });
        views.catch(() => { if (directories.get(key)?.views === views) directories.delete(key); });
        return views;
      },
      discoverOne: async action => client.discoverOne(await personContext(reference), action),
      invoke: async (action, input, as) => client.invoke(forInvocation(await personContext(reference), as), action, input),
    };
  };
  const personBound = (reference: LocalHostProjectReference): BoundActionClient => {
    const person = personClient(reference), client = localHost.actionClient(reference);
    return { discover: person.discover, discoverOne: async action => client.discoverOne(await personContext(reference), action), invoke: async (definition, input, control, transport) => {
      const caller = await personContext(reference);
      return bindActionClient(client, () => caller).invoke(definition, input, control, transport);
    } };
  };
  // Background task reports read one exact provider with the grants effective when that report arrives.
  const freshPersonClient = (reference: LocalHostProjectReference, given: Pick<ActionCallContext, "reads_without"> = {}): Pick<PersonActions, "invoke"> => {
    const client = localHost.actionClient(reference);
    return { invoke: async (action, input) => client.invoke({ ...await makeContext(reference), ...given }, action, input) };
  };
  return { personContext, personClient, personBound, freshPersonClient };
}

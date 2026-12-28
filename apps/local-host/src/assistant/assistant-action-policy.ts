import { randomUUID } from "node:crypto";
import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostPersonEntry, HostPluginReach, HostProjects } from "../project-host-ports.js";
import { activeLocale } from "@molis-ai/molis-work-host-base";
import { projectActionLocaleReaders } from "../web-mcp-action-settings.js";
import { resolveActionLibraryWords } from "../action-words.js";
import { type WorkExecutorTelling, type ActionCallContext, type ActionView, type ExactActionReference, LOCAL_PERSON_ACTOR_ID, ActionError, exactBoundActionView, bindActionClient, exactActionView, workExecutorRoleOf, type ActionDefinition, type ActionNamedSkills, type BoundActionClient, type HostOfferedOriginalInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference, HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { assistantRoundActions } from "./assistant-round-actions.js";
import { actionKey, dropUndos } from "../change-undos.js";
import { assistantErrors } from "./assistant-errors.js";
import { AssistantStore, ASSISTANT_STORE_NAME, type StoredWork, ASSISTANT_HOME_TABLES, readStoredWork } from "./assistant-store.js";
import { openHomeSqliteDatabase, SQLITE_BUSY_TIMEOUT_MS, homeSqlitePath, openHomeBlockDatabase, registerHomeTables, homeTransaction } from "@molis-ai/molis-work-storage";
import { workPartition } from "./assistant-service-shared.js";
import { ASSISTANT_PLUGIN_ID, ASSISTANT_INSTALL_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import type { PrologueNodeAdapterOptions, RelayedWords, TaskPromptDelivery } from "@molis-ai/molis-work-service-agent-host";
import {
  connectorManagementActions, connectorReadyChecker, connectorSetupChecker, type ConnectorSetupCheckScope, type ManagedConnectorView,
} from "@molis-ai/molis-work-service-connectors";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import { activePermissionService } from "../permission-host.js";
import { existsSync } from "node:fs";
import { CONTEXT_LEDGER_HOME_TABLES } from "@molis-ai/molis-work-module-context-ledger";
import { ProjectDeletedDeferred } from "../project-deleted-hooks.js";
import { CONVERSATION_ATTACHMENT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/services/materials";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import { forgetOwnedAttachments } from "@molis-ai/molis-work-service-materials";
import { ASSISTANT_ATTACHMENT_OWNER } from "./assistant-attachments.js";
import { assistantReceiptPrefix } from "./assistant-setting-records.js";
import { AssistantRelations, identity } from "./assistant-relations.js";
import { workConnectionsKey } from "./assistant-work-connections.js";
import type { OwnedPrompt, PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import { SCHEDULED_REQUEST } from "./assistant-agent.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { localWebActionContext } from "../local-web-actions.js";
import { AUTOMATION_ADOPTION_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { withAutomationCardDecision } from "../automation-adoption.js";
import { assertPersonDecisionProject, type AssistantPersonDecision, type PersonActions } from "./assistant-executor.js";

const metadataCaller = (reference: LocalHostProjectReference): ActionCallContext => ({
  actor_id: LOCAL_PERSON_ACTOR_ID, project_id: reference.project_id, audience: "agent", principal: { kind: "assistant" }, permissions: [],
});

type Metadata = Omit<ActionView, "availability">;

const matchesAction = (view: Metadata, action: ExactActionReference) =>
  view.capability_id === action.capability_id && view.provider.provider_id === action.provider_id;

function policyOf(view: Metadata, policies: ReturnType<AssistantStore["policies"]["read"]>, words: ReturnType<typeof resolveActionLibraryWords<Metadata>>) {
  const action = { capability_id: view.capability_id, provider_id: view.provider.provider_id };
  const key = actionKey(action), reversible = Boolean(view.action.undo && view.operation === "command");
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
  const caller = metadataCaller(reference), matches = (view: Metadata) => matchesAction(view, action);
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
    const store = new AssistantStore(db, undefined, () => activePermissionService(home));
    const work = store.list(scope.actor_id, { limit: Number.MAX_SAFE_INTEGER }).find(row => row.session_id === scope.session_id);
    if (scope.plugin_id !== ASSISTANT_PLUGIN_ID || !work || work.archived || work.continuation_hold === "stopped" || work.executor.kind !== "assistant" || work.reply_target
      || workPartition(work) !== scope.project_id) throw new ActionError("actions.forbidden", "Original assistant work unavailable", { text_key: "workbench.assistant.error.work-unavailable" });
    const grants = () => JSON.stringify([...store.disabledActions(scope.actor_id)].sort()), expectedGrants = grants();
    const current = () => {
      if (store.get(scope.actor_id, work.work_id).revision !== work.revision || grants() !== expectedGrants) throw new ActionError("actions.forbidden", "Work or grants changed during wait", { text_key: "workbench.assistant.error.work-permissions-changed" });
    };
    // The role this work carries is the round's own: its pinned version is checked by the round's guards, not again here.
    const authority = assistantRoundActions(localHost, work, () => store.disabledActions(scope.actor_id));
    const actions = await authority.actions!("prologue", { validate: current });
    const expected = required;
    const available = !!(await exactBoundActionView(actions, { ...expected, provider_id: "system.connectors" }))?.availability.available;
    if (!available) throw new ActionError("actions.forbidden", "Assistant cannot read connection status", { text_key: "workbench.assistant.error.connection-forbidden" });
    current(); const result = await read(actions, work); current(); return result;
  } finally { db.close(); }
}

/** The factory is shared by the composition root and isolated integration verification. */
export function assistantConnectionCheckers(home: string, localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts): NonNullable<NonNullable<PrologueNodeAdapterOptions["checks"]>["owned"]> {
  return [connectorSetupChecker(home, scope => withConnectionActions(home, localHost, scope, connectorManagementActions.authorization, async () => undefined)),
    connectorReadyChecker((scope, signal) => withConnectionActions(home, localHost, scope, connectorManagementActions.list, async (actions, work) => {
      const result = await actions.invoke({ capability_id: connectorManagementActions.list.capability_id, provider_id: "system.connectors" }, {}, signal) as { connections: ManagedConnectorView[] };
      return { connections: result.connections, paused: work.continuation_hold === "paused" || work.continuation_hold === "input" };
    }))];
}

/** What only a running Assistant can do for a work that is going away. */
interface AssistantProjectLive {
  /** Stops the round the work is running. A work with nothing running is fine. */
  stop(workId: string): Promise<void>;
  /** Removes a timed follow-up and cancels what the runtime queued for it. */
  dropFollowUp?(followUpId: string): Promise<void>;
}

/** Everything a work keeps under its id, the work last. Reported usage stays in the person's daily statistics. */
const WORK_TABLES = ["assistant_rounds", "assistant_cards", "assistant_work_cards", "assistant_followups", "assistant_unsettled", "assistant_observed", "assistant_requests", "assistant_works"] as const;

/** The conversation attachments a stored work or round names (uploaded files and pictures), by digest. */
function namedAttachments(bodies: Iterable<string>, into = new Map<string, MaterialRef>()): Map<string, MaterialRef> {
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { for (const item of value) visit(item); return; }
    if (!value || typeof value !== "object") return;
    const ref = value as Partial<MaterialRef>;
    if (ref.subject?.kind === CONVERSATION_ATTACHMENT_SUBJECT_KIND && typeof ref.subject.id === "string") { into.set(ref.subject.id, ref as MaterialRef); return; }
    for (const item of Object.values(value)) visit(item);
  };
  for (const body of bodies) visit(JSON.parse(body));
  return into;
}

const bodiesOf = (db: ReturnType<typeof openHomeBlockDatabase>, sql: string, ...values: string[]) => (db.prepare(sql).all(...values) as Array<{ body: string }>).map(row => row.body);

export async function purgeAssistantProject(home: string, projectId: string, live?: AssistantProjectLive): Promise<number> {
  if (!existsSync(homeSqlitePath(home, ASSISTANT_HOME_TABLES.block))) return 0;
  registerHomeTables(CONTEXT_LEDGER_HOME_TABLES);
  const db = openHomeBlockDatabase(home, ASSISTANT_HOME_TABLES);
  try {
    db.exec(`PRAGMA busy_timeout = ${SQLITE_BUSY_TIMEOUT_MS};`);
    const works = (db.prepare("SELECT body FROM assistant_works WHERE json_extract(body, '$.project_ref.project_id') = ? OR json_extract(body, '$.scope.project_id') = ?")
      .all(projectId, projectId) as Array<{ body: string }>).map(row => readStoredWork(row.body));
    if (works.length && !live) throw new ProjectDeletedDeferred("Assistant cleanup awaits the running service", true);
    for (const work of works) {
      await live!.stop(work.work_id);
      if (live?.dropFollowUp) {
        for (const row of db.prepare("SELECT followup_id FROM assistant_followups WHERE work_id = ?").all(work.work_id) as Array<{ followup_id: string }>) {
          await live.dropFollowUp(row.followup_id);
        }
      }
    }
    const named = namedAttachments(works.flatMap(work => [JSON.stringify(work), ...bodiesOf(db, "SELECT body FROM assistant_rounds WHERE work_id = ?", work.work_id)]));
    const relations = new AssistantRelations(db);
    homeTransaction(db, () => {
      const prefix = assistantReceiptPrefix(projectId);
      db.prepare("DELETE FROM assistant_settings WHERE substr(key,1,length(?))=?").run(prefix, prefix);
      for (const work of works) {
        const id = identity(work);
        for (const related of relations.forWork(id)) relations.unlink(id, related.relation, related.object, "项目已删除");
        db.prepare("DELETE FROM assistant_settings WHERE actor_id=? AND key=?").run(work.actor_id, workConnectionsKey(work.work_id));
        dropUndos(db, work.work_id);
        for (const table of WORK_TABLES) db.prepare(`DELETE FROM ${table} WHERE work_id = ?`).run(work.work_id);
      }
    }, "Assistant works");
    if (named.size) {
      const kept = namedAttachments([...bodiesOf(db, "SELECT body FROM assistant_works"), ...bodiesOf(db, "SELECT body FROM assistant_rounds")]);
      await forgetOwnedAttachments(home, ASSISTANT_ATTACHMENT_OWNER, [...named].filter(([id]) => !kept.has(id)).map(([, ref]) => ref));
    }
    return works.length;
  } finally { db.close(); }
}

/** What one Assistant dispatch hands the executor beyond the action input: original text, named Skills or scheduled origin. */
export interface ExecutorHanded {
  scheduled?: true;
  pageInstruction?: OwnedPrompt;
  /** The pieces of work it is for (`StoredWork.handed_for`): what the executor changes meanwhile was changed for them. */
  pieces_of_work?: ActionCallContext["pieces_of_work"];
  /** The plugin given what comes of it (`StoredWork.opened_by`): what it may not read is kept from the executor's rounds. */
  answers_plugins?: ActionCallContext["answers_plugins"];
  roles?: { start(): TaskPromptDelivery | undefined; uses: readonly PromptUse[] };
  original?: Omit<HostOfferedOriginalInput, "action">;
  /** What the Assistant itself has a part do that another plugin took: its round there opens with these words, and they are not the person's (S-agent-handover). */
  own_words?: string;
  /** Words a page wrote for the person, for the executor's steer: what its round shows instead of the text the model gets. */
  relayed?: RelayedWords;
  /** The delegating round's frozen named list (specs/archive/capability-pack/contract-design.md §2.3, `from: "host"`). */
  skills?: readonly SkillSelection[];
  /** What whoever has the round started tells the person of it itself (`frozen.caller_tells`). */
  tells?: readonly WorkExecutorTelling[];
  /** Told the Runtime conversation the round is about to begin in, before anything is given to it. */
  opened?(conversationId: string): void;
}

// Host-only origin on the authenticated caller, never a JSON field, a permission, or part of the task.
const delivery = Symbol("Host work executor input");

interface ExecutorDelivery {
  install_id: string;
  capability_id: string;
  role: "run.start" | "run.control";
  scheduled?: typeof SCHEDULED_REQUEST;
  pageInstruction?: OwnedPrompt;
  task?: TaskPromptDelivery;
  supplement?: { text: string; roles: readonly PromptUse[] };
  relayed?: RelayedWords;
  opened?: ExecutorHanded["opened"];
  tells?: ExecutorHanded["tells"];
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
  const client = host.actionClient(project), current = localWebActionContext(host, project, permissions).then(caller => ({ ...caller, ...(handed.pieces_of_work?.length ? { pieces_of_work: handed.pieces_of_work } : {}), ...(handed.answers_plugins?.length ? { answers_plugins: handed.answers_plugins } : {}) }));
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
      if (role === "run.start" && (skills || handed.scheduled || handed.pageInstruction || handed.roles || handed.opened || handed.tells || handed.own_words !== undefined) && !used.start) {
        const install_id = await installOf(definition, "Round executor installation mismatch");
        if (used.start) throw new ActionError("actions.forbidden", "Executor already received this round", { text_key: "common.error.forbidden" });
        used.start = true;
        const named: ActionNamedSkills | undefined = skills && { install_id, action: exact(definition), from: "host", refs: skills };
        const written: HostOfferedOriginalInput | undefined = handed.own_words === undefined ? undefined
          : { input_id: randomUUID(), text: handed.own_words, written_by: "host", occurred_at: new Date().toISOString(), install_id, action: exact(definition) };
        const context: ExecutorCaller = { ...caller, ...(named ? { named_skills: named } : {}), ...(written ? { original_input: written } : {}),
          [delivery]: { install_id, role, capability_id: definition.capability_id, task: handed.roles?.start(),
            ...(handed.scheduled ? { scheduled: SCHEDULED_REQUEST } : {}), ...(handed.pageInstruction ? { pageInstruction: handed.pageInstruction } : {}), ...(handed.opened ? { opened: handed.opened } : {}), ...(handed.tells ? { tells: handed.tells } : {}) } };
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
        discover: async () => client.discover(await context),
        discoverOne: async action => client.discoverOne(await context, action),
        invoke: async (action, input, as) => {
          if (!decision) return client.invoke({ ...await context, ...as }, action, input);
          const caller = { ...await context, ...as, user_action: decision.entry };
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
      discover: () => {
        const hit = directories.get(key), now = Date.now();
        if (hit && now - hit.at < REUSE_MS) return hit.views;
        const views = personContext(reference).then(context => client.discover(context));
        directories.set(key, { at: now, views });
        views.catch(() => { if (directories.get(key)?.views === views) directories.delete(key); });
        return views;
      },
      discoverOne: async action => client.discoverOne(await personContext(reference), action),
      invoke: async (action, input, as) => client.invoke({ ...await personContext(reference), ...as }, action, input),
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
  const freshPersonClient = (reference: LocalHostProjectReference): Pick<PersonActions, "invoke"> => {
    const client = localHost.actionClient(reference);
    return { invoke: async (action, input) => client.invoke(await makeContext(reference), action, input) };
  };
  return { personContext, personClient, personBound, freshPersonClient };
}

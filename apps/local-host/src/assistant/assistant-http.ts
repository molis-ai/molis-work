import type { HostPersonEntry } from "../project-host-ports.js";
import { projectDeletedRegistrar } from "../project-deleted-hooks.js";
import { resolveActionLibraryWords } from "../action-words.js";
import { projectActionLocaleReaders } from "../web-capabilities.js";
import { hostWorkTitler } from "./assistant-work-title.js";
import { ASSISTANT_ATTACHMENT_OWNER, assistantAttachmentImage, assistantAttachments } from "./assistant-attachments.js";
import type { AgentStartAuthority } from "@molis-ai/molis-work-service-agent-host";
import { say, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { holdRoundFolder } from "./assistant-round-start.js";
import { pluginPageRequest } from "../plugin-page-authority.js";
import { pluginInstallRecords } from "../plugin-install-records.js";
import { scopedRoles } from "../plugin-role-offers.js";
import { assistantLineAcceptance } from "../acceptance-review.js";
import { ASSISTANT_LINE_ACTIONS, assistantLineRegistration, assistantLineSource, personTaskTable } from "./assistant-line-actions.js";
import { AssistantTaskReports, type AssistantReportRounds } from "./assistant-task-reports.js";
import { onAttentionChangeOf } from "../attention-changes.js";
import { platformChanged } from "../platform-changes.js";
import { announceAssistantWorkChanged } from "./assistant-work-change-events.js";
import { assistantRelatedRegistration, type RelatedWorksSource } from "./assistant-related-action.js";
import { executorInputActions } from "./assistant-executor-input.js";
import { AssistantThreads } from "./assistant-threads.js";
import { assistantThreadActions, assistantThreadRegistration } from "./assistant-thread-actions.js";
import { ASSISTANT_AGENT, ASSISTANT_PROMPTS, ASSISTANT_ROLE_ID } from "./assistant-agent.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { IncomingMessage, ServerResponse } from "node:http";
import { agentSubagentCommandSchema, type AgentSubagentCommand } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { AgentHost } from "@molis-ai/molis-work-service-agent-host";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { ASSISTANT_INSTALL_ID, type AssistantControl, type AssistantTakeBack, type AssistantHandover, type AssistantPageCardInput, type AssistantSendInput } from "@molis-ai/molis-work-contracts/services/assistant";
import { dispatchNativePluginJsonHttp, type NativePluginJsonResult, readNativePluginBytes, writeNativePluginJsonResponse } from "../native-plugin-http.js";
import { CONVERSATION_ATTACHMENT_LIMITS } from "@molis-ai/molis-work-contracts/services/materials";
import { type WebLocale } from "../web-locale.js";
import { readText, pageLocale, hostLog, captureWebSessionAuthority } from "@molis-ai/molis-work-host-base";
import { lastUsedLocale, rememberUiLocale, runBackgroundWorkIn } from "../ui-locale-memory.js";
import { existingPartitionPluginHost } from "../partition-plugin-hosts.js";
import { bindLocalWebActions, bindLocalWebProjectAiActions, localPersonCaller, localWebActionContext } from "../local-web-actions.js";
import { currentProjectPluginState } from "../project-plugin-state.js";
import { LOCAL_OWNER_PERMISSIONS, MATERIALS_OWNER_PERMISSIONS } from "../local-owner-permissions.js";
import { PROJECT_WORKSPACE_PROVIDER_ID, projectDirectoryActions as projectDirectoryContract } from "@molis-ai/molis-work-contracts/modules/projects";
import { parseWorkspaceFileSubjectId, resolveWorkspaceFileSubject } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { MATERIALS_PROVIDER_ID, materialsActions as materialsContract, type MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { MolisWorkLocalHost } from "../project-host.js";
import { ActionError, BACKGROUND_TASKS_OUTPUT_TYPE, bindActionClient, pinProvider, requireSynchronous, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionSchema, type BoundActionClient, type EffectClass, type InferActionInput, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_PROVIDER_ID, MEMORY_WRITE_PERMISSION, memoryActions as memoryContract } from "@molis-ai/molis-work-contracts/services/memory";
import { responseAbortSignal, webEntryDoor, webEntryProvider, type WebEntryCall } from "../web-entry-actions.js";
import { assistantCandidate } from "./assistant-memory-tools.js";
import { assistantRoundActions } from "./assistant-round-actions.js";
import { registerWorkAuthority } from "../agent-work-authority.js";
import { assistantSettingActions, assistantSettingOwner } from "./assistant-settings-actions.js";
import type { SettingsValues } from "@molis-ai/molis-work-contracts/platform/settings";
import { AssistantService, type AssistantServicePorts } from "./assistant-service.js";
import { RUNTIME, workReference } from "./assistant-service-shared.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { SKILLS_PROVIDER_ID, skillCatalogActions as skillsContract } from "@molis-ai/molis-work-contracts/services/skills";
import { assistantSurroundings } from "./assistant-surroundings.js";
import { saveRuleInput } from "./assistant-action-schema.js";
import { assistantErrors } from "./assistant-errors.js";
import { assistantPermissionCaller } from "./assistant-work-permissions.js";
import type { AssistantPersonDecision } from "./assistant-executor.js";
import { assistantPersonActions } from "./assistant-person-actions.js";
import { assistantWorkConnections, prepareWorkConnectionAnswer, readWorkSkills } from "./assistant-work-connections.js";
import type { AssistantStore } from "./assistant-store.js";
import { readCurrentRole, resolveRoleCharacter } from "../characters-host.js";
import { assistantResolveRole, assistantRoleCatalog } from "./assistant-characters.js";
import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { assistantContributions } from "./assistant-contributions.js";
import { registerAssistantRuleActions } from "./assistant-rule-actions.js";
import { agentDefinitionsFor } from "../agent-definitions/agent-definitions.js";
import { memoryHostFor } from "../memory/memory-host.js";
import { builtinRegistrations } from "../agent-definitions/builtin-agents.js";
import { purgeAssistantProject } from "./assistant-project-purge.js";
import { actionErrorKind, questionAnswer } from "@molis-ai/molis-work-plugin-sdk";
import { questionErrors } from "../agent-question-card.js";
import { AssistantQuestionDrafts } from "./assistant-questions.js";
import { followAssistantWork } from "./assistant-stream.js";
import { checkDelivery } from "./assistant-inputs.js";
import { readableWorkPartitions, withAssistantPageRead, withAssistantWork } from "./assistant-work-access.js";
import { drawAssistantReply, drawAssistantRounds } from "./assistant-view-html.js";
import { recordAssistantWorkStep } from "./assistant-work-records.js";
import { cancelConnectorAuthorizationsForSession } from "../connectors/oauth.js";
import { assistantSetupMaterial } from "./assistant-setup-material.js";
import { assistantTurnContext } from "./assistant-turn-context.js";
import { pageChoices } from "./assistant-pages.js";
import { assistantConnectionCard } from "./assistant-connection-card.js";
import { authorizationSettingsControl, webEffectControl } from "../authorization-settings-control.js";
import { assistantActionPolicies, changeAssistantActionPolicy } from "./assistant-action-policy.js";
import { workPermissionHttp } from "./assistant-work-permission-http.js";
import { handleAssistantSurfaceHttp } from "./assistant-surface-http.js";
import { hasStorageBusinessFiles } from "@molis-ai/molis-work-storage";
import { agentRuntimeDirectory } from "../agent-runtime-paths.js";
import { TEAM_PAGE_DRAFT_BODY_BYTES, teamPageDraft } from "../team-page-drafts.js";
import { markSyncUnchanged } from "../web-http.js";
import { assertPinnedMaterialNotCredential, c03WorkspaceMaterialForbidden } from "./assistant-composer-materials.js";

// The panel's calls to platform services name their owners (batch 113 W1-f): a same-named plugin action neither takes them nor makes them ambiguous.
const materialsActions = pinProvider(materialsContract, MATERIALS_PROVIDER_ID);
const projectDirectoryActions = pinProvider(projectDirectoryContract, PROJECT_WORKSPACE_PROVIDER_ID);
const memoryActions = pinProvider(memoryContract, MEMORY_PROVIDER_ID);
const skillCatalogActions = pinProvider(skillsContract, SKILLS_PROVIDER_ID);

/** The works related to an object, and each one's objects, as `assistant.works.related@1` and its HTTP read them. */
const relatedSource = (service: AssistantService): RelatedWorksSource => ({ related: (projectId, subject) => service.reads.related(projectId, subject), read: workId => service.read(workId) });

/** The local Web's single person. The same identity every other local write uses. */
const WEB_ACTOR = LOCAL_PERSON_ACTOR_ID;
/** How long one working-out of the person's grants is reused by the calls that follow it. */

export interface AssistantHttpPorts {
  localHost: MolisWorkLocalHost;
  homeDirectory: string;
  agentHost: AgentHost;
  agentReady: () => Promise<void>;
  projectTitle(projectId: string): Promise<string | null>;
  projectReference(projectId: string): Promise<LocalHostProjectReference>;
  /** The page ids installed in this Home's projects, which an attention rule may name (PG-036). */
  pages(): Promise<readonly string[]>;
}

/**
 * The language of a round the page itself starts (a message, an answer, a card prepared again): the page's own, whatever
 * the record says, and using it moves the record (FSS-71). A request with no page language leaves the round to the record. It is read
 * here at the entry and carried down as a parameter, so nothing below looks at the request again.
 */
function pageRoundLanguage(ports: Pick<AssistantHttpPorts, "homeDirectory">): { reply_locale?: WebLocale } {
  const reply_locale = pageLocale();
  if (!reply_locale) return {};
  rememberUiLocale(ports.homeDirectory, reply_locale);
  return { reply_locale };
}

/** Half-written answers to a work's questions, kept with the work. */
const isSubagentRun = (store: AssistantStore, workId: string, runId: unknown) =>
  store.get(WEB_ACTOR, workId).executor.kind === "assistant" && !store.rounds(workId).some(one => one.run_id === runId);
const questionDrafts = (store: AssistantStore) => new AssistantQuestionDrafts({ store, actorId: WEB_ACTOR });

/**
 * Tasks no conversation started report to the Assistant once they end (`reports_to: "assistant"`), read where something changed.
 * Only a project open now is read (the Home never opens one to read it), kept open while it is, in the language last used.
 */
function watchTaskReports(ports: AssistantHttpPorts, tableOf: (projectId: string) => ReturnType<ReturnType<typeof personTaskTable>>, rounds: AssistantReportRounds): AssistantTaskReports {
  const host = ports.localHost;
  const openNow = (projectId: string) => host.projects().find(one => one.project_id === projectId && one.state !== "closing");
  const reports = new AssistantTaskReports({ changes: onAttentionChangeOf,
    // Told in the project it ended in, while that project is open: one closing in between waits until it is open again.
    report: async report => {
      const reference = openNow(report.project_id);
      return reference ? runBackgroundWorkIn(ports.homeDirectory, () => rounds.report(report, reference)) : "later";
    },
    table: async projectId => {
      // Checked and entered in the same turn: a project closing is not read, and reading never reopens one.
      const reference = openNow(projectId);
      if (!reference) return { tasks: [], issues: [] };
      return host.withProject(reference, runtime => {
        // Reading starts no plugin: a project whose plugins are not running (one only a due reminder woke, S-partition-wake-scope)
        // has nothing running to report, and is read on the next change once the person has it open.
        if (!currentProjectPluginState(runtime.store, projectId)) return { tasks: [], issues: [] };
        // Attention also covers ordinary project edits. Only another task provider can have a row to report to the Assistant.
        const reachable = host.currentProjectPluginReach(projectId);
        const own = ASSISTANT_LINE_ACTIONS.tasks;
        const sources = host.inspectActionMetadata(localPersonCaller(reference, []), reference, ({ action, capability_id }, provider) =>
          action.output_type === BACKGROUND_TASKS_OUTPUT_TYPE && action.scope === "project"
          && (provider.provider_id !== own.provider_id || capability_id !== own.capability_id)
          && (!provider.plugin_id || reachable?.(provider.plugin_id) !== false));
        if (!sources.length) return { tasks: [], issues: [] };
        return runBackgroundWorkIn(ports.homeDirectory, () => tableOf(projectId));
      });
    } });
  reports.start();
  return reports;
}

/** One Assistant per Home. Its store is opened once and lives as long as the Host that serves it. */
const services = new WeakMap<object, { home: string; service: AssistantService; store: AssistantStore; threads: AssistantThreads; surroundings: ReturnType<typeof assistantSurroundings>; reports: AssistantTaskReports; workChanges: () => void }>();

/** The Host owns the shared Assistant; closing a borrowed HTTP transport does not release it. */
export function closeAssistantService(host: MolisWorkLocalHost): void {
  services.get(host)?.service.close();
  services.get(host)?.service.continuations.close();
  services.get(host)?.reports.close();
  services.get(host)?.workChanges();
  services.delete(host);
}

export function assistantServiceFor(ports: AssistantHttpPorts): { service: AssistantService; store: AssistantStore; threads: AssistantThreads; surroundings: ReturnType<typeof assistantSurroundings> } {
  const existing = services.get(ports.localHost);
  if (existing && existing.home === ports.homeDirectory) return existing;
  const store = ports.localHost.assistantStore?.();
  if (!store) throw assistantErrors.executor_unavailable("Assistant store not configured", { key: "common.error.invalid" });
  const { personContext, personClient, personBound, freshPersonClient } = assistantPersonActions(ports.localHost, (reference, decision, signal) =>
    localWebActionContext(ports.localHost, reference, LOCAL_OWNER_PERMISSIONS, decision?.signal ?? signal, decision));
  const definitions = () => agentDefinitionsFor(ports.homeDirectory, builtinRegistrations);
  // The shared Skill catalog, read as the person for an Assistant round: the Host's own entry freezes what the person named (§2.3).
  const skillReader = async (reference: LocalHostProjectReference, named: readonly SkillSelection[]) => {
    const caller: ActionCallContext = { ...await personContext(reference), skill_round: { consumer: "assistant", named } };
    return bindActionClient(ports.localHost.actionClient(reference), () => caller);
  };
  let progressTimer: ReturnType<typeof setTimeout> | undefined;
  let progressClosed = false;
  const notifyAssistantChanged = () => {
    if (progressClosed || progressTimer !== undefined) return;
    progressTimer = setTimeout(() => {
      progressTimer = undefined;
      if (!progressClosed) platformChanged(ports.homeDirectory, "assistant");
    }, 50);
  };
  let threads: AssistantThreads;
  const servicePorts: AssistantServicePorts = {
    onProgress: notifyAssistantChanged,
    reminderSourceName: (pluginId, installId) => existingPartitionPluginHost(ports.homeDirectory)?.installationName(pluginId, installId),
    lastLocale: () => lastUsedLocale(ports.homeDirectory), attachments: assistantAttachments(ports.homeDirectory), workTitle: hostWorkTitler(ports.homeDirectory),
    cancelSetups: sessionId => cancelConnectorAuthorizationsForSession(ports.homeDirectory, sessionId, WEB_ACTOR),
    setupMaterial: (work, offered, withdrawn) => assistantSetupMaterial(ports.homeDirectory, work, offered, withdrawn),
    host: async () => { await ports.agentReady(); return ports.agentHost; },
    hostForDraftPermissions: async () => {
      if (ports.agentHost.workDelegations(RUNTIME)) return ports.agentHost;
      if (hasStorageBusinessFiles(agentRuntimeDirectory(ports.homeDirectory))) {
        await ports.agentReady();
        return ports.agentHost;
      }
    },
    pages: () => ports.pages(),
    // The platform memory, registered with this Home's Agent service (the Assistant is one of its consumers).
    memory: (...execution) => { const memory = memoryHostFor(ports.localHost); return execution.length ? memory?.withExecution(...execution) : memory?.service; },
    memorySources: { check: (caller, request) => memoryHostFor(ports.localHost)?.checkAssistantSources(caller, request) ?? Promise.resolve(false) },
    learnFromRound: ({ work, sources, run_id }) => {
      if (!work.session_id) return;
      void memoryHostFor(ports.localHost)?.learnLater({ actor_id: WEB_ACTOR, work_id: work.work_id, run_id, session_id: work.session_id, sources })
        .catch(error => hostLog.warn("memory", "learning_not_queued", error));
    },
    authority: async (work, origin, locale, namedSkills, autoSkills, categories, sent) => work.reply_target ? { manifest: ASSISTANT_AGENT, prompts: ASSISTANT_PROMPTS, authorizedDirectories: [], beforeDispatch: () => threads.authorize(work), assertBeforeDispatch: () => threads.assertAuthority(work) } : ({ ...assistantRoundActions(ports.localHost, work, () => store.disabledActions(WEB_ACTOR), (offer, views, signal) => service.offers.recordOffer(work, offer, views, undefined, () => signal?.throwIfAborted()),
      (view, input, output) => service.outcomes.recordResult(work, view, input, output, origin?.source !== "card"), service.delegation(work),
      (view, call) => service.dispatcher.trackUnsettled(work, view, call), service.memory.memoryTools(work, origin?.source === "host"), () => store.confirmAlways(WEB_ACTOR),
      view => service.dispatcher.noteDispatched(work, view), sent && assistantTurnContext(work, sent), locale, namedSkills, service.delivery(work), autoSkills, (key, automatic) => store.policies.hold(WEB_ACTOR, key, automatic),
      assistantWorkConnections(ports.homeDirectory, store, work, categories), sent?.files && { owner: ASSISTANT_ATTACHMENT_OWNER, refs: sent.files }),
      attachmentImage: assistantAttachmentImage(servicePorts.attachments!),
      assertBeforeDispatch: () => { if (ports.localHost.lifecycle() !== "running") throw assistantErrors.state("Assistant environment closed", { key: "common.error.conflict" }); },
      // The platform memory, under the Assistant's switch: re-read and injected by the runtime as data.
      memory: task => service.memory.memoryForRound(work, task),
      // The person's role for the round: a new choice resolved now, or the session's pinned version (the Host checks it again at dispatch).
      ...await roleResolvers(ports, workReference(work)) }),
    characters: project => assistantRoleCatalog(personClient(project)),
    resolveRole: project => assistantResolveRole(personClient(project)),
    projectTitle: ports.projectTitle,
    // Where a personal work runs (spec R15): the catalog makes the personal space when it opens, so a personal work always has it.
    personalSpace: () => ports.projectReference(PERSONAL_SPACE_PROJECT_ID),
    // Role material from the Home's registry of Agent definitions; Skills from the shared catalog, read as the person.
    methods: {
      roles: async (project, view) => {
        // One read of each record source for every role offered (09 §3.4), never one per role.
        const projectRows = await ports.localHost.withProject(project, runtime => pluginInstallRecords(runtime.store.db));
        const homeRows = () => [...(ports.localHost.shelf?.records() ?? [])];
        return scopedRoles(project.project_id, projectRows, homeRows, definitions().offeredRoles(view === "model" ? "en" : undefined),
          () => assistantErrors.invalid("Selected role is no longer available", { key: "common.error.character-removed" }));
      },
      readRole: (install, pluginId, roleId) => definitions().roleMaterial(install, pluginId, roleId),
      recordSkillUse: use => definitions().skills.recordUse(use),
      skills: async (project, view) => (await skillReader(project, [])).invoke(skillCatalogActions.list, { ...(view ? { view } : {}), applies_to: "assistant", states: ["auto", "manual"] }).then(found => found.skills),
      readSkills: (work, refs, categories) => readWorkSkills(store, work, categories, async () =>
        (await skillReader(work.project_ref, refs)).invoke(skillCatalogActions.readBodies, { refs: [...refs] }).then(read => read.results)) },
    // The person's own actions in the work's project, as the page there would use them. A dispatch, a follow-up's round among them,
    // binds the person's client anew when it acts, never the snapshot the reads share: what was granted or withdrawn by then counts.
    homeDirectory: ports.homeDirectory,
    personActions: async (work, use, handed, executorPluginId) => {
      if (handed) {
        if (!executorPluginId) throw assistantErrors.scope("Missing executor for handed-off content", { key: "common.error.forbidden" });
        return executorInputActions(ports.localHost, work.project_ref, LOCAL_OWNER_PERMISSIONS, handed, executorPluginId);
      }
      return use === "dispatch" ? bindLocalWebActions(ports.localHost, work.project_ref, LOCAL_OWNER_PERMISSIONS) : personBound(work.project_ref);
    },
    // The person's Home, for the reminders they set in Plugins.
    homeActions: async () => personClient(undefined),
    // Reading related objects back from their owners, as the person (in the work's partition), and a material they handed in.
    activityWords: async (work, views) => resolveActionLibraryWords(views, {
      host: ports.localHost, projectReaders: await projectActionLocaleReaders(ports.localHost, work.project_ref),
    }),
    scopeActions: async (work, decision, signal) => personClient(work.project_ref, decision, work.work_id, signal), readMaterial: personMaterialReader(ports.localHost),
    prepareConnectionAnswer: (work, questions, answers) => prepareWorkConnectionAnswer(ports.homeDirectory, store, work, questions, answers),
    // A landing's object, read again from its owner as the person before a round hears of it (H3's reader).
    readReferences: async (projectId, picked) => ports.localHost.search ? ports.localHost.search.readReferences(projectId, picked) : picked.map(() => null),
    // How many documents the round could list in the project, for 「本轮情况」 (specs/project-knowledge PMAT-33).
    knowledgeTally: (projectId, views) => ports.localHost.search?.knowledgeTally(projectId, views) ?? null,
    knowledgeCatalog: async (projectId, views, words) => {
      if (!ports.localHost.search) return null;
      const reference = await ports.projectReference(projectId), caller = await personContext(reference);
      return ports.localHost.search.knowledgeCatalog(projectId, views, words, { caller, client: ports.localHost.actionClient(reference) });
    },
  };
  const service: AssistantService = new AssistantService(store, servicePorts, WEB_ACTOR), surroundings = assistantSurroundings(store, servicePorts, WEB_ACTOR);
  threads = new AssistantThreads(store, service, {
    actorId: WEB_ACTOR, host: async () => { await ports.agentReady();return ports.agentHost; },
    project: id => ports.projectReference(id),
    client: project => ports.localHost.actionClient(project), caller: project => localWebActionContext(ports.localHost, project, LOCAL_OWNER_PERMISSIONS),
    alive: () => ports.localHost.lifecycle() === "running",
  });
  // A plugin can join after the conversation started. Read the task providers with the person's current grants on each table read.
  const taskTable = personTaskTable(ports.projectReference, freshPersonClient);
  // Each object a work relates to hears that the work changed, through its owner's declared refresh trigger (`host.assistant.work.changed`),
  // and open workbench pages hear it on the single `/api/events` SSE stream (`platform` topic `"assistant"`).
  existing?.workChanges();
  const stopStoreChanges = store.onChange((workId, reason) => { notifyAssistantChanged(); if (reason !== "removed" && reason !== "draft" && reason !== "subtasks") void announceAssistantWorkChanged(ports.homeDirectory, store, WEB_ACTOR, workId); });
  // Deleting a project also stops the round its works still run and cancels their timed follow-ups, which only this service can do.
  const disposeProjectOwner = projectDeletedRegistrar(ports.homeDirectory).register({ id: "assistant", label: { key: "workbench.project-deletion.assistant" }, alive: () => ports.localHost.lifecycle() === "running",
    clear: async projectId => { await purgeAssistantProject(ports.homeDirectory, projectId, { stop: id => service.closeForProjectDeletion(id) }); } });
  const workChanges = () => { progressClosed = true; if (progressTimer !== undefined) { clearTimeout(progressTimer); progressTimer = undefined; } stopStoreChanges(); disposeProjectOwner(); };
  const entry = { home: ports.homeDirectory, service, store, threads, surroundings, reports: watchTaskReports(ports, taskTable, service.reports), workChanges };
  services.set(ports.localHost, entry);
  // The runtime looks at the background jobs these works follow with the work's own authority, from its first look on.
  registerWorkAuthority(ports.localHost, at => service.jobs.authority(at));
  // The person's attention rules are the Assistant's own actions: found like any capability, changed only on confirmation.
  const threadActions = assistantThreadRegistration(threads), relatedActions = assistantRelatedRegistration(() => relatedSource(service)), lineActions = assistantLineRegistration(() => assistantLineSource(store, taskTable, service, WEB_ACTOR,
    () => undefined, assistantLineAcceptance(ports)));
  try { registerAssistantRuleActions(ports.localHost.actionRegistry(), () => service, ports.homeDirectory,
    { definitions: [...threadActions.definitions, ...relatedActions.definitions, ...lineActions.definitions], handlers: [...threadActions.handlers, ...relatedActions.handlers, ...lineActions.handlers] }); }
  catch (error) { hostLog.warn("assistant", "rule_actions_registration_failed", error); }
  return entry;
}

/**
 * For pinned (`snapshot` / `fixed`) workspace materials served from SQLite without touching disk, also check the linked
 * folder's canonical path when still present in this project so a credential directory linked as a workspace root cannot
 * bypass `C-03` via a human-captured snapshot.
 */
async function assertPinnedWorkspacePathAllowed(actions: BoundActionClient, ref: MaterialRef): Promise<void> {
  const parsed = parseWorkspaceFileSubjectId(ref.subject.id);
  if (!parsed) return;
  const directories = await actions.invoke(projectDirectoryActions.get, {});
  const resolved = resolveWorkspaceFileSubject(ref.subject, directories);
  if (!resolved) return;
  const folder = directories.directories.find(item => item.workspace_id === resolved.workspace_id);
  if (folder && isCredentialPath(path.join(folder.canonical_path, ...resolved.path))) {
    throw c03WorkspaceMaterialForbidden();
  }
}

/**
 * A material the person handed in, read through the platform's materials service as the project's Assistant AI
 * (`audience: "agent"`, `principal: { kind: "assistant" }`) so live workspace reads enforce UPS `C-03` while direct
 * human previews in `materials-http.ts` stay untouched. Pinned (`snapshot` / `fixed`) reads also enforce `C-03`.
 */
function personMaterialReader(host: HostPersonEntry): NonNullable<AssistantServicePorts["readMaterial"]> {
  return async (project, ref, signal) => {
    assertPinnedMaterialNotCredential(ref);
    const actions = bindLocalWebProjectAiActions(host, project, [...LOCAL_OWNER_PERMISSIONS, ...MATERIALS_OWNER_PERMISSIONS], { signal });
    if (ref.pin.mode === "snapshot" || ref.pin.mode === "fixed") {
      await assertPinnedWorkspacePathAllowed(actions, ref);
    }
    const result = await actions.invoke(materialsActions.read, { ref, mode: "text" });
    if ((ref.pin.mode === "snapshot" || ref.pin.mode === "fixed") && isCredentialPath(result.title)) {
      throw c03WorkspaceMaterialForbidden();
    }
    return result;
  };
}

/** Resolve the person's originals and members of this work's partition, then check them again at dispatch. */
async function roleResolvers(ports: AssistantHttpPorts, project: LocalHostProjectReference): Promise<Pick<AgentStartAuthority, "resolveCharacter" | "readCharacter">> {
  const board = project.project_id;
  return { resolveCharacter: (choice, actorId) => resolveRoleCharacter(ports.homeDirectory, actorId, board, choice),
    readCharacter: (version, actorId) => readCurrentRole(ports.homeDirectory, actorId, board, version) };
}

/** What deserves the person's attention now, and on which surface (their rules hold some while it matches). */
export async function assistantNotices(ports: AssistantHttpPorts, surface: string | null) {
  const { service } = assistantServiceFor(ports);
  // Reading the works is what notices a change of state, so a closed panel still hears that a round finished.
  await service.list();
  await service.sdkSubtasks.noticeResults();
  // What the person already acted on in its plugin is not news any more.
  await service.notices.settleHandledNotices().catch(error => { hostLog.warn("assistant", "handled_notices_settlement_failed", error); return 0; });
  return service.notices.notices(surface);
}

/** What the panel's route hands its writes for one request (B9): the Assistant's ports with the page's project, and the page's language. */
interface AssistantPageEntry { readonly ports: AssistantHttpPorts & { projectRef?: LocalHostProjectReference }; readonly language: () => { reply_locale?: WebLocale }; readonly page: ReturnType<typeof pluginPageRequest> }
const door = webEntryDoor<AssistantPageEntry>("assistant:panel");
/** The panel's fields as their owner reads them: the owner checks each one, the action's schema bounds only the envelope. */
const pageBody = <T>(body: Readonly<Record<string, unknown>>): T => body as unknown as T;
const pageId = { type: "string", minLength: 1, maxLength: 200 } as const, body = { type: "object", additionalProperties: true } as const;
const ofPanel = { type: "object", properties: { body }, required: ["body"] } as const;
const ofRule = { type: "object", properties: { rule_id: pageId }, required: ["rule_id"] } as const;
const ofWork = { type: "object", properties: { work_id: pageId, body }, required: ["work_id", "body"] } as const;
const ofItem = { type: "object", properties: { work_id: pageId, item: pageId, body }, required: ["work_id", "item", "body"] } as const;
const ofSdkSubtask = { type: "object", properties: { work_id: pageId, parent_run_id: pageId, child_id: pageId, body: agentSubagentCommandSchema }, required: ["work_id", "parent_run_id", "child_id", "body"] } as const;
const ofSdkReview = { ...ofSdkSubtask, properties: { ...ofSdkSubtask.properties, item: pageId, body }, required: [...ofSdkSubtask.required, "item"] } as const;
const ofReview = { ...ofItem, properties: { ...ofItem.properties, body: { type: "object", properties: {
  decision: { enum: ["approve", "reject"] }, version: { type: "string", minLength: 1, maxLength: 200 }, note: { type: "string" }, remember: { enum: ["permanent"] }, subtask: body,
}, required: ["decision", "version"] } } } as const;
const pagePartition = (entry: AssistantPageEntry) => of(entry).service.partitionOf(entry.ports.projectRef);
const cardDecision = (entry: AssistantPageEntry, caller: ActionExecutionContext): AssistantPersonDecision => {
  const control = assistantPermissionCaller(caller, entry.page);
  // The click speaks for its own page. The adoption checks this partition against the stored work before any effect.
  return { project_id: entry.ports.projectRef?.project_id ?? PERSONAL_SPACE_PROJECT_ID, signal: caller.signal,
    entry: entry.page ? undefined : caller.user_action, assertCurrent: control.assertCurrent,
    beforeEffect: async () => { await control.beforeEffect(); } };
};
const panel = <const S extends ActionSchema, Output>(name: string, effect: EffectClass, title: string, input_schema: S,
  handle: (entry: AssistantPageEntry, input: InferActionInput<S>, caller: ActionExecutionContext) => Output | Promise<Output>, metered = false, draft?: true) =>
  door.define({ capability_id: `assistant.panel.${name}`, title, description: `助理面板：${title}。`, scope: "home", effect, input_schema, ...(metered ? { metered } : {}), ...(draft ? { draft } : {}) },
    async (entry, input, caller) => { const output = await handle(entry, input, caller); recordAssistantWorkStep(entry.ports.homeDirectory, of(entry).store, name, input, output); return output; });
const of = (entry: AssistantPageEntry) => assistantServiceFor(entry.ports);

const folderAccess = (entry: AssistantPageEntry) => entry.page ? {} : {
  holdFolder: (project: string, id: string) => holdRoundFolder((partition, selected) => entry.ports.localHost.assistantFolders(partition, selected), project, id),
};

/** The Assistant panel's writes (CALL-CHAINS §10.1.1): each the same call of its owner the route made before, now an action only this panel's door reaches. */
export const assistantPanelActions = {
  send: panel("send", "local_write", "发送一条输入", ofPanel, async (entry, { body }, caller) => {
    checkSendRequest(body);
    const control = assistantPermissionCaller(caller, entry.page);
    return of(entry).service.send(pageBody<AssistantSendInput>(body), { ...folderAccess(entry), ...entry.language(), project_ref: await pagePartition(entry),
      beforeStart: async () => { await control.beforeEffect(); }, assertBeforeStart: control.assertCurrent,
      ...(!body.written_by && body.reask === undefined && typeof body.text === "string" && typeof body.request_id === "string" ? { original_input: {
        input_id: body.request_id, text: body.text, written_by: "person" as const, occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID,
      } } : {}) }, undefined, () => { caller.signal?.throwIfAborted(); return true; });
  }, true),
  subtaskCommand: panel("works.subtask.command", "local_write", "操作指定子任务", ofSdkSubtask, async (entry, input, caller) => {
    const command = input.body as AgentSubagentCommand;
    const original = command.kind === "send" || command.kind === "continue" ? {
      input_id: command.request_id, text: command.text, written_by: "person" as const, occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID,
    } : undefined;
    const { service: { sdkSubtasks: source }, store } = of(entry);
    const control = assistantPermissionCaller(caller, entry.page);
    const draft = command.kind === "answer" ? questionDrafts(store).read(input.work_id)[command.pending_id] : undefined;
    const result = await source.command(input.work_id, input.parent_run_id, input.child_id, command, {
      original, ...control, beforeEffect: async () => { await control.beforeEffect(); },
    });
    if (command.kind === "answer" && result.state === "applied" && draft && matchesDraft(draft, command)) {
      await control.beforeEffect(); control.assertCurrent();
      questionDrafts(store).drop(input.work_id, command.pending_id, draft);
    }
    if (result.state !== "not-applied" || !result.problems || command.kind !== "answer") return result;
    const asked = await source.read(input.work_id, input.parent_run_id, input.child_id).then(value => value.conversation.questions.find(question => question.pending_id === command.pending_id)?.questions).catch(() => undefined);
    return { ...result, details: { errors: questionErrors(result.problems, readText, asked) } };
  }, true),
  subtaskReview: panel("works.subtask.review", "local_write", "决定指定子任务的原审批", ofSdkReview, async (entry, input, caller) => ({
    receipt: await of(entry).service.sdkSubtasks.review(input.work_id, input.parent_run_id, input.child_id,
      { ...pageBody<Omit<import("@molis-ai/molis-work-contracts/services/assistant").AssistantSdkSubtaskReview, "review_id">>(input.body), review_id: input.item }, {
        beforeEffect: async () => { await assistantPermissionCaller(caller, entry.page).beforeEffect(); }, assertCurrent: () => { assistantPermissionCaller(caller, entry.page).assertCurrent(); },
      }),
  })),
  cards: panel("cards", "local_write", "放下页面准备的操作卡", ofPanel, async (entry, { body }, caller) => {
    checkPageScope(body.scope);
    const partition = await pagePartition(entry);
    await caller.beforeEffect();
    caller.assert_authority_current?.();
    return of(entry).service.offers.offerFromPage(pageBody<AssistantPageCardInput>(body), { project_ref: partition });
  }),
  attachments: panel("attachments", "local_write", "读出带来的文档", ofPanel,
    async (entry, { body }, caller) => {
      // Read first, kept only if the page and the person's grant are still current (the platform's attachment write runs `beforeEffect` last).
      const control = assistantPermissionCaller(caller, entry.page);
      return { material: await of(entry).service.materialAccess.readAttachment({ name: String(body.name ?? ""), data: String(body.data ?? "") },
        { ...(caller.signal ? { signal: caller.signal } : {}), beforeEffect: control.beforeEffect }) };
    }),
  notices: panel("notices", "local_write", "记下通知已看或略过", ofPanel, (entry, { body }) => ({ settled: of(entry).service.notices.settleNotices(
    { ...(typeof body.notice_id === "string" ? { notice_id: body.notice_id } : {}), ...(typeof body.work_id === "string" ? { work_id: body.work_id } : {}) }, body.state === "dismissed" ? "dismissed" : "seen") })),
  followupRemove: panel("followups.remove", "local_write", "移除一项跟进", ofPanel,
    async (entry, { body }) => ({ removed: await of(entry).service.followUps.remove(String(body.followup_id ?? "")) })),
  saveRule: panel("rules.save", "local_write", "添加或修改提醒规则", saveRuleInput, async (entry, { rule, rule_id }, caller) => ({
    rules: await of(entry).service.followUps.addRule({ ...rule, surfaces: rule.surfaces ?? [], except: rule.except ?? [] }, assistantPermissionCaller(caller, entry.page), rule_id) })),
  removeRule: panel("rules.remove", "local_write", "删除提醒规则", ofRule, (entry, { rule_id }) => ({ rules: of(entry).service.followUps.removeRule(rule_id) })),
  control: panel("works.control", "local_write", "暂停、继续、停止或撤回", ofWork,
    async (entry, input, caller) => {
      const service = of(entry).service, control = assistantPermissionCaller(caller, entry.page);
      if (input.body.kind === "check-stop" && typeof input.body.request_id === "string") {
        return service.subtaskReports.checkStop(input.work_id, input.body.request_id, control);
      }
      return service.control(input.work_id, pageBody<AssistantControl>(input.body), control);
    }),
  draft: panel("works.draft", "local_write", "保存输入草稿", ofWork,
    (entry, input) => {
      const { draft, expected_draft_revision } = pageBody<{ draft: string; expected_draft_revision?: number }>(input.body);
      return { work: of(entry).service.saveDraft(input.work_id, draft, expected_draft_revision) };
    }, false, true),
  rename: panel("works.rename", "local_write", "改工作名", ofWork,
    async (entry, input) => ({ work: await of(entry).service.rename(input.work_id, String(input.body.title ?? "")) })),
  mode: panel("works.mode", "local_write", "设定执行方的后续模式", ofWork,
    (entry, input) => of(entry).service.dispatcher.setExecutorMode(input.work_id, String(input.body.mode ?? ""))),
  takeBack: panel("works.take_back", "local_write", "收回委托的子任务", ofWork,
    (entry, input, caller) => of(entry).service.takeBack(input.work_id, pageBody<AssistantTakeBack>(input.body), assistantPermissionCaller(caller, entry.page))),
  undo: panel("works.undo", "local_write", "撤销一项已做的操作", ofItem,
    async (entry, input, caller) => of(entry).service.outcomes.undo(input.work_id, input.item, cardDecision(entry, caller))),
  askEachStep: panel("works.ask_each_step", "local_write", "设定每步先问我", ofWork,
    async (entry, input) => { await of(entry).service.continuations.stepGate.set(input.work_id, input.body.on); return of(entry).service.read(input.work_id); }),
  results: panel("works.results", "local_write", "交回页面里的结果", ofWork, (entry, input) => of(entry).service.outcomes.receiveResult(input.work_id, input.body)),
  handoff: panel("works.handoff", "local_write", "在新对话继续", ofWork, async (entry, input, caller) => {
    if (entry.page) throw assistantErrors.scope("Only the workbench can start a handoff", { key: "common.error.forbidden" });
    return of(entry).service.handoff.start(input.work_id, (await pagePartition(entry)).project_id,
      pageBody<import("@molis-ai/molis-work-contracts/services/assistant").AssistantHandoffChoice>(input.body), assistantPermissionCaller(caller));
  }),
  handoffCheck: panel("works.handoff_check", "local_write", "核对交接结果", ofWork, async (entry, input, caller) => {
    if (entry.page) throw assistantErrors.scope("Only the workbench can check a handoff", { key: "common.error.forbidden" });
    return of(entry).service.handoff.check(input.work_id, (await pagePartition(entry)).project_id, input.body.index, assistantPermissionCaller(caller));
  }),
  handover: panel("works.handover", "local_write", "转交给执行方", ofWork, (entry, input, caller) => of(entry).service.dispatcher.handover(input.work_id,
    { to: pageBody<Pick<AssistantHandover, "to">>(input.body).to, ...(typeof input.body.mode === "string" ? { mode: input.body.mode } : {}) }, assistantPermissionCaller(caller, entry.page))),
  recovery: panel("works.recovery", "local_write", "关闭中断的一轮", ofWork, async (entry, input): Promise<object> => typeof input.body.run_id === "string"
    ? of(entry).service.closeInterrupted(input.work_id, { run_id: input.body.run_id, version: Number(input.body.version) }) : of(entry).service.recovery(input.work_id)),
  // A closed request aborts this action's signal; archive checks it around its own remaining writes, as send/answer/redo do.
  archive: panel("works.archive", "local_write", "归档或恢复工作", ofWork,
    async (entry, input, caller) => ({ work: await of(entry).service.archive(input.work_id, input.body.archived !== false, assistantPermissionCaller(caller, entry.page)) })),
  review: panel("works.review", "local_write", "批准或拒绝工作里的待审操作", ofReview, (entry, input, caller) => {
    const control = assistantPermissionCaller(caller, entry.page);
    const decision = { review_id: input.item, version: input.body.version, decision: input.body.decision,
      ...(typeof input.body.note === "string" ? { note: input.body.note } : {}), ...(input.body.remember ? { remember: input.body.remember } : {}) };
    const assertReview = () => {
      control.assertCurrent();
    };
    return input.body.subtask === undefined ? of(entry).service.outcomes.decide(input.work_id, decision, { beforeEffect: async () => { await control.beforeEffect(); }, assertCurrent: assertReview })
      : of(entry).service.workSubtasks.review(input.work_id, { ...decision, subtask: pageBody<Pick<import("@molis-ai/molis-work-contracts/services/assistant").AssistantSubtaskReview, "subtask">>(input.body).subtask }, {
        beforeStart: async () => { await control.beforeEffect(); }, assertBeforeStart: control.assertCurrent, assertReview,
      });
  }),
  answer: panel("works.answer", "local_write", "回答待答的问题", ofWork, (entry, input, caller) => answerQuestion(entry, input.work_id, input.body, assistantPermissionCaller(caller, entry.page)), true),
  resumeAnswer: panel("works.resume_answer", "local_write", "接续已接受答案的子任务", ofWork, (entry, input, caller) => of(entry).service.workSubtasks.resume(input.work_id,
    pageBody<import("@molis-ai/molis-work-contracts/services/assistant").AssistantSubtaskResumeAnswer>(input.body), {
      ...entry.language(), beforeStart: async () => { await assistantPermissionCaller(caller, entry.page).beforeEffect(); }, assertBeforeStart: assistantPermissionCaller(caller, entry.page).assertCurrent,
    })),
  questionDraft: panel("works.question_draft", "local_write", "保存问题的草稿", ofWork, async (entry, { work_id, body }, caller) => {
    const { store, service } = of(entry);
    const control = assistantPermissionCaller(caller, entry.page);
    await control.beforeEffect();
    if (body.draft_revision !== undefined) throw assistantErrors.invalid("Question drafts cannot consume a message draft", { key: "common.error.invalid" });
    const round = await service.reads.questionRun(work_id);
    if (round?.ref.run_id !== body.run_id && isSubagentRun(store, work_id, body.run_id)) {
      const question = await service.sdkSubtasks.questionForDraft(work_id, String(body.run_id), String(body.pending_id), Number(body.pending_revision));
      control.assertCurrent();
      question.check();
      questionDrafts(store).save(work_id, question.pending.pending_id, body.values);
      return { ok: true };
    }
    control.assertCurrent();
    // An answered question leaves the pending list. Its receipt can still
    // be on the way while the other window saves newer words (D91).
    const question = round?.awaiting_input.find(item => item.pending_id === body.pending_id);
    if (!round || round.ref.run_id !== body.run_id || !(question
      ? question.answerable !== false && question.pending_revision === body.pending_revision
      : store.permissionTransitions.isAnswering(work_id, round.ref.run_id, body.pending_id, body.pending_revision))) {
      throw assistantErrors.stale("Question is no longer editable", { key: "workbench.assistant-send.draft-closed" });
    }
    questionDrafts(store).save(work_id, String(body.pending_id ?? ""), body.values);
    return { ok: true };
  }, false, true),
  runCard: panel("works.cards.run", "local_write", "执行一张操作卡", ofItem,
    async (entry, input, caller) => of(entry).service.offers.runCard(input.work_id, input.item, { revision: Number(input.body.revision), values: input.body.values }, cardDecision(entry, caller))),
  dismissCard: panel("works.cards.dismiss", "local_write", "收起一张操作卡", ofItem, (entry, input) => of(entry).service.offers.dismissCard(input.work_id, input.item)),
  redoCard: panel("works.cards.redo", "local_write", "重新准备一张操作卡", ofItem, async (entry, input, caller) => {
    // A stale card is prepared again only when asked: the request goes in as the page's words, nothing runs in its place.
    const control = assistantPermissionCaller(caller, entry.page);
    const card = of(entry).service.offers.card(input.work_id, input.item);
    return of(entry).service.send({ work_id: input.work_id, request_id: randomUUID(), text: uiText.text("workbench.assistant-http.suggestion-title-did-not-run-why-read-latest",
      { title: card.title, why: card.outcome ? say.text(card.outcome) : uiText.text("workbench.assistant-http.data-changed-after-was-suggested") }) },
      { ...entry.language(), project_ref: await pagePartition(entry), beforeStart: async () => { await control.beforeEffect(); }, assertBeforeStart: control.assertCurrent }, "page",
      () => { caller.signal?.throwIfAborted(); return true; });
  }, true),
};
export const assistantPanelProvider = () => webEntryProvider("system.assistant-panel", "助理面板", Object.values(assistantPanelActions), { owner: "workbench", key: "workbench.provider.assistant-panel" });

type Panel<S> = { readonly definition: ActionDefinition<InferActionInput<S>, unknown> };
const named = <T>(table: Readonly<Record<string, T>>, key: string | undefined): T | undefined => key !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;

/** The panel's write a POST names, called as the person through the panel's door; undefined when the path is not one of them. */
async function panelWrite(parts: readonly string[], body: Readonly<Record<string, unknown>>, ports: AssistantHttpPorts & { projectRef?: LocalHostProjectReference },
  request: IncomingMessage, control: { signal: AbortSignal; assertCurrent(): void }): Promise<{ result: unknown } | undefined> {
  const call: WebEntryCall<AssistantPageEntry> = { host: ports.localHost, request, ...control,
    entry: { ports, language: () => pageRoundLanguage(ports), page: pluginPageRequest(request) } };
  const run = async <I>(definition: ActionDefinition<I, unknown>, input: I) => ({ result: await door.invoke(call, definition, input) });
  const a = assistantPanelActions;
  // A rule's own fields are its whole input, checked by the action's schema: whatever else a page sends is refused or dropped there.
  if (parts[0] === "rules" && parts.length === 1) return run(a.saveRule.definition, pageBody<InferActionInput<typeof saveRuleInput>>(body));
  if (parts[0] === "rules" && parts.length === 2 && parts[1] === "remove") return run(a.removeRule.definition, pageBody<InferActionInput<typeof ofRule>>(body));
  if (parts.length === 1) {
    const top = named<Panel<typeof ofPanel>>({ send: a.send, cards: a.cards, attachments: a.attachments, notices: a.notices }, parts[0]);
    return top && run(top.definition, { body });
  }
  if (parts.length === 2 && parts[0] === "followups" && parts[1] === "remove") return run(a.followupRemove.definition, { body });
  if (parts[0] !== "works" || !parts[1]) return undefined;
  const work_id = parts[1];
  if (parts.length === 3) {
    const own = named<Panel<typeof ofWork>>({ control: a.control, draft: a.draft, rename: a.rename, mode: a.mode, "take-back": a.takeBack, "ask-each-step": a.askEachStep,
      results: a.results, handoff: a.handoff, "handoff-check": a.handoffCheck, handover: a.handover, recovery: a.recovery, archive: a.archive, answer: a.answer, "resume-answer": a.resumeAnswer, "question-draft": a.questionDraft }, parts[2]);
    return own && run(own.definition, { work_id, body });
  }
  if (parts.length === 7 && parts[2] === "sdk-subtasks" && parts[5] === "reviews") return run(a.subtaskReview.definition, { work_id, parent_run_id: parts[3]!, child_id: parts[4]!, item: parts[6]!, body });
  if (parts.length === 5 && parts[2] === "sdk-subtasks") return run(a.subtaskCommand.definition, { work_id, parent_run_id: parts[3]!, child_id: parts[4]!, body });
  const item = parts[3]!;
  if (parts.length === 4) { const one = named<Panel<typeof ofItem>>({ undo: a.undo, reviews: a.review }, parts[2]); return one && run(one.definition, { work_id, item, body }); }
  if (parts.length === 5 && parts[2] === "cards") {
    const card = named<Panel<typeof ofItem>>({ run: a.runCard, dismiss: a.dismissCard, redo: a.redoCard }, parts[4]);
    return card && run(card.definition, { work_id, item, body });
  }
  return undefined;
}

/**
 * `/api/assistant/*`, served under whichever project page the person is on. The page's project only decides the
 * scope of a *new* work; an existing work keeps the scope it was started with.
 */
export async function handleAssistantHttp(request: IncomingMessage, response: ServerResponse, url: URL,
  ports: AssistantHttpPorts & { projectRef?: LocalHostProjectReference }, accountCurrent?: () => void): Promise<boolean> {
  return handleAssistantSurfaceHttp(request, response, url, ports.localHost, ports.projectRef, () => assistantServiceFor(ports).store)
    ?? handleAssistantActions(request, response, url, ports, accountCurrent);
}

function handleAssistantActions(request: IncomingMessage, response: ServerResponse, url: URL,
  ports: AssistantHttpPorts & { projectRef?: LocalHostProjectReference }, accountCurrent?: () => void): Promise<boolean> {
  const policyControl = authorizationSettingsControl(request, response, ports.localHost, accountCurrent);
  const requestControl = webEffectControl(request, response, ports.localHost, accountCurrent);
  const composerDraft = url.pathname === "/api/assistant/composer-draft";
  // Uploads carry base64. Sending can carry a complete unsaved Pages draft, including UTF-8 and JSON escaping.
  const carriesMaterial = url.pathname.endsWith("/api/assistant/attachments") || url.pathname.endsWith("/api/assistant/send");
  const filename = url.pathname === "/api/assistant/attachments" ? request.headers["x-molis-work-filename"] : undefined;
  return dispatchNativePluginJsonHttp(request, response, url, { prefix: "/api/assistant", maxBodyBytes: composerDraft ? TEAM_PAGE_DRAFT_BODY_BYTES : carriesMaterial ? 11_500_000 : 400_000,
    // Read a single chosen file under its own byte contract. The same panel action still owns validation and admission.
    ...(typeof filename === "string" ? { async readBody(upload: IncomingMessage) {
      let name: string;
      try { name = decodeURIComponent(filename); } catch { throw assistantErrors.invalid("Cannot decode attachment filename", { key: "common.error.invalid" }); }
      const bytes = await readNativePluginBytes(upload, CONVERSATION_ATTACHMENT_LIMITS.document_bytes);
      return { name, data: bytes.toString("base64") };
    } } : {}),
    async handle({ method, pathname, body }) {
      if (composerDraft) {
        const project = ports.projectRef;
        if (method !== "POST" || !project || project.project_id === PERSONAL_SPACE_PROJECT_ID) return null;
        if (!body || Array.isArray(body) || Object.keys(body).some(key => !["key", "value", "expected", "typedBase"].includes(key)))
          throw assistantErrors.invalid("Invalid draft payload", { key: "common.error.invalid" });
        markSyncUnchanged(response);
        policyControl.assertCurrent();
        return { status: 200, body: teamPageDraft(ports.homeDirectory,
          { actor_id: WEB_ACTOR, plugin_id: "assistant", install_id: ASSISTANT_INSTALL_ID, project_id: project.project_id }, body) };
      }
      const { service, store, surroundings } = assistantServiceFor(ports);
      const pagePartition = () => service.partitionOf(ports.projectRef);
      const parts = pathname.slice("/api/assistant/".length).split("/").map(decodeURIComponent);
      if (parts.length === 3 && parts[0] === "works" && parts[2] === "permission") {
        return workPermissionHttp(parts[1]!, method, method === "GET" ? url.searchParams : body, { ...ports, projectRef: await pagePartition() }, store, policyControl);
      }
      if (parts.length === 1 && parts[0] === "preferences") {
        policyControl.assertCurrent();
        const client = bindLocalWebActions(ports.localHost, ports.projectRef, [], { assertCurrent: policyControl.assertCurrent, signal: responseAbortSignal(response) });
        if (method === "GET") return { status: 200, body: await client.invoke({ ...assistantSettingActions.read, provider_id: assistantSettingOwner.provider_id }, { keys: assistantSettingOwner.settings_entries.entries.map(entry => entry.key) }) };
        if (method === "POST") return { status: 200, body: await client.invoke<unknown, SettingsValues>({ ...assistantSettingActions.write, provider_id: assistantSettingOwner.provider_id }, body) };
      }
      // The places the person may grant the assistant's cross-project overview reads in (设置 › 个人助理, overview-readers): every partition now.
      if (method === "GET" && pathname === "/api/assistant/folders") {
        if (pluginPageRequest(request)) throw assistantErrors.scope("Only the workbench can choose a folder", { key: "common.error.forbidden" });
        const project = await pagePartition();
        policyControl.assertCurrent();
        return { status: 200, body: ports.localHost.assistantFolders(project.project_id) };
      }
      if (method === "GET" && parts.length === 1 && parts[0] === "overview-places") {
        policyControl.assertCurrent();
        return { status: 200, body: { places: (await ports.localHost.partitions()).map(place => ({ project_id: place.project_id, display_name: place.display_name })) } };
      }
      const sessionCurrent = captureWebSessionAuthority();
      const retainedAssertCurrent = () => {
        sessionCurrent();
        requireSynchronous(accountCurrent?.(), "Final authority check must be synchronous");
        if (ports.localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Local host is closing", { text_key: "common.error.unavailable" });
      };
      const thread = await handleThreadHttp(parts, method, url, body, ports, {
        signal: responseAbortSignal(response),
        assertCurrent: requestControl.assertCurrent,
        retainedAssertCurrent,
      });
      if (thread) return thread;
      // The search text stays out of URLs. Page exactly the same partition-filtered lists as the directory.
      if (method === "POST" && pathname === "/api/assistant/works/search") {
        if (pluginPageRequest(request)) throw assistantErrors.scope("Only the workbench can search conversations", { key: "common.error.forbidden" });
        if (typeof body.query !== "string" || !body.query.trim() || typeof body.archived !== "boolean"
          || (body.cursor != null && typeof body.cursor !== "string")) throw assistantErrors.invalid("Invalid search", { key: "common.error.invalid" });
        markSyncUnchanged(response);
        policyControl.assertCurrent();
        const query = body.query.trim().toLocaleLowerCase();
        const page = store.workPage(WEB_ACTOR, { archived: body.archived, cursor: body.cursor ?? null, page_size: 12 });
        const allowed = readableWorkPartitions(ports, page.items);
        const matches = [];
        for (const work of page.items) {
          if (!allowed.has(work.scope.project_id)) continue;
          const match = await withAssistantWork(response, ports, store, work.work_id, work.scope.project_id,
            policyControl.assertCurrent, service.continuations.signal, "read",
            control => service.reads.matchesConversation(work, query, service.dispatcher, control.assertCurrent));
          if (match) matches.push(work);
        }
        policyControl.assertCurrent();
        const visible = readableWorkPartitions(ports, matches);
        return { status: 200, body: { items: matches.filter(work => visible.has(work.scope.project_id)).map(work => work.work_id), next_cursor: page.next_cursor } };
      }
      if (method === "GET" && parts.length === 1 && parts[0] === "works") {
        const size = url.searchParams.get("page_size");
        policyControl.assertCurrent();
        const page = await service.workPage({ archived: url.searchParams.get("archived") === "true", cursor: url.searchParams.get("cursor"), ...(size !== null ? { page_size: Number(size) } : {}) },
          rows => readableWorkPartitions(ports, rows));
        policyControl.assertCurrent();
        return { status: 200, body: page };
      }
      // The works that relate to one object here: for that object's own page ("belongs to …", continue it).
      if (method === "GET" && parts.length === 1 && parts[0] === "related") {
        const kind = url.searchParams.get("kind") ?? "", id = url.searchParams.get("id") ?? "";
        if (!kind || !id) throw assistantErrors.invalid("Missing object kind or ID", { key: "common.error.invalid" });
        // Both Host surfaces show titles and relations. Only the plugin action
        // requests result links, so these suggestions never open conversations.
        const project = await pagePartition();
        return withAssistantPageRead(response, ports, project, policyControl.assertCurrent, service.continuations.signal,
          async control => ({ status: 200, body: { works: await service.reads.related(project.project_id, { kind, id }, control.assertCurrent) } }));
      }
      const inWork = (id: string, project: string | undefined,
        handle: (control: { signal: AbortSignal; assertCurrent(): void }) => Promise<NativePluginJsonResult | null>) =>
        withAssistantWork(response, ports, store, id, project, policyControl.assertCurrent, service.continuations.signal,
          method === "GET" ? "read" : parts[0] === "works" && (parts[2] === "cards" && parts[4] === "run" || parts[2] === "undo") ? "decision" : "write", handle);
      const partition = ports.projectRef?.project_id ?? PERSONAL_SPACE_PROJECT_ID;
      // Characters the person may choose here: for a work (its own project), or for a new work on this page.
      if (method === "GET" && parts.length === 1 && parts[0] === "characters") {
        const work = url.searchParams.get("work") ?? undefined;
        const role_tools = ASSISTANT_AGENT.roles.find(role => role.role_id === ASSISTANT_ROLE_ID)?.host_tools ?? [];
        const read = async () => ({ status: 200, body: { catalog: await service.characters(work, ports.projectRef), role_tools } });
        return work ? inWork(work, ports.projectRef?.project_id, read) : read();
      }
      // The plugins that can carry a work here: the person picks one for a new work, or hands an open one over.
      if (method === "GET" && parts.length === 1 && parts[0] === "executors") {
        return { status: 200, body: { executors: await service.dispatcher.executors(await pagePartition()) } };
      }
      // The panel's own writes (send, a card a page prepared, an attachment, notices, a follow-up) are actions behind its door (B9).
      if (method === "POST" && parts[0] !== "works") {
        const write = async (control: { signal: AbortSignal; assertCurrent(): void }) => {
          const written = await panelWrite(parts, body, ports, request, control);
          return written ? { status: 200, body: written.result } : null;
        };
        if (parts.length === 1 && parts[0] === "send") {
          checkDelivery(pageBody<AssistantSendInput>(body));
          // Repetition without a work id still returns the first work's receipt.
          const id = typeof body.work_id === "string" && body.work_id
            || (typeof body.request_id === "string" && store.requests.workOf(WEB_ACTOR, body.request_id));
          if (id) return inWork(id, partition, write);
        }
        const written = await write({ signal: responseAbortSignal(response), assertCurrent: requestControl.assertCurrent });
        if (written) return written;
      }
      if (method === "GET" && parts.length === 2 && parts[0] === "requests") {
        policyControl.assertCurrent();
        const key = parts[1]!, id = store.requests.workOf(WEB_ACTOR, key);
        const receipt = async () => ({ status: 200, body: store.requests.read(WEB_ACTOR, key) });
        return id ? inWork(id, ports.projectRef?.project_id, receipt) : receipt();
      }

      // What the Assistant may use here, and what the person switched off for it.
      if (method === "GET" && parts.length === 1 && parts[0] === "capabilities") {
        return { status: 200, body: { capabilities: await assistantActionPolicies(ports.localHost, store, await pagePartition()) } };
      }
      // The runtime's assembly and the latest rounds with their exact identities (developer diagnostics).
      if (method === "GET" && parts.length === 1 && parts[0] === "diagnostics") return { status: 200, body: await service.reads.diagnostics() };
      // What each plugin here contributes for the Assistant, and exactly what is missing (developer diagnostics).
      if (method === "GET" && parts.length === 1 && parts[0] === "contributions") {
        const reference = ports.projectRef;
        const caller = { actor_id: WEB_ACTOR, project_id: reference?.project_id ?? null, audience: "agent" as const, principal: { kind: "assistant" as const }, permissions: [] };
        const catalog = (await ports.localHost.inspectActions(caller, reference)).filter(view => !view.provider.project_id || view.provider.project_id === caller.project_id);
        return { status: 200, body: { contributions: assistantContributions(catalog) } };
      }
      if (method === "POST" && parts.length === 1 && parts[0] === "capabilities") {
        policyControl.assertCurrent();
        const { capability_id, provider_id, expected, enabled, confirm_always } = body;
        if (typeof capability_id !== "string" || !capability_id
          || typeof provider_id !== "string" || !provider_id || typeof expected !== "string" || !/^[0-9a-f]{64}$/.test(expected)
          || (enabled !== undefined && typeof enabled !== "boolean") || (confirm_always !== undefined && typeof confirm_always !== "boolean")
          || (enabled === undefined && confirm_always === undefined)) throw assistantErrors.invalid("Missing action identity or policy revision", { key: "common.error.invalid" });
        const current = await changeAssistantActionPolicy(ports.localHost, store, await pagePartition(), { capability_id, provider_id }, { expected, enabled, confirm_always }, policyControl);
        return { status: 200, body: { ok: true, ...current } };
      }
      if (method === "GET" && parts.length === 1 && parts[0] === "notices") return { status: 200, body: { notices: await assistantNotices(ports, url.searchParams.get("surface") || null) } };
      // Methods Plugins offer that this scope can use (for “/”).
      if (method === "GET" && parts.length === 1 && parts[0] === "methods") return { status: 200, body: { methods: await service.reads.methods(await pagePartition()) } };
      // Which object kind each surface's tab items are, and each kind's icon, from the plugins' search source declarations.
      if (method === "GET" && parts.length === 1 && parts[0] === "surface-kinds") {
        const project = await pagePartition();
        return withAssistantPageRead(response, ports, project, policyControl.assertCurrent, service.continuations.signal,
          async control => ({ status: 200, body: await service.reads.surfaceKinds(project, control.signal) }));
      }
      // What the Assistant's own rounds used today, and the person's daily cap.
      if (method === "GET" && parts.length === 1 && parts[0] === "usage") return { status: 200, body: { today: await service.usage.today() } };
      // What the person asked the Assistant to keep: personal, and this project's when on a project's page.
      if (method === "GET" && parts.length === 1 && parts[0] === "memories") {
        return { status: 200, body: { memories: await service.memory.memories(ports.projectRef?.project_id ?? null), prefs: service.memory.memoryPrefs() } };
      }
      if (method === "POST" && parts.length === 1 && parts[0] === "memories") {
        requestControl.assertCurrent();
        const action = body.action === "update" || body.action === "disable" || body.action === "enable" || body.action === "remove" ? body.action : null;
        if (!action) throw assistantErrors.invalid("Unknown assistant operation", { key: "common.error.invalid" });
        const person = bindLocalWebActions(ports.localHost, ports.projectRef, [MEMORY_WRITE_PERMISSION], { signal: responseAbortSignal(response), assertCurrent: requestControl.assertCurrent });
        const version = body.expected_version === undefined ? {} : { expected_version: body.expected_version as number };
        if (action === "remove") await person.invoke(memoryActions.remove, { memory_id: body.memory_id as string, ...version });
        else await person.invoke(memoryActions.change, { memory_id: body.memory_id as string, action, ...version,
          ...(body.text === undefined ? {} : { text: body.text as string }) });
        return { status: 200, body: { memories: await service.memory.memories(ports.projectRef?.project_id ?? null) } };
      }
      if (method === "POST" && parts.length === 1 && parts[0] === "memory-prefs") {
        requestControl.assertCurrent();
        return { status: 200, body: { prefs: service.memory.saveMemoryPrefs(body as never) } };
      }
      // What works suggest keeping: the person accepts (optionally reworded) or declines each.
      if (method === "GET" && parts.length === 1 && parts[0] === "memory-candidates") return { status: 200, body: { candidates: await service.memory.memoryCandidates().catch(error => {
        if (error instanceof ActionError && actionErrorKind(error) !== "internal") throw error;
        throw new ActionError("actions.execution_failed", "Failed to read memory candidates", { text_key: "workbench.assistant-island.memory-candidates-unavailable", cause: error });
      }) } };
      // Keeping or declining a suggestion is Memory's own action, with the version the panel saw (B9).
      if (method === "POST" && parts.length === 3 && parts[0] === "memory-candidates" && (parts[2] === "accept" || parts[2] === "discard")) {
        requestControl.assertCurrent();
        return { status: 200, body: await settleMemoryCandidate(ports, parts[1]!, parts[2], body, responseAbortSignal(response), requestControl.assertCurrent) };
      }
      if (method === "GET" && parts.length === 1 && parts[0] === "rules") return { status: 200, body: { rules: service.followUps.rules(), pages: pageChoices(await ports.pages(), ports.homeDirectory) } };
      if (parts[0] !== "works" || !parts[1]) return null;
      const workId = parts[1];
      if (method === "GET" && parts.length === 3 && parts[2] === "stream") {
        // A plugin follows its own runs and boards through its bound SDK port.
        policyControl.assertCurrent();
        await followAssistantWork(response, ports, workId, ports.projectRef?.project_id ?? PERSONAL_SPACE_PROJECT_ID,
          { service, store }, policyControl.assertCurrent, view => drawWork(ports, view));
        return { status: 200, body: null };
      }
      // Home opens the person's work and saves its draft across windows before
      // a project is selected. No explicit partition can be substituted.
      const global = method === "GET" && parts.length === 2 || method === "POST" && parts.length === 3 && parts[2] === "draft";
      const project = global ? ports.projectRef?.project_id : partition;
      return inWork(workId, project, async control => {
        const { signal } = control;
        if (method === "GET" && parts[2] !== "cards") {
          if (parts.length === 2) return { status: 200, body: await service.read(workId) };
          if (parts.length === 3 && parts[2] === "handoff") {
            if (pluginPageRequest(request)) throw assistantErrors.scope("Only the workbench can preview a handoff", { key: "common.error.forbidden" });
            return { status: 200, body: await service.handoff.preview(workId, partition) };
          }
          if (parts.length === 3 && parts[2] === "objects") {
            const size = url.searchParams.get("page_size");
            return { status: 200, body: await service.objects(workId, { cursor: url.searchParams.get("cursor"), ...(size === null ? {} : { page_size: Number(size) }) }) };
          }
          // The earlier rounds of a work, a page at a time before the round named (`AssistantWorkView.earlier_rounds`).
          if (parts.length === 3 && parts[2] === "rounds") {
            const page = await service.rounds(workId, url.searchParams.get("before") ?? "");
            control.assertCurrent();
            const work = store.get(WEB_ACTOR, workId);
            drawAssistantRounds(page.rounds, [], readText, questionDrafts(store).read(workId), work.executor.kind === "assistant");
            return { status: 200, body: page };
          }
          if (parts.length === 3 && parts[2] === "sdk-subtasks") return { status: 200, body: { children: await service.sdkSubtasks.list(workId) } };
          if (parts.length >= 5 && parts[2] === "sdk-subtasks") {
            const parentRun = parts[3]!, child = parts[4]!;
            if (parts.length === 5) return { status: 200, body: await service.sdkSubtasks.read(workId, parentRun, child) };
            if (parts.length === 7 && parts[5] === "requests") return { status: 200, body: await service.sdkSubtasks.check(workId, parentRun, child, parts[6]!) };
          }
          if (parts.length === 3 && parts[2] === "subtask") return { status: 200, body: await service.readSubtask(workId) };
          if (parts.length === 5 && parts[2] === "subtask" && parts[3] === "requests") {
            return { status: 200, body: await service.checkSubtaskRequest(workId, parts[4]!) };
          }
          if (parts.length === 3 && parts[2] === "recovery") return { status: 200, body: await service.recovery(workId) };
          if (parts.length === 3 && parts[2] === "surroundings") {
            const size = url.searchParams.get("page_size");
            return { status: 200, body: await surroundings(workId, { cursor: url.searchParams.get("cursor"), ...(size === null ? {} : { page_size: Number(size) }) }) };
          }
          if (parts[2] === "materials" && parts[3] && (parts.length === 4 || parts.length === 5)) {
            const id = parts[3], run = url.searchParams.get("run") ?? undefined;
            if (parts.length === 4) return { status: 200, body: { material: await service.materialAccess.material(workId, id, { runId: run, signal }) } };
            if (parts[4] === "image") return { status: 200, body: { image: await service.materialAccess.materialImage(workId, id, run, signal) } };
            if (parts[4] === "original") return { status: 200, ...await service.materialAccess.materialOriginal(workId, id, signal, run) };
          }
          throw assistantErrors.not_found("Unknown Assistant work route.", { key: "common.error.not-found" });
        }
        // The connection card of a result that left a connection to finish (ASC-69): read, and cancelled, as whoever prepared it.
        if (parts.length === 5 && parts[2] === "cards" && parts[4] === "connection" && (method === "GET" || method === "POST" && body.step === "cancel")) {
          control.assertCurrent();
          return { status: 200, body: await assistantConnectionCard(ports.localHost, ports.homeDirectory, store.get(WEB_ACTOR, workId), service.offers.card(workId, parts[3]!), method === "GET" ? "read" : "cancel", readText, control) };
        }
        if (method !== "POST") throw assistantErrors.not_found("Unknown Assistant work route.", { key: "common.error.not-found" });
        const threadWork = await threadWorkRoute(workId, parts, body, ports, control);
        if (threadWork) return threadWork;
        const written = await panelWrite(parts, body, ports, request, control);
        if (!written) throw assistantErrors.not_found("Unknown Assistant work route.", { key: "common.error.not-found" });
        return { status: 200, body: written.result };
      });
    },
    // Questions, cards and next steps are drawn by their Host owner; common refusals keep the shared error envelope.
    write: composerDraft ? writeNativePluginJsonResponse : (response, result) => writeDrawn(ports, response, result),
  });
}

/** The one caller the thread routes use; the action gateway still checks the current authority on every call. */
const threadCaller = (host: HostPersonEntry, reference: LocalHostProjectReference, control?: { signal?: AbortSignal; assertCurrent?: () => void }) =>
  localWebActionContext(host, reference, LOCAL_OWNER_PERMISSIONS, control?.signal, control?.assertCurrent ? { assertCurrent: control.assertCurrent } : {});

/** Thread requests keep the page's trusted project and pass through the common action gateway. */
async function handleThreadHttp(parts: string[], method: "GET" | "POST", url: URL, body: Record<string, unknown>,
  ports: AssistantHttpPorts & { projectRef?: LocalHostProjectReference },
  control?: { signal?: AbortSignal; assertCurrent?: () => void; retainedAssertCurrent?: () => void }) {
  if (parts.length !== 2 || parts[0] !== "threads" || !ports.projectRef) return null;
  const action = parts[1] === "start" ? assistantThreadActions.start : parts[1] === "status" ? assistantThreadActions.status
    : parts[1] === "retry" ? assistantThreadActions.retry : parts[1] === "stop" ? assistantThreadActions.stop : null;
  if (!action || method === "GET" && parts[1] !== "status") return null;
  if (method === "POST") control?.assertCurrent?.();
  // `start` and `retry` retain caller authority past the HTTP response for background thread replies:
  // bind retained checks to session/account/host lifecycle rather than the finished HTTP response stream.
  const retainsBackground = parts[1] === "start" || parts[1] === "retry";
  const callerControl = retainsBackground
    ? (control?.retainedAssertCurrent ? { assertCurrent: control.retainedAssertCurrent } : undefined)
    : control;
  const input = method === "GET" ? { target: { provider_id: url.searchParams.get("provider_id"), subject_kind: url.searchParams.get("subject_kind"), subject_id: url.searchParams.get("subject_id"), thread_id: url.searchParams.get("thread_id") } } : body;
  const result = await ports.localHost.actionClient(ports.projectRef).invoke(await threadCaller(ports.localHost, ports.projectRef, callerControl), action, input);
  return { status: 200, body: parts[1] === "status" ? { status: result } : result };
}

/** Thread replies keep their original gateway authority even when stopped from the Assistant view. */
async function threadWorkRoute(workId: string, parts: string[], body: Record<string, unknown>, ports: AssistantHttpPorts,
  control?: { signal?: AbortSignal; assertCurrent?: () => void }): Promise<NativePluginJsonResult | null> {
  const { service, store } = assistantServiceFor(ports);
  const bound = store.get(WEB_ACTOR, workId);
  if (!bound.reply_target || ["rename", "archive", "recovery"].includes(parts[2] ?? "")) return null;
  if (parts[2] !== "control" || body.kind !== "stop" || !bound.project_ref) throw assistantErrors.scope("Reply must continue in the original thread", { key: "workbench.assistant.error.original-comment" });
  control?.assertCurrent?.();
  await ports.localHost.actionClient(bound.project_ref).invoke(await threadCaller(ports.localHost, bound.project_ref, control), assistantThreadActions.stop, { work_id: workId });
  return { status: 200, body: await service.read(workId) };
}

/** A reply with its questions, cards and next steps drawn (the page only binds them). */
function writeDrawn(ports: AssistantHttpPorts, response: ServerResponse, result: NativePluginJsonResult): void {
  if (result.bytes) {
    const filename = encodeURIComponent(Buffer.from(result.filename ?? "attachment", "utf8").toString("utf8"))
      .replace(/['()*]/gu, character => "%" + character.charCodeAt(0).toString(16).toUpperCase());
    response.writeHead(result.status, { "content-type": "application/octet-stream", "cache-control": "no-store",
      "content-length": String(result.bytes.length), "x-content-type-options": "nosniff", "content-security-policy": "sandbox",
      "content-disposition": `attachment; filename*=UTF-8''${filename}` });
    response.end(result.bytes);
    return;
  }
  if (response.headersSent || response.destroyed) return; // A followed work wrote its own SSE response.
  drawWork(ports, result.body);
  writeNativePluginJsonResponse(response, result);
}

function drawWork(ports: AssistantHttpPorts, body: unknown) {
  const { service, store } = assistantServiceFor(ports);
  drawAssistantReply(body, { say: readText, card: card => service.offers.html(card, readText),
    drafts: workId => { try { return questionDrafts(store).read(workId); } catch (error) {
      if (!(error instanceof ActionError && error.code === "assistant.not_found")) hostLog.warn("assistant", "question_drafts_read_failed", error);
      return {};
    } } });
}

function matchesDraft(draft: Parameters<typeof questionAnswer>[0], input: { text?: string; answers?: unknown }) {
  return isDeepStrictEqual(questionAnswer(draft), { ...(input.text === undefined ? {} : { text: input.text }), ...(input.answers === undefined ? {} : { answers: input.answers }) });
}

/** An answer as the question card's fields hold it (specs/ai-interaction-experience A1): it becomes the Runtime's answer, and its draft goes once the answer is taken. */
async function answerQuestion(entry: AssistantPageEntry, workId: string, body: Readonly<Record<string, unknown>>, control: ReturnType<typeof assistantPermissionCaller>) {
  const { service, store } = assistantServiceFor(entry.ports);
  const answer = body.values === undefined ? {} : questionAnswer(body.values);
  if (!answer) throw assistantErrors.invalid("Answer required before submission", { key: "workbench.assistant.error.answer-required" });
  if (body.workspace_id !== undefined && (body.subtask !== undefined || typeof body.workspace_id !== "string")) throw assistantErrors.scope("Invalid folder answer", { key: "common.error.forbidden" });
  const input = { ...(body.workspace_id !== undefined ? { workspace_id: body.workspace_id } : {}), run_id: String(body.run_id ?? ""), pending_id: String(body.pending_id ?? ""),
    ...(body.pending_revision !== undefined ? { pending_revision: Number(body.pending_revision) } : {}), ...(typeof body.text === "string" ? { text: body.text } : {}),
    ...(Array.isArray(body.answers) ? { answers: pageBody<Pick<Parameters<typeof service.outcomes.answer>[1], "answers">>(body).answers } : {}), ...answer };
  // Capture the draft before any await. A finished answer must not clear another window's later save.
  const draft = questionDrafts(store).read(workId)[input.pending_id];
  const authority = { ...entry.language(), project_ref: await service.partitionOf(entry.ports.projectRef),
    beforeStart: async () => { await control.beforeEffect(); }, assertBeforeStart: control.assertCurrent, ...folderAccess(entry), allowConnectionChoice: !entry.page };
  const submittedDraft = draft && matchesDraft(draft, input) ? draft : undefined;
  const native = body.subtask === undefined && body.workspace_id === undefined && isSubagentRun(store, workId, input.run_id);
  const view = await (native ? service.sdkSubtasks.answerFromChat(workId, input, { beforeEffect: authority.beforeStart, assertCurrent: control.assertCurrent })
    .then(() => service.read(workId)) : body.subtask === undefined ? service.outcomes.answer(workId, input, authority) : service.workSubtasks.answer(workId, {
    ...input, pending_revision: Number(body.pending_revision), request_id: String(body.request_id ?? ""),
    subtask: pageBody<import("@molis-ai/molis-work-contracts/services/assistant").AssistantSubtaskAnswer>(body).subtask,
  }, authority)).catch(async (error: { code?: string; problems?: unknown }) => {
    // A questionnaire answer the Runtime refused: each question's reason goes beside its own field.
    if (error?.code !== "agent.answer_invalid") throw error;
    // Read back with the questions it answered, so each line can name the limit it crossed.
    const asked = (await service.read(workId).catch(error => {
      if (!(error instanceof ActionError && error.code === "assistant.not_found")) hostLog.warn("assistant", "answer_context_read_failed", error);
      return undefined;
    }))?.rounds.flatMap(round => round.awaiting_input).find(item => item.pending_id === body.pending_id)?.questions;
    throw assistantErrors.invalid("Questionnaire answers failed validation", { key: "workbench.assistant.error.answer-invalid" }, Array.isArray(error.problems) ? { errors: questionErrors(error.problems, readText, asked) } : undefined);
  });
  await control.beforeEffect(); control.assertCurrent();
  const answeredDraft = body.subtask === undefined && !native ? draft : submittedDraft;
  if (answeredDraft) questionDrafts(store).drop(workId, input.pending_id, answeredDraft);
  return view;
}

/** A suggestion kept (as it was, or reworded) or declined: Memory's `memory.candidates.*`, as the person, with the version the panel saw. */
async function settleMemoryCandidate(ports: AssistantHttpPorts, candidate_id: string, decision: "accept" | "discard", body: Record<string, unknown>, signal: AbortSignal, assertCurrent?: () => void) {
  const person = bindLocalWebActions(ports.localHost, undefined, [MEMORY_WRITE_PERMISSION], { signal, ...(assertCurrent ? { assertCurrent } : {}) });
  const expected_version = Number(body.expected_version);
  const settled = decision === "accept"
    ? await person.invoke(memoryActions.accept, { candidate_id, expected_version, ...(typeof body.text === "string" && body.text.trim() ? { text: body.text } : {}) })
    : await person.invoke(memoryActions.discard, { candidate_id, expected_version });
  return { candidate: assistantCandidate(settled.candidate) };
}

function checkPageScope(scope: unknown): void {
  if (scope !== undefined && typeof scope !== "string") throw assistantErrors.scope("Work scope must be the current project or personal space", { key: "workbench.assistant-http.invalid-work-scope" });
}

/** The Send HTTP input, before invoking its owner. */
function checkSendRequest(body: Record<string, unknown>): void {
        checkPageScope(body.scope);
        // A page marks the words it wrote itself ("page"); the marks of the Host's and the Assistant's own rounds are set in code and cannot be claimed from outside.
        if (body.written_by !== undefined && body.written_by !== "page") throw assistantErrors.invalid("Only page-authored input may declare written_by", { key: "common.error.invalid" });
        if (body.auto_skills !== undefined && body.auto_skills !== false) throw assistantErrors.invalid("Only false is allowed for auto_skills", { key: "common.error.invalid" });
        // A correction names the input it corrects, in a work that has one; it is a supplement, never an answer. Only the id's
        // shape is checked: the runtime keeps `about` as a pointer without looking it up (D34), so an id that is not one of this
        // session's inputs names nothing, and the receipt shows 「更早的一条」.
        if (body.about !== undefined && (typeof body.about !== "string" || !body.about || body.about.length > 200 || !body.work_id)) throw assistantErrors.invalid("Invalid correction reference or target", { key: "common.error.invalid" });
}

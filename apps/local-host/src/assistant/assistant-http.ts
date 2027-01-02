import { loginTerminals } from "../terminal-launch.js";
import { workAccounts } from "../agent-definitions/skill-catalog.js";
import { computerRecordFileSource } from "../computer/computer-record-source.js";
import { computerSurfacesFor } from "../computer/computer-http.js";
import { browserSurfacesFor } from "../browser/browser-http.js";
import { HostAssistantService } from "./assistant-host-service.js";
import type { HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { assistantActionContext, assistantRefused, newsWaits, AssistantService, type AssistantServicePorts, ASSISTANT_ATTACHMENT_OWNER, assistantAttachmentImage, assistantAttachments, assertPinnedMaterialNotCredential, c03WorkspaceMaterialForbidden, ASSISTANT_DUE_OWNER, CHANGE_WAITS_DUE_OWNER, assistantRunningRegistration, suggestionListRegistration, assistantSearchRegistration, asHanded, hostedPlace, hostedPlaceOf, scheduledWorksOf, type HoldFolder, nobodyAsked, assistantScheduledRegistration, pageEventText, holdRoundFolder, RUNTIME, workReference, assistantResolveRole, assistantRoleCatalog, workPartition, ASSISTANT_LINE_ACTIONS, assistantLineRegistration, assistantLineSource, personTaskTable, assistantRelatedRegistration, type RelatedWorksSource, assistantThreadRegistration, registerAssistantRuleActions, assistantWorkLineRegistration, readPersonPath, AssistantTaskReports, type AssistantReportRounds, AssistantThreads, ASSISTANT_AGENT, ASSISTANT_PROMPTS, type HandedSession, type ReadMaterial, SESSIONS_SURFACE_ID, assistantCandidate, assistantRoundActions, mayBeGiven, assistantSurroundings, assistantWorkConnections, prepareWorkConnectionAnswer, readWorkSkills, assistantErrors, whenThere, assistantAnswerCaller, assistantPermissionCaller, type AssistantPersonDecision, type AssistantStore, AssistantTerminals, assistantSetupMaterial, assistantTurnContext } from "@molis-ai/molis-work-service-assistant";
import type { HostPersonEntry } from "../project-host-ports.js";
import { projectDeletedRegistrar } from "../project-deleted-hooks.js";
import { capabilityStepReader } from "../action-words.js";
import { toldConversationNames } from "../conversation-names.js";
import { projectActionLocaleReaders } from "../web-mcp-action-settings.js";
import { hostWorkTitler } from "../work-titles.js";
import { AGENT_BOARD_CHANGE_SCHEMA } from "@molis-ai/molis-work-contracts/services/agent-collaboration";
import type { AgentStartAuthority, AgentHost } from "@molis-ai/molis-work-service-agent-host";
import { hostHasTextModel, hostTextOrigin } from "@molis-ai/molis-work-service-models";
import { hostJudgment } from "../model-draft.js";
import { attachPlatformDue, partitionHeldUntil, platformDueEntries } from "../partition-platform-services.js";
import { pluginPageRequest } from "../plugin-page-authority.js";
import { connectedAccountServices, spacePlugins } from "../plugin-directory.js";
import { pluginInstallRecords } from "../plugin-install-records.js";
import { projectPluginRoles, scopedRoles } from "../plugin-local-tools-service.js";
import { assistantLineAcceptance } from "../acceptance-review.js";
import { putOffWaiting } from "../notifications/http.js";
import { waitingPlace } from "@molis-ai/molis-work-service-agent-host";
import { onAttentionChangeOf } from "@molis-ai/molis-work-service-attention";
import { platformChanged } from "../platform-sync-catalog.js";
import { announceAssistantWorkChanged, recordAssistantWorkStep, scheduledTellings } from "./assistant-work-tellings.js";
import { executorInputActions, assistantPersonActions, purgeAssistantProject, whoSetIt } from "./assistant-action-policy.js";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AGENT_REVIEW_LATER_SCHEMA, AGENT_REVIEW_REMEMBER, agentSubagentCommandSchema, type AgentReviewRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { ASSISTANT_INSTALL_ID, subtaskOfSegment, type AssistantControl, type AssistantSubtaskCommand, type AssistantSubtaskRef, type AssistantSubtaskReview, type AssistantPageCardInput, type AssistantSendInput, assistantAsksPerson } from "@molis-ai/molis-work-contracts/services/assistant";
import { isDirectLocalPerson } from "@molis-ai/molis-work-contracts/platform/permissions";
import { homeBinding, hostLog, pageLocale, readText } from "@molis-ai/molis-work-host-base";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import type { UiLanguageTag } from "@molis-ai/molis-work-contracts/platform/ui";
import { lastUsedLocale, rememberUiLocale, resolveConfiguredHome, runBackgroundWorkIn } from "../product-home.js";
import { characterRefKey } from "@molis-ai/molis-work-contracts/modules/characters";
import { bindLocalWebActions, bindLocalWebProjectAiActions, localPersonCaller, localWebActionContext, LOCAL_OWNER_PERMISSIONS, MATERIALS_OWNER_PERMISSIONS } from "../local-web-actions.js";
import { currentProjectPluginState } from "../project-plugin-state.js";
import { PROJECT_WORKSPACE_PROVIDER_ID, projectDirectoryActions as projectDirectoryContract } from "@molis-ai/molis-work-contracts/modules/projects";
import { parseWorkspaceFileSubjectId, resolveWorkspaceFileSubject } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { isCredentialPath } from "@molis-ai/molis-work-contracts/platform/credential-paths";
import { MATERIALS_PROVIDER_ID, materialsActions as materialsContract, type MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { MolisWorkLocalHost } from "../project-host.js";
import { liveSessions } from "../sessions-actions.js";
import type { SessionsService } from "@molis-ai/molis-work-service-sessions";
import { ActionError, BACKGROUND_TASKS_OUTPUT_TYPE, bindActionClient, pinProvider, type ActionCallContext, type ActionDefinition, type ActionExecutionContext, type ActionSchema, type BoundActionClient, type EffectClass, type InferActionInput, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { MEMORY_WRITE_PERMISSION } from "@molis-ai/molis-work-contracts/services/memory";
import { webEntryDoor, webEntryProvider, type WebEntryCall } from "../web-entry-actions.js";
import { assertNotInTheWay, assertPersonSaid } from "../relation-gate.js";
import { registerKeptRounds, registerWorkAuthority } from "../agent-continuation-starts.js";
import { existingPartitionPluginHost } from "../partition-plugin-hosts.js";
import { onHomePermissionRevoked } from "../permission-host.js";
import { assistantServiceMessages } from "./assistant-service-messages.js";
import { assistantWaitedThings } from "./assistant-waited-things.js";
import { scheduledRoundReport, stillReadsBy } from "../agent-host-start-authority.js";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { SKILLS_PROVIDER_ID, skillCatalogActions as skillsContract } from "@molis-ai/molis-work-contracts/services/skills";
import type { PersonNotifications } from "@molis-ai/molis-work-contracts/services/notifications";
import { personNotifications } from "../notifications/person-notices.js";
import { onAndDeclares } from "../may-run-agents.js";
import { WORKSPACE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import { workTakers } from "../work-takers.js";
import { installedPluginDeclaration } from "../effective-plugin-manifests.js";
import { pluginDisplayName } from "../ui-text-provider.js";
import { pluginRolesOff } from "../character-runs.js";
import { readCurrentRole, resolveRoleCharacter } from "../characters-host.js";
import { agentDefinitionsFor } from "../agent-definitions/agent-definitions.js";
import { assertMemories, memoryHostFor, onPluginLearned, openedMemories } from "../memory/memory-host.js";
import { builtinRegistrations } from "../agent-definitions/builtin-agents.js";
import { questionAnswer } from "@molis-ai/molis-work-plugin-sdk";
import { questionErrors } from "../agent-question-card.js";
import { cancelConnectorAuthorizationsForSession } from "@molis-ai/molis-work-service-connectors";
import { handleAssistantActions, handleAssistantSurfaceHttp, memoryActions, questionDrafts, WEB_ACTOR } from "./assistant-http-routes.js";
import { arriveAtProject, changedSince, changeProactive, ownChangesSince, repeatedByHand, startSuggestion } from "./assistant-proactive-http.js";
import { assistantAcquaintance } from "./assistant-acquaintance.js";
import { assistantNamesRegistration } from "@molis-ai/molis-work-service-assistant";
import type { ProactiveChange } from "@molis-ai/molis-work-contracts/services/assistant-proactive";

// The panel's calls to platform services name their owners (batch 113 W1-f): a same-named plugin action neither takes them nor makes them ambiguous.
const materialsActions = pinProvider(materialsContract, MATERIALS_PROVIDER_ID);
const projectDirectoryActions = pinProvider(projectDirectoryContract, PROJECT_WORKSPACE_PROVIDER_ID);
const skillCatalogActions = pinProvider(skillsContract, SKILLS_PROVIDER_ID);

/** The works related to an object, and each one's objects, as `assistant.works.related@1` and its HTTP read them. */
const relatedSource = (service: AssistantService): RelatedWorksSource => ({ related: (projectId, subject) => service.reads.related(projectId, subject), read: workId => service.read(workId) });

export interface AssistantHttpPorts {
  localHost: MolisWorkLocalHost;
  homeDirectory: string;
  agentHost: AgentHost;
  agentReady: () => Promise<void>;
  projectTitle(projectId: string): Promise<string | null>;
  projectReference(projectId: string): Promise<LocalHostProjectReference>;
  /** What the account calls the person, to offer as what the Assistant calls them. */
  accountName?: () => string | undefined;
  /** Names a new conversation where the Home has no model of its own to do it: an evaluation question's. Absent: the Home's. */
  workTitle?: AssistantServicePorts["workTitle"];
}

/**
 * The language of a round the page itself starts (a message, an answer, a card prepared again): the page's own, whatever
 * the record says, and using it moves the record (FSS-71). A request with no page language leaves the round to the record. It is read
 * here at the entry and carried down as a parameter, so nothing below looks at the request again.
 */
function pageRoundLanguage(ports: Pick<AssistantHttpPorts, "homeDirectory">): { reply_locale?: UiLanguageTag } {
  const reply_locale = pageLocale();
  if (!reply_locale) return {};
  rememberUiLocale(ports.homeDirectory, reply_locale);
  return { reply_locale };
}

const isSubagentRun = (store: AssistantStore, workId: string, runId: unknown) =>
  store.get(WEB_ACTOR, workId).executor.kind === "assistant" && (typeof runId !== "string" || !store.round(workId, runId));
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

/** The Assistant of the Home this process serves, for the entries that speak to it outside its own panel (the arranging conversation). */
const homeAssistants = homeBinding<() => AssistantService>("assistant-service");
export const bindHomeAssistant = (home: string, assistant: () => AssistantService): (() => void) => homeAssistants.bind(home, assistant);
export function homeAssistant(home: string): AssistantService {
  const assistant = homeAssistants.get(home);
  if (!assistant) throw assistantErrors.executor_unavailable("Assistant not serving this Home", { key: "common.error.unavailable" });
  return assistant();
}

/** One Assistant per Home. Its store is opened once and lives as long as the Host that serves it. */
const services = new WeakMap<object, { home: string; service: AssistantService; store: AssistantStore; threads: AssistantThreads; surroundings: ReturnType<typeof assistantSurroundings>; terminals: AssistantTerminals; defaultFolder: HoldFolder; reports: AssistantTaskReports; workChanges: () => void }>();

/** The Host owns the shared Assistant; closing a borrowed HTTP transport does not release it. */
export function closeAssistantService(host: MolisWorkLocalHost): void {
  services.get(host)?.service.close();
  services.get(host)?.service.continuations.close();
  services.get(host)?.reports.close();
  services.get(host)?.terminals.close();
  services.get(host)?.workChanges();
  services.delete(host);
}

export function assistantServiceFor(ports: AssistantHttpPorts): { service: AssistantService; store: AssistantStore; threads: AssistantThreads; surroundings: ReturnType<typeof assistantSurroundings>; terminals: AssistantTerminals; defaultFolder: HoldFolder } {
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
  let threads: AssistantThreads, tellScheduled: (workId: string) => void = () => {};
  const terminals = new AssistantTerminals(loginTerminals(ports.homeDirectory), store, WEB_ACTOR), accounts = workAccounts(ports.homeDirectory);
  const holdNamed = (project: string, id: string) => holdRoundFolder((partition, selected) => ports.localHost.assistantFolders(partition, selected), project, id);
  const chosenFolder = (project: string, id: string) => ports.localHost.assistantFolders(project, id)[0]?.access ? holdNamed(project, id) : undefined;
  const defaultFolder: HoldFolder = (project, given) => {
    if (given?.reads_without?.includes(WORKSPACE_READ_PERMISSION)) return undefined;
    if (given?.answers_plugins?.some(plugin_id => !onAndDeclares(ports.homeDirectory, () => ports.localHost.permissions?.service, { plugin_id, project_id: project }, WORKSPACE_READ_PERMISSION))) return undefined;
    const id = ports.localHost.assistantDefaultFolder(project);
    if (id === undefined) return undefined;
    const held = holdNamed(project, id);
    return { ...held, folder: { ...held.folder, default: true },
      // Another folder made the default lets this one go without taking it back: what was started there goes on (shared-sources spec §3).
      assertCurrent() { if (!ports.localHost.assistantFolderReplaced(project, { workspace_id: id, canonical_path: held.directory.canonical_path })) held.assertCurrent(); } };
  };
  const servicePorts: AssistantServicePorts = {
    terminals,
    due: { ...platformDueEntries(ports.homeDirectory, ASSISTANT_DUE_OWNER), attach: owner => attachPlatformDue(ports.homeDirectory, ASSISTANT_DUE_OWNER, owner) },
    surfaces: () => { const browser = browserSurfacesFor(ports.localHost); return [...(browser && !browser.off?.() ? ["browser" as const] : []), ...(computerSurfacesFor(ports.localHost)?.desktop() ? ["desktop" as const] : [])]; },
    waitedThings: assistantWaitedThings(ports.localHost), serviceMessages: assistantServiceMessages(ports.homeDirectory, ports.localHost, accounts, store),
    pluginRuns: (project, plugin) => ports.localHost.projects().some(one => one.project_id === project && one.state === "ready") && (plugin.startsWith("system.") || existingPartitionPluginHost(ports.homeDirectory)?.platform(plugin, project) !== undefined),
    quietly: read => ports.localHost.quietly(read),
    onRevoked: listener => onHomePermissionRevoked(ports.homeDirectory, listener),
    folderAt: (project, path) => ports.localHost.projectFolderAt(project, path),
    folderLetGo: (project, folder) => ports.localHost.assistantFolderReplaced(project, folder),
    changeDue: { ...platformDueEntries(ports.homeDirectory, CHANGE_WAITS_DUE_OWNER), attach: owner => attachPlatformDue(ports.homeDirectory, CHANGE_WAITS_DUE_OWNER, owner) },
    judge: work => !hostHasTextModel({ homeDirectory: ports.homeDirectory }) ? undefined : hostJudgment(ports.homeDirectory, undefined, hostTextOrigin({ actor_id: WEB_ACTOR, project_id: workPartition(work), entry: "agent" })),
    onProgress: notifyAssistantChanged, roundOver: workId => tellScheduled(workId),
    acquaintance: () => assistantAcquaintance(ports.homeDirectory),
    lastLocale: () => lastUsedLocale(ports.homeDirectory), attachments: assistantAttachments(ports.homeDirectory), workTitle: ports.workTitle ?? hostWorkTitler(ports.homeDirectory),
    cancelSetups: sessionId => cancelConnectorAuthorizationsForSession(ports.homeDirectory, sessionId, WEB_ACTOR),
    setupMaterial: (work, offered) => assistantSetupMaterial(ports.homeDirectory, work, offered),
    host: async () => { await ports.agentReady(); return ports.agentHost; },
    // The platform memory, registered with this Home's Agent service (the Assistant is one of its consumers).
    memory: (...execution) => { const memory = memoryHostFor(ports.localHost); return execution.length ? memory?.withExecution(...execution) : memory?.service; },
    memoryProjects: async () => { await memoryHostFor(ports.localHost)?.refreshProjects(); },
    memorySources: { check: (caller, request) => memoryHostFor(ports.localHost)?.checkAssistantSources(caller, request) ?? Promise.resolve(false) },
    learnFromRound: ({ work, sources, run_id }) => {
      if (!work.session_id) return;
      void memoryHostFor(ports.localHost)?.learnLater({ actor_id: WEB_ACTOR, work_id: work.work_id, run_id, session_id: work.session_id, sources }, () => store.workChanged(work.work_id))
        .catch(error => hostLog.warn("memory", "learning_not_queued", error));
    },
    defaultFolder, chosenFolder,
    scheduledReport: { reportTo: (asking, project, report, given) => scheduledRoundReport(ports.localHost, RUNTIME, asking, project, report, given), stillReads: (...args) => stillReadsBy(ports.localHost, ...args) },
    proactive: { heldUntil: project => partitionHeldUntil(ports.homeDirectory, project),
      changes: async (project, since) => changedSince(ports.homeDirectory, project.project_id, since),
      ownChanges: (project_id, since) => ownChangesSince(ports.homeDirectory, project_id, since),
      byHand: async (project, since) => repeatedByHand(ports.localHost.observation?.layer, await personContext(project), since) },
    mayBeGiven: (plugin, project, view) => mayBeGiven(ports.localHost.permissions?.service, plugin, project, view),
    authority: async (given, origin, locale, namedSkills, autoSkills, categories, sent) => {
      const work = asHanded(store, given, { host: origin?.source === "host", goes_on_from: origin?.goes_on_from });
      return work.reply_target ? { manifest: ASSISTANT_AGENT, prompts: ASSISTANT_PROMPTS, authorizedDirectories: [], beforeDispatch: () => threads.authorize(work), assertBeforeDispatch: () => threads.assertAuthority(work) } : ({ ...assistantRoundActions(ports.localHost, work, (offer, views, signal) => service.offers.recordOffer(work, offer, views, undefined, () => signal?.throwIfAborted()),
      (view, input, output, step) => service.outcomes.recordResult(work, view, input, output, origin?.source !== "card", step), service.delegation(work),
      (view, call, step) => service.dispatcher.trackUnsettled(work, view, call, step), service.memory.memoryTools(work, origin?.source === "host"), store.policies.forRound(workPartition(work)),
      view => service.dispatcher.noteDispatched(work, view), sent && assistantTurnContext(work, sent), locale, namedSkills, service.delivery(work), autoSkills, (key, automatic) => store.policies.hold(WEB_ACTOR, key, automatic),
      assistantWorkConnections(accounts, store, work, categories), sent?.files && { owner: ASSISTANT_ATTACHMENT_OWNER, refs: sent.files },
      (card, find, signal) => service.offers.recordWorkCard(work, card, find, () => signal?.throwIfAborted()),
      async (caller, view, input, step, beforeEffect) => {
        assertPersonSaid(view, input, id => store.saidSince(work.work_id, id));
        // A part of a larger work goes by the word its own conversation got; one nobody asked for has nobody to answer it.
        if (!work.delegated_by) await assertNotInTheWay(ports.homeDirectory, caller, view, input, beforeEffect, { there: () => !nobodyAsked(store.rounds(work.work_id), step?.run_id, origin), told: id => store.relateInRound(work.work_id, step?.run_id, id) });
      }),
      sceneSkills: autoSkills !== false ? definitions().skills.scene(workPartition(work) ?? "home", "assistant").skills : [],
      attachmentImage: assistantAttachmentImage(servicePorts.attachments!),
      assertMemories: (round, ids) => assertMemories(ports.localHost, { project_id: workPartition(work), consumer: "assistant", ...round }, ids),
      openedMemories: ({ session_id }, ids) => openedMemories(ports.localHost, session_id, ids),
      assertBeforeDispatch: () => { if (ports.localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Host is closing", { text_key: "common.error.unavailable" }); },
      // The platform memory, under the Assistant's switch: re-read and injected by the runtime as data.
      memory: () => service.memory.memoryForRound(work),
      // The person's role for the round: a new choice resolved now, or the session's pinned version (the Host checks it again at dispatch).
      ...await roleResolvers(ports, workReference(work)) });
    },
    characters: project => assistantRoleCatalog(personClient(project)),
    resolveRole: project => assistantResolveRole(personClient(project)),
    projectTitle: ports.projectTitle,
    pluginTitle: id => { const manifest = installedPluginDeclaration(ports.homeDirectory, id)?.manifest; return manifest && pluginDisplayName(manifest, null); },
    // Where a personal work runs (spec R15): the catalog makes the personal space when it opens, so a personal work always has it.
    personalSpace: () => ports.projectReference(PERSONAL_SPACE_PROJECT_ID),
    // Role material from the Home's registry of Agent definitions; Skills from the shared catalog, read as the person.
    methods: {
      roles: async (project, view) => {
        // One read of each record source for every role offered (09 §3.4), never one per role.
        const projectRows = await ports.localHost.withProject(project, runtime => pluginInstallRecords(runtime.store.db));
        const homeRows = () => [...(ports.localHost.shelf?.records() ?? [])];
        const gone = () => assistantErrors.invalid("Selected role is no longer available", { key: "common.error.character-removed" });
        // One the person turned off in this project is not offered here either, and one turned off since is refused as a part is handed out.
        const off = () => pluginRolesOff(ports.homeDirectory, WEB_ACTOR, project.project_id), now = off();
        const keyOf = (role: { owner_id: string; role_id: string }) => characterRefKey({ kind: "plugin", plugin_id: role.owner_id, role_id: role.role_id });
        return scopedRoles(project.project_id, projectRows, homeRows, definitions().offeredRoles(view === "model" ? "en" : undefined), gone)
          .filter(({ role }) => !now.has(keyOf(role)))
          .map(scoped => ({ ...scoped, assertCurrent: () => { scoped.assertCurrent(); if (off().has(keyOf(scoped.role))) throw gone(); } }));
      },
      readRole: (install, pluginId, roleId) => definitions().roleMaterial(install, pluginId, roleId),
      recordSkillUse: use => definitions().skills.recordUse(use),
      skills: async (project, view) => (await skillReader(project, [])).invoke(skillCatalogActions.list, { ...(view ? { view } : {}), applies_to: "assistant", states: ["auto", "manual"] }).then(found => found.skills),
      readSkills: (work, refs, categories) => readWorkSkills(accounts, store, work, categories, async () =>
        (await skillReader(work.project_ref, refs)).invoke(skillCatalogActions.readBodies, { refs: [...refs] }).then(read => read.results)) },
    // The person's own actions in the work's project, as the page there would use them. A dispatch, a follow-up's round among them,
    // binds the person's client anew when it acts, never the snapshot the reads share: what was granted or withdrawn by then counts.
    homeDirectory: ports.homeDirectory,
    takers: workTakers({ localHost: ports.localHost, homeDirectory: ports.homeDirectory, project: ports.projectReference }),
    ...(ports.agentHost.outside ? { outside: ports.agentHost.outside } : {}),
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
    stepWords: async work => capabilityStepReader({ host: ports.localHost, projectReaders: await projectActionLocaleReaders(ports.localHost, work.project_ref) }),
    scopeActions: async (work, decision, signal) => personClient(work.project_ref, decision, work.work_id, signal), readMaterial: personMaterialReader(ports.localHost),
    refusedAction: (work, view) => assistantRefused(ports.localHost.permissions?.service, view, assistantActionContext(work)),
    prepareConnectionAnswer: (work, questions, answers) => prepareWorkConnectionAnswer(accounts, store, work, questions, answers),
    // A landing's object, read again from its owner as the person before a round hears of it (H3's reader).
    // The words around the place are the object's own: one the person keeps from AI is not told of at all.
    // Whoever reads it here does so for the person's own handoff, which the owner checks once more with the read scope as it is now.
    handedSession: async (work_id, { material_id, handed_over }) => {
      const { plugin_id, ...handoff } = handed_over!, sessions = liveSessions(ports.homeDirectory);
      if (!sessions || !plugin_id) return undefined;
      const brief = await sessions.service.handoffs.brief({ ...handoff, work_id, to: { kind: "plugin", plugin_id } }, await personContext(undefined)).catch(error => { if (error instanceof ActionError) return null; throw error; });
      return brief ? handedMaterials(brief, "", handed_over!).find(one => one.material_id === material_id)?.text : undefined;
    },
    readReferences: async (projectId, picked) => ports.localHost.search && !picked.some(subject => ports.localHost.search!.keptFromAi(projectId, subject))
      ? ports.localHost.search.readReferences(projectId, picked) : picked.map(() => null),
    spacePlugins: projectId => spacePlugins(projectId, ports.homeDirectory),
    connectedServices: () => connectedAccountServices(ports.homeDirectory),
    // How many documents the round could list in the project, for 「本轮情况」 (specs/project-knowledge PMAT-33).
    knowledgeTally: (projectId, views, reads_without) => ports.localHost.search?.knowledgeTally(projectId, views, reads_without ? { reads_without } : {}) ?? null,
    keptFromAi: (projectId, subject) => ports.localHost.search?.keptFromAi(projectId, subject) ?? false,
    knowledgeCatalog: async (projectId, views, words, without) => {
      if (!ports.localHost.search) return null;
      const reference = await ports.projectReference(projectId), caller = { ...await personContext(reference), ...(without?.length ? { reads_without: without } : {}) };
      return ports.localHost.search.knowledgeCatalog(projectId, views, words, { caller, client: ports.localHost.actionClient(reference) });
    },
  };
  const service: AssistantService = new HostAssistantService(store, servicePorts, WEB_ACTOR), surroundings = assistantSurroundings(store, servicePorts, WEB_ACTOR);
  threads = new AssistantThreads(store, service, {
    actorId: WEB_ACTOR, host: async () => { await ports.agentReady();return ports.agentHost; },
    project: id => ports.projectReference(id),
    client: project => ports.localHost.actionClient(project), caller: project => localWebActionContext(ports.localHost, project, LOCAL_OWNER_PERMISSIONS),
    alive: () => ports.localHost.lifecycle() === "running",
  });
  // A plugin can join after the conversation started. Read the task providers with the person's current grants on each table read.
  const taskTable = personTaskTable(ports.projectReference, freshPersonClient);
  // Each object a work relates to hears that the work changed, and the plugin whose time opened it once it stands otherwise, through the declared refresh trigger (`host.assistant.work.changed`),
  // and open workbench pages hear it on the single `/api/events` SSE stream (`platform` topic `"assistant"`).
  existing?.workChanges(); existing?.terminals.close();
  const stopLearned = onPluginLearned(ports.localHost, sessionId => { const work = store.carriedIn(WEB_ACTOR, sessionId); if (work) store.workChanged(work.work_id); });
  tellScheduled = scheduledTellings(ports.homeDirectory, store, WEB_ACTOR, async (id, project, plugin) => (await service.scheduled.read([id], project, plugin)).works[0]!.state);
  const stopStoreChanges = store.onChange((workId, reason) => { notifyAssistantChanged(); if (reason !== "draft") tellScheduled(workId); if (reason !== "removed" && reason !== "draft" && reason !== "subtasks") void announceAssistantWorkChanged(ports.homeDirectory, store, WEB_ACTOR, workId); });
  // What a sub-task asks the person's yes for stands in the conversation that handed it out too, and no round of that one tells of it.
  const askedBelow = ({ run, review_id }: AgentReviewRequest) => {
    try {
      const seen = new Set<string>();
      for (let at = run && ports.agentHost.above(run.session_id); at && !seen.has(at); at = ports.agentHost.above(at)) {
        seen.add(at);
        const work = store.ofSession(WEB_ACTOR, at) ?? store.carriedIn(WEB_ACTOR, at);
        if (work) store.workChanged(work.work_id);
      }
    } catch (error) { hostLog.warn("assistant", "asked_below_not_told", error, { review_id }); }
  };
  const { reviews } = ports.agentHost, stopAskedBelow = [reviews.observe(askedBelow), reviews.observeSettlement(askedBelow)];
  // Deleting a project also stops the round its works still run and cancels their timed follow-ups, which only this service can do.
  const disposeProjectOwner = projectDeletedRegistrar(ports.homeDirectory).register({ id: "assistant", label: { key: "workbench.project-deletion.assistant" }, alive: () => ports.localHost.lifecycle() === "running",
    clear: async projectId => { await purgeAssistantProject(ports.homeDirectory, projectId, { stop: id => service.closeForProjectDeletion(id) }); } });
  let letGoPlace = () => {}, letGoScheduled = () => {};
  const workChanges = () => { progressClosed = true; letGoPlace(); letGoScheduled(); if (progressTimer !== undefined) { clearTimeout(progressTimer); progressTimer = undefined; } stopStoreChanges(); stopLearned(); for (const stop of stopAskedBelow) stop(); disposeProjectOwner(); };
  const entry = { home: ports.homeDirectory, service, store, threads, surroundings, terminals, defaultFolder, reports: watchTaskReports(ports, taskTable, service.reports), workChanges };
  services.set(ports.localHost, entry);
  // The runtime looks at the background jobs these works follow with the work's own authority, from its first look on.
  registerWorkAuthority(ports.localHost, at => service.jobs.authority(at));
  registerKeptRounds(ports.localHost, service.waitRights);
  const scheduledActions = assistantScheduledRegistration(() => service.scheduled, id => ports.projectReference(id), defaultFolder, whoSetIt);
  letGoScheduled = scheduledWorksOf.bind(ports.homeDirectory, service.scheduled);
  letGoPlace = hostedPlaceOf.bind(ports.homeDirectory, hostedPlace(service.hosted, defaultFolder));
  const putOffs = (projectId: string) => store.notices.all.putOffs().filter(one => one.partition_id === projectId);
  const lineActions = assistantLineRegistration(() => assistantLineSource(store, async (projectId, plugin, reads_without) => readPersonPath(freshPersonClient(await ports.projectReference(projectId), reads_without?.length ? { reads_without } : {}), putOffs(projectId), new Date(), plugin), service, WEB_ACTOR,
    () => undefined, assistantLineAcceptance(ports), async projectId => { await ports.agentReady(); return await ports.agentHost.adapter(RUNTIME).projectBoard?.inHand(projectId) ?? []; },
    async (projectId, sessions, caller) => toldConversationNames(ports.localHost.actionClient(await ports.projectReference(projectId)), caller, sessions)));
  const workLineActions = assistantWorkLineRegistration(() => ({ store, actorId: WEB_ACTOR, now: () => new Date(), person: async (work, signal) => personClient(work.project_ref, undefined, work.work_id, signal), putOffs,
    putOff: (projectId, { also, asks, ...one }) => putOffWaiting(ports.homeDirectory, projectId, one, [...also, ...asks.flatMap(id => { const asked = ports.agentHost.reviews.get(id); return asked ? [waitingPlace(asked)] : []; })]) }));
  const threadActions = assistantThreadRegistration(threads), relatedActions = assistantRelatedRegistration(() => relatedSource(service)), searchedActions = assistantSearchRegistration(projectId => store.searched.entries(WEB_ACTOR, projectId)),
    suggestedActions = suggestionListRegistration(() => ({ gate: service.gate, looks: service.looks, remembering: work => service.memory.rememberingState(work), asking: session => store.ofSession(WEB_ACTOR, session), work: id => whenThere(() => store.get(WEB_ACTOR, id)) ?? undefined, forgottenFrom: (sessions, asking) => memoryHostFor(ports.localHost)?.service.forgottenFrom(WEB_ACTOR, sessions, asking) ?? false })),
    runningActions = assistantRunningRegistration(() => service.followUps, () => ({ gate: service.gate, looks: service.looks, enabled: () => store.preferences.proactive(WEB_ACTOR).enabled }), () => ({ standingIn: project => service.continuations.standingIn(project), stop: (...of) => service.waits.stop(...of), again: (...of) => service.waits.again(...of), work: id => whenThere(() => store.get(WEB_ACTOR, id)) }), () => ({ get: id => store.changeWaits.get(id), shown: id => service.changeWaits.shown(id) }));
  // The per-round computer operation records are a home file source for the 文件 tab (specs/computer-use §5), folded into
  // the Assistant's own provider rather than hand-registering a new one (a new built-in provider goes through the Plugin Runtime).
  const records = computerRecordFileSource(ports.homeDirectory);
  const nameActions = assistantNamesRegistration(() => store, WEB_ACTOR, workId => service.reads.questionRun(workId));
  try { registerAssistantRuleActions(ports.localHost.actionRegistry(), () => service,
    { definitions: [...records.definitions, ...threadActions.definitions, ...relatedActions.definitions, ...searchedActions.definitions, ...runningActions.definitions, ...suggestedActions.definitions, ...lineActions.definitions, ...workLineActions.definitions, ...scheduledActions.definitions, ...nameActions.definitions],
      handlers: [...records.handlers, ...threadActions.handlers, ...relatedActions.handlers, ...searchedActions.handlers, ...runningActions.handlers, ...suggestedActions.handlers, ...lineActions.handlers, ...workLineActions.handlers, ...scheduledActions.handlers, ...nameActions.handlers] }); }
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

/** Resolve the person's originals, the members of this work's partition and the roles its plugins bring, then check them again at dispatch. */
async function roleResolvers(ports: AssistantHttpPorts, project: LocalHostProjectReference): Promise<Pick<AgentStartAuthority, "resolveCharacter" | "readCharacter">> {
  const board = project.project_id, rows = await ports.localHost.withProject(project, runtime => pluginInstallRecords(runtime.store.db));
  const pluginRoles = projectPluginRoles(resolveConfiguredHome(ports.homeDirectory), board, rows, () => ports.localHost.shelf?.records() ?? []);
  return { resolveCharacter: (choice, actorId) => resolveRoleCharacter(ports.homeDirectory, actorId, board, choice, pluginRoles),
    readCharacter: (version, actorId) => readCurrentRole(ports.homeDirectory, actorId, board, version, pluginRoles) };
}

/**
 * The person's notifications for the page, with `surface` in front. Reading the works is what notices a change of state, so a closed panel
 * still hears that a round finished; what the person already acted on in its plugin is not news any more. Whether something still waits for
 * them is asked where it waits: the approval queue, or the conversation itself. What is told of a part of a plugin's conversation stands until it is
 * taken down (`notifications/person-notices.ts`).
 */
export async function assistantNotifications(ports: AssistantHttpPorts): Promise<PersonNotifications> {
  const { service, store } = assistantServiceFor(ports);
  await service.list();
  await service.sdkSubtasks.noticeResults();
  await service.notices.settleHandledNotices().catch(error => { hostLog.warn("assistant", "handled_notices_settlement_failed", error); return 0; });
  return personNotifications(ports.homeDirectory, ({ content: { place }, work_id }) => {
    if (place !== undefined) { const asks = ports.agentHost.reviews.awaitedAt(place); return asks.length ? { asks } : undefined; }
    if (work_id === undefined) return {};
    const work = whenThere(() => store.get(WEB_ACTOR, work_id));
    // Of a plugin-carried work the plugin says whether it still waits, as also while its session is to be checked after a restart.
    const news = work?.executor.kind === "plugin" ? service.reads.news.get(work.work_id) : undefined;
    return work !== null && !work.archived && (news === undefined ? assistantAsksPerson(store.observed.of(WEB_ACTOR, work.work_id) ?? "idle") : newsWaits(news)) ? {} : undefined;
  });
}

/** What the panel's route hands its writes for one request (B9): the Assistant's ports with the page's project, and the page's language. */
interface AssistantPageEntry { readonly ports: AssistantHttpPorts & { projectRef?: LocalHostProjectReference }; readonly language: () => { reply_locale?: UiLanguageTag }; readonly page: ReturnType<typeof pluginPageRequest>; readonly received?: string }

/** How much of a document just brought the page is given to show. */
const ATTACHMENT_PREVIEW_CHARS = 20_000;

const door = webEntryDoor<AssistantPageEntry>("assistant:panel");

/** The panel's fields as their owner reads them: the owner checks each one, the action's schema bounds only the envelope. */
const pageBody = <T>(body: Readonly<Record<string, unknown>>): T => body as unknown as T;

const pageId = { type: "string", minLength: 1, maxLength: 200 } as const, body = { type: "object", additionalProperties: true } as const;

const ofPanel = { type: "object", properties: { body }, required: ["body"] } as const;

const ofWork = { type: "object", properties: { work_id: pageId, body }, required: ["work_id", "body"] } as const;

const ofItem = { type: "object", properties: { work_id: pageId, item: pageId, body }, required: ["work_id", "item", "body"] } as const;

const ofSubtask = { type: "object", properties: { work_id: pageId, task: pageId, body }, required: ["work_id", "task", "body"] } as const;

const seenSubtask = { part: body } as const;

const ofSubtaskCommand = { ...ofSubtask, properties: { ...ofSubtask.properties, body: { type: "object", required: ["command"], additionalProperties: false, properties: { ...seenSubtask, draft_revision: { type: "integer", minimum: 0 },
  command: { anyOf: [...agentSubagentCommandSchema.anyOf, { type: "object", required: ["kind", "request_id", "child_run"], additionalProperties: false,
    properties: { kind: { const: "take-back" }, request_id: pageId, child_run: body } }] } } } } } as const;

const ofSubtaskRequest = { ...ofSubtask, properties: { ...ofSubtask.properties, request_id: pageId }, required: [...ofSubtask.required, "request_id"] } as const;

const reviewDecision = { decision: { enum: ["approve", "reject"] }, version: { type: "string", minLength: 1, maxLength: 200 }, note: { type: "string" }, remember: { enum: AGENT_REVIEW_REMEMBER }, folder: { type: "string", minLength: 1, maxLength: 200 }, later: AGENT_REVIEW_LATER_SCHEMA } as const;

const ofSubtaskReview = { ...ofSubtask, properties: { ...ofSubtask.properties, item: pageId, body: { type: "object", properties: { ...reviewDecision, ...seenSubtask, child_run: body }, required: ["decision", "version", "child_run"] } }, required: [...ofSubtask.required, "item"] } as const;

const ofWait = { ...ofItem, properties: { ...ofItem.properties, body: { type: "object", properties: { change: { enum: ["stop", "again", "pick"] },
  picked: { type: "object", properties: { change_id: pageId, kind: pageId, id: { type: "string", minLength: 1 }, at: { type: "string", minLength: 1 } }, required: ["change_id", "kind", "id", "at"] } }, required: ["change"] } } } as const;
const ofReview = { ...ofItem, properties: { ...ofItem.properties, body: { type: "object", properties: reviewDecision, required: ["decision", "version"] } } } as const;

const pagePartition = (entry: AssistantPageEntry) => of(entry).service.partitionOf(entry.ports.projectRef);

/** The project the workbench is on; a plugin's page has no part in what the Assistant says by itself. */
const workbenchPartition = (entry: AssistantPageEntry) => {
  if (entry.page) throw assistantErrors.scope("Only the workbench answers proactive help", { key: "common.error.forbidden" });
  return pagePartition(entry);
};

const cardDecision = (entry: AssistantPageEntry, caller: ActionExecutionContext): AssistantPersonDecision => {
  const control = assistantPermissionCaller(caller, entry.page);
  // The click speaks for its own page. The adoption checks this partition against the stored work before any effect.
  return { project_id: entry.ports.projectRef?.project_id ?? PERSONAL_SPACE_PROJECT_ID, signal: caller.signal,
    entry: entry.page ? undefined : caller.user_action, assertCurrent: control.assertCurrent,
    beforeEffect: async () => { await control.beforeEffect(); } };
};

const panel = <const S extends ActionSchema, Output>(name: string, effect: EffectClass, title: string, input_schema: S,
  handle: (entry: AssistantPageEntry, input: InferActionInput<S>, caller: ActionExecutionContext) => Output | Promise<Output>, metered = false, draft?: true) =>
  door.define({ capability_id: `assistant.panel.${name}`, title, description: `${title} from the Assistant panel.`, scope: "home", effect, input_schema, ...(metered ? { metered } : {}), ...(draft ? { draft } : {}) },
    async (entry, input, caller) => { const output = await handle(entry, input, caller); recordAssistantWorkStep(entry.ports.homeDirectory, of(entry).store, name, input, output); return output; });

const of = (entry: AssistantPageEntry) => assistantServiceFor(entry.ports);

/** The sub-task a path names, of either kind. */
function subtaskNamed({ work_id, task }: { readonly work_id: string; readonly task: string }): AssistantSubtaskRef {
  const ref = subtaskOfSegment(work_id, task);
  if (!ref) throw assistantErrors.not_found("No such sub-task", { key: "common.error.not-found" });
  return ref;
}

const folderAccess = (entry: AssistantPageEntry) => entry.page ? {} : {
  holdFolder: (project: string, id: string) => holdRoundFolder((partition, selected) => entry.ports.localHost.assistantFolders(partition, selected), project, id),
};

/** The Assistant panel's writes (CALL-CHAINS §10.1.1): each the same call of its owner the route made before, now an action only this panel's door reaches. */
export const assistantPanelActions = {
  send: panel("send", "local_write", "Send a message", ofPanel, async (entry, { body }, caller) => {
    checkSendRequest(body);
    const control = assistantPermissionCaller(caller, entry.page);
    const session_handoff = body.session_handoff === undefined ? undefined : await handedOver(entry, body, caller);
    // Only the person's own words in the workbench read their terminal: not a page's or a re-ask's.
    const { service, terminals } = of(entry), terminal_reading = !entry.page && !body.written_by && body.reask === undefined && typeof body.work_id === "string"
      ? await terminals.reading(body.work_id) : null;
    const typed = !body.written_by && body.reask === undefined && typeof body.text === "string" && typeof body.request_id === "string";
    return service.send(pageBody<AssistantSendInput>(body), { ...folderAccess(entry),
      ...(session_handoff ? { session_handoff } : {}), ...(terminal_reading ? { terminal_reading } : {}), ...entry.language(), project_ref: await pagePartition(entry),
      beforeStart: async () => { await control.beforeEffect(); }, assertBeforeStart: control.assertCurrent,
      ...(!entry.page && isDirectLocalPerson(caller) && (typed || body.board_go_on === true) ? { own_act: true as const } : {}),
      ...(typed ? { original_input: {
        input_id: body.request_id as string, text: body.text as string, written_by: "person" as const, occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID,
      } } : {}) }, undefined, () => { caller.signal?.throwIfAborted(); return true; });
  }, true),
  subtaskCommand: panel("works.subtask.command", "local_write", "Control one sub-task", ofSubtaskCommand, async (entry, input, caller) => {
    const { service, store } = of(entry), ref = subtaskNamed(input), control = assistantPermissionCaller(caller, entry.page), sent = pageBody<AssistantSubtaskCommand>(input.body), { command } = sent;
    const said = command.kind === "send" || command.kind === "continue" ? {
      input_id: command.request_id, text: command.text, written_by: "person" as const, occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID,
    } : undefined;
    // Captured before any await: a finished answer must not clear another window's later save.
    const draft = command.kind === "answer" ? questionDrafts(store).read(input.work_id)[command.pending_id] : undefined;
    const beforeEffect = async () => { await control.beforeEffect(); };
    const result = await service.subtasks.command(ref, sent, { control: { ...control, beforeEffect }, ...(!entry.page && isDirectLocalPerson(caller) ? { by_person: true as const } : {}), stillCurrent: () => { caller.signal?.throwIfAborted(); return true; },
      send: { ...folderAccess(entry), ...entry.language(), project_ref: await pagePartition(entry), beforeStart: beforeEffect, assertBeforeStart: control.assertCurrent, allowConnectionChoice: !entry.page,
        ...(said ? { original_input: said, ...(!entry.page && isDirectLocalPerson(caller) ? { own_act: true as const } : {}) } : {}) } });
    if (command.kind === "answer" && result.state === "applied" && draft && matchesDraft(draft, command)) {
      await control.beforeEffect(); control.assertCurrent();
      questionDrafts(store).drop(input.work_id, command.pending_id, draft);
    }
    if (result.state !== "not-applied" || !result.problems || command.kind !== "answer") return result;
    // A questionnaire answer the Runtime refused: each question's reason goes beside its own field.
    const asked = await service.subtasks.read(ref).then(view => view.conversation.questions.find(question => question.pending_id === command.pending_id)?.questions).catch(() => undefined);
    return { ...result, details: { errors: questionErrors(result.problems, readText, asked) } };
  }, true),
  subtaskCheck: panel("works.subtask.check", "local_write", "Check what became of a request to a sub-task", ofSubtaskRequest, (entry, input, caller) =>
    of(entry).service.subtasks.check(subtaskNamed(input), input.request_id, assistantPermissionCaller(caller, entry.page))),
  subtaskReview: panel("works.subtask.review", "local_write", "Decide what a sub-task asks", ofSubtaskReview, async (entry, input, caller) => {
    await of(entry).service.subtasks.review(subtaskNamed(input), { ...pageBody<Omit<AssistantSubtaskReview, "review_id">>(input.body), review_id: input.item }, { control: assistantAnswerCaller(caller, entry.page) });
    return {};
  }),
  cards: panel("cards", "local_write", "Place an action card a page prepared", ofPanel, async (entry, { body }, caller) => {
    checkPageScope(body.scope);
    const partition = await pagePartition(entry);
    await caller.beforeEffect();
    caller.assert_authority_current?.();
    return of(entry).service.offers.offerFromPage(pageBody<AssistantPageCardInput>(body), { project_ref: partition });
  }),
  attachments: panel("attachments", "local_write", "Read an attached document", ofPanel,
    async (entry, { body }, caller) => {
      // Read first, kept only if the page and the person's grant are still current (the platform's attachment write runs `beforeEffect` last).
      const control = assistantPermissionCaller(caller, entry.page);
      const material = await of(entry).service.materialAccess.readAttachment({ name: String(body.name ?? ""), ...(entry.received ? { path: entry.received } : { data: String(body.data ?? "") }) },
        { ...(caller.signal ? { signal: caller.signal } : {}), beforeEffect: control.beforeEffect });
      // The page shows how a document begins; a Send names it, and its text is read again from where it is kept.
      return { material: material.file_attachment && material.text ? { ...material, text: cutHead(material.text, ATTACHMENT_PREVIEW_CHARS) } : material };
    }),
  followupRemove: panel("followups.remove", "local_write", "Remove a follow-up", ofPanel,
    async (entry, { body }) => ({ removed: await of(entry).service.followUps.remove(String(body.followup_id ?? "")) })),
  control: panel("works.control", "local_write", "Pause, resume, stop or withdraw", ofWork,
    async (entry, input, caller) => {
      const service = of(entry).service, control = assistantPermissionCaller(caller, entry.page);
      checkNoSubtask(input.body);
      return service.control(input.work_id, pageBody<AssistantControl>(input.body), control);
    }),
  draft: panel("works.draft", "local_write", "Save the draft", ofWork,
    (entry, input) => {
      const { draft, expected_draft_revision, base, held } = pageBody<{ draft: string; expected_draft_revision?: number; base?: string; held?: Parameters<AssistantService["changeHeldDrafts"]>[1] }>(input.body);
      const { service } = of(entry);
      if (held) return { work: service.changeHeldDrafts(input.work_id, held) };
      let saved = false;
      const work = service.saveDraft(input.work_id, draft, expected_draft_revision, base, () => { saved = true; });
      return { work, saved };
    }, false, true),
  rename: panel("works.rename", "local_write", "Rename a conversation", ofWork,
    async (entry, input) => ({ work: await of(entry).service.rename(input.work_id, String(input.body.title ?? "")) })),
  undo: panel("works.undo", "local_write", "Undo a completed action", ofItem,
    async (entry, input, caller) => of(entry).service.outcomes.undo(input.work_id, input.item, cardDecision(entry, caller))),
  terminal: panel("works.terminal", "local_write", "Open or end the person's terminal, or set whether the Assistant may see it", ofWork, async (entry, input, caller) => {
    if (entry.page) throw assistantErrors.scope("Only the workbench can use the person's terminal", { key: "common.error.forbidden" });
    const { service, terminals } = of(entry), { kind, on, stop } = input.body, control = assistantPermissionCaller(caller);
    if (kind === "open") await terminals.open(input.work_id, control);
    else if (kind === "end") await terminals.end(input.work_id, stop === true, control);
    else if (kind === "see") terminals.see(input.work_id, on);
    else throw assistantErrors.invalid("Unknown terminal command", { key: "common.error.invalid" });
    return service.read(input.work_id);
  }),
  askEachStep: panel("works.ask_each_step", "local_write", "Set whether to ask before each step", ofWork,
    async (entry, input) => { await of(entry).service.dispatcher.setAskEachStep(input.work_id, input.body.on); return of(entry).service.read(input.work_id); }),
  doneWhen: panel("works.done-when", "local_write", "Write the completion criteria", ofWork,
    async (entry, input) => { await of(entry).service.dispatcher.setDoneWhen(input.work_id, input.body.done_when); return of(entry).service.read(input.work_id); }),
  remembering: panel("works.remembering", "local_write", "Set whether this conversation is remembered", ofWork,
    async (entry, input) => { of(entry).service.memory.setRemembering(input.work_id, input.body); return of(entry).service.read(input.work_id); }),
  steps: panel("works.steps", "local_write", "Change steps on the task board", { type: "object", required: ["work_id", "change"], properties: { work_id: { type: "string", minLength: 1 }, change: AGENT_BOARD_CHANGE_SCHEMA } } as const,
    (entry, input, caller) => of(entry).service.changeStep(input.work_id, input.change, assistantPermissionCaller(caller, entry.page))),
  results: panel("works.results", "local_write", "Return a result from a page", ofWork, (entry, input) => of(entry).service.outcomes.receiveResult(input.work_id, input.body)),
  handoff: panel("works.handoff", "local_write", "Continue in a new conversation", ofWork, async (entry, input, caller) => {
    if (entry.page) throw assistantErrors.scope("Only the workbench can start a handoff", { key: "common.error.forbidden" });
    return of(entry).service.handoff.start(input.work_id, (await pagePartition(entry)).project_id,
      pageBody<import("@molis-ai/molis-work-contracts/services/assistant").AssistantHandoffChoice>(input.body), assistantPermissionCaller(caller));
  }),
  settleLook: panel("works.look_settle", "local_write", "Leave a review finding as it is, or take it up again", ofWork, async (entry, input) => {
    if (entry.page) throw assistantErrors.scope("Only the person settles a finding", { key: "common.error.forbidden" });
    return of(entry).service.settleLook(input.work_id, pageBody<import("@molis-ai/molis-work-contracts/services/assistant").AssistantPartLookWord>(input.body));
  }),
  handoffCheck: panel("works.handoff_check", "local_write", "Check the outcome of a handoff", ofWork, async (entry, input, caller) => {
    if (entry.page) throw assistantErrors.scope("Only the workbench can check a handoff", { key: "common.error.forbidden" });
    return of(entry).service.handoff.check(input.work_id, (await pagePartition(entry)).project_id, input.body.index, assistantPermissionCaller(caller));
  }),
  recovery: panel("works.recovery", "local_write", "Close an interrupted turn", ofWork, async (entry, input, caller): Promise<object> => typeof input.body.check === "string"
    ? of(entry).service.checkSteps(input.work_id, input.body.check, assistantPermissionCaller(caller, entry.page)) : typeof input.body.run_id === "string"
    ? of(entry).service.closeInterrupted(input.work_id, { run_id: input.body.run_id, version: Number(input.body.version) }) : of(entry).service.recovery(input.work_id)),
  // A closed request aborts this action's signal; archive checks it around its own remaining writes, as send/answer/redo do.
  archive: panel("works.archive", "local_write", "Archive or restore a conversation", ofWork,
    async (entry, input, caller) => ({ work: await of(entry).service.archive(input.work_id, input.body.archived !== false, assistantPermissionCaller(caller, entry.page)) })),
  review: panel("works.review", "local_write", "Approve or reject a pending operation", ofReview, (entry, input, caller) => {
    const control = assistantAnswerCaller(caller, entry.page);
    const decision = { review_id: input.item, version: input.body.version, decision: input.body.decision,
      ...(typeof input.body.note === "string" ? { note: input.body.note } : {}), ...(input.body.remember ? { remember: input.body.remember } : {}), ...(input.body.folder ? { folder: input.body.folder } : {}), ...(input.body.later ? { later: input.body.later } : {}) };
    return of(entry).service.outcomes.decide(input.work_id, decision, { beforeEffect: async () => { await control.beforeEffect(); }, assertCurrent: () => { control.assertCurrent(); },
      laterSteps: { assertCurrent: () => { control.assertStanding(); } } }, undefined, !entry.page);
  }),
  stopTool: panel("works.tools.stop", "local_write", "Stop what another tool does for a conversation", ofItem, async (entry, input, caller) => {
    const { service, store } = of(entry);
    await service.delegations.stopTool(store.get(WEB_ACTOR, input.work_id), input.item, assistantPermissionCaller(caller, entry.page));
    return service.read(input.work_id);
  }),
  wait: panel("works.waits.change", "local_write", "Change what a conversation waits for", ofWait, async (entry, { work_id, item, body }, caller) => {
    const { service, store } = of(entry), work = store.get(WEB_ACTOR, work_id), control = assistantPermissionCaller(caller, entry.page);
    if (body.change === "stop") await service.waits.stop(work, item, control);
    else if (body.change === "again") await service.waits.again(work, item, control);
    else if (body.picked) await service.waits.pick(work, item, body.picked, control);
    else throw assistantErrors.invalid("Nothing was picked", { key: "common.error.invalid" });
    return service.read(work_id);
  }),
  answer: panel("works.answer", "local_write", "Answer a pending question", ofWork, (entry, input, caller) => answerQuestion(entry, input.work_id, input.body, assistantPermissionCaller(caller, entry.page)), true),
  questionDraft: panel("works.question_draft", "local_write", "Save the draft of an answer", ofWork, async (entry, { work_id, body }, caller) => {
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
  runCard: panel("works.cards.run", "local_write", "Run an action card", ofItem,
    async (entry, input, caller) => of(entry).service.offers.runCard(input.work_id, input.item, { revision: Number(input.body.revision), values: input.body.values }, cardDecision(entry, caller))),
  dismissCard: panel("works.cards.dismiss", "local_write", "Dismiss an action card", ofItem, (entry, input) => of(entry).service.offers.dismissCard(input.work_id, input.item)),
  arrangeWorkCard: panel("works.work-cards.arrange", "local_write", "Change what a card holds", ofItem, (entry, input) => of(entry).service.offers.arrangeWorkCard(input.work_id, input.item, { revision: Number(input.body.revision), items: input.body.items })),
  /** Onto the home of the space the work is in, as the person: the same references, and each action by what it would do. */
  keepWorkCard: panel("works.work-cards.keep", "local_write", "Keep a card on the home page", ofItem, async (entry, input, caller) => {
    const control = assistantPermissionCaller(caller, entry.page), { service, store } = of(entry), card = service.offers.homeCard(input.work_id, input.item);
    const target = workReference(store.get(WEB_ACTOR, input.work_id));
    await control.beforeEffect();
    let kept: string | undefined;
    await entry.ports.localHost.surfaceHome(target, { kind: "keep", block_id: input.item, name: card.title, content: card.content }, "", caller.signal ?? new AbortController().signal, block => { kept = (block as { block_id: string }).block_id; });
    if (!kept) throw assistantErrors.state("Project not open", { key: "workbench.local.error.open-project" });
    return card.kept(kept);
  }),
  findWorkCard: panel("works.work-cards.find", "local_write", "Check whether a kept card is still on the home page", ofItem, async (entry, input, caller) => {
    const { service, store } = of(entry), target = workReference(store.get(WEB_ACTOR, input.work_id));
    let blocks: readonly { id: string }[] = [], open = false;
    await entry.ports.localHost.surfaceHome(target, { kind: "layout", change: "read" }, "", caller.signal ?? new AbortController().signal, state => { open = true; blocks = (state as HomeLayoutState).layout?.blocks ?? []; });
    return service.offers.findWorkCard(input.work_id, input.item, block => !open || blocks.some(one => one.id === block));
  }),
  redoCard: panel("works.cards.redo", "local_write", "Prepare an action card again", ofItem, async (entry, input, caller) => {
    // A stale card is prepared again only when asked: the request goes in as the page's words, nothing runs in its place.
    const control = assistantPermissionCaller(caller, entry.page);
    const { service } = of(entry), card = service.offers.cardToRefresh(input.work_id, input.item);
    const page_event = { source: "refresh-offer" as const, title: card.title,
      outcome: card.outcome ?? { owner: "workbench", key: "workbench.assistant-http.data-changed-after-was-suggested" } };
    return service.send({ work_id: input.work_id, request_id: randomUUID(), written_by: "page", ...(card.run_id ? { goes_on_run: card.run_id } : {}),
      text: pageEventText(page_event) }, { ...folderAccess(entry), ...entry.language(), page_event, project_ref: await pagePartition(entry),
        beforeStart: async () => { await control.beforeEffect(); }, assertBeforeStart: control.assertCurrent }, "page",
      () => { caller.signal?.throwIfAborted(); return true; });
  }, true),
  proactiveArrive: panel("proactive.arrive", "local_write", "Look over the project just opened", ofPanel, async (entry, { body }, caller) => arriveAtProject(of(entry), await workbenchPartition(entry), caller, body.opened !== false), true),
  proactiveStart: panel("proactive.start", "local_write", "Start on a suggestion", ofPanel, async (entry, { body }, caller) => {
    const project = await workbenchPartition(entry), control = assistantPermissionCaller(caller, entry.page);
    return startSuggestion(entry.ports, of(entry), project, String(body.suggestion_id ?? ""), { ...folderAccess(entry), ...entry.language(),
      beforeStart: async () => { await control.beforeEffect(); }, assertBeforeStart: control.assertCurrent }, { signal: caller.signal, assertCurrent: control.assertCurrent });
  }, true),
  proactiveChange: panel("proactive.change", "local_write", "Answer or arrange proactive help", ofPanel, async (entry, { body }, caller) =>
    changeProactive(entry.ports, of(entry), await workbenchPartition(entry), pageBody<ProactiveChange>(body), caller, { signal: caller.signal, assertCurrent: assistantPermissionCaller(caller, entry.page).assertCurrent })),
};

export const assistantPanelProvider = () => webEntryProvider("system.assistant-panel", "Assistant panel", Object.values(assistantPanelActions), { owner: "workbench", key: "workbench.provider.assistant-panel" });

type Panel<S> = { readonly definition: ActionDefinition<InferActionInput<S>, unknown> };

const named = <T>(table: Readonly<Record<string, T>>, key: string | undefined): T | undefined => key !== undefined && Object.hasOwn(table, key) ? table[key] : undefined;

/** The panel's write a POST names, called as the person through the panel's door; undefined when the path is not one of them. */
async function panelWrite(parts: readonly string[], body: Readonly<Record<string, unknown>>, ports: AssistantHttpPorts & { projectRef?: LocalHostProjectReference },
  request: IncomingMessage, { received, ...control }: { signal: AbortSignal; assertCurrent(): void; received?: string }): Promise<{ result: unknown } | undefined> {
  const call: WebEntryCall<AssistantPageEntry> = { host: ports.localHost, request, ...control,
    entry: { ports, language: () => pageRoundLanguage(ports), page: pluginPageRequest(request), ...(received ? { received } : {}) } };
  const run = async <I>(definition: ActionDefinition<I, unknown>, input: I) => ({ result: await door.invoke(call, definition, input) });
  const a = assistantPanelActions;
  if (parts.length === 1) {
    const top = named<Panel<typeof ofPanel>>({ send: a.send, cards: a.cards, attachments: a.attachments }, parts[0]);
    return top && run(top.definition, { body });
  }
  if (parts.length === 2 && parts[0] === "proactive") {
    const own = named<Panel<typeof ofPanel>>({ arrive: a.proactiveArrive, start: a.proactiveStart, change: a.proactiveChange }, parts[1]);
    return own && run(own.definition, { body });
  }
  if (parts.length === 2 && parts[0] === "followups" && parts[1] === "remove") return run(a.followupRemove.definition, { body });
  if (parts[0] !== "works" || !parts[1]) return undefined;
  const work_id = parts[1];
  if (parts.length === 3 && parts[2] === "steps") return run(a.steps.definition, { work_id, change: body.change as InferActionInput<typeof AGENT_BOARD_CHANGE_SCHEMA> });
  if (parts.length === 3) {
    const own = named<Panel<typeof ofWork>>({ control: a.control, draft: a.draft, "held-draft": a.draft, rename: a.rename, "ask-each-step": a.askEachStep, "done-when": a.doneWhen, remembering: a.remembering, terminal: a.terminal,
      results: a.results, handoff: a.handoff, "look-settle": a.settleLook, "handoff-check": a.handoffCheck, recovery: a.recovery, archive: a.archive, answer: a.answer, "question-draft": a.questionDraft }, parts[2]);
    return own && run(own.definition, { work_id, body });
  }
  if (parts[2] === "subtasks" && parts.length >= 4) {
    const named = { work_id, task: parts[3]!, body };
    if (parts.length === 4) return run(a.subtaskCommand.definition, named as InferActionInput<typeof ofSubtaskCommand>);
    if (parts.length === 6 && parts[4] === "requests") return run(a.subtaskCheck.definition, { ...named, request_id: parts[5]! });
    if (parts.length === 6 && parts[4] === "reviews") return run(a.subtaskReview.definition, { ...named, item: parts[5]! } as InferActionInput<typeof ofSubtaskReview>);
    return undefined;
  }
  const item = parts[3]!;
  if (parts.length === 4 && parts[2] === "waits") return run(a.wait.definition, { work_id, item, body } as InferActionInput<typeof ofWait>);
  if (parts.length === 4) { const one = named<Panel<typeof ofItem>>({ undo: a.undo, reviews: a.review }, parts[2]); return one && run(one.definition, { work_id, item, body }); }
  if (parts.length === 5 && parts[2] === "tools" && parts[4] === "stop") return run(a.stopTool.definition, { work_id, item, body });
  if (parts.length === 5 && parts[2] === "cards") {
    const card = named<Panel<typeof ofItem>>({ run: a.runCard, dismiss: a.dismissCard, redo: a.redoCard }, parts[4]);
    return card && run(card.definition, { work_id, item, body });
  }
  if (parts.length === 5 && parts[2] === "work-cards") {
    const card = named<Panel<typeof ofItem>>({ arrange: a.arrangeWorkCard, keep: a.keepWorkCard, find: a.findWorkCard }, parts[4]);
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
    ?? handleAssistantActions(request, response, url, ports, {
      serviceFor: assistantServiceFor,
      panelWrite,
      settleMemoryCandidate,
    }, accountCurrent);
}

function matchesDraft(draft: Parameters<typeof questionAnswer>[0], input: { text?: string; answers?: unknown }) {
  return isDeepStrictEqual(questionAnswer(draft), { ...(input.text === undefined ? {} : { text: input.text }), ...(input.answers === undefined ? {} : { answers: input.answers }) });
}

/** An answer as the question card's fields hold it (specs/ai-interaction-experience A1): it becomes the Runtime's answer, and its draft goes once the answer is taken. */
async function answerQuestion(entry: AssistantPageEntry, workId: string, body: Readonly<Record<string, unknown>>, control: ReturnType<typeof assistantPermissionCaller>) {
  const { service, store } = assistantServiceFor(entry.ports);
  const answer = body.values === undefined ? {} : questionAnswer(body.values);
  if (!answer) throw assistantErrors.invalid("Answer required before submission", { key: "workbench.assistant.error.answer-required" });
  if (body.workspace_id !== undefined && typeof body.workspace_id !== "string") throw assistantErrors.scope("Invalid folder answer", { key: "common.error.forbidden" });
  const input = { ...(body.workspace_id !== undefined ? { workspace_id: body.workspace_id } : {}), run_id: String(body.run_id ?? ""), pending_id: String(body.pending_id ?? ""),
    ...(body.pending_revision !== undefined ? { pending_revision: Number(body.pending_revision) } : {}), ...(typeof body.text === "string" ? { text: body.text } : {}),
    ...(Array.isArray(body.answers) ? { answers: pageBody<Pick<Parameters<typeof service.outcomes.answer>[1], "answers">>(body).answers } : {}), ...answer };
  // Capture the draft before any await. A finished answer must not clear another window's later save.
  const draft = questionDrafts(store).read(workId)[input.pending_id];
  const authority = { ...entry.language(), project_ref: await service.partitionOf(entry.ports.projectRef),
    beforeStart: async () => { await control.beforeEffect(); }, assertBeforeStart: control.assertCurrent, ...folderAccess(entry), allowConnectionChoice: !entry.page };
  const submittedDraft = draft && matchesDraft(draft, input) ? draft : undefined;
  const native = body.workspace_id === undefined && isSubagentRun(store, workId, input.run_id);
  const view = await (native ? service.sdkSubtasks.answerFromChat(workId, input, { beforeEffect: authority.beforeStart, assertCurrent: control.assertCurrent })
    .then(() => service.read(workId)) : service.outcomes.answer(workId, input, authority)).catch(async (error: { code?: string; problems?: unknown }) => {
    // A questionnaire answer the Runtime refused: each question's reason goes beside its own field.
    if (error?.code !== "agent.answer_invalid") throw error;
    // Read back with the questions it answered, so each line can name the limit it crossed.
    const now = await service.read(workId).catch(error => {
      if (!(error instanceof ActionError && error.code === "assistant.not_found")) hostLog.warn("assistant", "answer_context_read_failed", error);
      return undefined;
    });
    const asked = [...now?.rounds.flatMap(round => round.awaiting_input) ?? [], ...now?.delegated_questions ?? []].find(item => item.pending_id === body.pending_id)?.questions;
    throw assistantErrors.invalid("Questionnaire answers failed validation", { key: "workbench.assistant.error.answer-invalid" }, Array.isArray(error.problems) ? { errors: questionErrors(error.problems, readText, asked) } : undefined);
  });
  await control.beforeEffect(); control.assertCurrent();
  const answeredDraft = native ? submittedDraft : draft;
  if (answeredDraft) questionDrafts(store).drop(workId, input.pending_id, answeredDraft);
  return view;
}

/** A suggestion kept (as it was, or reworded) or declined: Memory's `memory.candidates.*`, as the person, with the version the panel saw. */
async function settleMemoryCandidate(ports: AssistantHttpPorts, candidate_id: string, decision: "accept" | "discard", body: Record<string, unknown>, signal: AbortSignal, assertCurrent?: () => void) {
  const person = bindLocalWebActions(ports.localHost, undefined, [MEMORY_WRITE_PERMISSION], { signal, ...(assertCurrent ? { assertCurrent } : {}) });
  const expected_version = Number(body.expected_version);
  const settled = decision === "accept"
    ? await person.invoke(memoryActions.accept, { candidate_id, expected_version,
      ...(body.expected_target_version === undefined ? {} : { expected_target_version: Number(body.expected_target_version) }), ...(typeof body.text === "string" && body.text.trim() ? { text: body.text } : {}) })
    : await person.invoke(memoryActions.discard, { candidate_id, expected_version });
  return { candidate: assistantCandidate(settled.candidate) };
}

function checkPageScope(scope: unknown): void {
  if (scope !== undefined && typeof scope !== "string") throw assistantErrors.scope("Work scope must be the current project or personal space", { key: "workbench.assistant-http.invalid-work-scope" });
}

/** The Send HTTP input, before invoking its owner. */
/** What a handed-over session says, as the materials it goes as: what the person kept of it, and the whole conversation if they gave it. */
function handedMaterials(brief: Awaited<ReturnType<SessionsService["handoffs"]["brief"]>>, title: string, handed_over: HandedSession): ReadMaterial[] {
  const source = { surface: SESSIONS_SURFACE_ID, title: brief.title };
  return [
    ...(brief.carried.length ? [{ material_id: `handoff-${handed_over.handoff_id}`, kind: "text" as const, title, text: brief.carried.map(item => `- ${item}`).join("\n"), explicit: true, source, handed_over }] : []),
    ...(brief.conversation === null ? [] : [{ material_id: `session-${brief.session_key}`, kind: "text" as const, title: brief.title, text: brief.conversation, explicit: true, source, handed_over }]),
  ];
}

/**
 * What the person handed over from an external session, for the one start that handoff waits for: the same request, the same receiver, a new work. The
 * Assistant takes it; a plugin it was handed to is the one this message names, which is given it with its part.
 */
async function handedOver(entry: AssistantPageEntry, body: Record<string, unknown>, caller: ActionCallContext): Promise<ReadMaterial[]> {
  if (entry.page) throw assistantErrors.scope("Only the workbench can start a session handoff", { key: "common.error.forbidden" });
  const { session_handoff: named, hand_to = [], request_id, work_id } = body as Partial<AssistantSendInput>, sessions = liveSessions(entry.ports.homeDirectory);
  const [plugin_id, ...others] = Array.isArray(hand_to) ? hand_to.map(one => /^plugin:([^/]+)$/u.exec(String(one?.id))?.[1] ?? "") : [""];
  if (!sessions || plugin_id === "" || others.length || !named || typeof named !== "object" || typeof named.handoff_id !== "string" || typeof named.title !== "string" || typeof request_id !== "string" || work_id !== undefined) {
    throw assistantErrors.invalid("Invalid session handoff", { key: "common.error.invalid" });
  }
  const brief = await sessions.service.handoffs.brief({ handoff_id: named.handoff_id, request_id, to: plugin_id ? { kind: "plugin", plugin_id } : { kind: "assistant" } }, caller);
  // It goes on where the person started it, whichever page finds it waiting.
  if ((brief.project_id ?? PERSONAL_SPACE_PROJECT_ID) !== (entry.ports.projectRef?.project_id ?? PERSONAL_SPACE_PROJECT_ID)) {
    throw assistantErrors.scope("The session handoff belongs to another project", { key: "common.error.forbidden" });
  }
  return handedMaterials(brief, named.title, { handoff_id: named.handoff_id, request_id, ...(plugin_id ? { plugin_id } : {}) });
}

/** A sub-task is spoken to and controlled by its own way in (`works/:id/subtasks/:task`) alone, which checks the assignment the person had in front of them. */
function checkNoSubtask(body: Readonly<Record<string, unknown>>): void {
  if (body.subtask !== undefined) throw assistantErrors.invalid("A sub-task has its own way in", { key: "common.error.invalid" });
}

function checkSendRequest(body: Record<string, unknown>): void {
        checkPageScope(body.scope); checkNoSubtask(body);
        // A page marks the words it wrote itself ("page"); the marks of the Host's and the Assistant's own rounds are set in code and cannot be claimed from outside.
        if (body.written_by !== undefined && body.written_by !== "page") throw assistantErrors.invalid("Only page-authored input may declare written_by", { key: "common.error.invalid" });
        if (body.board_go_on !== undefined && (body.board_go_on !== true || body.written_by !== "page" || typeof body.work_id !== "string" || body.reask !== undefined))
          throw assistantErrors.invalid("Going on from the board is a page-authored input of its own work", { key: "common.error.invalid" });
        if (body.auto_skills !== undefined && body.auto_skills !== false) throw assistantErrors.invalid("Only false is allowed for auto_skills", { key: "common.error.invalid" });
        // A correction names the input it corrects, in a work that has one; it is a supplement, never an answer. Only the id's
        // shape is checked: the runtime keeps `about` as a pointer without looking it up (D34), so an id that is not one of this
        // session's inputs names nothing, and the receipt shows 「更早的一条」.
        if (body.about !== undefined && (typeof body.about !== "string" || !body.about || body.about.length > 200 || !body.work_id)) throw assistantErrors.invalid("Invalid correction reference or target", { key: "common.error.invalid" });
}

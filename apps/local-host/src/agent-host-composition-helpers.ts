import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import { ASSISTANT_PLUGIN_ID } from "@molis-ai/molis-work-contracts/services/assistant";
import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { HostPluginCaller } from "@molis-ai/molis-work-contracts/platform/app-host";
import { fencedMaterials } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { capability, isDirectHuman, type UnifiedPermissionService } from "@molis-ai/molis-work-contracts/platform/permissions";
import { WORKSPACE_READ_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginContextReader } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import type { ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import type { AgentConversationAskResult } from "@molis-ai/molis-work-contracts/services/agent-conversations";
import { folderState } from "./folder-state.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { currentPluginInvocation } from "@molis-ai/molis-work-plugin-runtime";
import {
  CONVERSATION_ASIDE,
  conversationOfJob,
  mcpProgramFolders,
  type AgentHost,
  type AgentHostWorktree,
  type AsideMaterial,
  type AsideMeans,
  type DispatchTakers,
  type PrologueNodeAdapterOptions,
  type SuppliedWords,
  type TurnContextStarter, PROLOGUE_APP_ID,
} from "@molis-ai/molis-work-service-agent-host";
import {
  hostTextGeneration,
  modelPriceEstimator,
  textModelRequired,
  type HostTextOptions,
  type HostTextRequestOptions,
} from "@molis-ai/molis-work-service-models";
import { declaredAndHeld } from "@molis-ai/molis-work-service-permissions";
import { hostSearchPathNow, resolveLocalExecutable } from "@molis-ai/molis-work-service-runtime-host";
import { agentContinuationStarts, keptRoundsCheck, workAuthorityCheck } from "./agent-continuation-starts.js";
import { materialPrompt, promptRequest } from "./agent-definitions/instructions.js";
import type { AgentHostCompositionOptions } from "./agent-host-composition.js";
import type { AgentWorks } from "./agent-works.js";
import { externalSessionWait } from "./sessions-wait.js";
import { assistantConnectionCheckers, executorDelivery } from "./assistant/assistant-action-policy.js";
import { codeIntelligenceConfig } from "./directory-picker.js";
import { draftMaterials } from "./model-draft.js";
import { continuePluginRound } from "./partition-plugin-hosts.js";
import { setOffByPluginPage } from "./plugin-callers.js";
import { pluginStudioRoundsFor } from "./plugin-studio/rounds.js";
import { memoryHostFor } from "./memory/memory-host.js";
import { conversationsChanged, endPartsOfTurnedOff } from "./plugin-subagent-recovery.js";
import { readDerivedDirectories } from "./plugin-vcs-files.js";
import { installationCredentialFolders, resolveConfiguredHome } from "./product-home.js";
import { PRODUCT_VERSION } from "./product-version.js";
import type { HostAuthorizationAccess, HostPluginReach, HostProjects } from "./project-host-ports.js";
import { SYSTEM_LIBRARY_WORDS } from "./system-action-words.js";

/**
 * Whether what is read of the project's files may come back to this plugin now (decision 127): it holds the permission, and the call was not
 * told to go `without` it. The Host's own call names no plugin.
 */
export function mayReadFiles(permissions: Pick<UnifiedPermissionService, "check"> | undefined, plugin: string | undefined, projectId: string, without: readonly string[] | undefined): boolean {
  return !without?.includes(WORKSPACE_READ_PERMISSION) && (plugin === undefined || permissions !== undefined && declaredAndHeld(permissions, plugin, projectId, [WORKSPACE_READ_PERMISSION]));
}

/** Whether the project lets its AI look in this folder now: one of its folders, whatever may be done in it, or another place a round may run. */
async function mayLookIn(options: Places, projectId: string, folder: string): Promise<boolean> {
  const listed = options.directoriesFor && await options.directoriesFor(projectId);
  return listed?.directories.some(row => row.realpath_verified && row.canonical_path === folder)
    || await mayRunIn(options, projectId, folder);
}

/** Single-shot text call answering an aside about the current conversation, with the conversation's model and a look through its folder. */
export async function answerAside(
  options: AgentHostCompositionOptions, text: Pick<HostTextOptions, "resolveInference">, projectId: string, plugin: HostPluginCaller | undefined,
  { conversation, ...aside }: AsideMaterial, { model, folder }: AsideMeans,
  execution: Pick<HostTextRequestOptions, "signal" | "origin"> & { beforeDispatch(): Promise<void> },
): Promise<AgentConversationAskResult> {
  const homeDirectory = options.homeDirectory ?? resolveConfiguredHome();
  const generate = hostTextGeneration({ ...text, homeDirectory, ...(model ? { selection: model } : {}) });
  if (!generate) throw textModelRequired();
  // What it reads comes back to the plugin that asks, as a round's does: held to the same permission, and to what the call it is asked in goes without.
  const outer = currentPluginInvocation(), without = outer && outer.install_id === plugin?.install_id ? outer.caller.reads_without : undefined;
  const mayLook = async (at: string) => mayReadFiles(options.localHost.permissions?.service, plugin?.plugin_id, projectId, without) && await mayLookIn(options, projectId, at);
  // A folder the plugin or the project's AI may no longer look in is not opened, and the question is answered from the conversation. One taken
  // away while it is being looked through ends the answer before anything more of it is sent (C-09).
  const look = folder !== undefined && await mayLook(folder) ? folder : undefined;
  const beforeDispatch = async () => {
    await execution.beforeDispatch();
    if (look !== undefined && !await mayLook(look)) throw new ActionError("actions.forbidden", "The folder may not be read any more", { text_key: "common.error.forbidden" });
  };
  const { materials, deliver } = draftMaterials();
  const prompt = materialPrompt(
    homeDirectory,
    CONVERSATION_ASIDE,
    fencedMaterials({ source: "conversation", conversation: deliver(conversation, "Conversation so far"), ...aside }, "ASIDE_" + randomUUID()),
  );
  const result = await generate(prompt.user, promptRequest(prompt, { ...execution, beforeDispatch, ...(look === undefined ? {} : { folder: look }), ...(materials.length ? { text_materials: materials } : {}) }));
  return { answer: result.value, kept: result.kept === "truncated" ? "truncated" : "complete" };
}

/** The project's authorized workspaces, from the list when the Host keeps one, else the single one. */
export async function workspaceGrants(
  options: Pick<AgentHostCompositionOptions, "workspacesFor" | "workspaceFor">,
  projectId: string,
): Promise<readonly ProjectWorkspaceRef[]> {
  return options.workspacesFor
    ? await options.workspacesFor(projectId)
    : [await options.workspaceFor(projectId)].filter((item): item is ProjectWorkspaceRef => item !== null);
}

/**
 * Where a round may run in this project now (batch 113 D-10, SSC-15): its read-write folders, verified, and the Host's own worktrees of
 * its default directory. A read-only folder is read, never run in: it is named only so a request for it is refused as read-only.
 */
export async function runPlaces(options: Pick<AgentHostCompositionOptions, "workspaceFor" | "directoriesFor" | "localHost">, projectId: string) {
  const found = await options.workspaceFor(projectId), chosen = found?.realpath_verified ? found : null;
  const listed = chosen && options.directoriesFor ? await options.directoriesFor(projectId) : undefined;
  const writable: readonly ProjectWorkspaceRef[] = listed
    ? listed.directories.filter(row => row.access === "read_write" && row.realpath_verified)
    : chosen ? [chosen] : [];
  const directories = chosen && listed ? { revision: listed.revision, default: { workspace_id: chosen.workspace_id, canonical_path: chosen.canonical_path },
    folders: listed.directories.map(row => ({ workspace_id: row.workspace_id, canonical_path: row.canonical_path, access: row.access })),
    instructions_trusted: listed.instructions.trusted } : undefined;
  return { default: chosen, writable, directories,
    worktrees: (): Promise<readonly AgentHostWorktree[]> => Promise.resolve(chosen ? derivedWorktrees(options.localHost, projectId, chosen.canonical_path) : []) };
}

/**
 * The derived directories plugins allocated of the default directory (Git's writers among them), read from the directory tree that is
 * their only registry (git-plugin-contract-design §2(c)); an installation stopped or removed has none a round may run in.
 */
export function derivedWorktrees(host: Pick<HostPluginReach, "projectPluginInstalls">, projectId: string, outputPath: string): readonly AgentHostWorktree[] {
  return readDerivedDirectories(outputPath, host.projectPluginInstalls(projectId)).map(row => ({ worktree_id: row.worktree_id, canonical_path: row.canonical_path }));
}

/** The catalog query that answers "which directory is this project bound to": its directories, with the default marked. */
export interface WorkspaceLookupPorts {
  projectDirectories(projectId: string): { directories: readonly (ProjectWorkspaceRef & { default: boolean })[] };
}

/**
 * The project's default working directory: where what names no folder reads, writes and runs (batch 113 D-10, SSC-17).
 * Every registered project has exactly one; a project in the recycle bin lists none, and gets null.
 */
export function workspaceRefFor(
  ports: WorkspaceLookupPorts,
  projectId: string,
): ProjectWorkspaceRef | null {
  const chosen = ports.projectDirectories(projectId).directories.find(entry => entry.default);
  return chosen ? { workspace_id: chosen.workspace_id, canonical_path: chosen.canonical_path, realpath_verified: chosen.realpath_verified, display_name: chosen.display_name } : null;
}

type Places = Pick<AgentHostCompositionOptions, "workspaceFor" | "directoriesFor" | "localHost">;

/** The workspace whose folder this is, while a round may run there: a read-write folder, or one of the Host's worktrees of the default directory. */
async function runsIn(options: Places, project: string, directory: string): Promise<string | undefined> {
  const places = await runPlaces(options, project);
  const folder = places.writable.find(item => item.canonical_path === directory);
  if (folder) return folder.workspace_id;
  return places.default && (await places.worktrees()).some(tree => tree.canonical_path === directory) ? places.default.workspace_id : undefined;
}

/** A draft of the Studio is no folder of a project: only the Studio says whether its team still works in it. */
const studioDraft = (options: Places, project: string, directory: string) => project === PERSONAL_SPACE_PROJECT_ID ? pluginStudioRoundsFor(options.localHost)?.holdFolder(directory) : undefined;

const mayRunIn = async (options: Places, project: string, directory: string): Promise<boolean> =>
  studioDraft(options, project, directory) !== undefined || await runsIn(options, project, directory) !== undefined;

/**
 * A round's directory is still where it may run: a read-write folder, or one of the Host's worktrees of the default directory (SSC-15); a
 * prepared connection proves its own narrow, durable read grant. A worktree's checks are the default directory's: it is a
 * checkout of the same repository.
 */
export function hostConditionChecks(options: AgentHostCompositionOptions, agentHost: AgentHost): NonNullable<PrologueNodeAdapterOptions["checks"]> {
  const home = options.homeDirectory ?? resolveConfiguredHome(), assistants = workAuthorityCheck(options.localHost);
  return {
    directoryAuthorized: (project, directory) => mayRunIn(options, project, directory),
    workspaceAt: (project, directory) => runsIn(options, project, directory),
    foldersOf: async project => {
      const listed = options.directoriesFor ? await options.directoriesFor(project) : undefined;
      const rows = listed ? listed.directories : await workspaceGrants(options, project);
      return rows.filter(row => row.realpath_verified).map(row => ({ workspace_id: row.workspace_id, canonical_path: row.canonical_path }));
    },
    folderState,
    holdWorkspaceDirectory: async (project, directory) => {
      const held = studioDraft(options, project, directory);
      if (held) return held;
      const places = await runPlaces(options, project);
      const folder = places.writable.find(item => item.canonical_path === directory);
      if (folder) return holdCommandWorkspace(options.localHost, project, folder.workspace_id, directory);
      if (!places.default) return undefined;
      const tree = (await places.worktrees()).find(row => row.canonical_path === directory);
      if (!tree) return undefined;
      return holdCommandWorkspace(options.localHost, project, places.default.workspace_id, directory, tree.worktree_id);
    },
    owned: [...assistantConnectionCheckers(home, options.localHost), externalSessionWait(options.localHost)],
    given: keptRoundsCheck(options.localHost, async session_id => (await agentHost.adapter("prologue").readSession({ runtime_id: "prologue", session_id })).owner.plugin_id === ASSISTANT_PLUGIN_ID),
    // A job a plugin's conversation started is looked at as a round there could now, while that plugin runs; before that the look is not known yet.
    workAuthority: async at => {
      const session_id = conversationOfJob(at.node_id);
      if (session_id === undefined) return assistants(at);
      const { owner } = await agentHost.adapter("prologue").readSession({ runtime_id: "prologue", session_id }), scene = agentHost.dispatches(owner);
      if (!scene) throw new ActionError("actions.plugin_unavailable", "The plugin of this conversation is not running", { text_key: "common.error.unavailable" });
      const client = await scene.calls(session_id);
      return client && { actions: { client } };
    },
  };
}

/**
 * Holds a command's folder for a lasting reuse: the read-write folder `id` of the project (or, with `worktree`, one of the Host's worktrees
 * of it). Bound to stable workspace identity and canonical realpath (`C-03`), never volatile inode/birthtime hashes (Decision 70).
 */
export async function holdCommandWorkspace(host: HostAuthorizationAccess & HostPluginReach, project: string, id: string, directory: string, worktree?: string) {
  const original = host.readAuthorizationFolder(project, id);
  if (!original?.folder || !original.folder.realpath_verified) return undefined;
  const output = original.folder.canonical_path, projectCurrent = host.holdAuthorizationProject(original.reference);
  if (!worktree && directory !== output) return undefined;
  const changed = () => new ActionError("actions.conflict", "Command directory, worktree or access changed", { text_key: "workbench.agent-review.error.command-location-changed" });
  // Asked of the folder the person allowed: a worktree lies beside it and is no folder of the project, so its own path is always refused.
  // That it is still this folder's worktree is `beforeEffect`'s to prove.
  const allowed = () => host.permissions?.service.check({
    scope: { kind: "partition", partitionId: project },
    subject: { kind: "assistant" },
    caller: { principal: { kind: "assistant" }, project_id: project },
    capability: capability.dirRead(id),
    effect: "read",
    resourcePath: output,
  })?.verdict === "allow";
  if (!allowed()) return undefined;
  const assertCurrent = () => {
    projectCurrent();
    const current = host.readAuthorizationFolder(project, id)?.folder;
    if (current?.workspace_id !== id || current.canonical_path !== output || !current.realpath_verified || !allowed()) throw changed();
    for (const folder of new Set([output, directory])) {
      let real: string, isDir: boolean;
      try { real = realpathSync.native(folder); isDir = statSync(folder).isDirectory(); }
      catch { throw changed(); }
      if (real !== folder || !isDir) throw changed();
    }
  };
  const beforeEffect = async () => {
    assertCurrent();
    if (worktree && !derivedWorktrees(host, project, output).some(row => row.worktree_id === worktree && row.canonical_path === directory)) throw changed();
    assertCurrent();
  };
  await beforeEffect();
  const identity = sha256Json([original.created, id, worktree, directory]);
  return { assertCurrent, beforeEffect, identity };
}

/** Builds the options handed to `createPrologueNodeAdapter` from the Host's live configuration and boundaries. */
export function prologueAdapterOptions(
  options: AgentHostCompositionOptions,
  agentHost: AgentHost,
  permissions: UnifiedPermissionService,
  commandSandboxConsent: boolean,
): PrologueNodeAdapterOptions {
  const home = options.homeDirectory ?? resolveConfiguredHome();
  const codeServers = codeIntelligenceConfig(options.homeDirectory);
  return {
    ...options.prologue!,
    // D-28: the person's stored consent to run commands while this computer has no working system sandbox.
    commandSandboxConsent,
    // A command may use this Mac's ports, and with these it could call the local service as the person (115-2).
    privatePaths: () => installationCredentialFolders(home),
    mcpProgramFolders: mcpProgramFolders(home),
    budgets: options.prologue!.budgets ?? options.localHost.assistantStore?.().preferences.budgets(LOCAL_PERSON_ACTOR_ID),
    permissions: options.prologue!.permissions ?? permissions,
    folderAlone: workspace_id => options.localHost.assistantStore?.().dispatchSlots(LOCAL_PERSON_ACTOR_ID).aloneAt(workspace_id) !== undefined,
    // File, owner and background-job waits each recheck the authority of their own source.
    checks: hostConditionChecks(options, agentHost),
    // The person's language servers for the coding pack's `coding.find-symbol` (see the Home's language-servers.json), found on
    // the Host's search path the way every local program is (C-06).
    ...(codeServers === undefined ? {} : { codeIntelligence: { ...codeServers, findProgram: (name: string) => resolveLocalExecutable(name, hostSearchPathNow()) } }),
    reviewQueue: agentHost.reviews,
    actionTitle: ({ provider, capability_id }) => provider.kind === "system" ? SYSTEM_LIBRARY_WORDS[`${provider.provider_id}/${capability_id}`]?.title : undefined,
    roundCompleted: run => void memoryHostFor(options.localHost)?.learnFromPluginRound(run).catch(error => hostLog.warn("memory", "learning_not_queued", error)),
    unwoken: (what, id, error) => hostLog.warn("agent-host", "waiting_not_woken", error, { what, id }),
    // 75-A: a request whose provider sent no cost is estimated at the person's own price for that model, and only then.
    modelPrice: options.prologue!.modelPrice ?? modelPriceEstimator(home),
    app: { appId: PROLOGUE_APP_ID, appVersion: PRODUCT_VERSION },
  };
}

/** Connects continuation starts, turned-off plugin cleanup and open work checks once the Prologue runtime has started. */
export function wireStartedAgentRuntime(
  home: string,
  agentHost: AgentHost,
  works: AgentWorks,
  takers: DispatchTakers | undefined,
  worksNow: (plugin: { readonly plugin_id: string; readonly project_id: string }) => boolean | undefined,
  closingSignal: AbortSignal,
): void {
  // A plugin's session that may go on is its plugin's to start, woken for it (S-continuation-start).
  agentContinuationStarts(agentHost).servePlugins(
    request => continuePluginRound(home, request, agentHost),
    ({ owner, project_id, runtime_id, session_id }) => {
      conversationsChanged(home, { plugin_id: owner.plugin_id, project_id });
      works.changedIn(project_id);
      agentHost.dispatches({ project_id, ...owner })?.held(session_id);
      // One that is off has nothing to tell of it.
      void agentHost.heldThere({ project_id, plugin_id: owner.plugin_id }, { runtime_id, session_id }).catch(() => undefined);
    },
  );
  const { outside } = agentHost;
  if (outside) void outside.attach().catch(error => { hostLog.warn("agent-host", "outside_part_not_settled", error); });
  if (takers) endPartsOfTurnedOff(home, agentHost, takers, worksNow, closingSignal);
  agentContinuationStarts(agentHost).through((request, start) => works.goOn(request, start));
  void works.lookAtTurnedOff();
}

/** The language of the plugin action this round starts in, read only for that installation's own running call (as `currentOriginalInput`). */
export function currentCallLocale(caller: HostPluginCaller | undefined) {
  const invocation = currentPluginInvocation();
  return invocation && "definition" in invocation && invocation.install_id === caller?.install_id ? invocation.caller.locale : undefined;
}

export function currentOriginalInput(caller: HostPluginCaller | undefined) {
  const invocation = currentPluginInvocation();
  return invocation && "definition" in invocation && invocation.install_id === caller?.install_id
    && invocation.caller.original_input?.install_id === caller.install_id
    && invocation.definition.capability_id === invocation.caller.original_input.action.capability_id
    ? structuredClone(invocation.caller.original_input) : undefined;
}

/** Whose words the plugin action that runs now carries for a supplement: the person's own that opened it, and those a page wrote for them. */
export function suppliedWords(caller: HostPluginCaller | undefined): SuppliedWords {
  const original = currentOriginalInput(caller), handed = executorDelivery(caller);
  return { ...(original ? { offered: { ...original, delivery: handed?.supplement } } : {}), ...(handed?.relayed ? { relayed: handed.relayed } : {}) };
}

const hostRevocations = new WeakMap<AbortSignal, AbortSignal>();

/**
 * How the stop of a round's plugin reaches the round (C-09): a disable, an uninstall or a lost grant while the Host runs cancels it at
 * once. The Host's own close stops every plugin before the Agent runtime, whose shutdown parks a round waiting on an answerable question
 * (prologue-recovery); that stop is not a revocation and does not cancel the round. Dispatch stays refused either way (`assertBeforeDispatch`).
 * One derived signal per caller, so the rounds and reads of a long-lived installation add no listeners.
 */
export function revokedUnlessHostClosing(signal: AbortSignal, localHost: Pick<HostProjects, "lifecycle">): AbortSignal {
  let revoked = hostRevocations.get(signal);
  if (!revoked) {
    const controller = new AbortController();
    const follow = () => { if (localHost.lifecycle && localHost.lifecycle() !== "running") return; controller.abort(signal.reason); };
    if (signal.aborted) follow(); else signal.addEventListener("abort", follow, { once: true });
    hostRevocations.set(signal, revoked = controller.signal);
  }
  return revoked;
}

/**
 * Who starts a round of a plugin's conversation, which says whether it may use the side panel: the person's own action, who is then there to
 * watch; or a job of the plugin's, whatever its name, which gets the panel only as the platform has that session go on (`roundPanel`). Nobody
 * for an Agent's call, or a start outside every action and job. The Assistant's own rounds are asked about by
 * `roundGetsSidePanel`.
 */
export function startedBy(invocation: { readonly job: string } | { readonly definition: unknown; readonly caller: ActionCallContext } | undefined): "person" | "job" | undefined {
  if (!invocation) return undefined;
  if ("job" in invocation) return "job";
  return isDirectHuman(invocation.caller) ? "person" : undefined;
}

/**
 * Whether nobody is there where a plugin has a round start: on a schedule, in its own job, outside every call, or in a call that neither the person nor an AI
 * makes. What an AI starts is as the round behind it was, which comes with the work (`setOffByItself`).
 */
export function nobodyThere(invocation: Parameters<typeof startedBy>[0]): boolean {
  if (!invocation || "job" in invocation) return true;
  const { caller } = invocation;
  return caller.principal.kind !== "human" && caller.audience !== "agent" && setOffByPluginPage(caller) === undefined;
}

/** Inherits page, selection, open object and work subject from the starting action call (never a background job) merged with explicit round context. */
export function resolveTurnContextStarter(
  outer: PluginContextReader | undefined,
  explicit: TurnContextStarter | undefined,
): TurnContextStarter | undefined {
  const page = explicit?.page ?? outer?.page;
  const selection = explicit?.selection ?? outer?.selection;
  const object = explicit?.object ?? outer?.object;
  const work_subject = explicit?.work_subject !== undefined
    ? explicit.work_subject
    : outer?.work
      ? async (reader: string) => (await outer.work!({}, reader))?.subject ?? null
      : undefined;
  if (!page && !selection && !object && work_subject === undefined) return undefined;
  return {
    ...(page ? { page } : {}),
    ...(selection ? { selection } : {}),
    ...(object ? { object } : {}),
    ...(work_subject !== undefined ? { work_subject } : {}),
  };
}

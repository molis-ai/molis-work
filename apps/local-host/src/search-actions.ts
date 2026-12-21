import { projectDeletedRegistrar } from "./project-deleted-hooks.js";
import { ActionError, bindActionHandler, isSearchEntriesSource, isSubjectReader, type ActionCallContext, type ActionSubject, type ActionClient, type ActionHandlerBinding, type ActionProvider, type ActionRegistryPort, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { callerSees, type ActionSelection } from "@molis-ai/molis-work-kernel";
import { selectedActionClient, type HostActionClient } from "./local-host-types.js";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { SEARCH_PROVIDER_ID, prepareSearchFragmentOffers, searchActions } from "@molis-ai/molis-work-contracts/services/search";
import { SearchService, findReferenceCandidates, readReferences, type SearchAccess, openTextSearchIndex } from "@molis-ai/molis-work-service-search";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { SEARCH_OWNER } from "./project-deleted-owners.js";
import type { KnowledgeAccess } from "@molis-ai/molis-work-service-knowledge";
import { createKnowledgeHost, type KnowledgeHost } from "./knowledge-actions.js";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { runBackgroundWorkIn } from "./ui-locale-memory.js";
import { outsideWebSessionRequest } from "@molis-ai/molis-work-host-base";
import { pluginPagesFor } from "./plugin-page-authority.js";

/**
 * Host wiring for the system search (specs/archive/system-search §6): the index lives in this Home, indexing reads with the local
 * person's own access, and every caller reaches search through the shared directory with its own authority.
 * Search itself is in horizontal/search; nothing about any plugin is known here. Project knowledge rides on it (knowledge-actions.ts).
 */
interface SearchHostPorts {
  homeDirectory: string;
  sessionLifecycle?: import("./knowledge-actions.js").KnowledgeHostPorts["sessionLifecycle"];
  registry: ActionRegistryPort;
  refusedActions(caller: ActionCallContext, project: LocalHostProjectReference, select: ActionSelection): readonly (ActionView & { availability: { available: false } })[];
  /** The open project behind a caller, or undefined when it is not open (or the caller has none). */
  project(projectId: string): LocalHostProjectReference | undefined;
  /** Open project eligible for background search/knowledge catch-up (excludes partitions opened only for a single due wakeup). */
  backgroundProject?(projectId: string): LocalHostProjectReference | undefined;
  projectClient(reference: LocalHostProjectReference): HostActionClient;
  homeClient(): HostActionClient;
  /** The local person's trusted context over one scope, as the Web uses it. */
  ownerContext(reference: LocalHostProjectReference | undefined): Promise<ActionCallContext>;
  /** Project ids still in this Home's catalog; null until the catalog is configured. */
  knownProjects(): Promise<readonly string[] | null>;
  /** This Home's catalog of projects by name (the person's ⌘K across projects); empty until the catalog is configured. */
  catalogProjects?(): Promise<readonly { project_id: string; title: string }[]>;
  /** Open the personal space when it exists (never creates it), so the person finds its content from any project. */
  openPersonalSpace?(): Promise<LocalHostProjectReference | undefined>;
  onError?(error: unknown, where: string): void;
}

export interface SearchHost {
  readonly service: SearchService;
  /** A system source without a plugin refresh frame changed, such as the artifact journal. */
  changed(providerId: string, projectId: string | null, revision?: string): void;
  /** Drop indexed entries for a provider immediately when its read scope may have narrowed, then refresh in the background. */
  clearProvider(providerId: string, projectId: string | null): void;
  /** A provider was registered or withdrawn: install, enable, upgrade, disable, uninstall. */
  providerChanged(provider: Pick<ActionProvider, "provider_id" | "project_id">): void;
  /** Cancel pending background refresh work when a project closes or sleeps. */
  projectClosed(projectId: string): void;
  projectDeleted(projectId: string): void;
  /**
   * Whether each object a person picked for a reference answer is still one they may use in that project (of an allowed
   * kind, read from its owner with their authority just now), in order. False for a project that is not open.
   */
  confirmReferences(projectId: string, picked: readonly ActionSubject[], kinds?: readonly string[]): Promise<boolean[]>;
  /** The same read, giving each object's label and revision as its owner has it (null where `confirmReferences` says false). */
  readReferences(projectId: string, picked: readonly ActionSubject[], kinds?: readonly string[]): Promise<({ label: string; revision: string } | null)[]>;
  /** How many pieces of project knowledge a caller whose directory is `views` would see listed (specs/project-knowledge PMAT-33). */
  knowledgeTally(projectId: string, views: readonly ActionView[]): { total: number; sources: Array<{ plugin_title: string; count: number }> };
  knowledgeCatalog(projectId: string, views: readonly ActionView[], words: string, access: KnowledgeAccess): ReturnType<KnowledgeHost["catalog"]>;
  /** Resolves once the project's knowledge has nothing pending: no organize timer, catch-up or organizing pass (`KnowledgeHost.settled`). */
  knowledgeSettled(projectId: string): Promise<void>;
  close(): Promise<void>;
}

export function createSearchHost(ports: SearchHostPorts): SearchHost {
  const index = openTextSearchIndex({ homeDirectory: ports.homeDirectory });
  const clientFor = (caller: ActionCallContext): HostActionClient => {
    if (!caller.project_id) return ports.homeClient();
    const reference = ports.project(caller.project_id);
    if (!reference) throw new ActionError("actions.scope_mismatch", "Missing project runtime for search", { text_key: "common.error.forbidden" });
    return ports.projectClient(reference);
  };
  const searchClient = (client: HostActionClient): ActionClient => selectedActionClient(client, ({ action }) => isSearchEntriesSource(action) || isSubjectReader(action));
  const backgroundProject = ports.backgroundProject ?? ports.project;
  const service = new SearchService({
    index,
    disabledSources: caller => {
      const project = caller.project_id && ports.project(caller.project_id);
      if (!project) return [];
      const visible = callerSees(caller);
      return ports.refusedActions(caller, project, (definition, provider) =>
        isSearchEntriesSource(definition.action) && visible({ ...definition, action_provider: provider }));
    },
    background: refresh => outsidePluginAction(() => outsideWebSessionRequest(() => runBackgroundWorkIn(ports.homeDirectory, refresh))),
    canBackgroundRefresh: projectId => projectId === null || Boolean(backgroundProject(projectId)),
    indexer: async projectId => {
      // null is Home-level content (Shelf and the other Home modules), read through the Home itself; every partition, the personal space included, opens below.
      if (projectId === null) return { client: searchClient(ports.homeClient()), caller: await ports.ownerContext(undefined) };
      const reference = ports.project(projectId) ?? (projectId === PERSONAL_SPACE_PROJECT_ID ? await ports.openPersonalSpace?.() : undefined);
      if (!reference) throw new ActionError("search.project_closed", "Cannot update search while project is closed", { text_key: "workbench.search.error.project-closed" });
      return { client: searchClient(ports.projectClient(reference)), caller: await ports.ownerContext(reference) };
    },
    knownProjects: () => ports.knownProjects(),
    personalSpace: PERSONAL_SPACE_PROJECT_ID,
    // A keystroke searches what is open; a sleeping or due-woken partition is named as not searched, never woken for it.
    projects: async () => (await ports.catalogProjects?.() ?? []).map(project => ({ ...project, open: Boolean(backgroundProject(project.project_id)) })),
    ...(ports.onError ? { onError: ports.onError } : {}),
  });
  const access = (caller: ActionCallContext): SearchAccess => ({ client: searchClient(clientFor(caller)), caller });
  const handlers: ActionHandlerBinding[] = [
    bindActionHandler(searchActions.fragmentOffers, input => ({ offers: prepareSearchFragmentOffers(input) })),
    bindActionHandler(searchActions.query, (input, caller) => service.query(access(caller), input)),
    bindActionHandler(searchActions.references, (input, caller) => findReferenceCandidates(service, access(caller), input)),
    bindActionHandler(searchActions.open, (input, caller) => service.open(access(caller), input)),
    bindActionHandler(searchActions.status, (input, caller) => service.status(access(caller), input)),
    bindActionHandler(searchActions.rebuild, (input, caller) => service.rebuild(access(caller), input)),
  ];
  // Project knowledge reads through this search, so it is registered and withdrawn with it (specs/project-knowledge).
  const ownerContext = async (projectId: string) => {
    const reference = ports.project(projectId);
    if (!reference) throw new ActionError("actions.scope_mismatch", "Missing project runtime for material search", { text_key: "common.error.forbidden" });
    return ports.ownerContext(reference);
  };
  const knowledge = createKnowledgeHost({ homeDirectory: ports.homeDirectory, index, clientFor, ownerContext, backgroundReady: projectId => Boolean(backgroundProject(projectId)), sessionLifecycle: ports.sessionLifecycle,
    search: { query: (access, input) => service.query({ ...access, client: searchClient(access.client) }, input), indexedCatalog: access => service.indexedCatalog(access) },
    ...(ports.onError ? { onError: ports.onError } : {}) });
  const disposers = [{ provider: { provider_id: SEARCH_PROVIDER_ID, title: "搜索", title_text: { owner: "workbench", key: "workbench.provider.search" }, kind: "system" as const }, definitions: Object.values(searchActions), handlers },
    knowledge.registration].map(registration => ports.registry.registerProvider(registration));
  let closed = false;
  // A deleted project's entries leave the index with it; the index is derived, so this needs no label in the dialog.
  const disposeProjectOwner = projectDeletedRegistrar(ports.homeDirectory).register({ ...SEARCH_OWNER, alive: () => !closed, clear: projectId => { service.removeProject(projectId); knowledge.projectDeleted(projectId); } });
  const read = async (projectId: string, picked: readonly ActionSubject[], kinds?: readonly string[]) => {
    const reference = ports.project(projectId);
    if (!reference) return picked.map(() => null);
    return readReferences({ client: searchClient(ports.projectClient(reference)), caller: await ports.ownerContext(reference) }, picked, kinds);
  };
  const sourceChanged = (providerId: string, projectId: string | null, revision?: string) => {
    service.markChanged(providerId, projectId, revision);
    knowledge.changed(projectId);
  };
  const pages = pluginPagesFor(ports.homeDirectory);
  // The index hears a change as its owner raises it, so the next query after the command that changed a source sees it.
  const stopRefresh = pages.events.raised(({ owner, topics, revision }) => {
    if (topics.includes("search")) sourceChanged(owner.provider_id, owner.partition_id, revision);
  });
  return {
    service,
    changed: sourceChanged,
    clearProvider: (providerId, projectId) => { service.clearProvider(providerId, projectId); knowledge.changed(projectId); },
    providerChanged: provider => service.markRegistration(provider.provider_id, provider.project_id ?? null),
    projectClosed: projectId => { knowledge.projectClosed(projectId); },
    projectDeleted: projectId => { service.removeProject(projectId); knowledge.projectDeleted(projectId); },
    confirmReferences: async (projectId, picked, kinds) => (await read(projectId, picked, kinds)).map(found => found !== null),
    readReferences: (projectId, picked, kinds) => read(projectId, picked, kinds),
    knowledgeTally: (projectId, views) => knowledge.tally(projectId, views),
    knowledgeCatalog: (projectId, views, words, access) => knowledge.catalog(projectId, views, words, access),
    knowledgeSettled: projectId => knowledge.settled(projectId),
    close: async () => { closed = true; disposeProjectOwner(); stopRefresh(); for (const dispose of disposers) dispose(); await knowledge.close(); await service.close(); index.close(); },
  };
}

import type { IncomingMessage, ServerResponse } from "node:http";
import {
  ActionError, bindActionHandler, isSearchEntriesSource, isSubjectReader,
  type ActionCallContext, type ActionClient, type ActionHandlerBinding, type ActionProvider,
  type ActionRegistryPort, type ActionSubject, type ActionView, type BoundActionClient,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import {
  SEARCH_PROVIDER_ID, prepareSearchFragmentOffers, searchActions,
  type SearchOpenRequest, type SearchQueryRequest, type SearchReferencesRequest, type SearchScope,
} from "@molis-ai/molis-work-contracts/services/search";
import { callerSees, type ActionSelection } from "@molis-ai/molis-work-kernel";
import { outsidePluginAction } from "@molis-ai/molis-work-plugin-runtime";
import { localizeActionErrorResponse, outsideWebSessionRequest } from "@molis-ai/molis-work-host-base";
import type { KnowledgeAccess } from "@molis-ai/molis-work-service-knowledge";
import { SearchService, findReferenceCandidates, openTextSearchIndex, readReferences, type SearchAccess } from "@molis-ai/molis-work-service-search";
import { createKnowledgeHost, type KnowledgeHost, type KnowledgeHostPorts } from "./knowledge-actions.js";
import { selectedActionClient, type HostActionClient } from "./local-host-project-line.js";
import { PERSONAL_SPACE_PROJECT_ID } from "./personal-space.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { runBackgroundWorkIn } from "./product-home.js";
import { projectDeletedRegistrar } from "./project-deleted-hooks.js";
import { SEARCH_OWNER } from "./project-deletion-service.js";
import { responseAbortSignal } from "./web-entry-actions.js";
import { readLocalWebBody as readBody, sendLocalWebJson as sendJson, writeLocalJson } from "./web-http.js";

// ---- System search & knowledge host ----

interface SearchHostPorts {
  homeDirectory: string;
  sessionLifecycle?: KnowledgeHostPorts["sessionLifecycle"];
  registry: ActionRegistryPort;
  refusedActions(caller: ActionCallContext, project: LocalHostProjectReference, select: ActionSelection): readonly (ActionView & { availability: { available: false } })[];
  project(projectId: string): LocalHostProjectReference | undefined;
  backgroundProject?(projectId: string): LocalHostProjectReference | undefined;
  projectClient(reference: LocalHostProjectReference): HostActionClient;
  homeClient(): HostActionClient;
  ownerContext(reference: LocalHostProjectReference | undefined): Promise<ActionCallContext>;
  knownProjects(): Promise<readonly string[] | null>;
  catalogProjects?(): Promise<readonly { project_id: string; title: string }[]>;
  openPersonalSpace?(): Promise<LocalHostProjectReference | undefined>;
  /** Which pieces of an open project are the same content as this one; nothing is while it is closed. */
  sameContent?: KnowledgeHostPorts["sameContent"];
  onError?(error: unknown, where: string): void;
}

export interface SearchHost {
  readonly service: SearchService;
  changed(providerId: string, projectId: string | null, revision?: string): void;
  clearProvider(providerId: string, projectId: string | null): void;
  providerChanged(provider: Pick<ActionProvider, "provider_id" | "project_id">): void;
  projectClosed(projectId: string): void;
  projectDeleted(projectId: string): void;
  confirmReferences(projectId: string, picked: readonly ActionSubject[], kinds?: readonly string[]): Promise<boolean[]>;
  readReferences(projectId: string, picked: readonly ActionSubject[], kinds?: readonly string[]): Promise<({ label: string; revision: string } | null)[]>;
  knowledgeTally(projectId: string, views: readonly ActionView[]): { total: number; sources: Array<{ plugin_title: string; count: number }> };
  knowledgeCatalog(projectId: string, views: readonly ActionView[], words: string, access: KnowledgeAccess): ReturnType<KnowledgeHost["catalog"]>;
  knowledgeSettled(projectId: string): Promise<void>;
  aiReading: KnowledgeHost["aiReading"];
  keptFromAi: KnowledgeHost["keptFromAi"];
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
      if (projectId === null) return { client: searchClient(ports.homeClient()), caller: await ports.ownerContext(undefined) };
      const reference = ports.project(projectId) ?? (projectId === PERSONAL_SPACE_PROJECT_ID ? await ports.openPersonalSpace?.() : undefined);
      if (!reference) throw new ActionError("search.project_closed", "Cannot update search while project is closed", { text_key: "workbench.search.error.project-closed" });
      return { client: searchClient(ports.projectClient(reference)), caller: await ports.ownerContext(reference) };
    },
    knownProjects: () => ports.knownProjects(),
    personalSpace: PERSONAL_SPACE_PROJECT_ID,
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
  const ownerContext = async (projectId: string) => {
    const reference = ports.project(projectId);
    if (!reference) throw new ActionError("actions.scope_mismatch", "Missing project runtime for material search", { text_key: "common.error.forbidden" });
    return ports.ownerContext(reference);
  };
  const knowledge = createKnowledgeHost({
    homeDirectory: ports.homeDirectory, index, clientFor, ownerContext,
    backgroundReady: projectId => Boolean(backgroundProject(projectId)),
    sessionLifecycle: ports.sessionLifecycle,
    search: { query: (queryAccess, input) => service.query({ ...queryAccess, client: searchClient(queryAccess.client) }, input),
      refresh: (refreshAccess, input) => service.refresh({ ...refreshAccess, client: searchClient(refreshAccess.client) }, input), indexedCatalog: queryAccess => service.indexedCatalog(queryAccess) },
    ...(ports.sameContent ? { sameContent: ports.sameContent } : {}), ...(ports.onError ? { onError: ports.onError } : {}),
  });
  const disposers = [{ provider: { provider_id: SEARCH_PROVIDER_ID, title: "搜索", title_text: { owner: "workbench", key: "workbench.provider.search" }, kind: "system" as const }, definitions: Object.values(searchActions), handlers },
    knowledge.registration].map(registration => ports.registry.registerProvider(registration));
  let closed = false;
  const projectDeleted = (projectId: string) => { service.removeProject(projectId); knowledge.projectDeleted(projectId); };
  const disposeProjectOwner = projectDeletedRegistrar(ports.homeDirectory).register({ ...SEARCH_OWNER, alive: () => !closed, clear: projectDeleted });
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
  const stopRefresh = pages.events.raised(({ owner, topics, revision }) => {
    if (topics.includes("search")) sourceChanged(owner.provider_id, owner.partition_id, revision);
  });
  return {
    service,
    changed: sourceChanged,
    clearProvider: (providerId, projectId) => { service.clearProvider(providerId, projectId); knowledge.changed(projectId); },
    providerChanged: provider => service.markRegistration(provider.provider_id, provider.project_id ?? null),
    projectClosed: projectId => { knowledge.projectClosed(projectId); },
    projectDeleted,
    confirmReferences: async (projectId, picked, kinds) => (await read(projectId, picked, kinds)).map(found => found !== null),
    readReferences: (projectId, picked, kinds) => read(projectId, picked, kinds),
    knowledgeTally: (projectId, views) => knowledge.tally(projectId, views),
    knowledgeCatalog: (projectId, views, words, catalogAccess) => knowledge.catalog(projectId, views, words, catalogAccess),
    knowledgeSettled: projectId => knowledge.settled(projectId),
    aiReading: (caller, definition, input) => knowledge.aiReading(caller, definition, input),
    keptFromAi: (projectId, subject) => knowledge.keptFromAi(projectId, subject),
    close: async () => { closed = true; disposeProjectOwner(); stopRefresh(); for (const dispose of disposers) dispose(); await knowledge.close(); await service.close(); index.close(); },
  };
}

// ---- Search HTTP routes ----

export async function handleSearchHttp(request: IncomingMessage, response: ServerResponse, url: URL, actions: (signal: AbortSignal) => BoundActionClient): Promise<boolean> {
  const routes: Record<string, "query" | "open" | "status" | "references"> = { "/api/search/query": "query", "/api/search/open": "open", "/api/search/status": "status", "/api/search/references": "references" };
  const route = routes[url.pathname];
  if (!route) return false;
  if (request.method !== (route === "status" ? "GET" : "POST")) { sendJson(response, 405, { error: "Method not allowed" }); return true; }
  try {
    const client = actions(responseAbortSignal(response));
    if (route === "status") {
      const scope = url.searchParams.get("scope");
      sendJson(response, 200, await client.invoke(searchActions.status, scope ? { scope: scope as SearchScope } : {}));
    } else if (route === "references") {
      const { kinds, query, limit } = await readBody(request);
      sendJson(response, 200, await client.invoke(searchActions.references, { kinds, query, ...(limit === undefined ? {} : { limit }) } as SearchReferencesRequest));
    } else if (route === "open") {
      sendJson(response, 200, await client.invoke(searchActions.open, await readBody(request) as unknown as SearchOpenRequest));
    } else {
      sendJson(response, 200, await client.invoke(searchActions.query, await readBody(request) as unknown as SearchQueryRequest));
    }
  } catch (error) {
    const failure = localizeActionErrorResponse(error);
    if (!response.destroyed) writeLocalJson(response, failure.status, failure.body);
  }
  return true;
}

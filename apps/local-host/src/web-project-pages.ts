import { installedRecord } from "@molis-ai/molis-work-plugin-runtime";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { assistantMethod, assistantCanStop, ASSISTANT_INSTALL_ID, ASSISTANT_PLUGIN_ID, type AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import { hostMethodInstallId } from "./agent-definitions/host-methods.js";
import { characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import { blueprintActions } from "@molis-ai/molis-work-contracts/services/blueprints";
import { arrangedSpace } from "./arrangement-host.js";
import { homeAssistant } from "./assistant/assistant-http.js";
import { currentLocale } from "./web-locale.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID, type ActionClientControl, type ActionDefinition, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { PLUGIN_ROUTE_OWNER_HEADER } from "@molis-ai/molis-work-contracts/platform/ui";
import { placementActions, type PlacedObject } from "@molis-ai/molis-work-contracts/services/placement";
import { SESSIONS_HISTORY_PERMISSION, SESSIONS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/sessions";
import { captureWebSessionAuthority, hostLog, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { readStorageSpace } from "@molis-ai/molis-work-storage";
import { directoryEntryEnabled } from "@molis-ai/molis-work-ui-host";
import { sessionReviewModel } from "./context-onboarding-session-review.js";
import { connectorLoginReady, listConnectorConnectionViews } from "@molis-ai/molis-work-service-connectors";
import { draftPartition, verifySessionReview } from "./context-onboarding-adopt.js";
import { contextOnboardingActions, contextOnboardingDoor, contextReferenceText, readContextJourney, sameSessionReview, type ArrangementMessage, type ContextOnboardingEntry, type ContextOnboardingPorts } from "./context-onboarding-service.js";
import { sessionReadRefusal } from "./context-onboarding-sources.js";
import { contextFailure, presentContextJourney, withContextJourneys, type ContextJourney } from "./context-onboarding-store.js";
import { pickedDirectory, pickLocalDirectory } from "./directory-picker.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { sameInstalledRelease } from "./installed-stage-identity.js";
import { homeIntegrationRegistry } from "./integration-registry.js";
import { bindLocalWebAction, bindLocalWebActions, bindLocalWebProjectAiActions } from "./local-web-actions.js";
import { readNativePluginJsonBody } from "./native-plugin-http.js";
import { onboardingTakers, type OnboardingMaterialKind } from "./onboarding.js";
import { dismissMolisWorkOnboarding, molisWorkOnboardingStatus } from "./onboarding.js";
import { partitionUiDirectory, type ProjectPageRoute } from "./shelf-part-http.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { mergePluginDirectories, pagePluginDirectory } from "./plugin-directory.js";
import type { DirectorySelection } from "./plugin-directory-service.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { homeHasRows, pageHeaders, projectPageBegun } from "./project-opening.js";
import { resolveConfiguredHome } from "./product-home.js";
import type { LocalProjectDatabase } from "./project-database-schema.js";
import { pinnedProjectGuidanceRead, projectGuidanceEntries } from "./project-guidance-actions.js";
import type { HostActionClients, HostHomeParts, HostPersonEntry } from "./project-host-ports.js";
import { installedPluginEntries } from "./project-plugin-http.js";
import { stageErrorsOf } from "./project-plugin-stages.js";
import { ensureProjectPlugins, type ProjectPluginPorts } from "./project-plugins.js";
import { responseAbortSignal } from "./web-entry-actions.js";
import { visibleProjects } from "./team-project-scope.js";
import { readLocalWebBody as readBody, requestAbortSignal, sendLocalWebJson as sendJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import { projectSettingForms } from "./web-plugin-settings.js";
import { PROJECT_SETTINGS_SECTIONS, type LocalWebCatalogRunner } from "./web-project-settings.js";
import type { MolisWorkWebView, WebViewOptions } from "./web-routing.js";
import type { createLocalHostWorkbenchRenderer } from "./workbench-renderer.js";

const noInstalledEntries = (error: unknown): [] => { hostLog.warn("plugins", "installed_stages_unavailable", error); return []; };

interface StageRouteError {
  readonly status: number;
  readonly code?: string;
}

function sendStageRefusal(response: ServerResponse, failure: StageRouteError): void {
  sendLocalWebRefusal(response, failure.status === 404
    ? new ActionError(failure.code ?? "actions.missing", "Stage content not found", { kind: "not_found", text_key: "workbench.web.error.content-missing" })
    : new ActionError(failure.code ?? "actions.input_invalid", "Invalid stage request", { kind: "invalid", text_key: "common.error.invalid" }));
}

interface StageRoutePayload {
  readonly route_error?: StageRouteError;
}

function asStagePayload(value: unknown): StageRoutePayload | null {
  return isRecord(value) ? value as StageRoutePayload : null;
}

/** The later view may reflect a membership change since the URL was matched. */
function pageStillShown(match: ProjectPageRoute, view: MolisWorkWebView) {
  match.owner.assertCurrent();
  return directoryEntryEnabled(match.directoryEntry, new Set(view.shown_plugins ?? []));
}

function redirectProjectRules(response: ServerResponse, projectId: string): true {
  const query = new URLSearchParams({ view: "project-rules", project: projectId });
  response.writeHead(302, { location: `/settings/authorizations?${query}`, "cache-control": "no-store" });
  response.end();
  return true;
}

function projectSettingsRequirements(homeDirectory: string | undefined, projectId: string, withCatalog: LocalWebCatalogRunner) {
  return withCatalog({ homeDirectory }, catalog => catalog.projectPluginRequirements(projectId).map(({ plugin_id, installed }) => ({ plugin_id, installed })));
}

async function withProjectPluginSurfaces(view: MolisWorkWebView, input: {
  store: LocalProjectDatabase; projectId: string; homeDirectory: string | undefined;
  configuration: { readonly plugins: readonly string[] };
  pluginServices: Pick<ProjectPluginPorts, "dependencyCheck" | "actions" | "homeDirectory" | "artifacts" | "processItems" | "servicePermits" | "recordBuildMemberPermissions">;
  match: ProjectPageRoute | null;
}): Promise<MolisWorkWebView> {
  const { store, homeDirectory, pluginServices } = input;
  const surfacePorts = { ...pluginServices, store, projectId: input.projectId, actorId: LOCAL_PERSON_ACTOR_ID, routePrefix: view.route_prefix };
  // The stages themselves were placed with the view (`readRuntimeStageData`), every plugin's the one way; here only the running directory.
  const directory = partitionUiDirectory(await ensureProjectPlugins(surfacePorts), homeDirectory);
  const installed = await installedPluginEntries({ ...surfacePorts, homeDirectory }).catch(noInstalledEntries);
  const owner = input.match?.owner;
  if (owner?.packaged && !installed.some(item => !item.unavailable && item.directory.plugin_id === owner.entry.manifest.plugin_uuid)) {
    throw new ActionError("actions.provider_changed", "Original plugin stage replaced", { text_key: "workbench.installed.error.reopen" });
  }
  const forms = await projectSettingForms(store, input.projectId, view.shown_plugins ?? input.configuration.plugins, homeDirectory);
  // One card a plugin: the package host's says what is wrong with the installation (a damaged, withdrawn or unreadable package), so it
  // stands in for the placeholder its stage would get.
  const packageCards = installed.flatMap(item => item.unavailable ? [item.unavailable] : []), carded = new Set(packageCards.map(stage => stage.surface));
  return { ...view, ...(forms.length ? { dynamic_plugin_settings: forms } : {}),
    unavailable_plugin_stages: [...(view.unavailable_plugin_stages ?? []).filter(stage => !carded.has(stage.surface)), ...packageCards],
    plugin_directory: mergePluginDirectories(installed.map(item => item.directory), directory, view.plugin_directory ?? [], pagePluginDirectory(homeDirectory)) };
}

/** Platform project page and project settings HTTP dispatcher; imports no plugin package (PEQ-03). */
export function createLocalProjectPagesHttp(ports: {
  withCatalog: LocalWebCatalogRunner;
  renderer: Pick<ReturnType<typeof createLocalHostWorkbenchRenderer>, "renderMolisWorkProjectSettingsHub" | "renderMolisWorkWeb">;
  pageCsp: string;
}) {
  const { withCatalog: withMolisWorkProjectCatalog, pageCsp: PAGE_CSP } = ports;
  const { renderMolisWorkProjectSettingsHub, renderMolisWorkWeb } = ports.renderer;

  async function settings(request: IncomingMessage, response: ServerResponse, url: URL,
    readWebView: () => MolisWorkWebView | Promise<MolisWorkWebView>, controlToken: string, actions: BoundActionClient,
    homeDirectory?: string,
  ): Promise<boolean> {
    const open = PROJECT_SETTINGS_SECTIONS.get(url.pathname) ?? null;
    if (request.method === "GET" && open) {
      const view = await readWebView();
      if (!view.project) {
        sendLocalWebRefusal(response, new ActionError("actions.missing", "Project not found", { text_key: "workbench.request.that-molis-work-project-was-not-found" }));
        return true;
      }
      const embed = url.searchParams.get("embed") === "1";
      if (open === "rules") return redirectProjectRules(response, view.project.project_id);
      let guidance;
      if (open === "guidance") {
        try { guidance = await actions.invoke(pinnedProjectGuidanceRead, {}); }
        catch (error) { sendLocalWebRefusal(response, error); return true; }
      }
      const html = renderMolisWorkProjectSettingsHub(
        { ...view, project: { ...view.project, plugin_requirements: await projectSettingsRequirements(homeDirectory, view.project.project_id, withMolisWorkProjectCatalog) } },
        guidance, controlToken, open, embed ? open : null,
      );
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": PAGE_CSP, "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
      response.end(html);
      return true;
    }
    return false;
  }

  async function page(request: IncomingMessage, response: ServerResponse, url: URL, readMatch: () => Promise<ProjectPageRoute | null>, options: WebViewOptions,
    homeDirectory: string | undefined, readWebView: (match: ProjectPageRoute | null) => MolisWorkWebView | Promise<MolisWorkWebView>, controlToken: string,
    store?: LocalProjectDatabase,
    pluginServices?: Pick<ProjectPluginPorts, "dependencyCheck" | "actions" | "homeDirectory" | "artifacts" | "processItems" | "servicePermits" | "recordBuildMemberPermissions">,
  ): Promise<boolean> {
    if (request.method !== "GET") return false;
    const match = await readMatch();
    const isRoot = url.pathname === "/";
    if (!isRoot && !match) return false;
    if (!isRoot && match) response.setHeader(PLUGIN_ROUTE_OWNER_HEADER, match.plugin_id);
    if (match?.rejected) { sendLocalWebRefusal(response, new ActionError("actions.missing", "Page not found", { text_key: "workbench.project-navigation.page-not-found" })); return true; }
    const eventCursor = homeDirectory ? await pluginPagesFor(homeDirectory).events.settledCursor(options.projectId ?? null) : undefined;
    let view = await readWebView(match);
    if (!isRoot && match) {
      if (!pageStillShown(match, view)) {
        sendLocalWebRefusal(response, new ActionError("actions.missing", "Page not found", { text_key: "workbench.project-navigation.page-not-found" }));
        return true;
      }
      const stageError = stageErrorsOf(view)?.[match.plugin_id];
      if (stageError) {
        sendLocalWebRefusal(response, stageError);
        return true;
      }
      const routeError = asStagePayload(view.stage_data?.[match.plugin_id])?.route_error;
      if (routeError) {
        sendStageRefusal(response, routeError);
        return true;
      }
    }
    const projectConfiguration = options.project
      ? await withMolisWorkProjectCatalog({ homeDirectory }, catalog => catalog.projectPluginMembership(options.project!.project_id))
      : null;
    if (projectConfiguration) {
      view = { ...view, enabled_plugins: projectConfiguration.plugins,
        project: view.project && store ? { ...view.project, plugin_requirements: await projectSettingsRequirements(homeDirectory, view.project.project_id, withMolisWorkProjectCatalog) } : view.project };
    }
    if (store) {
      if (!pluginServices) throw new Error("Project plugin action service missing");
      view = await withProjectPluginSurfaces(view, { store, projectId: options.projectId, homeDirectory, configuration: projectConfiguration ?? { plugins: view.shown_plugins ?? [] }, pluginServices, match });
    }
    if (!isRoot && match && !view.page_stage) view = { ...view, initial_plugin: match.owner.entry.manifest.plugin_uuid };
    if (url.searchParams.has("openPlugin")) view = { ...view, initial_plugin: url.searchParams.get("openPlugin") || undefined };
    match?.owner.assertCurrent();
    if (homeDirectory && view.project) {
      const kind = readStorageSpace(homeDirectory)?.kind;
      view = { ...view, workbench_space: kind, ...(kind === "team" && view.project.project_id !== PERSONAL_SPACE_PROJECT_ID ? { team_composer_drafts: true } : {}) };
    }
    // The personal space's first card stands while the first run has not ended, and takes up the round the person left part-way.
    if (homeDirectory && view.project?.project_id === PERSONAL_SPACE_PROJECT_ID
      && molisWorkOnboardingStatus(homeDirectory, view.projects.filter(project => project.project_id !== PERSONAL_SPACE_PROJECT_ID).length).first_run_required)
      view = { ...view, first_run: { resume: withContextJourneys(homeDirectory, store => store.latestIncomplete()) } };
    view = { ...view, home_rows: homeHasRows(homeDirectory, view.project?.project_id) };
    const begun = projectPageBegun(response), html = renderMolisWorkWeb(view, controlToken, eventCursor, begun ? "opened" : "whole");
    match?.owner.assertCurrent();
    if (!begun) response.writeHead(200, pageHeaders(PAGE_CSP));
    response.end(html);
    return true;
  }

  return { settings, page };
}

/** Reads stay HTTP; each write is the person's call of its `onboarding.context.*` action through the page's door (B9). */
export function createContextOnboardingHttp(ports: ContextOnboardingPorts, host: HostActionClients & HostHomeParts, accountCurrent?: () => void) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, home: string): Promise<boolean> => {
    let signal: AbortSignal | undefined;
    // Only a write needs the request's signal; reads and non-onboarding routes do not attach a close listener.
    const as = (entry: Partial<ContextOnboardingEntry> = {}) => ({
      host,
      request: req,
      entry: { home, ports, ...entry },
      signal: signal ??= responseAbortSignal(res),
      ...(accountCurrent ? { assertCurrent: accountCurrent } : {}),
    });
    const prefix = "/api/onboarding/context";
    if (url.pathname !== prefix && !url.pathname.startsWith(prefix + "/")) return false;
    const publish = async (journey: ContextJourney) => {
      if (!journey.session_keys || !journey.session_revision || journey.phase === "complete") return journey;
      try {
        await verifySessionReview(home, journey, ports, undefined, accountCurrent);
        const latest = withContextJourneys(home, store => store.get(journey.id));
        if (sameSessionReview(latest, journey)) return journey;
        throw new ActionError("actions.conflict", "Session review superseded", { text_key: "workbench.sessions.organize-changed" });
      } catch (error) {
        // Revoked drafts and staged originals must not leak through readback or an idempotent command replay.
        return presentContextJourney({ id: journey.id, project_id: journey.project_id, existing: true, session_keys: journey.session_keys,
          updated_at: journey.updated_at, model: null, error: null, summary: null, sources: [], phase: "failed",
          failure: sessionReadRefusal(error, true) ?? contextFailure(error) });
      }
    };
    try {
      if (req.method === "GET" && url.pathname === prefix) {
        // The setup a conversation proposed for the project it is in, for that conversation's own panel: the space's one open proposal.
        if (url.searchParams.get("proposal") === "1") {
          accountCurrent?.();
          const projectId = url.searchParams.get("project");
          if (projectId) {
            const project = await ports.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(projectId));
            if (!visibleProjects(home, [project]).length) throw new ActionError("actions.missing", "Project not found", { text_key: "workbench.index.project-not-found" });
            accountCurrent?.();
          }
          const open = projectId ? withContextJourneys(home, store => store.arrangingIn(projectId)) : null;
          sendJson(res, 200, { open: open?.arrangement?.proposal ? { id: open.id, proposal: open.arrangement.proposal } : null });
          return true;
        }
        const model = await sessionReviewModel(home, ports.model);
        if (url.searchParams.get("sessions") === "1") {
          const projectId = url.searchParams.get("project");
          if (!projectId) throw new ActionError("actions.input_invalid", "Session review requires a project", { text_key: "workbench.sessions.error.project-required" });
          await ports.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(projectId));
          sendJson(res, 200, { ...withContextJourneys(home, store => store.sessionJourneys(projectId)),
            document_takers: namedTakers(ports, "documents"), ai_available: Boolean(model.completeText) });
          return true;
        }
        const mailboxes = await Promise.all((await homeIntegrationRegistry(home)).mailboxes().map(async driver => ({
          service_id: driver.service_id,
          title: driver.title,
          account_title: driver.account_title,
          configured: await connectorLoginReady(home, driver.service_id),
          connections: listConnectorConnectionViews(home, driver.service_id).filter(row => row.auth_method === "oauth" || row.auth_method === "token"),
        })));
        sendJson(res, 200, {
          mailboxes,
          model: model.runtimeLabel ?? null,
          ai_available: Boolean(model.completeText),
          resume: withContextJourneys(home, store => store.latestIncomplete(url.searchParams.get("project"))),
          // The plugins that draft and that keep documents, by name, only when there are several to choose from (contract-design §2.5).
          draft_takers: choiceTakers(ports, "drafts"),
          document_takers: choiceTakers(ports, "documents"),
          // Those that work in a code folder: a plan that opens one says where the code goes, and the person can choose a folder there.
          folder_takers: namedTakers(ports, "code_root"),
        });
        return true;
      }
      if (req.method === "POST" && url.pathname === prefix) {
        const input = await readNativePluginJsonBody(req);
        sendJson(res, 201, await publish(await contextOnboardingDoor.invoke(as(), contextOnboardingActions.create.definition, { id: String(input.id ?? ""), ...(typeof input.project_id === "string" ? { project_id: input.project_id } : {}) })));
        return true;
      }
      const match = url.pathname.match(/^\/api\/onboarding\/context\/([a-z0-9-]+)(?:\/(selection|start|say|adopt|draft|reopen|files|folder|secret|words|space)|\/text\/([0-9a-f]{64}))?$/u);
      if (!match) { sendLocalWebRefusal(res, new ActionError("actions.missing", "Unknown onboarding endpoint", { text_key: "common.error.endpoint-not-found" })); return true; }
      const id = match[1]!;
      // One chosen file per request, as the raw body (no size limit, user 2026-10-22); the selection names it by the digest returned.
      if (req.method === "POST" && match[2] === "files") sendJson(res, 201, await contextOnboardingDoor.invoke(as({ body: req }), contextOnboardingActions.stageFile.definition, { journey: id, path: url.searchParams.get("path") }));
      else if (req.method === "GET" && match[3]) {
        const text = await contextReferenceText(home, id, match[3]);
        let shown = 0, end = 0, chars = 0;
        for (const point of text) {
          if (++chars <= 200_000) { end += point.length; shown++; }
        }
        sendJson(res, 200, { text: text.slice(0, end), chars, shown });
      }
      else if (req.method === "GET" && !match[2]) {
        const journey = readScopedJourney(home, id, url.searchParams.get("project"));
        // A round for an existing project shows that project's name; the page cannot read the catalog itself.
        const project = journey.existing ? await ports.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(journey.project_id).display_name).catch(() => null) : null;
        sendJson(res, 200, { ...await publish(journey), ...(journey.existing ? { project_title: project } : {}) });
      }
      // The drafting plugin's words for the drafts this round shows (surface-composition §14.6): asked once the drafts are there, not on each poll.
      else if (req.method === "GET" && match[2] === "words") sendJson(res, 200, { surface_text: draftWords(home, readScopedJourney(home, id, url.searchParams.get("project")), host) });
      // What an existing project looks like now, for the page that arranges it: asked once, beside the round.
      else if (req.method === "GET" && match[2] === "space") {
        const journey = readScopedJourney(home, id, url.searchParams.get("project"));
        if (!journey.existing || !ports.space) throw new ActionError("actions.missing", "The round arranges no existing project", { text_key: "common.error.not-found" });
        sendJson(res, 200, await ports.space(home, journey.project_id));
      }
      else if (req.method === "POST" && match[2] === "folder") sendJson(res, 200, await contextOnboardingDoor.invoke(as(), contextOnboardingActions.codeFolder.definition, { journey: id }));
      else if (req.method === "POST" && match[2] === "reopen") sendJson(res, 200, await contextOnboardingDoor.invoke(as(), contextOnboardingActions.reopen.definition, { journey: id }));
      else if (req.method === "POST" && match[2] === "selection") sendJson(res, 200, await contextOnboardingDoor.invoke(as(), contextOnboardingActions.select.definition, { journey: id, body: await readNativePluginJsonBody(req, 72_000_000) }));
      else if (req.method === "POST" && match[2] === "start") sendJson(res, 202, await publish(await contextOnboardingDoor.invoke(as(), contextOnboardingActions.start.definition, { journey: id })));
      else if (req.method === "POST" && match[2] === "say") sendJson(res, 202, await contextOnboardingDoor.invoke(as(), contextOnboardingActions.say.definition, { journey: id, body: await readNativePluginJsonBody(req) as ArrangementMessage }));
      else if (req.method === "POST" && match[2] === "draft") sendJson(res, 200, await publish(await contextOnboardingDoor.invoke(as(), contextOnboardingActions.draft.definition, { journey: id, body: await readNativePluginJsonBody(req) })));
      else if (req.method === "POST" && match[2] === "adopt") sendJson(res, 200, await publish(await contextOnboardingDoor.invoke(as(), contextOnboardingActions.adopt.definition, { journey: id, body: await readNativePluginJsonBody(req) })));
      else if (req.method === "POST" && match[2] === "secret") sendJson(res, 200, await contextOnboardingDoor.invoke(as(), contextOnboardingActions.secret.definition, { journey: id, body: await readNativePluginJsonBody(req) }));
      else writeLocalJson(res, 405, { error: "Method not allowed" });
    } catch (error) {
      sendLocalWebRefusal(res, error);
    }
    return true;
  };
}

function readScopedJourney(home: string, id: string, expectedProject: string | null): ContextJourney {
  if (expectedProject !== null) {
    const current = withContextJourneys(home, store => store.get(id));
    if ((current.existing ? current.project_id : null) !== expectedProject) {
      throw new ActionError("actions.input_invalid", "Invalid onboarding request", { text_key: "workbench.context-onboarding.request-failed-try-again" });
    }
  }
  return readContextJourney(home, id, expectedProject ?? undefined);
}

const namedTakers = (ports: ContextOnboardingPorts, kind: OnboardingMaterialKind) => (ports.takers?.(kind) ?? []).map(({ plugin_id, name }) => ({ plugin_id, name }));
const choiceTakers = (ports: ContextOnboardingPorts, kind: OnboardingMaterialKind) => { const takers = namedTakers(ports, kind); return takers.length > 1 ? takers : []; };

/** One grant for the keys the drafts name, from the exact running installation of the plugin that drafted them; none when it is not running or changed. */
function draftWords(home: string, journey: ContextJourney, host: HostActionClients & HostHomeParts): { ref: string; owner: string; positions: string[]; partition_id?: string | null }[] {
  const owner = journey.drafts?.plugin_id, keys = new Set<string>();
  for (const batch of journey.drafts?.batches ?? []) {
    for (const ref of batch.snapshot?.notes ?? []) if ("key" in ref && typeof ref.key === "string") keys.add(ref.key);
    for (const candidate of batch.snapshot?.candidates ?? []) {
      for (const ref of [candidate.label.text, ...candidate.meta]) if ("key" in ref && typeof ref.key === "string") keys.add(ref.key);
    }
  }
  if (!owner || !keys.size) return [];
  const partitionId = draftPartition(journey);
  const partitionPlatform = existingPartitionPluginHost(home)?.platform(owner, partitionId);
  const record = partitionPlatform
    ? installedRecord(partitionPlatform.installRecords.list(), owner)
    : host.shelf?.installation(owner);
  const sourceProjectId = partitionPlatform ? partitionId : null;
  if (!record || record.plugin_id !== owner || record.state !== "running") return [];
  const drafted = journey.drafts;
  if (drafted?.install_id && drafted.installation_generation && drafted.manifest_digest
    && !sameInstalledRelease({ install_id: drafted.install_id, installation_generation: drafted.installation_generation, manifest_digest: drafted.manifest_digest }, record)) {
    return [];
  }
  const ref = pluginPagesFor(home).grantText(null, { plugin_id: owner, project_id: sourceProjectId, actor_id: LOCAL_PERSON_ACTOR_ID, install_id: record.install_id,
    installation_generation: record.installation_generation }, keys, () => {
    const now = partitionPlatform
      ? existingPartitionPluginHost(home)?.platform(owner, partitionId)?.installRecords.get(record.install_id)
      : host.shelf?.installation(record.install_id);
    if (now?.state !== "running" || now.plugin_id !== owner || !sameInstalledRelease(record, now)) throw new ActionError("actions.forbidden", "the source of the draft words changed", { text_key: "common.error.forbidden" });
  });
  return ref ? [{ ref, owner, positions: ["onboarding:drafts"], ...(sourceProjectId !== null ? { partition_id: sourceProjectId } : {}) }] : [];
}

interface OnboardingHttpPorts {
  withCatalog: LocalWebCatalogRunner;
  renderOnboarding: ReturnType<typeof createLocalHostWorkbenchRenderer>["renderMolisWorkOnboarding"];
  pageCsp: string;
}

/** The Assistant's own method for setting up a space, as a message names it for its round. */
const setupMethod = (): AssistantMaterial => ({ material_id: "method-space-setup", kind: "method", explicit: true, title: readWorkbenchText("workbench.skill.space-setup.name", currentLocale()),
  method: { kind: "skill", ref: { ...assistantMethod("space-setup"), install_id: hostMethodInstallId(ASSISTANT_PLUGIN_ID) } } });

/** The round's conversation, the scene adopted for it and the folders brought to it: each the person's own call, in the space it is about. */
function arrangingPorts(ports: OnboardingHttpPorts, localHost: HostPersonEntry, accountCurrent: (() => void) | undefined) {
  const reference = async (home: string, projectId: string) => {
    const project = await ports.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(projectId));
    return molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
  };
  const entry = accountCurrent ? { assertCurrent: accountCurrent } : {};
  return {
    converse: async (home, { arrangement, project_id, work_id, text, request_id, beforeStart, assertBeforeStart }) => {
      // An ordinary conversation, given the method that says how a space is set up the way a person gives one with “/”. Later messages go on in it.
      const sent = await homeAssistant(home).send({ request_id, text, scope: project_id, ...(work_id ? { work_id } : { materials: [setupMethod()] }) }, {
        project_ref: await reference(home, project_id), arrangement, reply_locale: currentLocale(), beforeStart, assertBeforeStart,
        original_input: { input_id: request_id, text, written_by: "person", occurred_at: new Date().toISOString(), install_id: ASSISTANT_INSTALL_ID },
      });
      return { work_id: sent.work.work_id };
    },
    endConversation: async (home, work_id) => {
      const assistant = homeAssistant(home), { work } = await assistant.read(work_id);
      if (assistantCanStop(work.state)) await assistant.control(work_id, { kind: "stop" });
    },
    // A scene that made its own project was adopted from outside every project; one for a space the person has, inside it.
    adopted: async (home, adoption_id, project_id) => {
      const library = await bindLocalWebAction(localHost, project_id ? await reference(home, project_id) : undefined, blueprintActions.library, entry)
        .invoke(blueprintActions.library, { adoption_id });
      const [adoption] = library.adoptions, wanted = library.preview?.target;
      if (adoption?.target.kind !== "project") return null;
      const targetProjectId = adoption.target.project_id;
      const projectTitle = wanted?.kind === "new_project"
        ? wanted.display_name
        : await ports.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(targetProjectId).display_name).catch(() => null);
      return {
        project_id: targetProjectId,
        title: projectTitle || ("literal" in adoption.title ? adoption.title.literal : adoption.title.fallback ?? ""),
      };
    },
    folders: async (home, project_id) => {
      return bindLocalWebActions(localHost, await reference(home, project_id), projectDirectoryActions.add.action.permissions, entry);
    },
    space: async (home, project_id) => {
      const at = await reference(home, project_id), { display_name } = await ports.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(project_id));
      return arrangedSpace(home, project_id, display_name, bindLocalWebAction(localHost, at, characterRoleActions.list, entry).invoke(characterRoleActions.list, {}), projectGuidanceEntries(localHost, at));
    },
  } satisfies Pick<ContextOnboardingPorts, "converse" | "endConversation" | "adopted" | "folders" | "space">;
}

/** Who takes a code folder is what Manifests declare; each is called with its own declared action's permissions only (batch12-design §7.7 C1). */
function takePorts(ports: OnboardingHttpPorts, localHost: HostPersonEntry, home: string, accountCurrent: (() => void) | undefined) {
  const entry = accountCurrent ? { assertCurrent: accountCurrent } : {};
  return {
    takers: <K extends OnboardingMaterialKind>(kind: K) => onboardingTakers(kind, { home }),
    take: async (homeDir: string, projectId: string, definition: ActionDefinition, signal?: AbortSignal) => {
      const project = await ports.withCatalog({ homeDirectory: homeDir }, catalog => catalog.getProject(projectId));
      return bindLocalWebAction(localHost, molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }), definition, { ...entry, ...(signal ? { signal } : {}) });
    },
    move: async (_home: string, object: PlacedObject, to: string, control?: ActionClientControl) => {
      await bindLocalWebAction(localHost, undefined, placementActions.move, entry).invoke(placementActions.move, { object, to_project_id: to }, control);
    },
  };
}

async function withOnboardingGuard(
  request: IncomingMessage,
  response: ServerResponse,
  localHost: HostPersonEntry,
  accountCurrent: (() => void) | undefined,
  run: (assertCurrent: () => void) => Promise<void>,
): Promise<true> {
  const sessionCurrent = captureWebSessionAuthority();
  const disconnected = requestAbortSignal(request, response, "Onboarding cancelled");
  const assertCurrent = () => {
    disconnected.signal.throwIfAborted();
    sessionCurrent();
    accountCurrent?.();
    if (localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Host closing", { text_key: "common.error.unavailable" });
  };
  try {
    assertCurrent();
    await run(assertCurrent);
  } catch (error) {
    if (error instanceof ActionError) { sendLocalWebRefusal(response, error); return true; }
    throw error;
  } finally {
    disconnected.dispose();
  }
  return true;
}

export function createLocalOnboardingHttp(ports: OnboardingHttpPorts) {
  return async function handleOnboarding(request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined, projectCount: number, localHost: HostPersonEntry, controlToken: string, accountCurrent?: () => void,
    chooseDirectory: DirectorySelection = pickLocalDirectory): Promise<boolean> {
    if (await createContextOnboardingHttp({ ...ports, actions: async (home, projectId, original_file) => {
      const project = await ports.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(projectId));
      const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
      // The 成果库's imports, by what the person holds (PG-008); a taker's own action is bound by itself (`take`), with its own permissions.
      return bindLocalWebActions(localHost, reference, ["artifacts:read", "artifacts:write"], { ...(original_file ? { original_file } : {}), ...(accountCurrent ? { assertCurrent: accountCurrent } : {}) });
    }, sessions: async (home, projectId, signal) => {
      const project = await ports.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(projectId));
      return bindLocalWebProjectAiActions(localHost, molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }), [SESSIONS_READ_PERMISSION, SESSIONS_HISTORY_PERMISSION], { signal, ...(accountCurrent ? { assertCurrent: accountCurrent } : {}) });
    }, consent: (_home, projectId, enabled) => localHost.recordPersonEnabledConsent(projectId, enabled), ...takePorts(ports, localHost, homeDirectory ?? resolveConfiguredHome(), accountCurrent), ...arrangingPorts(ports, localHost, accountCurrent), pickFolder: async signal => pickedDirectory(await chooseDirectory(readWorkbenchText("workbench.arrange.plan.folder-window"), signal)) }, localHost, accountCurrent)(request, response, url, homeDirectory ?? resolveConfiguredHome())) return true;
    if (request.method === "GET" && url.pathname === "/api/onboarding/status") {
      sendJson(response, 200, molisWorkOnboardingStatus(homeDirectory, projectCount));
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/onboarding/dismiss") {
      return withOnboardingGuard(request, response, localHost, accountCurrent, async assertCurrent => {
        const body = await readBody(request);
        assertCurrent();
        const kind = body.kind === "first_run" || body.kind === "update" ? body.kind : null;
        if (!kind) {
          sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid onboarding section", { text_key: "workbench.onboarding.confirm-which-onboarding-section-want-dismiss" }));
          return;
        }
        sendJson(response, 200, { state: dismissMolisWorkOnboarding(homeDirectory, kind) });
      });
    }
    if (request.method === "GET" && url.pathname === "/onboarding") {
      const status = molisWorkOnboardingStatus(homeDirectory, projectCount);
      const requestedMode = url.searchParams.get("mode");
      // The first run is for a person who has not met the product yet: one who put it off or finished it and has no project
      // right now begins a new project the way anyone does, without the opening and Welcome again. So does one who asks for a
      // new project outright while the first run still stands (the first card's other button).
      const mode = requestedMode === "update" || (status.update_required && requestedMode !== "new-project")
        ? "update"
        : status.first_run_required && requestedMode !== "new-project"
          ? "first_run"
          : "new_project";
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": ports.pageCsp,
        "x-content-type-options": "nosniff",
        "referrer-policy": "same-origin",
      });
      const journeyId = url.searchParams.get("journey");
      const resuming = mode === "first_run" && !!homeDirectory && !!journeyId &&
        withContextJourneys<boolean>(homeDirectory, store => store.latestIncomplete()?.id === journeyId);
      response.end(ports.renderOnboarding({
        mode,
        resuming,
        ...(url.searchParams.get("project") ? { projectId: url.searchParams.get("project")! } : {}),
        currentVersion: status.current_version,
        controlToken,
      }));
      return true;
    }
    return false;
  };
}

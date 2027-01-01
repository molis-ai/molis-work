import { sha256Json } from "@molis-ai/molis-work-plugin-sdk";
import type { PanelSlot } from "./project-plugin-stages.js";
import { stageObjectAction } from "@molis-ai/molis-work-app-workbench";
import { PLUGIN_PAGE_PRESS_HEADER, type UiSurfaceDescriptor } from "@molis-ai/molis-work-contracts/platform/ui";
import { runRefreshAction } from "./shell-events.js";
import { refreshCapability } from "./plugin-route-operations.js";
import { ShellEvents, type RefreshOwner } from "./shell-events.js";
import type { PageRefreshScope } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { SURFACES_PROVIDER_ID } from "@molis-ai/molis-work-contracts/services/surface-composition";
import {
  capturePageTransport, dropHomeTable, existingHomeTable, homeSlot, homeTable, homeTablesKey, pageSessionForbidden, WEB_PAGE_SESSION_HEADER, webPageToken,
  webSurfaceSession,
} from "@molis-ai/molis-work-host-base";
import { PLUGIN_MANAGEMENT_OPERATIONS } from "./plugin-route-operations.js";
import { randomUUID } from "node:crypto";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { readStorageSpace } from "@molis-ai/molis-work-storage";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionReference, isSubjectReader } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_RUN_PICTURE_PATH } from "@molis-ai/molis-work-contracts/services/agent-host";
import { stageOpeningView, type PluginInstanceRecord, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_CONNECTIONS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { homeConnectionSlot } from "./plugin-local-tools-service.js";
import { pluginActivationOpen, pluginRouteMatcher, type PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import { pluginTextReader, type PluginTextReader } from "@molis-ai/molis-work-ui-host";
import { capability } from "@molis-ai/molis-work-contracts/platform/permissions";
import { onHomePermissionRevoked } from "./permission-host.js";
import { projectDeletedRegistrar } from "./project-deleted-hooks.js";
import type { PageActionRequest } from "./plugin-actions-client.js";
import { installedPageRelease, sameInstalledRelease } from "./installed-stage-identity.js";
import { pageSurfaceSlotState, type SurfaceSlotSource } from "./surface-installation.js";
import { SharedPageStreams } from "./plugin-shared-streams.js";
import { projectHomeStageLocation, type RuntimeStageOwner } from "./project-plugin-stages.js";
export { installedPageRelease };

interface PageOwner {
  assertCurrent(reader?: IncomingMessage): void;
  assertCaller(): void;
  detach(): void;
}

/** A WebSession or control-credential scope gets its own slots. Direct Host calls share the registry's in-process slots. */
class PageOwnerSlots {
  private readonly byCaller = new WeakMap<object, Set<PageOwner>>();
  constructor(private readonly limit: number) {}

  capture(onEnd: () => void): PageOwner | undefined {
    const transport = capturePageTransport();
    const caller = transport?.signal ?? this;
    const slots = this.byCaller.get(caller) ?? new Set<PageOwner>();
    if (slots.size >= this.limit) return undefined;
    const signal = transport?.signal;
    if (signal?.aborted) throw pageSessionForbidden();
    const owner: PageOwner = {
      assertCurrent(reader) {
        if (signal?.aborted) throw pageSessionForbidden();
        if (transport) transport.assertCurrent(reader);
        else if (reader && (webPageToken(reader) || reader.headers[WEB_PAGE_SESSION_HEADER] !== undefined)) throw pageSessionForbidden();
      },
      assertCaller() {
        if (signal?.aborted) throw pageSessionForbidden();
        if (transport) transport.assertCaller();
        else if (webSurfaceSession()) throw pageSessionForbidden();
      },
      detach() { signal?.removeEventListener("abort", onEnd); slots.delete(owner); },
    };
    slots.add(owner);
    this.byCaller.set(caller, slots);
    signal?.addEventListener("abort", onEnd, { once: true });
    return owner;
  }
}

type PageRelease = ReturnType<typeof installedPageRelease>;

interface PageSelection {
  readonly install_id: string;
  readonly installation_generation: string;
  readonly project_id: string | null;
  readonly view_id?: string;
  /** The exact installed release a stage or position was drawn from; a page of it opens only while that release still runs. */
  readonly release?: PageRelease;
  readonly objectPresentation?: { surfaces: readonly string[]; permissions: readonly string[] };
  readonly surfaceSlotSource?: SurfaceSlotSource;
  assertCurrent(): void;
}

/** Derive page capabilities only from this installation's declared mount. */
export function pageMountSelection(owner: RuntimeStageOwner, mount: UiSurfaceDescriptor, viewId?: string) {
  const { manifest } = owner.entry, { descriptor } = owner.view;
  const { surface_id: surface, target_slot_id } = mount;
  const reader = stageObjectAction(manifest);
  const slot = target_slot_id === "workbench.side" ? "side" : target_slot_id === "workbench.home" ? "home" : undefined;
  const candidates = (manifest.ui.views ?? []).filter(view => view.slot === slot
    && (view.contribution_id ?? manifest.plugin_uuid + "." + view.view_id) === descriptor.contribution_id);
  const selected = slot ? candidates.find(view => view.view_id === surface) ?? (candidates.length === 1 ? candidates[0] : undefined)
    : stageOpeningView(manifest);
  const surfaceSlotSource = descriptor.slots.some(item => item.accepts_forms?.length) ? {
    contribution_id: descriptor.contribution_id, surface, target_slot_id,
    producer: owner.producer, slots: descriptor.slots, installation: owner.installation,
  } : undefined;
  const objectPresentation = reader ? { permissions: [...reader.action.permissions], surfaces: (descriptor.surfaces ?? [])
    .filter(item => item.target_slot_id === "workbench.main" && item.format === "declarative-html").map(item => item.surface_id) } : undefined;
  return { view_id: viewId ?? selected?.view_id, surfaceSlotSource, objectPresentation };
}

export function installedPageSelection(record: PluginInstanceRecord, project_id: string | null, current: () => PluginInstanceRecord | null | undefined, owner: RuntimeStageOwner, panel?: { view_id: string; surface: string; slot: PanelSlot }): PageSelection {
  const release = installedPageRelease(record);
  const selected = panel ?? projectHomeStageLocation(owner.entry.manifest, owner.view);
  const slot = panel ? `workbench.${panel.slot}` : "workbench.main";
  const mount = owner.view.descriptor.surfaces?.find(surface => surface.surface_id === selected?.surface
    && surface.target_slot_id === slot && surface.format === "declarative-html");
  if (!mount || owner.scope !== (project_id === null ? "home" : "project") || !sameInstalledRelease(release, owner.installation)) throw refused();
  owner.assertCurrent();
  return { install_id: release.install_id, installation_generation: release.installation_generation, project_id, release,
    ...pageMountSelection(owner, mount, selected?.view_id), assertCurrent() {
    const now = current();
    if (now?.state !== "running" || !sameInstalledRelease(release, now)) throw refused();
    owner.assertCurrent();
  } };
}

interface Activation {
  readonly provider_id?: string;
  readonly manifest: PluginManifest;
  readonly install_id: string;
  /** The Runtime's own activation of the running plugin. */
  readonly instance?: PluginInstance;
  readonly project_id: string | null;
  readonly actor_id: string;
  readonly release?: PageRelease;
  assertCurrent(permission?: string): void;
  invoke?(request: PageActionRequest): Promise<unknown>;
  resolveFiles?(paths: readonly string[]): readonly string[];
}
interface PageTextSource {
  readonly id: string;
  readonly manifest: PluginManifest;
  readonly reader: PluginTextReader | null;
}
/** Words only (surface-composition §14.6): one shown source's bounded keys, never a page, action or form. */
interface TextGrant {
  readonly activation: Activation;
  /** The project whose home response showed the words; a Home half's activation has none of its own. */
  readonly project_id: string | null;
  readonly keys: ReadonlySet<string>;
  readonly owner: PageOwner;
  /** Set on a grant for one read: when it was issued. It ends with that read, or unread after `TEXT_READ_MS`. */
  readonly once?: number;
  assertCurrent(): void;
}
export interface SurfaceTextSource { readonly id: string; readonly manifest: PluginManifest; readonly reader: PluginTextReader | null; readonly keys: ReadonlySet<string> }
/** Pages and word grants share one allowance per caller. */
const OPEN_LIMIT = 256;
/** The page reads an answer's words as soon as it has the answer. A page that dropped the answer never does, and must not use up the allowance. */
const TEXT_READ_MS = 60_000;
export type ReadShownProjectPlugins = () => Promise<readonly string[]>;
type AssertPageScope = (shown?: ReadShownProjectPlugins) => Promise<void>;

interface Page {
  readonly origin_page: string;
  readonly refreshOwner: RefreshOwner & { lifetime: AbortController; generation: string };
  readonly activation: Activation;
  readonly project_id: string | null;
  readonly requests: Set<AbortController>;
  readonly match: ReturnType<typeof pluginRouteMatcher>;
  readonly owner: PageOwner;
  closing?: boolean;
  frameFiles?: ReadonlyMap<string, () => Buffer | null>;
  assertScope?: AssertPageScope;
  selection?: PageSelection;
  surfaceSlots?: ReturnType<typeof pageSurfaceSlotState>;
  /** By operation: the files this page has just told the Host to give the desktop shell, once. */
  handoffs?: Map<string, { readonly files: string; readonly expires: number }>;
}
/** The shell asks as soon as the page has registered, on the person's own click or drag; this covers a busy machine and nothing longer. */
const HANDOFF_MS = 10_000;
const HANDOFF_OPERATIONS: readonly unknown[] = ["open", "copy", "drag"];
const refused = () => new ActionError("actions.forbidden", "Plugin page authority expired or does not cover this entry", { text_key: "workbench.plugin-page.error.access" });
const cancelled = () => new ActionError("actions.cancelled", "Request cancelled when the plugin page closed", { text_key: "workbench.plugin-page.error.closed" });
const hostBindings = new WeakMap<PluginPageAuthority, number>();
const requests = new WeakMap<IncomingMessage, { page: Page; check(): void; pageCurrent(): void; signal: AbortSignal; surfaceSlot: boolean; checkSource(source: unknown): void }>();

function assertPageActivation(activation: Activation, connected: ReadonlySet<Activation>) {
  if (!connected.has(activation) || (activation.instance && !pluginActivationOpen(activation.instance))) throw refused();
  activation.assertCurrent();
}

function resolvePageBindingRoute(
  page: Page,
  request: IncomingMessage,
  url: URL,
  contextual: string | string[] | undefined,
  teamDrafts: boolean,
  rootProjectId?: string,
): { permission: string | undefined; surfaceSlot: boolean } {
  const prefix = page.project_id === null || (rootProjectId !== undefined && page.project_id === rootProjectId)
    ? ""
    : `/projects/${encodeURIComponent(page.project_id)}`;
  const isApi = url.pathname.startsWith(`${prefix}/api/`);
  const isArtifactFrameBlockPath = !isApi && contextual === undefined && Boolean(page.project_id)
    && request.method === "GET"
    && request.headers["x-molis-work-fragment"] === "frame-block"
    && url.pathname.startsWith(`${prefix}/artifacts/`);
  if (!isApi && !isArtifactFrameBlockPath) throw refused();
  const pathname = url.pathname.slice(prefix.length);
  const ownPrefix = `/api/plugins/${page.activation.manifest.plugin_uuid}/`;
  const operation = pathname.startsWith(ownPrefix) ? pathname.slice(ownPrefix.length) : null;
  if (operation !== null && PLUGIN_MANAGEMENT_OPERATIONS.has(operation)) throw refused();
  const invalidate = operation === "invalidate" && request.method === "POST";
  if (pathname === "/api/events" || (pathname.endsWith("/invalidate") && pathname.startsWith("/api/plugins/") && !invalidate)) throw refused();
  // A toolbar callback never uses a route (the gate below lets it only its own owner choices), so its path is not matched. For any other
  // request, bad percent-encoding is answered by the Runtime matcher: 400 for this plugin's declared shape, otherwise no route and the gate refuses it.
  const route = contextual === undefined && isApi ? page.match(request.method ?? "GET", pathname) : null;
  const directory = request.method === "POST" && pathname === "/api/host/directory-grants";
  const action = Boolean(page.activation.invoke) && request.method === "POST" && pathname === "/api/host/plugin-page-actions";
  const files = request.method === "POST" && pathname === "/api/host/plugin-page-files" && page.activation.resolveFiles;
  const realtime = teamDrafts && page.project_id && page.activation.manifest.realtime?.rooms === true
    && (request.method === "GET" || request.method === "POST") && pathname === "/api/host/plugin-realtime";
  const checkOnly = request.method === "POST" && pathname === "/api/host/plugin-page-check";
  // The page follows one round of its own plugin's sessions; the stream itself checks project, plugin, install and person (S-plugin-run-stream).
  const runStream = request.method === "GET" && pathname === "/api/host/plugin-run-stream";
  // The person at the page looks at a picture one of its rounds took; the read checks the same (S-round-pictures).
  const runPicture = contextual === undefined && request.method === "GET" && pathname === PLUGIN_RUN_PICTURE_PATH;
  // The page follows the task board of its own plugin's conversation; the stream checks the same (S-plugin-board-stream).
  const boardStream = request.method === "GET" && pathname === "/api/host/plugin-board-stream";
  const artifactReadPermission = page.activation.manifest.permissions?.find(
    item => item.permission === "artifacts:read" || item.permission === "artifact:read",
  )?.permission;
  const artifactVersions = request.method === "GET" && pathname === "/api/artifacts/versions" && Boolean(artifactReadPermission);
  const artifactFrameBlock = isArtifactFrameBlockPath
    && pathname.startsWith("/artifacts/versions/") && isUuid(pathname.slice("/artifacts/versions/".length))
    && Boolean(artifactReadPermission);
  const stageFrameBlock = contextual === undefined && Boolean(page.project_id) && request.method === "GET"
    && /^\/api\/stage\/[a-z0-9][a-z0-9.-]*\/objects\/[^/]+$/u.test(pathname)
    && url.searchParams.getAll("surface").length === 1
    && url.searchParams.get("surface") === "frame-block";
  const stageFrameAssets = contextual === undefined && Boolean(page.project_id) && request.method === "GET"
    && /^\/api\/stage\/[a-z0-9][a-z0-9.-]*$/u.test(pathname)
    && request.headers["x-molis-work-fragment"] === "frame-assets";
  // An isolated page's related Assistant works are the action `assistant.works.related` now (PG-057), through the page's action gateway.
  const objectRead = request.method === "POST" && pathname === "/api/placement/describe";
  // Only the trusted toolbar adds this header to a bound callback. The child fetch bridge drops it, and a page's
  // ordinary header never opens these owner actions. Both paths retain the page's cancellation and activation.
  const contextHeaderOnly = contextual !== undefined && request.headers["x-molis-plugin-page"] === undefined;
  const contextChoice = contextHeaderOnly && request.method === "POST"
    && ["/api/contextual/prepare", "/api/contextual/attach", "/api/placement/convert"].includes(pathname);
  const draftChoice = teamDrafts && contextHeaderOnly && request.method === "POST" && pathname === "/api/host/plugin-page-drafts";
  const workspaceChoice = contextHeaderOnly && Boolean(page.project_id) && request.method === "POST" && pathname === "/api/host/plugin-page-workspaces";
  const slotChoice = contextHeaderOnly && request.method === "POST"
    && (pathname === "/api/host/plugin-page-connection" || pathname === "/api/host/plugin-page-letter" || (Boolean(page.project_id) && (pathname === "/api/host/plugin-page-slot" || pathname === "/api/host/plugin-page-send" || pathname === "/api/host/plugin-page-grant")));
  // The platform's install sheet (S-package-install-sheet): the page only handed the shell a package, so any page of a project may have one.
  const installChoice = contextHeaderOnly && Boolean(page.project_id) && request.method === "POST" && pathname === "/api/host/plugin-page-install";
  const surfaceSlot = contextHeaderOnly && Boolean(page.project_id && page.selection?.surfaceSlotSource)
    && request.method === "POST" && pathname === "/api/contextual/surface-slot";
  const reviewChoice = contextHeaderOnly && Boolean(page.project_id)
    && (request.method === "GET" && ["/api/agent/reviews", "/api/agent/reviews/recovery"].includes(pathname)
      || request.method === "POST" && ["/api/agent/reviews/decide", "/api/agent/reviews/recovery", "/api/agent/reviews/workspace-tier"].includes(pathname));
  // The platform's network menu beside a conversation (115-2): the page keeps a place for it and never sees or sends these.
  const networkChoice = contextHeaderOnly && Boolean(page.project_id) && (request.method === "GET" || request.method === "POST") && pathname === "/api/agent/network";
  // The platform's card about a folder's checks after a round (115-3, S-42): the same, and only about a conversation of this page's plugin (`?session=`).
  const checksChoice = contextHeaderOnly && Boolean(page.project_id) && (request.method === "GET" || request.method === "POST") && pathname === "/api/agent/checks" && url.searchParams.has("session");
  // The platform's card about the page or the computer a round waits for or did without (115-4): the same, by the round.
  const surfaceChoice = contextHeaderOnly && Boolean(page.project_id) && (request.method === "GET" || request.method === "POST") && pathname === "/api/agent/surface" && url.searchParams.has("session");
  const allowed = contextual !== undefined
    ? contextChoice || draftChoice || workspaceChoice || reviewChoice || networkChoice || checksChoice || surfaceChoice || slotChoice || installChoice || surfaceSlot
    : Boolean(realtime || runStream || runPicture || boardStream || route || invalidate || directory || action || files || checkOnly || objectRead || artifactVersions || artifactFrameBlock || stageFrameBlock || stageFrameAssets);
  if (!allowed) throw refused();
  const permission = directory ? "directory:read" : workspaceChoice ? "workspace:read" : (artifactVersions || artifactFrameBlock) ? artifactReadPermission : route?.permission ?? undefined;
  return { permission, surfaceSlot };
}

/** The view a page opens as: the one it was mounted for or asked for, else the one that opens the stage. */
export function resolveOpenView(manifest: PluginManifest, selected: PageSelection | undefined, requestedViewId: string | undefined) {
  const views = manifest.ui.views ?? [];
  const boundView = selected && "view_id" in selected;
  const viewId = boundView ? selected.view_id : requestedViewId;
  const view = viewId !== undefined ? views.find(item => item.view_id === viewId)
    : boundView ? undefined : stageOpeningView(manifest) ?? (views.length === 1 ? views[0] : undefined);
  if (requestedViewId !== undefined && view?.view_id !== requestedViewId) throw refused();
  const action = view?.refresh?.action && manifest.actions?.find(item => item.capability_id === view.refresh!.action);
  return view ? { view_id: view.view_id, refresh: view.refresh, ...(action ? { action: { capability_id: action.capability_id } } : {}) } : undefined;
}

/** The plugin's own actions that only read, for the page's requests. Presentation only: the action handler still resolves and checks the actual provider. */
export const pageReadActions = (manifest: PluginManifest): string[] => (manifest.actions ?? []).filter(item => item.action.effect === "read").map(item => item.capability_id);

function pageTextSources(id: string, page: Page): PageTextSource[] {
  return [{
    id, manifest: page.activation.manifest, reader: page.activation.instance ? pluginTextReader(page.activation.instance) : null,
  }];
}


const homes = homeSlot("plugin-pages", openPluginPages, { release: ({ pages, stopRevocations }) => { stopRevocations(); pages.events.close(); } });

/** Authority stays in the trusted outer document. The embedded document receives only a MessagePort. */
export const pluginPagesFor = (home: string): PluginPageAuthority => homeTable(home, homes).pages;

/** The person's home arrangement in this project was written, here or by another device: a home open in any tab reads it again. */
export function homeLayoutChanged(home: string, projectId: string): void {
  pluginPagesFor(home).events.invalidate({ plugin_uuid: SURFACES_PROVIDER_ID, provider_id: SURFACES_PROVIDER_ID, partition_id: projectId, current: () => true }, { topics: ["home"] });
}

function openPluginPages(home: string): { readonly pages: PluginPageAuthority; readonly stopRevocations: () => void } {
  const key = homeTablesKey(home);
  const space = readStorageSpace(key);
  const storageScope = sha256Json([key, space?.spaceId ?? null]);
  const pages = new PluginPageAuthority(storageScope, space?.kind === 'team');
  // A plugin's grant to refresh its pages in a scope ends with any of its grants there (X1, C-09). It listens from the moment it is made, so
  // there is no page registry that a revocation does not reach.
  const stopRevocations = onHomePermissionRevoked(key, event => {
    // A lasting command allow is its AI turns' (`holdForRun` stops them); no page rests on it.
    if (!event.subjectKey.startsWith("plugin:") || event.capability.startsWith(capability.exec(""))) return;
    pages.revokeRefresh(event.subjectKey.slice("plugin:".length), event.scopeKey === "home" ? null : event.scopeKey.slice("partition:".length));
  });
  return { pages, stopRevocations };
}

/** Deletion hooks and the Home's live page registry have the same lifetime as their Host. */
export function retainHostPluginPages(home: string) {
  const pages = pluginPagesFor(home);
  hostBindings.set(pages, (hostBindings.get(pages) ?? 0) + 1);
  const detach = [projectDeletedRegistrar(home).register({
    id: "plugin-pages", label: null, survivesRebuild: true, clear: project => pages.clearProject(project),
  })];
  return { pages, release() {
    if (!detach.length) return;
    for (const stop of detach.splice(0)) stop();
    const remaining = (hostBindings.get(pages) ?? 1) - 1;
    if (remaining) hostBindings.set(pages, remaining);
    else {
      hostBindings.delete(pages);
      const entry = existingHomeTable(home, homes);
      if (entry?.pages === pages) dropHomeTable(home, homes, entry);
    }
  } };
}

export class PluginPageAuthority {
  readonly events = new ShellEvents();
  /** What the open pages of a window follow, over one connection of that window (plugin-shared-streams.ts). */
  readonly streams = new SharedPageStreams();
  private readonly owners = new Map<Activation, RefreshOwner & { lifetime: AbortController; generation: string }>();
  private readonly activations = new Set<Activation>();
  private readonly pages = new Map<string, Page>();
  private readonly texts = new Map<string, TextGrant>();
  private readonly slots = new PageOwnerSlots(OPEN_LIMIT);
  constructor(private readonly storageScope: string = randomUUID(), private readonly teamDrafts = false) {}

  private bindOwner(activation: Activation) {
    const lifetime = new AbortController();
    const owner = { plugin_uuid: activation.manifest.plugin_uuid, partition_id: activation.project_id,
      provider_id: activation.provider_id ?? activation.manifest.plugin_uuid, lifetime, generation: randomUUID(),
      current: () => {
        if (lifetime.signal.aborted) return false;
        try { assertPageActivation(activation, this.activations); return true; } catch { return false; }
      } };
    this.owners.set(activation, owner);
  }

  refreshOwner(plugin: string, partition: string | null) {
    const matches = [...this.owners].filter(([, owner]) => owner.partition_id === partition && owner.plugin_uuid === plugin && owner.current());
    if (matches.length !== 1) return undefined;
    const [activation, owner] = matches[0]!;
    return { owner, manifest: activation.manifest };
  }

  revokeRefresh(plugin: string, partition: string | null): void {
    for (const [activation, owner] of this.owners) {
      if (owner.plugin_uuid !== plugin || owner.partition_id !== partition) continue;
      owner.lifetime.abort(refused());
      this.bindOwner(activation);
      this.events.directory(owner.partition_id);
    }
  }

  connect(activation: Activation): () => void {
    this.bindOwner(activation);
    this.activations.add(activation);
    return () => {
      this.owners.get(activation)?.lifetime.abort(refused());
      this.owners.delete(activation);
      this.activations.delete(activation);
      this.events.directory(activation.project_id);
      for (const [id, page] of this.pages) if (page.activation === activation) this.close(id);
      for (const [id, grant] of this.texts) if (grant.activation === activation) this.closeText(id);
    };
  }

  open(pluginId: string, projectId: string | null, actorId: string, assertScope?: AssertPageScope, selected?: PageSelection, requestedViewId?: string): { page_id: string; storage_scope: string; realtime?: true; team_drafts?: true; read_actions: string[]; refresh: PageRefreshScope } {
    const candidates = [...this.activations].filter(item => item.manifest.plugin_uuid === pluginId && item.actor_id === actorId);
    const matches = selected ? candidates.filter(item => item.install_id === selected.install_id && item.project_id === selected.project_id
      && item.instance?.installation_generation === selected.installation_generation
      && (!selected.release || sameInstalledRelease(selected.release, item.release)))
      : candidates.filter(item => item.project_id === projectId || item.project_id === null);
    if (matches.length !== 1) throw refused();
    const activation = matches[0]!;
    selected?.assertCurrent();
    activation.assertCurrent();
    const manifest = activation.manifest;
    const view = resolveOpenView(manifest, selected, requestedViewId);
    this.dropUnreadText();
    const id = randomUUID(), origin_page = randomUUID();
    const match = pluginRouteMatcher(manifest);
    const owner = this.slots.capture(() => this.close(id));
    if (!owner) throw new ActionError("actions.unavailable", "Plugin page limit reached", { text_key: "workbench.plugin-page.error.too-many" });
    const refreshOwner = this.owners.get(activation)!;
    this.pages.set(id, { origin_page, refreshOwner, activation, project_id: projectId, requests: new Set(), owner, match, assertScope, selection: selected });
    return { page_id: id, read_actions: pageReadActions(manifest), ...(this.teamDrafts && projectId && manifest.realtime?.rooms === true ? { realtime: true as const } : {}), ...(this.teamDrafts ? { team_drafts: true as const } : {}), refresh: { origin_page, activation: refreshOwner.generation, partition_id: activation.project_id,
      ...(view ? { view } : {}) }, storage_scope: `${this.storageScope}:${activation.install_id}:${activation.project_id ?? "home"}` };
  }

  /** A sandboxed frame has no account cookie. Only its issuing page can name the two package files it may load. */
  bindFrameFiles(id: string, files: ReadonlyMap<string, () => Buffer | null>): void {
    const page = this.pages.get(id);
    if (!page || page.frameFiles || !page.selection?.release || files.size > 2) throw refused();
    page.frameFiles = files;
  }

  readFrameFile(address: string): Buffer | null {
    for (const page of this.pages.values()) {
      const read = page.frameFiles?.get(address);
      if (!read || page.closing || !page.selection?.release) continue;
      page.owner.assertCurrent();
      assertPageActivation(page.activation, this.activations);
      page.selection.assertCurrent();
      return read();
    }
    return null;
  }

  /** Ends the page and its requests, for `reason`: a withdrawal unless the caller says the person left it (`left`). */
  close(id: string, reason: () => ActionError = refused): void {
    const page = this.pages.get(id);
    // Take each request's reason while the page still has the state it reads (`left` looks at the page and its activation); each
    // request takes its own reason, never a shared error object.
    const requests = page ? [...page.requests] : [];
    const reasons = requests.map(() => reason());
    page?.owner.detach();
    this.pages.delete(id);
    page?.surfaceSlots?.dispose();
    requests.forEach((request, index) => request.abort(reasons[index]));
  }

  /**
   * Why a page's requests end when the person leaves it (closes the page, or its HTTP request ends): a cancellation while the page still
   * has its authority, a withdrawal once it has lost it. A refresh shared by its requests keeps the rotated tokens only for a cancellation
   * (S-95, T-218). `close` takes this reason before it removes the page.
   */
  private left(page: Page): ActionError {
    if (!this.activations.has(page.activation)) return refused();
    // Only the page's own authority, no route permission: a page's grant is fixed when it is activated, and every withdrawal goes
    // through `revoke` (`withdrawPages`), which closes the page as forbidden. If a grant could change while the page is open, this
    // would have to check the route's permission too, or a page that lost it would still leave as a cancellation (T-218 S3).
    try { page.owner.assertCurrent(); page.activation.assertCurrent(); page.selection?.assertCurrent(); } catch { return refused(); }
    return cancelled();
  }

  /** Cancel ordinary work, run at most one own action under the original authority, then revoke the page. */
  async finish(id: string, action: { reference: ActionReference; input: unknown } | undefined): Promise<void> {
    const page = this.pages.get(id);
    if (!page) {
      // An authenticated DELETE can be retried after close or withdrawal. There is no page left to run its cleanup.
      if (action) {
        const caller = capturePageTransport();
        if (!caller) throw refused();
        caller.assertCaller();
      }
      return;
    }
    page.owner.assertCaller();
    if (!action || page.closing) { this.close(id, () => this.left(page)); return; }
    page.closing = true;
    // Each in-flight request takes its own reason, as in `close`: never one error object shared between requests.
    for (const request of page.requests) request.abort(this.left(page));
    const controller = new AbortController(); page.requests.add(controller);
    const check = () => {
      controller.signal.throwIfAborted();
      if (this.pages.get(id) !== page || !this.activations.has(page.activation)) throw refused();
      page.owner.assertCurrent(); page.activation.assertCurrent(); page.selection?.assertCurrent();
    };
    const beforeEffect = async () => { check(); await page.assertScope?.(); check(); };
    try {
      const own = page.activation.manifest.actions?.find(item => item.capability_id === action.reference?.capability_id);
      if (!own || !page.activation.invoke) throw refused();
      for (const permission of own.action.permissions) page.activation.assertCurrent(permission);
      await beforeEffect();
      await page.activation.invoke({ ...action, project_id: page.project_id, signal: controller.signal,
        assertCurrent: check, beforeEffect, beforeBackgroundEffect: beforeEffect });
    } finally { this.close(id, () => this.left(page)); }
  }

  clearProject(projectId: string): void {
    for (const [id, page] of this.pages) if (page.project_id === projectId) this.close(id);
    for (const [id, grant] of this.texts) if (grant.project_id === projectId) this.closeText(id);
  }

  /**
   * Lets the trusted shell read, in another language, the words a protected home response showed from one exact running source (§14.6).
   * Taken from the request that composed it, after its last check; the response's own session and the source's own checks hold every read.
   * With `once` it is good for a single read, for a page that keeps the words.
   */
  grantText(requester: string | null, source: { plugin_id: string; project_id: string | null; actor_id: string; install_id: string; installation_generation: string },
    keys: ReadonlySet<string>, assertCurrent: () => void, once?: true): string | undefined {
    this.dropUnreadText();
    const matches = [...this.activations].filter(item => item.manifest.plugin_uuid === source.plugin_id && item.project_id === source.project_id
      && item.actor_id === source.actor_id && item.install_id === source.install_id && item.instance?.installation_generation === source.installation_generation);
    const activation = matches.length === 1 ? matches[0]! : undefined;
    if (!activation || !keys.size || keys.size > 512) return undefined;
    assertPageActivation(activation, this.activations); assertCurrent();
    const id = randomUUID();
    const owner = this.slots.capture(() => this.closeText(id));
    if (!owner) return undefined;
    this.texts.set(id, { activation, project_id: requester, keys, owner, assertCurrent, ...(once ? { once: Date.now() } : {}) });
    return id;
  }

  private dropUnreadText(): void {
    for (const [id, { once }] of this.texts) if (once !== undefined && Date.now() - once > TEXT_READ_MS) this.closeText(id);
  }

  private closeText(id: string): void {
    this.texts.get(id)?.owner.detach();
    this.texts.delete(id);
  }

  /** A replaced or left home response ends only its own word grants. */
  releaseText(ids: readonly string[], project: string | null): void {
    for (const id of ids) {
      const grant = this.texts.get(id);
      if (grant?.project_id !== project) continue;
      grant.owner.assertCaller();
      this.closeText(id);
    }
  }

  /** Capture the same grants already minted for this document, and read their exact owners only after the last asynchronous scope check. */
  async withPageText(request: IncomingMessage, ids: readonly string[], project: string | null, signal: AbortSignal,
    read: (sources: readonly PageTextSource[], texts: readonly SurfaceTextSource[]) => void, shown?: ReadShownProjectPlugins, textIds: readonly string[] = []): Promise<void> {
    if ((ids.length || textIds.length) && !webPageToken(request)) throw refused();
    this.dropUnreadText();
    const entries = ids.map(id => {
      const page = this.pages.get(id);
      if (!page || page.project_id !== project) throw refused();
      return { id, page };
    });
    const grants = textIds.map(id => {
      const grant = this.texts.get(id);
      if (!grant || grant.project_id !== project) throw refused();
      return { id, grant };
    });
    const check = () => {
      signal.throwIfAborted();
      for (const { id, grant } of grants) {
        if (this.texts.get(id) !== grant) throw refused();
        grant.owner.assertCurrent(request); assertPageActivation(grant.activation, this.activations); grant.assertCurrent();
      }
      for (const { id, page } of entries) {
        if (this.pages.get(id) !== page || page.closing) throw refused();
        page.owner.assertCurrent(request); page.selection?.assertCurrent();
        assertPageActivation(page.activation, this.activations);
      }
    };
    check();
    let selection: ReturnType<ReadShownProjectPlugins> | undefined;
    const requestSelection = shown && (() => selection ??= shown());
    await Promise.all(entries.map(({ page }) => page.assertScope?.(requestSelection)));
    check();
    read(entries.flatMap(({ id, page }) => pageTextSources(id, page)), grants.map(({ id, grant: { activation, keys } }) => ({ id, manifest: activation.manifest,
      reader: activation.instance ? pluginTextReader(activation.instance) : null, keys })));
    for (const { id, grant } of grants) if (grant.once !== undefined) this.closeText(id);
  }

  /** A terminal transport keeps this closure, never a caller-supplied installation or project. */
  terminalAccess(id: string) {
    const page = this.pages.get(id);
    if (!page) throw refused();
    const check = () => {
      if (this.pages.get(id) !== page || !this.activations.has(page.activation)) throw refused();
      page.owner.assertCurrent(); page.activation.assertCurrent(); page.selection?.assertCurrent();
    };
    check();
    return { install_id: page.activation.install_id, plugin_id: page.activation.manifest.plugin_uuid, project_id: page.project_id, actor_id: page.activation.actor_id,
      async assertCurrent() { check(); await page.assertScope?.(); check(); } };
  }

  /**
   * The files a page registered for the desktop shell (`handOverFiles`), for the caller the route has proved to be that shell: once, for
   * exactly that page, operation and list. Anything else gets the one refusal and leaves the registration as it is. `answer` runs right
   * after the last check that the page, its session, its grant and the account are still current, with no wait between (C-09).
   */
  async takeFiles(asked: { page_id: unknown; project_id: string | null; operation: unknown; paths: unknown }, accountCurrent: () => void, answer: (paths: readonly string[]) => void): Promise<void> {
    const page = this.pages.get(asked.page_id as string), handoff = page?.handoffs?.get(asked.operation as string), resolveFiles = page?.activation.resolveFiles;
    if (!page || !handoff || !resolveFiles || page.project_id !== asked.project_id || handoff.files !== JSON.stringify(asked.paths) || handoff.expires <= Date.now()) throw refused();
    page.handoffs!.delete(asked.operation as string);
    const check = () => {
      if (this.pages.get(asked.page_id as string) !== page || page.closing) throw refused();
      page.owner.assertCurrent(); assertPageActivation(page.activation, this.activations); page.selection?.assertCurrent();
      accountCurrent();
    };
    check(); await page.assertScope?.(); check();
    const files = resolveFiles(JSON.parse(handoff.files) as string[]);
    check(); answer(files);
  }

  /** The shared transport guard calls this before any route, including management and static resources. */
  async bind(request: IncomingMessage, url: URL, response?: ServerResponse, rootProjectId?: string): Promise<(() => void) | undefined> {
    const contextual = request.headers["x-molis-context-page"], id = contextual ?? request.headers["x-molis-plugin-page"];
    if (id === undefined) return;
    const page = typeof id === "string" ? this.pages.get(id) : undefined;
    if (!page || page.closing) throw refused();
    page.owner.assertCurrent(request);
    const { permission, surfaceSlot } = resolvePageBindingRoute(page, request, url, contextual, this.teamDrafts, rootProjectId);
    const controller = new AbortController();
    const pageCurrent = () => {
      if (this.pages.get(id as string) !== page || page.closing || !this.activations.has(page.activation)) throw refused();
      page.owner.assertCurrent(request); page.activation.assertCurrent(permission);
      page.selection?.assertCurrent();
    };
    const check = () => { controller.signal.throwIfAborted(); pageCurrent(); };
    await page.assertScope?.(); check(); page.requests.add(controller);
    const checkSource = (source: unknown) => {
      check();
      if (!page.refreshOwner.current()) throw refused();
      if (source !== undefined && source !== page.activation.manifest.plugin_uuid) throw refused();
    };
    requests.set(request, { page, check, pageCurrent, checkSource, signal: controller.signal, surfaceSlot });
    const release = () => {
      controller.abort(this.left(page));
      page.requests.delete(controller);
      requests.delete(request);
    };
    response?.once("finish", release); response?.once("close", release); return release;
  }
}

/** A page's grant past the request that showed it (`held`): checked before every frame, given back with `release`. */
export interface HeldPluginPage {
  readonly actor_id: string; readonly install_id: string; readonly plugin_id: string; readonly project_id: string | null;
  readonly signal: AbortSignal;
  beforeEffect(): Promise<void>;
  release(): void;
}

/** Only the transport guard can populate this association; request JSON and copied headers cannot fabricate it. */
export function pluginPageRequest(request: IncomingMessage) {
  const authority = requests.get(request);
  if (!authority) return undefined;
  authority.check();
  return { actor_id: authority.page.activation.actor_id, install_id: authority.page.activation.install_id,
    origin_page: authority.page.origin_page, partition_id: authority.page.activation.project_id,
    /** The shell checked that the person pressed inside this page for this request (`PLUGIN_PAGE_PRESS_HEADER`, set by no frame). */
    pressed: request.headers[PLUGIN_PAGE_PRESS_HEADER] === "1",
    plugin_id: authority.page.activation.manifest.plugin_uuid, plugin_name: authority.page.activation.manifest.name, project_id: authority.page.project_id,
    realtime: authority.page.activation.manifest.realtime?.rooms === true,
    refreshOwner: authority.page.refreshOwner,
    checkRefresh: authority.checkSource,
    signal: authority.signal, assertCurrent: authority.check,
    /** The page's own checks without this request's end: what an answer given here still rests on once the request was answered. */
    assertPageCurrent: authority.pageCurrent,
    async beforeEffect(fallbackScope?: () => Promise<void>) {
      await (authority.page.assertScope ? authority.page.assertScope() : fallbackScope?.());
      authority.check();
    },
    /**
     * For a stream carried on the window's shared connection, which goes on after the request that asked for it was answered: the page's own checks
     * for as long as the page is open, and the same end as a request's when it closes, loses its grant or the person is another one.
     */
    held(): HeldPluginPage {
      authority.check();
      const { page, pageCurrent } = authority, own = new AbortController(), { activation } = page;
      page.requests.add(own);
      return { actor_id: activation.actor_id, install_id: activation.install_id, plugin_id: activation.manifest.plugin_uuid, project_id: page.project_id, signal: own.signal,
        async beforeEffect() { await page.assertScope?.(); own.signal.throwIfAborted(); pageCurrent(); },
        release() { own.abort(); page.requests.delete(own); } };
    },
    /** The installed activation routing uses, even when a Home page is drawn inside a project. */
    installedRoute() {
      authority.check();
      const { activation } = authority.page;
      if (!activation.release) return undefined;
      return { projectId: activation.project_id, release: activation.release };
    },
    surfaceSlot() {
      authority.check();
      const { page, pageCurrent } = authority, source = page.selection?.surfaceSlotSource;
      if (!authority.surfaceSlot || !source || page.activation.install_id !== source.installation.install_id) throw refused();
      const state = page.surfaceSlots ??= pageSurfaceSlotState();
      return {
        reserve: (mount: number, slotId: string, subjects: Parameters<typeof state.reserve>[4]) =>
          state.reserve(mount, page.activation.manifest.plugin_uuid, source, slotId, subjects, pageCurrent),
        require: state.require, close: state.close,
      };
    },
    objectPresentation(surface: string) {
      authority.check();
      const declaration = authority.page.selection?.objectPresentation;
      if (!declaration?.surfaces.includes(surface)) throw refused();
      for (const permission of declaration.permissions) authority.page.activation.assertCurrent(permission);
      authority.check();
    },
    async connectionSlot(slotId: string, home: string | undefined) {
      authority.check();
      // Granted, not only declared (§13.5 C2): an installation the person has not given `connections:use` has no account to choose.
      authority.page.activation.assertCurrent(PLUGIN_CONNECTIONS_PERMISSION);
      const slot = await homeConnectionSlot(home, authority.page.activation.manifest.connections, slotId);
      if (slot?.binding !== "per_record") throw refused();
      authority.check();
      authority.page.activation.assertCurrent(PLUGIN_CONNECTIONS_PERMISSION);
      return { install_id: authority.page.activation.install_id, plugin_id: authority.page.activation.manifest.plugin_uuid, slot };
    },
    /** The page's installation for a connection card (§13.5 C2): who it is comes from the page; `granted` asks this installation's grant now. */
    connectionInstallation() {
      authority.check();
      const { activation } = authority.page;
      return { install_id: activation.install_id, plugin_id: activation.manifest.plugin_uuid, manifest: activation.manifest,
        granted(permission: string) { authority.check(); try { activation.assertCurrent(permission); return true; } catch { return false; } } };
    },
    ownedObject(object: {kind: string; id: string; project_id?: string | null}) {
      authority.check();
      if (!object || typeof object.kind !== "string" || typeof object.id !== "string" || !object.id || object.id.length > 256) throw refused();
      const reader = authority.page.activation.manifest.actions?.find(definition => isSubjectReader(definition.action) && definition.action.subject_kinds.includes(object.kind));
      if (!reader) throw refused();
      const project_id = reader.action.scope === "home" ? null : authority.page.project_id;
      if (object.project_id !== undefined && object.project_id !== project_id) throw refused();
      for (const permission of reader.action.permissions) authority.page.activation.assertCurrent(permission);
      return {kind: object.kind, id: object.id, project_id};
    },
    invoke(request: PageActionRequest) {
      authority.check();
      if (!authority.page.activation.invoke) throw refused();
      const bound = { ...request, origin_page: authority.page.origin_page };
      if (!request.mode && refreshCapability(authority.page.activation.manifest, request.reference.capability_id))
        return runRefreshAction(authority.page.refreshOwner.lifetime.signal, bound, authority.page.activation.invoke);
      return authority.page.activation.invoke(bound);
    },
    async resolveFiles(paths: readonly string[]) {
      await authority.page.assertScope?.(); authority.check();
      const resolveFiles = authority.page.activation.resolveFiles;
      if (!resolveFiles) throw refused();
      return resolveFiles(paths);
    },
    /** Registers the page's own files for one operation of the desktop shell (`takeFiles`); a newer registration takes its place. */
    async handOverFiles(operation: unknown, paths: readonly string[]) {
      if (!HANDOFF_OPERATIONS.includes(operation)) throw new ActionError("actions.input_invalid", "Unknown file operation", { text_key: "common.error.invalid" });
      await this.resolveFiles(paths); authority.check();
      (authority.page.handoffs ??= new Map()).set(operation as string, { files: JSON.stringify(paths), expires: Date.now() + HANDOFF_MS });
    } };
}

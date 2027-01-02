import { pluginDirectoryMarks } from "./plugin-directory.js";
import { projectPluginCatalog } from "./effective-plugin-manifests.js";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { isPluginOrPlatformId } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { PLUGIN_PACKAGE_FILES, type PluginInstanceRecord, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid } from "@molis-ai/molis-work-plugin-sdk";
import { escapeHtml, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { readSnapshotFile } from "@molis-ai/molis-work-storage";
import { projectDirectoryWords } from "@molis-ai/molis-work-ui-host";
import { describePluginTablesRefusal } from "./home-stores.js";
import { installedPageSelection, pluginPageRequest, pluginPagesFor } from "./plugin-page-authority.js";
import { webEntryMessage } from "./entry-user-action.js";
import { tellPluginEvents } from "./notifications/platform-notices.js";
import { handlePluginEventHttp, isPluginEventManagementPath } from "./plugin-stage-data-http.js";
import { isPluginPageUrl, pageContextReader, pluginRouteControl, projectRouteControl } from "./plugin-actions-client.js";
import { pluginCatalogFor } from "./home-side.js";
import { projectWorkspaceContext } from "./mcp-authority.js";
import type { PluginContextValue } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { dispatchRuntimePluginRoute, PLUGIN_MANAGEMENT_OPERATIONS } from "./plugin-route-operations.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { ensureProjectPlugins, type ProjectPluginPorts } from "./project-plugins.js";
import { projectPluginPlatform, projectPluginPlatforms } from "./project-plugin-state.js";
import { captureRuntimeStageOwner, projectHomeStageLocation, runtimePanelView } from "./project-plugin-stages.js";
import { announceProjectOpened } from "./workspace-settings-events.js";
import { LOCAL_PAGE_CSP, refuseLocalWebRequest, requestAbortSignal, requestHost, sendLocalWebRefusal, sendLocalWebJson } from "./web-http.js";
import { htmlLang } from "./web-locale.js";
import { captureWebSessionAuthority, shellPageRead, secretMatches } from "@molis-ai/molis-work-host-base";
import { directoryWordResolver } from "./ui-text-provider.js";
import type { InstalledPluginHostOptions } from "./installed-plugin-host.js";
import { ensureProjectInstalledPlugins } from "./project-plugin-ports.js";
import { hasPackage, type InstalledRelease } from "./installed-release.js";
import { installedRepairStage, installedWithdrawnStage } from "./installed-release.js";
import { studioPackageOf } from "./plugin-studio/put-back.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { versionStaysOpen, wayBackFrom } from "./plugin-version-open.js";
import { installedPluginManifest } from "./installed-stage-identity.js";
import { assertStageInstallation, FRAME_PARAM, FRAME_VALUE, installedStageIdentity, installedStageReleaseMatches, requestedStageInstallation } from "./installed-stage-identity.js";
import { pluginFrameDeclarations, stageDataAction } from "@molis-ai/molis-work-app-workbench";
import { createWorkbenchAppearancePorts } from "./web-appearance.js";
import { appearanceForHome } from "./product-home.js";
import { INSTALLED_PLUGIN_PAGE_CLASS, renderPluginDocumentShell,
  type PluginDirectoryEntry, type UnavailablePluginStage } from "./workbench-renderer.js";

/**
 * The project's plugin HTTP entry, the project-level counterpart of `shelf-part-http.ts`. Called only after the common local
 * transport Host/Origin/token checks. It serves every project plugin the same way and names none of them: the upgrade candidates,
 * the delivery-recovery paths and `/api/plugins/<plugin>/…`, whose shared operations live in `plugin-route-operations.ts`.
 */
export interface ProjectPluginHttpPorts extends ProjectPluginPorts {
  /** Who is calling through the page, for routes that forward to actions; without it a route runs under its plain controls. */
  routeCaller?(): Promise<ActionCallContext>;
  /** Optional title resolver for same-origin Referer URLs (`system.context` `page.title`). */
  titleOf?(page: URL): string | null;
  /** Optional lazy project working-folder reader (`system.context` `workspace`). */
  workspace?(): PluginContextValue<"workspace"> | null | Promise<PluginContextValue<"workspace"> | null>;
}

export async function handleProjectPluginHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: ProjectPluginHttpPorts): Promise<boolean> {
  const runtimeUpdates = url.pathname === "/api/plugins/runtime/updates" && request.method === "GET";
  const runtimeEvents = isPluginEventManagementPath(url.pathname);
  const pluginRoute = runtimeUpdates || runtimeEvents ? null : url.pathname.match(/^\/api\/plugins\/([^/]+)\/(.+)$/u);
  if (pluginRoute && !isPluginOrPlatformId(pluginRoute[1])) return false;
  if (!runtimeUpdates && !runtimeEvents && !pluginRoute) return false;
  const record = await ensureProjectPlugins(ports);
  if (record.failure) {
    sendLocalWebRefusal(response, new ActionError(record.failure.code, "Project plugin startup failed", record.failure));
    return true;
  }
  if (runtimeEvents) {
    const first = projectPluginPlatforms(record)[0];
    if (!first) { sendLocalWebRefusal(response, new ActionError("actions.service_unavailable", "No project plugin platform started", { text_key: "workbench.project-plugin-stages.start-failed" })); return true; }
    await handlePluginEventHttp(request, response, url, {
      events: first.events,
      eventsFor: pluginId => projectPluginPlatform(record, pluginId)?.events,
      projectId: ports.projectId,
      actorId: ports.actorId,
      decided: () => { if (ports.homeDirectory) tellPluginEvents(ports.homeDirectory, ports.projectId, first.events); },
    });
    return true;
  }
  if (runtimeUpdates) {
    const updates = projectPluginPlatforms(record).flatMap(platform => platform.upgradeCandidates());
    sendLocalWebJson(response, 200, { updates });
    return true;
  }
  const pluginId = pluginRoute![1]!, platform = projectPluginPlatform(record, pluginId);
  // A plugin that is not part of this partition falls through to 404; one that failed to start here answers 503.
  if (!platform) {
    const failure = record.partitions?.failure(pluginId);
    if (!failure && !record.partitions?.runs(pluginId)) return false;
    // Taken off since the project listed it (the person's uninstall lets its instance here go, 129-6 ⑤a): its own routes say it is not
    // installed, as they do while the instance is still there (`dispatchRuntimePluginRoute`); a lifecycle operation is another handler's.
    if (!failure && pluginInstallRecords(ports.store.db).get(pluginId)?.state === "uninstalled") {
      if (PLUGIN_MANAGEMENT_OPERATIONS.has(pluginRoute![2]!)) return false;
      sendLocalWebRefusal(response, new ActionError("actions.missing", "Plugin is not installed", { text_key: "workbench.installed-plugin.not-found" }));
      return true;
    }
    sendLocalWebRefusal(response, new ActionError(failure?.code ?? "actions.plugin_unavailable", "Project plugin is not running", {
      kind: "unavailable", text_key: failure?.text_key ?? (failure ? "workbench.project-plugin-stages.start-failed" : "workbench.project-plugin-stages.plugin-not-running"),
      text_args: failure?.text_args,
    }));
    return true;
  }
  await announceProjectOpened(platform, ports);
  const abort = new AbortController(), pageAuthority = pluginPageRequest(request);
  const stop = () => abort.abort(new ActionError("actions.cancelled", "Plugin call ended", { text_key: "common.error.cancelled" }));
  request.once("aborted", stop); response.once("close", stop);
  let routed: ReturnType<typeof projectRouteControl> | undefined;
  try {
    const current = () => { if (platform.supervisor.state(pluginId)?.status !== "running") throw new ActionError("actions.plugin_unavailable", "Plugin stopped", { text_key: "workbench.project-plugin-stages.plugin-not-running" }); };
    const plain = pluginRouteControl(pageAuthority ? AbortSignal.any([abort.signal, pageAuthority.signal]) : abort.signal, current, pageAuthority?.assertCurrent);
    abort.signal.throwIfAborted();
    const caller = await ports.routeCaller?.();
    abort.signal.throwIfAborted();
    const manifest = platform.supervisor.manifest(pluginId);
    const titleOf = (page: URL) => (manifest && isPluginPageUrl(page, pluginId) ? manifest.name : null) ?? ports.titleOf?.(page) ?? null;
    const workspace = ports.workspace
      ?? (ports.homeDirectory ? () => projectWorkspaceContext(pluginCatalogFor(ports.homeDirectory!), ports.homeDirectory!, ports.projectId) : undefined);
    const context_reader = pageContextReader(request, url, { titleOf, ...(workspace ? { workspace } : {}) });
    if (caller) routed = projectRouteControl(plain, ports.projectId, ports.actions.client, async () => { current(); }, { ...caller, ...(context_reader ? { context_reader } : {}) }, webEntryMessage(request),
      pageAuthority);
    return await dispatchRuntimePluginRoute(platform, pluginId, pluginRoute![2]!, request, response, url, ports.actorId, {
      async afterDispatch() { await platform.wiring.drain(); },
    }, { execution: routed?.control ?? plain, stop });
  } finally {
    stop(); routed?.end(); request.off("aborted", stop); response.off("close", stop);
  }
}

/**
 * A project's code packages as pages, preinstalled or installed by the person alike: each page frames the package's own `client.mjs`,
 * styled by its own `client.css`; its actions run in the ExtensionHost and are reached through the action directory like any other plugin's.
 */
export interface InstalledPluginHttpOptions extends Omit<InstalledPluginHostOptions, "homeDirectory"> {
  /** Without a Home there is nothing installed: the stages are none and a page is refused. */
  homeDirectory?: string;
  accountRegistration?: boolean;
  pageCsp?: string;
}

/** The directory and recovery information for installed packages. Pages come from the declared stage contributions. */
interface InstalledPluginEntry {
  directory: PluginDirectoryEntry;
  unavailable?: UnavailablePluginStage;
}

/** This Host's secret for the addresses of page code: drawn once per Host process, never written down or sent anywhere. */
const CLIENT_ADDRESS_SECRET = randomBytes(32);

/** A package's page files, each served at its own keyed address: the page's script and its stylesheet. */
type PageFile = typeof PLUGIN_PACKAGE_FILES.client | typeof PLUGIN_PACKAGE_FILES.style;

/**
 * The key in the address of one of a plugin's page files, made from this Host's own secret and the file's name: only the workbench's own
 * page read hands it out, so another site, even from a sandboxed frame of its own (`Origin: null` too), cannot name the address, read the
 * file, or learn that the plugin is installed, however public the package's hash is; a script's key never opens its stylesheet (C-01).
 */
function codeFileKey(file: PageFile, pluginId: string, sha256: string): string {
  return createHmac("sha256", CLIENT_ADDRESS_SECRET).update(file + "\0" + pluginId + "\0" + sha256).digest("hex");
}

/** The key in the address of a plugin's page code (`client.mjs`). */
export const codeClientKey = (pluginId: string, sha256: string): string => codeFileKey(PLUGIN_PACKAGE_FILES.client, pluginId, sha256);
/** The key in the address of a plugin's page stylesheet (`client.css`). */
export const codeStyleKey = (pluginId: string, sha256: string): string => codeFileKey(PLUGIN_PACKAGE_FILES.style, pluginId, sha256);

/**
 * Whether a request for a code package's `client.mjs` is the plugin frame loading it: the frame is a sandboxed srcdoc, so its origin is
 * opaque and its module import arrives with `Origin: null` as a script load (C-01).
 */
export function codeClientRequest(headers: Readonly<Record<string, string | string[] | undefined>>): boolean {
  return headers.origin === "null" && headers["sec-fetch-dest"] === "script";
}

/**
 * Whether a request for a code package's `client.css` is the plugin frame linking it: the frame links it as a CORS stylesheet
 * (`crossorigin`), so from its opaque origin it arrives with `Origin: null` as a style load (C-01).
 */
export function codeStyleRequest(headers: Readonly<Record<string, string | string[] | undefined>>): boolean {
  return headers.origin === "null" && headers["sec-fetch-dest"] === "style";
}

/** Each page file's digest as the package's installation recorded it, the key of its address, and what it is served as. */
const PAGE_FILES = {
  [PLUGIN_PACKAGE_FILES.client]: { sha: (release: InstalledRelease) => release.packaged.code?.clientSha256, key: codeClientKey,
    request: codeClientRequest, type: "text/javascript; charset=utf-8" },
  [PLUGIN_PACKAGE_FILES.style]: { sha: (release: InstalledRelease) => release.packaged.code?.styleSha256, key: codeStyleKey,
    request: codeStyleRequest, type: "text/css; charset=utf-8" },
} as const satisfies Record<PageFile, unknown>;

/**
 * One page file a code package was installed with, when the address names its hash and carries this Host's key for it: read from the
 * package the installation runs and checked against the hash recorded for it. Anything else is null.
 */
function installedPageFile(release: InstalledRelease, file: PageFile, address: { version: string | null; key: string | null }): Buffer | null {
  const sha = PAGE_FILES[file].sha(release);
  if (!sha || address.version !== sha || !address.key) return null;
  if (!secretMatches(PAGE_FILES[file].key(release.pluginId, sha), address.key)) return null;
  const bytes = readSnapshotFile(join(release.directory, file), 64 * 1024 * 1024);
  return createHash("sha256").update(bytes).digest("hex") === sha ? bytes : null;
}

/** The `client.mjs` a code package was installed with, at the address its Host handed out (`installedPageFile`). */
export const installedCodeClient = (release: InstalledRelease, address: { version: string | null; key: string | null }): Buffer | null =>
  installedPageFile(release, PLUGIN_PACKAGE_FILES.client, address);
/** A kept release's directory words, read from its own package (not the Host's `installedPluginWords`, which finds an installation by UUID). */
function releaseDirectoryWords(release: InstalledRelease) {
  return projectDirectoryWords(release.packaged.manifest, directoryWordResolver(release.packaged.localePacks ?? null), release.packaged.iconDataUris);
}

function installedPluginPage(input: {
  home: string; actorId: string; projectId: string | null; prefix: string; release: InstalledRelease;
  accountRegistration?: boolean;
  running(): PluginInstanceRecord | undefined; scope: "home" | "project";
  selection?: ReturnType<typeof installedPageSelection>;
}) {
  const { release, projectId, prefix } = input, record = input.running();
  const unavailable = () => new ActionError("actions.provider_changed", "Installed plugin version changed", { text_key: "workbench.project.error.plugin-changed" });
  if (!record || record.state !== "running" || record.plugin_id !== release.pluginId || record.package_digest !== release.digest) throw unavailable();
  const { install_id, installation_generation, manifest_digest } = record;
  const pages = pluginPagesFor(input.home);
  const authorization = pages.open(release.pluginId, projectId, input.actorId, undefined, input.selection ?? {
    install_id, installation_generation, project_id: input.scope === "home" ? null : projectId,
    assertCurrent() {
      const current = input.running();
      if (!current || current.state !== "running" || current.install_id !== install_id
        || current.installation_generation !== installation_generation || current.manifest_digest !== manifest_digest) throw unavailable();
    },
  });
  if (versionStaysOpen(input.home, release.pluginId, projectId)) Object.assign(authorization, { version_notice: true });
  const files = new Map<string, () => Buffer | null>();
  const address = (file: PageFile) => {
    const sha = PAGE_FILES[file].sha(release);
    if (!sha) return undefined;
    const key = PAGE_FILES[file].key(release.pluginId, sha);
    const path = prefix + "/plugins/" + release.pluginId + "/" + file + "?v=" + sha + "&k=" + key;
    if (!input.accountRegistration) return path;
    // This random address is scoped to this one file. Never put the page ID or the session proof in the frame.
    const issued = path + "&r=" + randomBytes(24).toString("hex");
    files.set(issued, () => installedPageFile(release, file, { version: sha, key }));
    return issued;
  };
  const client = address(PLUGIN_PACKAGE_FILES.client), style = address(PLUGIN_PACKAGE_FILES.style);
  if (files.size) pages.bindFrameFiles(authorization.page_id, files);
  const page = {
    mode: "code",
    plugin_id: release.pluginId,
    ...pluginFrameDeclarations(release.packaged.manifest.ui),
    ...(client ? { client } : {}),
    ...(style ? { style } : {}),
  };
  return { authorization, page };
}

/** The card in place of a plugin whose package cannot be read; the person's own is put back from what the Studio keeps of it. */
async function repairStageOf(home: string, damaged: { record: PluginInstanceRecord; manifest?: PluginManifest } | undefined, prefix: string) {
  if (!damaged) return undefined;
  const kept = damaged.manifest ? undefined : (await studioPackageOf(home, damaged.record))?.manifest;
  return installedRepairStage({ ...damaged, ...(kept ? { kept } : {}) }, "project", prefix);
}

export async function installedPluginEntries(options: InstalledPluginHttpOptions): Promise<InstalledPluginEntry[]> {
  if (!options.homeDirectory) return [];
  const home = options.homeDirectory;
  const installed = await ensureProjectInstalledPlugins({ ...options, homeDirectory: home }), prefix = options.routePrefix ?? "";
  const catalog = projectPluginCatalog(home);
  // The installed-package host owns every installation with a package (129-6 ⑤a), and each one's page comes from its package (④a).
  const records = installed.records().filter(hasPackage), stages = new Map<string, NonNullable<ReturnType<typeof installedRepairStage>>>();
  for (const item of records) { const stage = await repairStageOf(home, installed.recovery.damaged(item), prefix); if (stage) stages.set(item.plugin_id, stage); }
  return records.flatMap((item): InstalledPluginEntry[] => {
    const repair = stages.get(item.plugin_id);
    if (repair) return [repair];
    const release = installed.releaseFor(item.plugin_id);
    if (!release) {
      // A member the release no longer ships (`plugin.package_withdrawn`) does not vanish from the page: its card says it is unavailable and why.
      if (installed.recoveryErrors.code(item.plugin_id) !== "plugin.package_withdrawn") return [];
      const withdrawn = installedWithdrawnStage(item, installedPluginManifest(options.store.db, item.install_id)?.manifest, "project",
        installed.recoveryErrors.get(item.plugin_id) ?? uiText.text("workbench.plugin-package.error.withdrawn"));
      return withdrawn ? [withdrawn] : [];
    }
    const surface = release.pluginId, words = releaseDirectoryWords(release), label = words.name;
    const directory: PluginDirectoryEntry = { plugin_id: item.plugin_id, ...pluginDirectoryMarks(item.plugin_id, release.packaged.manifest, catalog), ...words };
    const tables = release.packaged.manifest.databases;
    if ((item.state === "disabled" || item.state === "crashed") && item.last_error_code && tables?.partition &&
        release.packaged.manifest.ui.views?.some(view => view.slot === "stage")) {
      const failure = installed.recoveryErrors.get(item.plugin_id);
      const code = item.last_error_code;
      const upgrade = describePluginTablesRefusal(home, item.plugin_id, options.store.path, { code });
      if (upgrade) return [{ directory, unavailable: {
        surface, label, scope: "project", reason: failure ?? "", plugin_id: item.plugin_id, code,
        upgrade: { title: label, reason: upgrade.reason, diagnostic_id: upgrade.diagnostic_id, reload_href: null },
      } }];
    }
    const reason = installed.recoveryErrors.get(item.plugin_id);
    const code = installed.recoveryErrors.code(item.plugin_id) ?? null;
    // A version that took another's place and does not start, here or in this space alone: its page says so and has the way back to the one before.
    const back = item.state === "disabled" || !words.ui.views.some(view => view.slot === "stage") ? {} : wayBackFrom(home, item.plugin_id);
    const down = "goes_back" in back && (item.state === "crashed" || item.state === "quarantined" || existingPartitionPluginHost(home)?.failure(item.plugin_id, options.projectId) !== undefined);
    if (down) return [{ directory, unavailable: { surface, label, scope: "project", reason: reason ?? uiText.text("workbench.project-plugin-stages.plugin-not-running"), plugin_id: item.plugin_id, code, restart: null, ...back } }];
    if (reason !== undefined && item.state !== "disabled" && item.state !== "quarantined"
        && words.ui.views.some(view => view.slot === "stage")) {
      return [{ directory, unavailable: { surface, label, scope: "project", reason, plugin_id: item.plugin_id, code, restart: null } }];
    }
    if (item.state !== "running" || installed.recoveryErrors.has(item.plugin_id)
        || !installedStageReleaseMatches(item, release, installed.platformFor(item.plugin_id).supervisor.manifest(item.plugin_id))) return [];
    return [{ directory }];
  });
}

function recoveryHtml(error: string): string {
  return '<main class="' + INSTALLED_PLUGIN_PAGE_CLASS + '"><h1>' + escapeHtml(uiText.text("workbench.installed-plugin.recovery-title")) + '</h1><p role="alert" translate="no">'
    + escapeHtml(error) + '</p><p>' + escapeHtml(uiText.text("workbench.installed-plugin.recovery-hint")) + '</p></main>';
}

/** Serve only an already-issued frame file in the active account. Never open a project or forward a cookie-less request to business routes. */
export function serveAccountFrameFile(request: IncomingMessage, response: ServerResponse, url: URL, bind: () => string | undefined): boolean {
  const match = /^\/projects\/[^/]+\/plugins\/([^/]+)\/(client\.mjs|client\.css)$/u.exec(url.pathname);
  if (!match || request.method !== "GET" || !isPluginUuid(match[1]!)) return false;
  const file = match[2] as PageFile;
  const home = PAGE_FILES[file].request(request.headers) ? bind() : undefined;
  if (home) {
    try {
      const body = pluginPagesFor(home).readFrameFile(url.pathname + url.search);
      if (body) return sendPageFile(response, file, body, "private, no-store");
    } catch { /* A closed page, withdrawn installation or unreadable file is unavailable. */ }
  }
  response.writeHead(404, { "cache-control": "no-store", vary: "Origin" });
  response.end();
  return true;
}

/** One page file of a running package in this project, to its frame's load only and at the keyed address its page read handed out (C-01). */
async function serveInstalledPageFile(request: IncomingMessage, response: ServerResponse, url: URL, options: InstalledPluginHttpOptions, pluginId: string, file: PageFile) {
  const missing = () => { response.writeHead(404, { "cache-control": "no-store", vary: "Origin" }); response.end(); return true; };
  if (!PAGE_FILES[file].request(request.headers) || !options.homeDirectory) return missing();
  const installed = await ensureProjectInstalledPlugins({ ...options, homeDirectory: options.homeDirectory });
  const record = installed.records().find(item => item.plugin_id === pluginId && hasPackage(item));
  if (!record || record.state !== "running") return missing();
  const release = installed.releaseFor(pluginId);
  if (!installedStageReleaseMatches(record, release, installed.platformFor(pluginId).supervisor.manifest(pluginId))) return missing();
  const body = installedPageFile(release, file, { version: url.searchParams.get("v"), key: url.searchParams.get("k") });
  if (!body) return missing();
  return sendPageFile(response, file, body, "private, max-age=31536000, immutable");
}

function sendPageFile(response: ServerResponse, file: PageFile, body: Buffer, cache: string) {
  response.writeHead(200, { "content-type": PAGE_FILES[file].type, "content-length": body.byteLength,
    "cache-control": cache, "x-content-type-options": "nosniff", "access-control-allow-origin": "null", vary: "Origin" });
  response.end(body);
  return true;
}

/**
 * `/plugins/<id>` (a package's page) and its `client.mjs` and `client.css` for a package running in this project, preinstalled or installed
 * by the person alike; anything else is not ours.
 */
export async function handleInstalledPluginHttp(request: IncomingMessage, response: ServerResponse, url: URL, options: InstalledPluginHttpOptions, controlToken: string): Promise<boolean> {
  const installedPage = /^\/plugins\/([^/]+)$/u.exec(url.pathname);
  const installedFile = /^\/plugins\/([^/]+)\/(client\.mjs|client\.css)$/u.exec(url.pathname);
  const pluginId = (installedPage ?? installedFile)?.[1];
  if (!pluginId || !isPluginUuid(pluginId)) return false;
  const method = request.method ?? "GET", prefix = options.routePrefix ?? "";
  if (installedFile) return method === "GET" ? serveInstalledPageFile(request, response, url, options, pluginId, installedFile[2] as PageFile) : false;
  const framed = url.searchParams.get(FRAME_PARAM) === FRAME_VALUE;
  const projection = installedPage && framed && request.headers.accept === "application/json";
  if (projection && (method !== "GET" || !shellPageRead(request, "http://" + requestHost(request)))) {
    refuseLocalWebRequest(response);
    return true;
  }
  const pageAuthority = pluginPageRequest(request), disconnected = requestAbortSignal(request, response);
  const signal = pageAuthority ? AbortSignal.any([pageAuthority.signal, disconnected.signal]) : disconnected.signal;
  const currentSession = captureWebSessionAuthority();
  const assertCurrent = () => {
    currentSession();
    signal.throwIfAborted();
    pageAuthority?.assertCurrent();
  };
  const sendHtml = (html: string) => {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "content-security-policy": options.pageCsp ?? LOCAL_PAGE_CSP,
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
    });
    response.end(html);
    return true;
  };
  try {
    if (!options.homeDirectory) throw new ActionError("actions.unavailable", "Plugin installation requires a home directory", { text_key: "common.error.unavailable" });
    const expected = installedPage && method === "GET" ? requestedStageInstallation(url) : undefined;
    if (expected?.scope === "home") throw new ActionError("actions.provider_changed", "Stage installation changed", { text_key: "workbench.project.error.plugin-changed" });
    const installed = await ensureProjectInstalledPlugins({ ...options, homeDirectory: options.homeDirectory });
    assertCurrent();
    const current = () => installed.records().find(item => item.plugin_id === pluginId && hasPackage(item));
    const record = current();
    if (expected) assertStageInstallation("project", record, expected);
    if (!record) return false;
    if (!installedPage || method !== "GET") return false;
    const damage = !framed && installed.recovery.damaged(record);
    const repair = damage && await repairStageOf(options.homeDirectory, damage, prefix);
    if (repair) {
      response.writeHead(302, { location: prefix + "/?openSurface=" + encodeURIComponent(repair.unavailable.surface), "cache-control": "no-store" });
      response.end();
      return true;
    }
    const release = installed.releaseFor(pluginId);
    const manifest = installed.platformFor(pluginId).supervisor.manifest(pluginId);
    if (!installedStageReleaseMatches(record, release, manifest)) {
      if (expected) throw new ActionError("actions.provider_changed", "Stage installation changed", { text_key: "workbench.project.error.plugin-changed" });
      throw new ActionError("actions.missing", "Installed plugin release not found", { text_key: "workbench.installed-plugin.not-found" });
    }
    if (!framed) {
      response.writeHead(302, { location: prefix + "/?openSurface=" + encodeURIComponent(release.pluginId), "cache-control": "no-store" });
      response.end();
      return true;
    }
    const recoveryError = installed.recoveryErrors.get(pluginId);
    if (recoveryError) return sendHtml(recoveryHtml(recoveryError));
    assertStageInstallation("project", current(), expected ?? installedStageIdentity("project", record));
    const platform = installed.platformFor(pluginId);
    const entry = manifest && { manifest };
    const settings = url.searchParams.get("settings"), named = (["side", "home", "settings"] as const).filter(name => url.searchParams.has(name));
    const slot = named[0] ?? "side", viewId = named.length ? url.searchParams.get(slot) : null;
    if (named.length > 1 || settings !== null && !projection)
      throw new ActionError("actions.input_invalid", "Invalid page surface", { text_key: "common.error.invalid" });
    const panel = entry && viewId !== null ? runtimePanelView(platform, entry, slot, viewId) : undefined;
    const owner = viewId === null ? entry && captureRuntimeStageOwner(platform, "project", entry) : panel?.owner;
    if (!owner) throw new ActionError("actions.provider_changed", "Stage instance changed", { text_key: "workbench.project.error.plugin-changed" });
    assertCurrent();
    const document = installedPluginPage({ home: options.homeDirectory, actorId: options.actorId ?? "web-user", projectId: options.projectId,
      prefix, release, accountRegistration: options.accountRegistration, scope: "project", running: current, selection: installedPageSelection(record, options.projectId, current, owner,
        panel && viewId !== null ? { view_id: viewId, surface: panel.mount.surface, slot } : undefined) });
    if (projection) {
      sendLocalWebJson(response, 200, document);
      return true;
    }
    const main = projectHomeStageLocation(owner.entry.manifest, owner.view);
    const mount = panel?.mount ?? (main && { contribution_id: owner.view.descriptor.contribution_id, surface: main.surface, target_slot_id: "workbench.main" });
    return sendHtml(renderPluginDocumentShell({ ui: release.packaged.manifest.ui, plugin_id: pluginId, side_view_id: viewId ?? undefined, lang: htmlLang(),
      appearance: createWorkbenchAppearancePorts(appearanceForHome(options.homeDirectory)).current(),
      title: releaseDirectoryWords(release).name, mount, query: !panel && Boolean(stageDataAction(owner.entry.manifest)), producer: owner.producer,
      project_id: options.projectId, route_prefix: prefix, control_token: controlToken,
      accountRegistration: options.accountRegistration, ...document }));
  } catch (error) {
    sendLocalWebRefusal(response, error);
    return true;
  } finally {
    disconnected.dispose();
  }
}

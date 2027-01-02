import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { ACTION_ERROR_TEXT_KEYS, ActionError, requireSynchronous, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import { capability, subjectKeyOf, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { BROWSER_MESSAGE_MAX_BYTES, BROWSER_SOCKET_PATH, type BrowserClientMessage, type BrowserServerMessage } from "@molis-ai/molis-work-contracts/services/browser";
import type { HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { bindWebSocketAuthority, hostLog, localizeActionErrorResponse, localizeWebErrorMessage, pageOwnRequest, webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { actionErrorKind, actionErrorResponse } from "@molis-ai/molis-work-plugin-sdk";
import { browserErrors, isBrowserError, type BrowserHost, type BrowserListener, type BrowserPage } from "@molis-ai/molis-work-service-browser";
import type { RawData, WebSocket } from "ws";
import { webEffectControl } from "../authorization-settings-control.js";
import { readNativePluginJsonBody, writeNativePluginJsonResponse } from "../native-plugin-http.js";
import { servePageSocket } from "../page-socket.js";
import { homePermissionServiceFor } from "../permission-host.js";
import { pluginPageRequest } from "../plugin-page-authority.js";
import type { HostActionClients, HostProjects } from "../project-host-ports.js";
import { responseAbortSignal, webEntryDoor, webEntryProvider } from "../web-entry-actions.js";
import { sendLocalWebRefusal, sendMethodNotAllowed, writeLocalJson } from "../web-http.js";
import { resolveWebLocale } from "../web-locale.js";
import { type BrowserConversations, isConversationId, sendGlance, tellPages } from "./browser-pages.js";
import type { WebCoreAttachments } from "../web-routing.js";

// --- Surface registry and per-site permission decisions ---

interface SurfaceSiteDecision { readonly scope: string; readonly decision: "allow" | "block"; readonly at: string }

interface BrowserSurfaceProvider {
  driverFor(projectId: string, conversation: string): Promise<HostSurfaceDriver | null>;
  /** The person turned AI's use of the browser off. */
  off?(): boolean;
  /** They give the page of a conversation back to the round that waits for it (`BrowserPage.handBack`). */
  handBack?(projectId: string, conversation: string): void;
  /** The person's own page there, to look at; null while they have been nowhere on it. */
  personPage?(projectId: string): HostSurfaceDriver | null;
  /** That conversation is archived or deleted: its page closes. */
  conversationOver?(projectId: string, conversation: string): Promise<void>;
}

const providers = new WeakMap<object, BrowserSurfaceProvider>();

export function registerBrowserSurfaces(owner: object, provider: BrowserSurfaceProvider): () => void {
  providers.set(owner, provider);
  return () => { if (providers.get(owner) === provider) providers.delete(owner); };
}

export function browserSurfacesFor(owner: object): BrowserSurfaceProvider | undefined {
  return providers.get(owner);
}

const PERSON_CALLER: PermissionCaller = { principal: { kind: "human", entry: "workbench" }, project_id: null };
const HOME_SCOPE = { kind: "home" } as const;
const BROWSER_SUBJECT_PREFIX = "browser:";
/** The switch covers every AI, the Assistant's and any plugin's. It is kept under the key it always had, so what the person turned off stays off. */
const AI_SUBJECT = subjectKeyOf({ kind: "assistant" });
const SITE_ORIGIN_PATTERN = /^https?:\/\/[^/?#\s]+$/u;

/**
 * Sites the person allowed without asking or blocked outright, and the switch for whether AI may use the browser at all.
 * Stored solely in UnifiedPermissionService (`permission_grants`, Decision 70 / D-26 · zero legacy migration):
 * any leftover `browser/sites.json` on disk is ignored so revoked grants cannot resurrect across restarts (`C-09`).
 */
export class BrowserSiteDecisions {
  constructor(private readonly homeDirectory: string) {}

  private service() {
    return homePermissionServiceFor(this.homeDirectory);
  }

  get enabled(): boolean { return !this.#off(capability.operateBrowser); }

  setEnabled(enabled: boolean): void { this.#turn(capability.operateBrowser, enabled); }

  /** Whether a round may act on pages this computer serves without asking, where its project is not cautious (Decision 138). */
  get localPagesUnasked(): boolean { return !this.#off(capability.operateLocalPage); }

  setLocalPagesUnasked(unasked: boolean): void { this.#turn(capability.operateLocalPage, unasked); }

  /** A switch over every AI that is on until the person turns it off. */
  #off(name: string): boolean {
    return this.service().listGrantsSync({ scopeKey: "home", subjectKey: AI_SUBJECT, capabilityPrefix: name, effect: "deny" }).some(row => row.capability === name);
  }

  #turn(name: string, enabled: boolean): void {
    this.service().patchToggleSync(PERSON_CALLER, { scope: HOME_SCOPE, subjectKey: AI_SUBJECT, capability: name, enabled });
  }

  list(): readonly SurfaceSiteDecision[] {
    return this.service()
      .listGrantsSync({ scopeKey: "home", capabilityPrefix: capability.operateSurface })
      .filter(row => row.subjectKey.startsWith(BROWSER_SUBJECT_PREFIX) && row.capability === capability.operateSurface)
      .map(row => ({
        scope: row.subjectKey.slice(BROWSER_SUBJECT_PREFIX.length),
        decision: row.effect === "allow" ? ("allow" as const) : ("block" as const),
        at: row.createdAt,
      }));
  }

  blocked(scope: string): boolean {
    return this.service().listGrantsSync({
      scopeKey: "home",
      subjectKey: subjectKeyOf({ kind: "browser", origin: scope }),
      capabilityPrefix: capability.operateSurface,
      effect: "deny",
    }).some(row => row.capability === capability.operateSurface);
  }

  set(scope: string, decision: "allow" | "block" | "forget"): readonly SurfaceSiteDecision[] {
    if (!SITE_ORIGIN_PATTERN.test(scope)) throw browserErrors.invalid("Expected an HTTP or HTTPS origin", { key: "workbench.browser.error.site-address" });
    const service = this.service();
    const subjectKey = subjectKeyOf({ kind: "browser", origin: scope });
    if (decision === "forget") {
      const existing = service.listGrantsSync({ scopeKey: "home", subjectKey, capabilityPrefix: capability.operateSurface })
        .filter(row => row.capability === capability.operateSurface);
      if (existing.length) service.applySync(PERSON_CALLER, existing.map(row => ({ kind: "revoke" as const, grantId: row.grantId })));
      return this.list();
    }
    service.applySync(PERSON_CALLER, [{
      kind: "store",
      input: {
        scope: HOME_SCOPE,
        subjectKey,
        capability: capability.operateSurface,
        origin: "explicit_grant",
        source: "ui_toggle",
        subjectLabel: { literal: scope },
      },
      effect: decision === "allow" ? "allow" : "deny",
      liftsDeny: true,
    }]);
    return this.list();
  }
}

// --- Browser HTTP endpoints ---

interface BrowserSettingsEntry {
  readonly browsers: () => BrowserHost;
  /** The person's standing decisions about sites, and how a running runtime hears a change. */
  readonly sites?: BrowserSiteDecisions;
}

export interface BrowserHttpPorts extends BrowserSettingsEntry {
  readonly projectExists: (projectId: string) => boolean | Promise<boolean>;
  readonly host?: Pick<HostActionClients, "actionClient" | "homeActionClient"> & Pick<HostProjects, "lifecycle">;
  readonly assertAccountCurrent?: () => void;
}

const browserDoor = webEntryDoor<BrowserSettingsEntry>("browser");
const browserWrite = { scope: "home", effect: "local_write" } as const;

function readBrowserSettings(entry: BrowserSettingsEntry, section: "search_engine" | "ai" | "local_pages" | "sites" | "all") {
  if (section === "search_engine") {
    const search = entry.browsers().search;
    return { selected: search.selected()?.id ?? null, engines: search.choices };
  }
  if (section === "ai") {
    if (!entry.sites) throw new ActionError("actions.unavailable", "Browser AI settings unavailable", { text_key: "common.error.unavailable" });
    return { enabled: entry.sites.enabled };
  }
  if (section === "local_pages") {
    if (!entry.sites) throw new ActionError("actions.unavailable", "Browser AI settings unavailable", { text_key: "common.error.unavailable" });
    return { unasked: entry.sites.localPagesUnasked };
  }
  if (section === "sites") {
    if (!entry.sites) throw new ActionError("actions.unavailable", "Browser site decisions unavailable", { text_key: "common.error.unavailable" });
    return { sites: entry.sites.list() };
  }
  const search = entry.browsers().search;
  return {
    selected: search.selected()?.id ?? null,
    engines: search.choices,
    ...(entry.sites ? { enabled: entry.sites.enabled, local_pages_unasked: entry.sites.localPagesUnasked, sites: entry.sites.list() } : {}),
  };
}

function selectBrowserSearchEngine(entry: BrowserSettingsEntry, engine: unknown) {
  const search = entry.browsers().search;
  search.select(engine);
  return { selected: search.selected()?.id ?? null, engines: search.choices };
}

function setBrowserAiEnabled(entry: BrowserSettingsEntry, enabled: boolean) {
  if (!entry.sites) throw new ActionError("actions.unavailable", "Browser AI settings unavailable", { text_key: "common.error.unavailable" });
  entry.sites.setEnabled(enabled);
  return { enabled: entry.sites.enabled };
}

function setLocalPagesUnasked(entry: BrowserSettingsEntry, unasked: boolean) {
  if (!entry.sites) throw new ActionError("actions.unavailable", "Browser AI settings unavailable", { text_key: "common.error.unavailable" });
  entry.sites.setLocalPagesUnasked(unasked);
  return { unasked: entry.sites.localPagesUnasked };
}

function decideBrowserSite(entry: BrowserSettingsEntry, scope: string, decision: "allow" | "block" | "forget") {
  if (!entry.sites) throw new ActionError("actions.unavailable", "Browser site decisions unavailable", { text_key: "common.error.unavailable" });
  if (!SITE_ORIGIN_PATTERN.test(scope)) throw new ActionError("actions.input_invalid", "Expected an HTTP or HTTPS origin", { text_key: "workbench.browser.error.site-address" });
  const sites = entry.sites.set(scope, decision);
  return { sites };
}

export const browserActions = {
  read: browserDoor.define({
    capability_id: "browser.settings.read",
    scope: "home",
    effect: "read",
    title: "Read browser settings",
    description: "Read the person's side-panel browser search engine, AI browser switch, whether pages of this computer are asked about, and per-site decisions.",
    input_schema: { type: "object", properties: { section: { enum: ["search_engine", "ai", "local_pages", "sites", "all"] } } },
  }, (entry, input, caller) => {
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return readBrowserSettings(entry, input.section ?? "all");
  }),
  searchEngine: browserDoor.define({
    capability_id: "browser.search_engine.set",
    ...browserWrite,
    title: "Set browser search engine",
    description: "Select the default address-bar search engine for the side-panel browser.",
    input_schema: { type: "object", properties: { engine: { type: "string", minLength: 1 } }, required: ["engine"] },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return selectBrowserSearchEngine(entry, input.engine);
  }),
  ai: browserDoor.define({
    capability_id: "browser.ai.set",
    ...browserWrite,
    title: "Set browser AI access",
    description: "Enable or disable AI access to the side-panel browser.",
    input_schema: { type: "object", properties: { enabled: { type: "boolean" } }, required: ["enabled"] },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return setBrowserAiEnabled(entry, input.enabled);
  }),
  localPages: browserDoor.define({
    capability_id: "browser.local_pages.set",
    ...browserWrite,
    title: "Set whether local pages are asked about",
    description: "Let AI act on pages this computer serves (localhost) without asking at each step, or have every step asked. Uploads and projects set to Cautious always ask.",
    input_schema: { type: "object", properties: { unasked: { type: "boolean" } }, required: ["unasked"] },
  }, async (entry, input, caller) => {
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return setLocalPagesUnasked(entry, input.unasked);
  }),
  decideSite: browserDoor.define({
    capability_id: "browser.sites.decide",
    ...browserWrite,
    title: "Decide browser site permission",
    description: "Allow, block, or forget AI access for one HTTP or HTTPS origin in the side-panel browser.",
    input_schema: {
      type: "object",
      properties: { scope: { type: "string", minLength: 1 }, decision: { enum: ["allow", "block", "forget"] } },
      required: ["scope", "decision"],
    },
  }, async (entry, input, caller) => {
    if (!SITE_ORIGIN_PATTERN.test(input.scope)) throw new ActionError("actions.input_invalid", "Expected an HTTP or HTTPS origin", { text_key: "workbench.browser.error.site-address" });
    await caller.beforeEffect();
    requireSynchronous(caller.assert_authority_current?.());
    caller.signal?.throwIfAborted();
    return decideBrowserSite(entry, input.scope, input.decision);
  }),
};

export const browserSettingsProvider = (): ActionProviderRegistration =>
  webEntryProvider("system.browser", "浏览器", Object.values(browserActions), { owner: "workbench", key: "workbench.provider.browser" });

const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
/** The longest file name a file system holds (NAME_MAX), in UTF-8 bytes. */
const MAX_NAME_BYTES = 255;
const PROJECT_BROWSER_ROUTE = /^\/projects\/([^/]+)\/api\/browser\/(upload|capture|picture|glance|downloads\/([A-Za-z0-9-]{8,80}))$/u;

export async function handleBrowserHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: BrowserHttpPorts): Promise<boolean> {
  const fail = (error: unknown) => {
    const failed = localizeActionErrorResponse(error);
    writeLocalJson(response, failed.status, failed.body);
  };
  const isSettingsRoute = url.pathname === "/api/browser/search-engine"
    || ((url.pathname === "/api/browser/ai" || url.pathname === "/api/browser/local-pages") && Boolean(ports.sites))
    || (url.pathname === "/api/browser/sites" && Boolean(ports.sites));
  const match = isSettingsRoute ? null : PROJECT_BROWSER_ROUTE.exec(url.pathname);
  if (!isSettingsRoute && !match) return false;
  const control = webEffectControl(request, response, ports.host, ports.assertAccountCurrent);
  const assertWorkbench = () => {
    control.assertCurrent();
    if (!webManagementAuthenticated(request) || !pageOwnRequest(request)
      || pluginPageRequest(request) || request.headers["x-molis-plugin-page"] !== undefined || request.headers["x-molis-context-page"] !== undefined) {
      throw new ActionError("actions.forbidden", "Browser access belongs to the person's own page", { text_key: "common.error.forbidden" });
    }
  };
  try {
    if (isSettingsRoute) {
      const entry: BrowserSettingsEntry = { browsers: ports.browsers, ...(ports.sites ? { sites: ports.sites } : {}) };
      const call = ports.host ? { host: ports.host, request, entry, signal: responseAbortSignal(response), assertCurrent: assertWorkbench } : undefined;
      try {
        if (url.pathname === "/api/browser/search-engine") {
          if (request.method === "POST") {
            assertWorkbench();
            const body = await readNativePluginJsonBody(request);
            assertWorkbench();
            if (typeof body.engine !== "string" || !body.engine) {
              throw browserErrors.load_failed("Unknown browser search engine", { key: "common.error.invalid" });
            }
            const result = call
              ? await browserDoor.invoke(call, browserActions.searchEngine.definition, { engine: body.engine })
              : selectBrowserSearchEngine(entry, body.engine);
            assertWorkbench();
            writeNativePluginJsonResponse(response, { status: 200, body: result });
            return true;
          }
          if (request.method !== "GET") {
            sendMethodNotAllowed(response, ["GET", "POST"]);
            return true;
          }
          assertWorkbench();
          const result = call
            ? await browserDoor.invoke(call, browserActions.read.definition, { section: "search_engine" })
            : readBrowserSettings(entry, "search_engine");
          assertWorkbench();
          writeNativePluginJsonResponse(response, { status: 200, body: result });
          return true;
        }
        if (url.pathname === "/api/browser/ai" && ports.sites) {
          // Whether AI may use the side panel browser at all; the next round reads this when it starts, one under way before each look and act.
          if (request.method === "GET") {
            assertWorkbench();
            const result = call
              ? await browserDoor.invoke(call, browserActions.read.definition, { section: "ai" })
              : readBrowserSettings(entry, "ai");
            assertWorkbench();
            writeNativePluginJsonResponse(response, { status: 200, body: result });
            return true;
          }
          if (request.method === "POST") {
            assertWorkbench();
            const body = await readNativePluginJsonBody(request, 1_000);
            assertWorkbench();
            if (typeof body.enabled !== "boolean") throw new ActionError("actions.input_invalid", "Expected a boolean browser setting", { text_key: "common.error.invalid" });
            const result = call
              ? await browserDoor.invoke(call, browserActions.ai.definition, { enabled: body.enabled })
              : setBrowserAiEnabled(entry, body.enabled);
            assertWorkbench();
            writeNativePluginJsonResponse(response, { status: 200, body: result });
            return true;
          }
          return false;
        }
        if (url.pathname === "/api/browser/local-pages" && ports.sites) {
          // Whether steps on pages this computer serves go on unasked; a round under way hears it at its next step.
          if (request.method !== "GET" && request.method !== "POST") return false;
          assertWorkbench();
          let result: { unasked: boolean };
          if (request.method === "GET") result = (call ? await browserDoor.invoke(call, browserActions.read.definition, { section: "local_pages" }) : readBrowserSettings(entry, "local_pages")) as typeof result;
          else {
            const { unasked } = await readNativePluginJsonBody(request, 1_000);
            assertWorkbench();
            if (typeof unasked !== "boolean") throw new ActionError("actions.input_invalid", "Expected a boolean browser setting", { text_key: "common.error.invalid" });
            result = call ? await browserDoor.invoke(call, browserActions.localPages.definition, { unasked }) : setLocalPagesUnasked(entry, unasked);
          }
          assertWorkbench();
          writeNativePluginJsonResponse(response, { status: 200, body: result });
          return true;
        }
        if (url.pathname === "/api/browser/sites" && ports.sites) {
          // Sites AI may use without asking, or never; read and changed only by the local person.
          if (request.method === "GET") {
            assertWorkbench();
            const result = call
              ? await browserDoor.invoke(call, browserActions.read.definition, { section: "sites" })
              : readBrowserSettings(entry, "sites");
            assertWorkbench();
            writeNativePluginJsonResponse(response, { status: 200, body: result });
            return true;
          }
          if (request.method === "POST") {
            assertWorkbench();
            const body = await readNativePluginJsonBody(request, 10_000);
            assertWorkbench();
            const decision = body.decision === "allow" || body.decision === "block" || body.decision === "forget" ? body.decision : null;
            if (!decision || typeof body.scope !== "string") throw new ActionError("actions.input_invalid", "Invalid browser site decision or scope", { text_key: "common.error.invalid" });
            if (!SITE_ORIGIN_PATTERN.test(body.scope)) throw new ActionError("actions.input_invalid", "Expected an HTTP or HTTPS origin", { text_key: "workbench.browser.error.site-address" });
            const result = call
              ? await browserDoor.invoke(call, browserActions.decideSite.definition, { scope: body.scope, decision })
              : decideBrowserSite(entry, body.scope, decision);
            assertWorkbench();
            writeNativePluginJsonResponse(response, { status: 200, body: result });
            return true;
          }
          return false;
        }
      } catch (error) {
        fail(error);
        return true;
      }
      return false;
    }
    const projectId = decodeURIComponent(match![1]!);
    const json = (status: number, body: unknown) => writeNativePluginJsonResponse(response, { status, body });
    try {
      assertWorkbench();
      if (!await ports.projectExists(projectId)) {
        assertWorkbench();
        sendLocalWebRefusal(response, browserErrors.project_missing("Browser project not found", { key: "common.error.not-found" }));
        return true;
      }
      assertWorkbench();
      // The page of a conversation, named as `BrowserPageState.conversation_id` names it; without one, the person's own.
      const conversation = url.searchParams.get("conversation");
      if (conversation !== null && !isConversationId(conversation)) {
        sendLocalWebRefusal(response, browserErrors.invalid("Expected a conversation id", { key: "common.error.invalid" }));
        return true;
      }
      const page = ports.browsers().existingPage(projectId, conversation);
      if (match![2] === "glance" && request.method === "GET") {
        await sendGlance(ports.browsers(), projectId, conversation, response, assertWorkbench);
        return true;
      }
      if (match![2] === "capture" && request.method === "POST") {
        if (!page) throw browserErrors.page_missing("No browser page to capture", { key: "common.error.browser-no-page" });
        const capture = await page.capture();
        assertWorkbench();
        json(200, { capture });
        return true;
      }
      if (match![2] === "picture" && request.method === "POST") {
        if (!page) throw browserErrors.page_missing("No browser page with a picture", { key: "common.error.browser-no-page" });
        const body = await readNativePluginJsonBody(request, 1_000);
        assertWorkbench();
        const picture = await page.picture(String(body.key ?? ""));
        assertWorkbench();
        json(200, { picture });
        return true;
      }
      if (match![2] === "upload" && request.method === "POST") {
        if (!page) throw browserErrors.page_missing("No browser page for upload", { key: "common.error.browser-no-page" });
        const body = await readNativePluginJsonBody(request, Math.ceil(MAX_UPLOAD_BYTES * 1.4));
        assertWorkbench();
        const files = Array.isArray(body.files) ? body.files as Array<{ name?: unknown; data?: unknown }> : [];
        if (!files.length) throw browserErrors.invalid("Browser upload has no files", { key: "common.error.invalid" });
        // C-03: a separator or control character cannot become part of a path on disk; otherwise the name is the person's, whole (decision 91).
        const names = files.map(file => String(file.name ?? "file").replace(/[\\/:*?"<>|\u0000-\u001f]/gu, "_") || "file");
        // L5: a file system holds a name of at most 255 bytes; a longer one is refused, never shortened.
        if (names.some(name => name === "." || name === ".." || Buffer.byteLength(name, "utf8") > MAX_NAME_BYTES)) {
          throw browserErrors.invalid("Invalid browser upload filename", { key: "workbench.native-shelf.file-name-isnt-valid-couldnt" });
        }
        const browser = ports.browsers(), written: string[] = [];
        try {
          let total = 0;
          for (const [index, file] of files.entries()) {
            const bytes = Buffer.from(String(file.data ?? ""), "base64");
            total += bytes.byteLength;
            if (total > MAX_UPLOAD_BYTES) throw browserErrors.load_failed("Browser upload exceeds the byte limit", { key: "common.error.browser-file-too-large" });
            // Files from different folders can have the same name. The page owns each copy's parent directory.
            const target = path.join(browser.uploadsRoot, randomUUID(), names[index]!);
            written.push(target);
            fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
            fs.writeFileSync(target, bytes, { mode: 0o600 });
          }
          assertWorkbench();
          await page.chooseFiles(String(body.chooser_id ?? ""), written);
        } catch (error) {
          // The page did not take the copy. One it took is the page's until it closes (`BrowserPage.chooseFiles`).
          for (const file of written) browser.removeUpload(path.dirname(file));
          throw error;
        }
        assertWorkbench();
        json(200, { chosen: names });
        return true;
      }
      if (match![3] && request.method === "GET") {
        const download = page?.download(match![3]);
        const file = download?.state === "completed" ? fs.statSync(ports.browsers().downloadPath(match![3]), { throwIfNoEntry: false }) : undefined;
        if (!download || !file?.isFile()) throw browserErrors.download_missing("Browser download missing or incomplete", { key: "common.error.browser-download-missing" });
        assertWorkbench();
        response.writeHead(200, {
          "content-length": file.size,
          "content-type": "application/octet-stream",
          "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(download.filename)}`,
          "cache-control": "no-store",
          "x-content-type-options": "nosniff",
        });
        // The answer has begun, so what goes wrong now can only end it: `pipeline` closes both sides, and a person who left is no failure.
        await pipeline(fs.createReadStream(ports.browsers().downloadPath(match![3])), response).catch(error => {
          if (!request.socket.destroyed) hostLog.warn("browser", "download_send_failed", error);
        });
        return true;
      }
      sendMethodNotAllowed(response, match![2] === "glance" || match![3] ? ["GET"] : ["POST"]);
      return true;
    } catch (error) {
      if (isBrowserError(error)) {
        const failed = localizeActionErrorResponse(error);
        writeLocalJson(response, 409, failed.body);
      } else {
        sendLocalWebRefusal(response, error);
      }
      return true;
    }
  } finally {
    control.dispose();
  }
}

// --- Side-panel browser WebSocket (`/browser`) ---

interface BrowserSocketOptions {
  readonly projectExists: (projectId: string) => boolean | Promise<boolean>;
  readonly conversations?: BrowserConversations;
}

const sendSocketMessage = (ws: WebSocket, message: BrowserServerMessage) => {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
};

interface BrowserSocketSession {
  readonly ws: WebSocket;
  readonly browsers: () => BrowserHost;
  readonly listener: BrowserListener;
  readonly isClosed: () => boolean;
  readonly authorityValid: () => boolean;
  readonly currentPage: () => BrowserPage | null;
  readonly enqueueInput: (task: () => Promise<void>) => Promise<void>;
}

async function dispatchBrowserSocketMessage(session: BrowserSocketSession, activePage: BrowserPage, message: BrowserClientMessage): Promise<void> {
  const { ws, browsers, listener, isClosed, authorityValid, currentPage, enqueueInput } = session;
  switch (message.type) {
    case "visible": activePage.setVisible(listener, !!message.visible); return;
    case "resize": await activePage.resize(message.viewport); return;
    case "navigate": {
      activePage.personActs();
      if (message.search_engine !== undefined) browsers().search.select(message.search_engine);
      const result = await activePage.navigate(message.input);
      if (result?.query !== undefined) sendSocketMessage(ws, { type: "choose-search-engine", input: message.input, engines: browsers().search.choices });
      return;
    }
    case "history": activePage.personActs(); await activePage.history(message.delta === 1 ? 1 : -1); return;
    case "reload": activePage.personActs(); await activePage.reload(); return;
    case "stop": await activePage.stop(); return;
    case "restart": await browsers().restart(); return;
    case "popup-close": await activePage.closePopup(); return;
    case "takeover":
      activePage.setControl({ ...activePage.snapshot().control, mode: "taken-over", activity: null });
      return;
    // The round that waits for it hears of that itself, and looks anew (`waitsFor`).
    case "handback": activePage.handBack(); return;
    case "mouse": case "key": case "text": case "compose": case "copy": case "lift":
      // An immediate copy follows the input that created its selection, even across async page calls.
      await enqueueInput(async () => {
        if (isClosed() || currentPage() !== activePage || !authorityValid()) return;
        if (message.type === "copy") {
          const text = await activePage.selectedText();
          if (!isClosed() && currentPage() === activePage && authorityValid()) sendSocketMessage(ws, { type: "copied", text, request_id: message.request_id });
          return;
        }
        if (message.type === "lift") {
          const what = await activePage.inHand();
          if (isClosed() || currentPage() !== activePage || !authorityValid()) return;
          if (what) { sendSocketMessage(ws, { type: "lifted", held: true, ...what }); return; }
        }
        const input = message.type === "lift" ? message.key : message;
        const looking = input.type === "mouse" && (input.event === "move" || input.event === "wheel");
        // The person's pointer over a page AI is working on is not the page's to hear. A page that is scrolled is looked at anew (`scrollCount`).
        if (looking && (input as { event: string }).event === "move" && activePage.worked) return;
        if (!looking && activePage.personActs(input.type === "mouse" || input.type === "key" ? input.event === "down" || input.event === "up" ? input.event : "rest" : "words")) return;
        await activePage.input(input);
      });
      return;
    case "dialog": await activePage.answerDialog(String(message.id), !!message.accept, message.prompt_text); return;
    case "file-chooser-cancel": activePage.cancelFileChooser(String(message.id)); return;
    default: return;
  }
}

function handleBrowserSocketConnection(ws: WebSocket, request: IncomingMessage, controlToken: string, browsers: () => BrowserHost, options: BrowserSocketOptions): void {
  const socketLocale = resolveWebLocale(request.headers.cookie, request.headers["accept-language"]);
  const fail = (error: unknown) => {
    const { body } = actionErrorResponse(error);
    sendSocketMessage(ws, { type: "error", code: body.code, text_key: body.text_key ?? ACTION_ERROR_TEXT_KEYS[actionErrorKind(error)],
      message: localizeWebErrorMessage(error, "common.error.internal", socketLocale) });
  };
  let authed = false, closed = false, inFlight = 0;
  let authority: ReturnType<typeof bindWebSocketAuthority>;
  let page: BrowserPage | null = null;
  let detach: (() => void) | null = null, untell: (() => void) | null = null, toldOf: string | null = null;
  // A slow link must not queue frames without end: at most two are in flight. A frame that comes while two are is held,
  // replacing any held before it, and goes out as soon as one is written.
  let held: Buffer | null = null;
  const sendFrame = (jpeg: Buffer) => {
    inFlight++;
    ws.send(jpeg, { binary: true }, () => {
      inFlight--;
      const next = held;
      held = null;
      if (next && ws.readyState === ws.OPEN) sendFrame(next);
    });
  };
  const listener: BrowserListener = {
    state: state => sendSocketMessage(ws, { type: "state", state }),
    frame: jpeg => {
      if (ws.readyState !== ws.OPEN) return;
      if (inFlight > 1) { held = jpeg; return; }
      sendFrame(jpeg);
    },
    copied: text => sendSocketMessage(ws, { type: "copied", text }),
    lifted: what => sendSocketMessage(ws, { type: "lifted", ...what }),
  };
  ws.on("close", () => { closed = true; page = null; detach?.(); detach = null; untell?.(); untell = null; });
  // Binding the page (watch, attach) waits on the project check, and the panel sends what follows right behind it.
  let bound: Promise<void> = Promise.resolve();
  let inputTail: Promise<void> = Promise.resolve();
  const bind = async (message: Extract<BrowserClientMessage, { type: "watch" | "attach" }>) => {
    if (typeof message.project_id !== "string" || !await options.projectExists(message.project_id)) {
      fail(browserErrors.project_missing("Browser project not found", { key: "common.error.not-found" }));
      return;
    }
    const conversation = message.conversation_id ?? null;
    if (conversation !== null && !isConversationId(conversation)) {
      fail(browserErrors.invalid("Expected a conversation id", { key: "common.error.invalid" }));
      return;
    }
    if (closed) return;
    if (!authority?.valid()) { ws.close(); return; }
    if (toldOf !== message.project_id) {
      untell?.(); toldOf = message.project_id;
      untell = tellPages(browsers(), options.conversations, message.project_id, told => { if (authority?.valid()) sendSocketMessage(ws, told); });
    }
    detach?.(); held = null;
    page = browsers().page(message.project_id, conversation);
    sendSocketMessage(ws, { type: "shown", view: message.view ?? 0 });
    detach = message.type === "watch" ? page.watch(listener) : page.attach(listener, message.viewport);
  };
  const session: BrowserSocketSession = {
    ws, browsers, listener,
    isClosed: () => closed,
    authorityValid: () => Boolean(authority?.valid()),
    currentPage: () => page,
    enqueueInput: task => { const next = inputTail.then(task); inputTail = next.catch(() => undefined); return next; },
  };
  ws.on("message", async (raw: RawData, binary: boolean) => {
    if (authority && !authority.valid()) { ws.close(); return; }
    if (binary) return;
    let message: BrowserClientMessage;
    try { message = JSON.parse(String(raw)) as BrowserClientMessage; } catch { return; }
    try {
      if (!authed) {
        authority = message.type === "auth" ? bindWebSocketAuthority(request, controlToken, message.token, ws) : null;
        if (!authority?.valid()) {
          fail(new ActionError("actions.unauthenticated", "Browser socket authentication failed", { text_key: "common.error.browser-auth-failed" }));
          ws.close();
          return;
        }
        authed = true; sendSocketMessage(ws, { type: "ready" }); return;
      }
      if (message.type === "watch" || message.type === "attach") {
        const binding = bound.then(() => bind(message));
        bound = binding.catch(() => undefined);
        await binding;
        return;
      }
      await bound;
      if (closed) return;
      if (!authority?.valid()) { ws.close(); return; }
      if (!page) return;
      await dispatchBrowserSocketMessage(session, page, message);
    } catch (error) { fail(error); }
  });
}

/**
 * The side panel's browser channel: screencast frames down, the person's input up. Authenticated like the terminal
 * channel — same-host origin, then the control token as the first message — and bound to one page of a project: a conversation's or the person's own.
 */
export function attachMolisWorkBrowserSocket(core: WebCoreAttachments, controlToken: string, browsers: () => BrowserHost, options: BrowserSocketOptions): void {
  servePageSocket(core, { path: BROWSER_SOCKET_PATH, maxPayload: BROWSER_MESSAGE_MAX_BYTES,
    connected: (ws, request) => handleBrowserSocketConnection(ws, request, controlToken, browsers, options) });
}

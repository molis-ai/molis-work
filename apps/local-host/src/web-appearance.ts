import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { appearanceSelectionActions as actions, type TextRef, type UiAppearanceApplied, type UiDefinitionRef, type UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { BASELINE_FONT, BASELINE_SKIN } from "@molis-ai/molis-work-design-system";
import { frameUiLanguage, say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installedAppearanceChoices, type AppearanceOwner } from "@molis-ai/molis-work-service-appearance";
import { pluginTextForOwner, type PluginTextReader, type WorkbenchAppearance, type WorkbenchAppearancePorts } from "@molis-ai/molis-work-ui-host";
import { bindLocalWebAction } from "./local-web-actions.js";
import { platformChanged } from "./platform-sync-catalog.js";
import { pluginPageRequest, pluginPagesFor, type ReadShownProjectPlugins } from "./plugin-page-authority.js";
import { markProjectOpened, pruneProjectArrival } from "./project-arrival.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { projectTextPacks } from "./ui-text-provider.js";
import { APPEARANCE_STYLESHEET_HREF } from "./web-assets.js";
import { isTopLevelNavigation, readLocalWebBody, refuseLocalWebRequest, requestHost, sendLocalWebJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import { appearanceLocale, isWebLocale, localePreference, localeSetCookie, resolveWebLocaleChoice, webLanguage, type WebLocale } from "./web-locale.js";
import type { WebRequestContext } from "./web-routing.js";
import { captureWebSessionAuthority, shellPageRead, UI_LANGUAGE_PREVIEW_HEADER, WEB_PAGE_SESSION_HEADER, webPageToken, webRequestAuthenticated } from "./web-sessions.js";

export { UI_LANGUAGE_PREVIEW_HEADER } from "./web-sessions.js";

const selectionPath = "/api/ui/appearance";
const same = (first: UiDefinitionRef, second: UiDefinitionRef): boolean => first.id === second.id && first.revision === second.revision;
function documentAppearance(snapshot: WorkbenchAppearance["snapshot"], selection: WorkbenchAppearance["selection"]): WorkbenchAppearance {
  const baseline = same(snapshot.skin, BASELINE_SKIN.ref) && same(snapshot.font.scheme, BASELINE_FONT.ref) && same(snapshot.font.mono, BASELINE_FONT.ref);
  return { snapshot, selection, stylesheet: baseline ? null : APPEARANCE_STYLESHEET_HREF };
}

const label = (ref: TextRef) => say.text("literal" in ref ? ref : { ...ref, owner: "workbench" });

export function createWorkbenchAppearancePorts(owner: AppearanceOwner<WebLocale>): WorkbenchAppearancePorts {
  return {
    current() {
      const { snapshot, selection } = owner.current(appearanceLocale());
      return documentAppearance(snapshot, selection);
    },
    choices() {
      const { skins, fonts } = installedAppearanceChoices();
      return {
        stylesheet: APPEARANCE_STYLESHEET_HREF,
        baseline: { skin: BASELINE_SKIN.ref, font: BASELINE_FONT.ref },
        skins: skins.map(skin => ({ ...skin, name: label(skin.name), name_ref: skin.name })),
        fonts: fonts.map(font => ({ ...font, name: label(font.name), name_ref: font.name })),
      };
    },
  };
}

/**
 * The Home's appearance over HTTP: read it, or put a choice to use. A change, from here or anywhere else, is said once on the Home's
 * page bus (`platform` frame, topic `appearance`); every top-level page rereads it from `GET /api/ui/appearance`.
 */
export function createAppearanceHttp(owner: AppearanceOwner<WebLocale>, host: MolisWorkLocalHost, controlToken: string, home: string, assertAccountCurrent?: () => void) {
  const ports = createWorkbenchAppearancePorts(owner);
  const unsubscribe = owner.subscribe(() => platformChanged(home, "appearance"));

  async function handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
    if (url.pathname !== selectionPath) return false;
    if (pluginPageRequest(request) || !request.headers["x-molis-work-page-session"] || !webPageToken(request) || !webRequestAuthenticated(request, controlToken)
      || (request.headers.origin !== undefined && request.headers.origin !== `http://${requestHost(request)}`)
      || (request.headers["sec-fetch-site"] !== undefined && request.headers["sec-fetch-site"] !== "same-origin")) {
      refuseLocalWebRequest(response); return true;
    }
    assertAccountCurrent?.();
    const cancel = new AbortController();
    const entry = { signal: cancel.signal, assertCurrent: assertAccountCurrent };
    const disconnected = () => { if (!response.writableFinished) cancel.abort(new ActionError("actions.cancelled", "Appearance request disconnected", { text_key: "common.error.cancelled" })); };
    response.once("close", disconnected);
    try {
      if (request.method === "GET") {
        await bindLocalWebAction(host, undefined, actions.get, entry).invoke(actions.get, {});
        sendLocalWebJson(response, 200, { current: ports.current() });
      } else if (request.method === "POST") {
        const apply: ActionDefinition<unknown, UiAppearanceApplied> = actions.apply;
        const { selection } = await bindLocalWebAction(host, undefined, apply, entry).invoke(apply, await readLocalWebBody(request, 8_192));
        const { snapshot } = owner.preview(selection, appearanceLocale());
        if (!response.destroyed) sendLocalWebJson(response, 200, { current: documentAppearance(snapshot, selection) });
      } else {
        writeLocalJson(response, 405, { error: "Method not allowed" });
      }
    } catch (error) {
      if (!response.destroyed) sendLocalWebRefusal(response, error);
    } finally {
      response.off("close", disconnected);
      if (response.destroyed && !response.writableEnded) {
        response.statusCode = 503;
        response.end();
      }
    }
    return true;
  }

  return { handle, close: unsubscribe };
}

// --- UI Language preview & preference ---

function shellCaller(request: IncomingMessage, control: string): boolean {
  const { headers } = request;
  return typeof headers[WEB_PAGE_SESSION_HEADER] === "string" && webRequestAuthenticated(request, control)
    && headers["x-molis-plugin-page"] === undefined && headers["x-molis-context-page"] === undefined && headers["x-molis-home-page"] === undefined
    && (headers["sec-fetch-site"] === undefined || headers["sec-fetch-site"] === "same-origin")
    && (headers.origin === undefined || headers.origin === `http://${requestHost(request)}`);
}

export function languagePreview(request: IncomingMessage, response: ServerResponse, url: URL, control: string): WebLocale | null | false {
  const value = request.headers[UI_LANGUAGE_PREVIEW_HEADER];
  if (value === undefined) return null;
  const page = !/^(?:\/(?:api|assets|im|account|locale|health)(?:\/|$)|\/projects\/[^/]+\/api(?:\/|$))/u.test(url.pathname);
  if (request.method !== "GET" || !page || !isWebLocale(value) || !shellCaller(request, control)) {
    refuseLocalWebRequest(response); return false;
  }
  return value;
}

export function requestLanguage(request: IncomingMessage, preview: WebLocale | null) {
  return isWebLocale(preview) ? { tag: preview, source: "explicit" as const }
    : resolveWebLocaleChoice(request.headers.cookie, request.headers["accept-language"]);
}

/** The same outer document that reads the settings can commit its own choice; the common API guard also checks Origin and the one-time key. */
export async function handleLanguagePreference(request: IncomingMessage, response: ServerResponse, url: URL, control: string,
  remember: (locale: WebLocale) => void, assertCurrent?: () => void): Promise<boolean> {
  if (url.pathname !== "/api/ui/locale") return false;
  if (!shellCaller(request, control)) { refuseLocalWebRequest(response); return true; }
  const cookie = request.headers.cookie, accept = request.headers["accept-language"];
  if (request.method === "GET") {
    assertCurrent?.();
    sendLocalWebJson(response, 200, { preference: localePreference(cookie), ...resolveWebLocaleChoice(cookie, accept) });
    return true;
  }
  if (request.method !== "POST") { writeLocalJson(response, 405, { error: "Method not allowed" }); return true; }
  const sessionCurrent = captureWebSessionAuthority();
  const body = await readLocalWebBody(request), preference = body.preference;
  if (Object.keys(body).length !== 1 || preference !== "system" && !isWebLocale(preference)) {
    sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid locale preference", { text_key: "workbench.language.choose" })); return true;
  }
  const chosen = preference === "system" ? resolveWebLocaleChoice(null, accept) : { tag: preference, source: "explicit" };
  if (!shellCaller(request, control) || response.destroyed) { refuseLocalWebRequest(response); return true; }
  sessionCurrent();
  assertCurrent?.();
  remember(chosen.tag);
  response.appendHeader("Set-Cookie", localeSetCookie(preference));
  sendLocalWebJson(response, 200, { preference, ...chosen });
  return true;
}

// --- Page locale packs ---

/** The common web guard has already checked the page proof against its bound cookie and transport. */
export async function handlePageLocales({ request, response, url, serverOptions }: Pick<WebRequestContext, "request" | "response" | "url" | "serverOptions">,
  projectId: string | null, shown?: ReadShownProjectPlugins): Promise<void> {
  if (!shellPageRead(request, `http://${requestHost(request)}`)) { refuseLocalWebRequest(response); return; }
  if (request.method !== "GET") { writeLocalJson(response, 405, { error: "Method not allowed" }); return; }
  const locale = url.searchParams.get("locale"), ids = [...new Set(url.searchParams.getAll("page"))];
  const texts = [...new Set(url.searchParams.getAll("surface_text"))];
  if (!isWebLocale(locale) || url.searchParams.getAll("locale").length !== 1 || !ids.length && !texts.length || ids.length + texts.length > 256
    || [...ids, ...texts].some(id => !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/u.test(id))
    || [...url.searchParams.keys()].some(key => key !== "locale" && key !== "page" && key !== "surface_text")) {
    sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid locale request", { text_key: "common.error.invalid" })); return;
  }
  const abort = new AbortController();
  const closed = () => { if (!response.writableFinished) abort.abort(new ActionError("actions.cancelled", "Locale request disconnected", { text_key: "common.error.cancelled" })); };
  response.once("close", closed);
  try {
    const home = serverOptions.homeDirectory;
    if (!home) throw new ActionError("actions.unavailable", "Missing locale Home", { text_key: "common.error.unavailable" });
    await pluginPagesFor(home).withPageText(request, ids, projectId, abort.signal, (sources, granted) => {
      serverOptions.assertAccountCurrent?.();
      const common = pluginTextForOwner("workbench");
      if (!common) throw new ActionError("actions.unavailable", "Shared locales unavailable", { text_key: "common.error.unavailable" });
      const owners = new Map<PluginTextReader | PluginManifest, { owner: string; pages: string[]; packs: UiLocalePack[] }>();
      for (const { id, manifest, reader } of sources) {
        if (manifest.ui.locales && !reader) throw new ActionError("actions.unavailable", "Plugin locale reader unavailable", { text_key: "common.error.unavailable" });
        const identity = reader ?? manifest;
        let existing = owners.get(identity);
        if (!existing) {
          existing = { owner: manifest.plugin_uuid, pages: [], packs: reader ? projectTextPacks(reader, locale, manifest.ui.locales?.available.includes(locale) === true) : [] };
          owners.set(identity, existing);
        }
        existing.pages.push(id);
      }
      const surface = granted.map(({ id, manifest, reader, keys }) => {
        if (!reader) throw new ActionError("actions.unavailable", "Locale reader unavailable", { text_key: "common.error.unavailable" });
        const packs = projectTextPacks(reader, locale, manifest.ui.locales?.available.includes(locale) === true)
          .map(pack => ({ ...pack, messages: Object.fromEntries(Object.entries(pack.messages).filter(([key]) => keys.has(key))) }));
        return { ref: id, owner: manifest.plugin_uuid, packs };
      });
      sendLocalWebJson(response, 200, {
        language: frameUiLanguage(webLanguage(locale)!), shared: projectTextPacks(common, locale, true, true), owners: [...owners.values()],
        ...(texts.length ? { texts: surface } : {}),
      });
    }, shown, texts);
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  } finally { response.off("close", closed); }
}

// --- Settings arrival redirects ---

const SETTINGS_PATH = /^\/settings(\/|$)/;
const SCOPED_SETTINGS_PATHS: ReadonlySet<string> = new Set(["/settings/authorizations", "/settings/assistant", "/settings/library", "/settings/judgment-rules",
  "/settings/history", "/settings/connections", "/settings/runtimes"]);

function sendToWorkbench(response: ServerResponse, routePrefix: string, settingsPrefix: string, asked: URL): void {
  if (!SCOPED_SETTINGS_PATHS.has(asked.pathname)) asked.searchParams.delete("project");
  const settingsPath = encodeURIComponent(settingsPrefix + asked.pathname + asked.search + asked.hash);
  response.writeHead(302, { location: `${routePrefix}/?settingsPath=${settingsPath}`, "cache-control": "no-store" });
  response.end();
}

export function arriveAtProjectPage(request: IncomingMessage, response: ServerResponse, url: URL,
  project: { project_id: string; routePrefix: string } | null, homeDirectory: string | undefined): boolean {
  if (!project) return false;
  if (request.headers[UI_LANGUAGE_PREVIEW_HEADER] !== undefined) return false;
  if (request.method === "GET" && url.pathname === "/" && url.searchParams.get("embed") !== "1"
    && (request.headers["sec-fetch-dest"] ?? "document") === "document") markProjectOpened(homeDirectory, project.project_id);
  if (!isTopLevelNavigation(request) || !SETTINGS_PATH.test(url.pathname) || url.searchParams.get("embed") === "1") return false;
  sendToWorkbench(response, project.routePrefix, project.routePrefix, new URL(url));
  return true;
}

export type MovedSettingsAddresses = Readonly<Record<string, { readonly path: string; readonly query: Readonly<Record<string, string>> }>>;

export async function redirectSettingsAddress(request: IncomingMessage, response: ServerResponse, url: URL,
  homeDirectory: string | undefined, projects: () => Promise<readonly { project_id: string }[]>,
  movedAddresses: MovedSettingsAddresses): Promise<boolean> {
  const moved = Object.hasOwn(movedAddresses, url.pathname) ? movedAddresses[url.pathname] : undefined;
  if (request.method === "GET" && moved) {
    for (const [name, value] of Object.entries(moved.query)) url.searchParams.set(name, value);
    response.writeHead(302, { location: `${moved.path}${url.search}`, "cache-control": "no-store" });
    response.end();
    return true;
  }
  if (!homeDirectory || !isTopLevelNavigation(request) || !SETTINGS_PATH.test(url.pathname)) return false;
  if (url.pathname === "/settings/update" && url.searchParams.get("desktop") === "running") return false;
  const known = await projects();
  const last = pruneProjectArrival(homeDirectory, new Set(known.map(project => project.project_id))).last_project_id;
  const target = known.find(project => project.project_id === url.searchParams.get("project"))
    ?? known.find(project => project.project_id === last) ?? known.find(project => project.project_id !== PERSONAL_SPACE_PROJECT_ID);
  if (!target) return false;
  sendToWorkbench(response, `/projects/${encodeURIComponent(target.project_id)}`, "", new URL(url));
  return true;
}

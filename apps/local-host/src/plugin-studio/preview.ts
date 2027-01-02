import { randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { renderPluginFrameSurface, renderSandboxPreviewClientScript, stageDataAction, workbenchPlatformText } from "@molis-ai/molis-work-app-workbench";
import { ActionError, type ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ShellEventFrame } from "@molis-ai/molis-work-contracts/platform/shell-events";
import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { sanitizePluginFrameStyleFeatures } from "@molis-ai/molis-work-contracts/platform/ui";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { DEVICE_PREFERENCES_CLIENT_SCRIPT, renderIconSprite } from "@molis-ai/molis-work-design-system";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { escapeHtml, frameUiLanguage, NO_FAVICON_LINK, safeJsonScriptLiteral } from "@molis-ai/molis-work-plugin-sdk/ui";
import { renderStudioSandboxPreviewSrcdoc, type StudioSandboxCall, studioSandboxPreviewSources } from "@molis-ai/molis-work-plugin-studio";
import { checkedReference } from "../plugin-action-query.js";
import { pageReadActions, resolveOpenView } from "../plugin-page-authority.js";
import { isCopyInstance, previewContribution, type SandboxPageFile, type StudioSandboxOpened, type StudioSandboxPreviewMeta, studioSandboxPreviewHandle } from "./sandbox.js";
import { STUDIO_SANDBOX_PARTITION } from "./sandbox-space.js";
import { codeClientRequest, codeStyleRequest } from "../project-plugin-http.js";
import { projectHomeStageLocation } from "../project-plugin-stages.js";
import { projectTextPacks } from "../ui-text-provider.js";
import { readLocalWebBody, requestAbortSignal, respondLocalWebRefusal, sendLocalWebJson } from "../web-http.js";
import { currentLocale, htmlLang, webLanguage } from "../web-locale.js";

/**
 * Dedicated HTTP routes for the Plugin Studio Isolated Test Sandbox preview (spec §5.5 Pillar 3, 3b `sandbox_preview`):
 *
 * - `GET /studio-sandbox/<build_uuid>/client.mjs?i=<instance>&v=<sha256>&k=<hmac>`:
 *   Guarded by `codeClientRequest` (`Origin: null` + `sec-fetch-dest: script`) + `timingSafeEqual` HMAC + SHA-256 (C-01).
 *   Responds `Access-Control-Allow-Origin: null` and `Cache-Control: no-store`. `client.css` likewise, for the frame's style load (`codeStyleRequest`).
 * - `GET /studio-sandbox/<build_uuid>?i=<instance>&k=<hmac>`:
 *   Dedicated sandbox-only host page openable by a browser or headless browser (Look-ahead ③), keyed by `build_uuid`,
 *   instance id, and Host HMAC. Mounts the preview ONLY inside `<iframe sandbox="allow-scripts allow-forms" srcdoc="...">`
 *   (C-10, never `allow-same-origin`). The frame runs the installed page's own host; this page is the other end of its port
 *   (`sandbox-preview.ts`, apps/workbench) and has the routes below as its only data source.
 * - `GET /studio-sandbox/<build_uuid>/events?i=<instance>&k=<hmac>`: what the running draft announces as changed, as the shell's stream
 *   carries it for an installed page. It ends with the instance.
 * - `POST /api/plugin-studio/sandbox-preview/<build_uuid>/{invoke,stage}?i=<instance>&k=<hmac>`:
 *   Already behind `authorizeLocalWebRequest` (C-01 loopback Origin + session + idempotency key) + HMAC + live `instance_id`;
 *   routes action calls and `stage_data` reads EXCLUSIVELY into the sandbox instance, never into the real `ActionService` (C-10, C-11).
 * - A sandbox on a copy of the person's own data (`lookAtCopy`, `trySpace`) is shown by the same routes where `copies` says so: on the person's own
 *   listener, never on the one QA's browser looks at.
 * - Resetting the sandbox or deleting the draft immediately invalidates `instance_id`, turning every route into 404 (C-09).
 */

const FILE_ROUTE = /^\/studio-sandbox\/([^/]+)\/(client\.(?:mjs|css))$/u;
/** Who may load each page file, and what it is served as: the installed page's own rule. */
const PAGE_FILES = {
  [PLUGIN_PACKAGE_FILES.client]: { request: codeClientRequest, type: "text/javascript; charset=utf-8" },
  [PLUGIN_PACKAGE_FILES.style]: { request: codeStyleRequest, type: "text/css; charset=utf-8" },
} as const satisfies Record<SandboxPageFile, unknown>;
const PAGE_ROUTE = /^\/studio-sandbox\/([^/]+)$/u;
const EVENTS_ROUTE = /^\/studio-sandbox\/([^/]+)\/events$/u;
const DATA_ROUTE = /^\/api\/plugin-studio\/sandbox-preview\/([^/]+)\/(?:invoke|stage|open)$/u;
/** A route of one draft: its build's UUID in the path, or not this route at all. */
const draftRoute = (route: RegExp, pathname: string): RegExpExecArray | null => {
  const match = route.exec(pathname);
  return match && isUuid(match[1]) ? match : null;
};

function sendNotFound(response: ServerResponse, varyOrigin = false): true {
  response.writeHead(404, { "cache-control": "no-store", ...(varyOrigin ? { vary: "Origin" } : {}) });
  response.end();
  return true;
}

/** The preview frame reads a StudioSandboxCall, with the localized refusal under error.text. */
function previewRefusal(response: ServerResponse, error: unknown, previewCode?: "sandbox-not-running"): true {
  respondLocalWebRefusal({ respond(status, { code, error: text, ...refusal }) {
    sendLocalWebJson(response, status, { ok: false, error: { code: previewCode ?? code, text, ...refusal }, invalidated: [] });
  } }, error);
  return true;
}

const missingPreview = (response: ServerResponse) => previewRefusal(response, new ActionError("actions.missing",
  "No active Studio preview for this instance", { text_key: "workbench.plugin-studio.error.sandbox-stopped" }), "sandbox-not-running");

/**
 * What the preview's frame opens with: what an installation's page gets, but the sandbox in place of a project and of every other plugin.
 * The page's program reads it as `SandboxPreviewPage` (`sandbox-preview.ts`, apps/workbench).
 */
function previewPage(meta: StudioSandboxPreviewMeta, query: URLSearchParams, origin: string, challenge: string, token: string) {
  const { manifest, words } = meta, pluginId = meta.plugin_uuid, locale = currentLocale(), page = randomUUID();
  const contribution = previewContribution(manifest, meta.contributions), opening = contribution && projectHomeStageLocation(manifest, contribution)?.surface;
  const surface = contribution?.descriptor.surfaces?.find(item => item.format === "declarative-html" && (!opening || item.surface_id === opening));
  if (manifest.ui.locales && !words) throw new ActionError("actions.unavailable", "Preview locales unavailable", { text_key: "common.error.unavailable" });
  const signed = new URLSearchParams({ i: meta.instance_id, k: query.get("k")!, p: page });
  const address = (path: string) => `${path}?${signed}`, api = `/api/plugin-studio/sandbox-preview/${meta.build_uuid}`;
  const view = resolveOpenView(manifest, undefined, undefined);
  return {
    challenge, token, invoke: address(api + "/invoke"), stage: address(api + "/stage"), open: address(api + "/open"), events: address(`/studio-sandbox/${meta.build_uuid}/events`),
    actions: (manifest.actions ?? []).map(action => action.capability_id), unavailable: readWorkbenchText("workbench.plugin-studio.preview.unavailable", locale),
    refresh: { origin_page: page, activation: meta.instance_id, partition_id: STUDIO_SANDBOX_PARTITION, ...(view ? { view } : {}) },
    config: {
      mount: contribution && surface ? { contribution_id: contribution.descriptor.contribution_id, surface: surface.surface_id, target_slot_id: surface.target_slot_id } : null,
      placeKey: STUDIO_SANDBOX_PARTITION, itemTab: null, surface: pluginId, pluginId, bundle: pluginId, module: new URL(meta.client_url!, origin).href,
      text: { language: frameUiLanguage(webLanguage(locale)!), owner: pluginId, packs: [...projectTextPacks(workbenchPlatformText, locale, true, true),
        ...(words ? projectTextPacks(words, locale, manifest.ui.locales?.available.includes(locale) === true) : [])] },
      readActions: pageReadActions(manifest), nativeFiles: false, subjectSurfaces: {}, pluginTitles: {}, stage: { title: JSON.stringify(meta.title), description: '""' }, shortcuts: [], bar: false,
      origin, projectId: STUDIO_SANDBOX_PARTITION, projectTitle: meta.title, routePrefix: "", side: false, page: null, storage: { localStorage: {}, sessionStorage: {} },
    },
  };
}

export async function handlePluginStudioSandboxPreviewHttp(
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  homeDirectory: string | undefined,
  origin: string,
  pageSessionToken?: string,
  copies = false,
): Promise<boolean> {
  if (!copies && isCopyInstance(url.searchParams.get("i")) && [FILE_ROUTE, EVENTS_ROUTE, PAGE_ROUTE, DATA_ROUTE].some(route => draftRoute(route, url.pathname))) return sendNotFound(response);
  const fileMatch = draftRoute(FILE_ROUTE, url.pathname);
  if (fileMatch) {
    const file = fileMatch[2] as SandboxPageFile;
    if (request.method !== "GET") return sendNotFound(response, true);
    // Checked BEFORE probing sandbox state so non-frame callers cannot learn whether a draft is running (C-01).
    if (!PAGE_FILES[file].request(request.headers) || !homeDirectory) return sendNotFound(response, true);
    const body = studioSandboxPreviewHandle(homeDirectory)?.readPreviewFile(
      file,
      fileMatch[1]!,
      url.searchParams.get("i"),
      url.searchParams.get("v"),
      url.searchParams.get("k"),
    );
    if (!body) return sendNotFound(response, true);
    response.writeHead(200, {
      "content-type": PAGE_FILES[file].type,
      "content-length": body.byteLength,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "access-control-allow-origin": "null",
      vary: "Origin",
    });
    response.end(body);
    return true;
  }

  const eventsMatch = draftRoute(EVENTS_ROUTE, url.pathname);
  if (eventsMatch) {
    const follow = request.method === "GET" && homeDirectory ? studioSandboxPreviewHandle(homeDirectory)?.followPreview(
      eventsMatch[1]!, url.searchParams.get("i"), url.searchParams.get("k"),
      (frame: ShellEventFrame) => { response.write(`data: ${JSON.stringify(frame)}\n\n`); }) : null;
    if (!follow) return sendNotFound(response);
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    response.flushHeaders();
    response.once("close", follow.stop);
    follow.ended.addEventListener("abort", () => response.end(), { once: true });
    return true;
  }

  const pageMatch = draftRoute(PAGE_ROUTE, url.pathname);
  if (pageMatch) {
    if (request.method !== "GET" || !homeDirectory) return sendNotFound(response);
    const meta = studioSandboxPreviewHandle(homeDirectory)?.readPreviewMeta(pageMatch[1]!, url.searchParams.get("i"), url.searchParams.get("k"));
    if (!meta) return sendNotFound(response);
    const nonce = randomBytes(16).toString("base64"), lang = htmlLang(), sources = studioSandboxPreviewSources(origin);
    const attributes = `data-studio-sandbox-host="${escapeHtml(meta.build_uuid)}" data-studio-sandbox-instance="${escapeHtml(meta.instance_id)}"`;
    let content = `<div id="sandbox-no-client" data-studio-sandbox-no-client="true">No client.mjs built for ${escapeHtml(meta.title)}.</div>`, client = "";
    const style = meta.style_url ? new URL(meta.style_url, origin) : null;
    if (meta.client_url) {
      const challenge = randomUUID(), page = previewPage(meta, url.searchParams, origin, challenge, pageSessionToken ?? "");
      const module = new URL(meta.client_url, origin);
      client = module.origin + module.pathname;
      content = renderPluginFrameSurface({ id: meta.plugin_uuid, title: meta.title, pluginId: meta.plugin_uuid, packaged: true, producer: meta.instance_id,
        ...(page.config.mount ? { mount: page.config.mount } : {}) }, { query: Boolean(stageDataAction(meta.manifest)) })
        + `<iframe data-studio-sandbox-frame sandbox="allow-scripts allow-forms" title="${escapeHtml(meta.title)}" srcdoc="${escapeHtml(renderStudioSandboxPreviewSrcdoc({
          origin, clientUrl: meta.client_url, ...(meta.style_url ? { styleUrl: meta.style_url } : {}), styleFeatures: sanitizePluginFrameStyleFeatures(meta.manifest.ui?.style_features) ?? [], challenge, buildUuid: meta.build_uuid, pluginUuid: meta.plugin_uuid, nonce, lang, iconSprite: renderIconSprite(),
        }))}"></iframe>`
        + `<div class="mw-empty" role="alert" data-studio-sandbox-error hidden><h1 data-mw-state="failed">${escapeHtml(readWorkbenchText("workbench.plugin-studio.preview.failed", currentLocale()))}</h1><p translate="no"></p></div>`
        + `<script type="application/json" data-studio-sandbox-page>${safeJsonScriptLiteral(page)}</script>`
        + `<script nonce="${nonce}">${DEVICE_PREFERENCES_CLIENT_SCRIPT}${renderSandboxPreviewClientScript()}</script>`;
    }
    const csp = [
      "default-src 'none'",
      // The frame's own policy is a subset of this one: a srcdoc document is also held to its parent's.
      `script-src 'nonce-${nonce}'${client ? ` ${client} ${sources.scripts.join(" ")}` : ""}`,
      `style-src 'unsafe-inline' ${sources.styles}${style ? ` ${style.origin + style.pathname}` : ""}`,
      "connect-src 'self'",
      `img-src data: blob: ${sources.styles}`,
      `font-src data: ${sources.styles}`,
      "frame-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'self'",
    ].join("; ");
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
      "content-security-policy": csp,
    });
    response.end(`<!doctype html><html lang="${escapeHtml(lang)}"><head><meta charset="utf-8">${NO_FAVICON_LINK}`
      + `<title>${escapeHtml(meta.title)} · Sandbox Preview</title><link rel="stylesheet" href="/assets/molis-work-plugin-base.css">`
      + `<style>html,body{margin:0;height:100%;width:100%;overflow:hidden;background:var(--surface);color:var(--ink)}[data-studio-sandbox-frame]{display:block;width:100%;height:100%;border:0}:is([data-studio-sandbox-frame],[data-studio-sandbox-error])[hidden]{display:none}[data-studio-sandbox-error] p{white-space:pre-wrap;overflow-wrap:anywhere}#sandbox-no-client{padding:24px;color:var(--muted)}</style>`
      + `</head><body ${attributes}>${content}</body></html>`);
    return true;
  }

  const dataMatch = draftRoute(DATA_ROUTE, url.pathname);
  if (dataMatch) {
    if (request.method !== "POST" || !homeDirectory) return sendNotFound(response);
    const handle = studioSandboxPreviewHandle(homeDirectory);
    if (!handle) return missingPreview(response);
    const abort = requestAbortSignal(request, response);
    const signed = [dataMatch[1]!, url.searchParams.get("i"), url.searchParams.get("k")] as const, locale = currentLocale();
    try {
      const body = await readLocalWebBody(request);
      let result: StudioSandboxCall | StudioSandboxOpened | null;
      if (url.pathname.endsWith("/open")) {
        const { surface, id } = body;
        if (typeof surface !== "string" || id !== undefined && typeof id !== "string") throw new ActionError("actions.input_invalid", "Preview opening requires a plugin", { text_key: "common.error.invalid" });
        result = await handle.openPreview(...signed, locale, { surface, ...(id === undefined ? {} : { id }) }, abort.signal);
      } else if (url.pathname.endsWith("/stage")) {
        const address = typeof body.path === "string" ? URL.parse(body.path, origin) : null;
        if (!address) throw new ActionError("actions.input_invalid", "Preview read requires a stage address", { text_key: "common.error.invalid" });
        result = await handle.readPreviewStage(...signed, locale, address, abort.signal);
        response.setHeader("content-language", htmlLang());
      } else {
        if (body.capability_id === undefined) throw new ActionError("actions.input_invalid", "Preview call requires a capability ID", { text_key: "common.error.invalid" });
        const page = url.searchParams.get("p");
        result = await handle.invokePreview(...signed, locale, { ...checkedReference(body as unknown as ActionReference), input: body.input ?? {}, ...(page ? { page } : {}) }, abort.signal);
      }
      if (!result) return missingPreview(response);
      sendLocalWebJson(response, 200, result);
      return true;
    } catch (error) {
      return previewRefusal(response, error);
    } finally {
      abort.dispose();
    }
  }

  return false;
}

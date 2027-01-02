import { createHash } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { constants, gzipSync } from "node:zlib";
import {
  ARRIVAL_CLIENT_SCRIPT,
  platformSurfaceClientScript,
  pluginFrameServedStylesheet,
  pluginWorkbenchClientAsset,
  renderMolisWorkAssistantSubtasksClientScript,
  renderMolisWorkCapabilitiesClientScript,
  renderMolisWorkChooserSearchClientScript,
  renderMolisWorkEvaluationClientScript,
  renderMolisWorkKitClientScript,
  renderMolisWorkKnowledgeClientScript,
  renderMolisWorkMainlineClientScript,
  renderMolisWorkMemorySettingsClientScript,
  renderMolisWorkPluginBaseStylesheet as defaultPluginBaseStylesheet,
  renderMolisWorkCarryClientScript,
  renderMolisWorkNoteClientScript,
  renderMolisWorkMakeClientScript,
  renderMolisWorkPublishingClientScript,
  renderMolisWorkSetupSaveClientScript,
  renderMolisWorkRichTextClientScript,
  renderMolisWorkWorkRecordsClientScript,
  renderPluginFrameClientScript,
  settingsClientAsset,
  workbenchLanguageResource,
  type WorkbenchRenderer,
} from "@molis-ai/molis-work-app-workbench";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { BASELINE_REGISTRY, baselinePackageFile, COMPOSER_CLIENT_SCRIPT, selectChevronSvg } from "@molis-ai/molis-work-design-system";
import type { PlatformSurfaceClientPath } from "@molis-ai/molis-work-ui-host";
import { appearanceSheet } from "./shelf-part-http.js";
import { tightenServedCss, tightenServedJs } from "./served-page-text.js";
import { sendLocalWebRefusal } from "./web-http.js";
import { currentLocale } from "./web-locale.js";

interface StaticAsset { readonly body: string | Buffer; readonly etag: string }
interface CompiledAsset extends StaticAsset { readonly contentType: string; readonly negotiateEncoding?: boolean }

const compressedAssets = new WeakMap<StaticAsset, { body: Buffer; etag: string }>();
const arrivalScript = { body: ARRIVAL_CLIENT_SCRIPT, etag: `"${createHash("sha256").update(ARRIVAL_CLIENT_SCRIPT).digest("base64url")}"` };

/** The addresses of the platform pages' programs. Spelled out here because the page-asset budget measures the literals of this file; the type keeps them the registration's. */
const SURFACE_CLIENT_PATHS: Readonly<Record<PlatformSurfaceClientPath, true>> = {
  "/assets/platform/characters.js": true,
  "/assets/platform/sessions.js": true,
  "/assets/platform/memory.js": true,
};
const isSurfaceClientPath = (pathname: string): pathname is PlatformSurfaceClientPath => Object.hasOwn(SURFACE_CLIENT_PATHS, pathname);

export const APPEARANCE_STYLESHEET_HREF = "/assets/ui-skin/folio-1.css";

function preferredEncoding(accepted: string | undefined): "gzip" | "identity" | null {
  const weights = new Map<string, number>();
  for (const entry of (accepted ?? "").split(",")) {
    const match = /^[\t ]*(gzip|identity|\*)(?:[\t ]*;[\t ]*q=(0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?))?[\t ]*$/iu.exec(entry);
    if (!match) continue;
    const coding = match[1]!.toLowerCase();
    weights.set(coding, Math.min(weights.get(coding) ?? 1, Number(match[2] ?? "1")));
  }
  const wildcard = weights.get("*"), identity = weights.get("identity");
  const gzip = weights.get("gzip") ?? wildcard ?? 0;
  if (gzip > 0 && (identity === undefined || gzip >= identity)) return "gzip";
  return (identity ?? (wildcard === 0 ? 0 : 1)) > 0 ? "identity" : null;
}

function gzipAsset(source: StaticAsset): { body: Buffer; etag: string } {
  let asset = compressedAssets.get(source);
  if (!asset) {
    const body = gzipSync(source.body, { level: constants.Z_BEST_SPEED });
    asset = { body, etag: `"${createHash("sha256").update(body).digest("base64url")}"` };
    compressedAssets.set(source, asset);
  }
  return asset;
}

function sendNegotiatedAsset(request: IncomingMessage, response: ServerResponse, source: StaticAsset, contentType: string, immutable: boolean): true {
  const vary = "Accept-Encoding";
  const encoding = preferredEncoding(request.headers["accept-encoding"]);
  if (encoding === null) { response.writeHead(406, { vary }); response.end(); return true; }
  const asset = encoding === "gzip" ? gzipAsset(source) : source;
  const status = request.headers["if-none-match"] === asset.etag ? 304 : 200;
  const headers = {
    "content-type": contentType,
    "cache-control": immutable ? "private, max-age=31536000, immutable" : "private, max-age=0, must-revalidate",
    etag: asset.etag, "x-content-type-options": "nosniff", vary,
    ...(status === 200 && encoding === "gzip" ? { "content-encoding": "gzip" } : {}),
    ...(status === 200 ? { "content-length": Buffer.byteLength(asset.body) } : {}),
  };
  response.writeHead(status, headers);
  response.end(status === 200 && request.method === "GET" ? asset.body : undefined);
  return true;
}

function sendCompiledAsset(request: IncomingMessage, response: ServerResponse, asset: CompiledAsset): true {
  if (asset.negotiateEncoding) return sendNegotiatedAsset(request, response, asset, asset.contentType, false);
  const { etag } = asset;
  const headers = {
    "content-type": asset.contentType,
    ...(asset.contentType === "font/woff2" || asset.contentType === "image/svg+xml" ? { "access-control-allow-origin": "*" } : {}),
    "cache-control": "private, max-age=0, must-revalidate",
    etag,
    "x-content-type-options": "nosniff",
  };
  if (request.headers["if-none-match"] === etag) { response.writeHead(304, headers); response.end(); return true; }
  response.writeHead(200, headers);
  response.end(request.method === "HEAD" ? undefined : asset.body);
  return true;
}

function servePtyClientFile(ptyClientFilePath: () => string, request: IncomingMessage, response: ServerResponse): boolean {
  const filePath = ptyClientFilePath();
  if (!fs.existsSync(filePath)) {
    sendLocalWebRefusal(response, new ActionError("actions.missing", "Desktop PTY client missing", { text_key: "common.error.not-found" }));
    return true;
  }
  const body = fs.readFileSync(filePath);
  const etag = `"${createHash("sha256").update(body).digest("base64url")}"`;
  const headers = {
    "content-type": "text/javascript; charset=utf-8",
    "cache-control": "private, max-age=0, must-revalidate",
    etag,
    "x-content-type-options": "nosniff",
  };
  if (request.headers["if-none-match"] === etag) { response.writeHead(304, headers); response.end(); return true; }
  response.writeHead(200, headers);
  response.end(body);
  return true;
}

function bundledAppearanceFile(route: string): { body: string | Buffer; contentType: string } | null {
  switch (route) {
    case APPEARANCE_STYLESHEET_HREF: {
      const body = appearanceSheet();
      return body ? { body, contentType: "text/css; charset=utf-8" } : null;
    }
    case "/assets/mw-chevron.svg":
      return { body: selectChevronSvg("light"), contentType: "image/svg+xml" };
    case "/assets/mw-chevron-dark.svg":
      return { body: selectChevronSvg("dark"), contentType: "image/svg+xml" };
    case "/assets/mw-chevron-mask.svg":
      return { body: selectChevronSvg("mask"), contentType: "image/svg+xml" };
    case "/assets/inter-latin-variable.woff2":
    case "/assets/noto-sans-sc-400.woff2":
    case "/assets/noto-sans-sc-500-common.woff2":
    case "/assets/noto-sans-sc-600-common.woff2":
    case "/assets/folio-nunito-latin.woff2":
    case "/assets/folio-rounded-400-common.woff2":
    case "/assets/folio-rounded-400-tail.woff2":
    case "/assets/folio-rounded-500-common.woff2":
    case "/assets/folio-rounded-500-tail.woff2":
    case "/assets/folio-rounded-600-common.woff2":
    case "/assets/folio-rounded-600-tail.woff2":
    case "/assets/folio-rounded-700-common.woff2":
    case "/assets/folio-rounded-700-tail.woff2": {
      const row = BASELINE_REGISTRY.resources.find(candidate => candidate.kind === "font" && candidate.route === route);
      if (!row) return null;
      const file = baselinePackageFile(row.id);
      return fs.existsSync(file) ? { body: fs.readFileSync(file), contentType: "font/woff2" } : null;
    }
    default: return null;
  }
}

const awaitingStylesheet = new Set<() => void>();
/** Settles once a browser has been given the workbench's stylesheet, when `page` ends, or after `withinMs`: a page paints nothing without it. */
export function workbenchStylesheetSent(page: ServerResponse, withinMs: number): Promise<void> {
  return new Promise(resolve => {
    const settle = () => { clearTimeout(timer); awaitingStylesheet.delete(settle); page.off("close", settle); resolve(); };
    const timer = setTimeout(settle, withinMs);
    awaitingStylesheet.add(settle); page.once("close", settle);
  });
}

type LoadedAsset = Omit<CompiledAsset, "etag"> & { compact?: boolean };

/** The name and suffix of a file among the plugin packs. The one pattern for them: `scripts/gates/page-assets.mjs` measures no route spelled another way. */
const pluginPackFile = (pathname: string) => pathname.match(/^\/assets\/molis-work-plugins\/([a-z0-9.-]+)\.(js|css)$/);

/** The static files the document of a plugin's page loads: the platform's frame programs, its base styles, fonts and pictures. */
function frameAsset(pathname: string, baseStylesheet: () => string = defaultPluginBaseStylesheet): LoadedAsset | null {
  switch (pathname) {
    case "/assets/molis-work-plugin-base.css": return { body: baseStylesheet(), contentType: "text/css; charset=utf-8" };
    case "/assets/molis-work-plugin-frame.js": return { body: renderPluginFrameClientScript(), contentType: "text/javascript; charset=utf-8", compact: true };
    case "/assets/molis-work-rich-text.js": return { body: renderMolisWorkRichTextClientScript(), contentType: "text/javascript; charset=utf-8", compact: true };
    case "/assets/molis-work-composer.js": return { body: COMPOSER_CLIENT_SCRIPT, contentType: "text/javascript; charset=utf-8" };
    default: {
      // The platform's sheet for a part the page names in `style_features`; a plugin's own sheet is the workbench's to serve.
      const [, name, suffix] = pluginPackFile(pathname) ?? [], sheet = suffix === "css" && name?.startsWith("feature-") ? pluginFrameServedStylesheet(name) : null;
      return sheet ? { body: sheet, contentType: "text/css; charset=utf-8" } : bundledAppearanceFile(pathname);
    }
  }
}

/** Serves what `load` knows of, compiled once in each language it is asked in. False for a path it does not know. */
function assetServer(load: (pathname: string) => LoadedAsset | null) {
  const compiled = new Map<string, CompiledAsset | Promise<CompiledAsset>>();
  return (request: IncomingMessage, response: ServerResponse, pathname: string): boolean | Promise<true> => {
    const key = pathname.endsWith(".woff2") ? pathname : currentLocale() + ":" + pathname;
    let asset = compiled.get(key);
    if (!asset) {
      const loaded = load(pathname);
      if (!loaded) return false;
      if (loaded.compact) {
        asset = {
          body: loaded.body, contentType: loaded.contentType, negotiateEncoding: loaded.negotiateEncoding,
          etag: `"${createHash("sha256").update(loaded.body).digest("base64url")}"`,
        };
        compiled.set(key, asset);
      } else {
        const compacting = (async (): Promise<CompiledAsset> => {
          const body = loaded.contentType.startsWith("text/javascript") ? await tightenServedJs(loaded.body.toString())
            : loaded.contentType.startsWith("text/css") ? await tightenServedCss(loaded.body.toString()) : loaded.body;
          return { body, contentType: loaded.contentType, negotiateEncoding: loaded.negotiateEncoding, etag: `"${createHash("sha256").update(body).digest("base64url")}"` };
        })();
        asset = compacting;
        compiled.set(key, compacting);
        void compacting.then(done => { if (compiled.get(key) === compacting) compiled.set(key, done); }, () => {
          if (compiled.get(key) === compacting) compiled.delete(key);
        });
      }
    }
    if (asset instanceof Promise) return asset.then(ready => sendCompiledAsset(request, response, ready)).catch((error: unknown) => {
      if (!response.headersSent) sendLocalWebRefusal(response, new ActionError("actions.execution_failed", "Page asset generation failed", { text_key: "workbench.web.error.page-load" }));
      else response.destroy(error instanceof Error ? error : undefined);
      return true as const;
    });
    return sendCompiledAsset(request, response, asset);
  };
}

/** For a listener that serves a plugin's page and nothing of the workbench (`plugin-studio/qa-browser.ts`). */
export function createFrameAssets() {
  const serve = assetServer(pathname => frameAsset(pathname));
  return (request: IncomingMessage, response: ServerResponse, pathname: string) => request.method === "GET" || request.method === "HEAD" ? serve(request, response, pathname) : false;
}

export function createLocalWebAssets(ports: {
  ptyClientFilePath(): string;
  renderer: Pick<WorkbenchRenderer, "renderMolisWorkWorkbenchStylesheet" | "renderMolisWorkWorkbenchClientScript" | "renderMolisWorkArrivalStylesheet" | "renderMolisWorkSettingsStylesheet">
    & Partial<Pick<WorkbenchRenderer, "renderMolisWorkPluginBaseStylesheet">>;
}) {
  const { ptyClientFilePath } = ports;
  const {
    renderMolisWorkWorkbenchStylesheet,
    renderMolisWorkWorkbenchClientScript,
    renderMolisWorkArrivalStylesheet,
    renderMolisWorkSettingsStylesheet,
    renderMolisWorkPluginBaseStylesheet = defaultPluginBaseStylesheet,
  } = ports.renderer;

  function arrivalSheet() {
    const file = new URL("./arrival.css", import.meta.url);
    if (fs.existsSync(file)) return { body: fs.readFileSync(file), contentType: "text/css; charset=utf-8", compact: true };
    return { body: renderMolisWorkArrivalStylesheet(), contentType: "text/css; charset=utf-8" };
  }

  const serve = assetServer((pathname): LoadedAsset | null => {
    const plugin = pluginPackFile(pathname);
    const client = plugin?.[2] === "js" ? pluginWorkbenchClientAsset(plugin[1]!) : null;
    const styles = plugin?.[2] === "css" ? pluginFrameServedStylesheet(plugin[1]!) : null;
    const settingsClient = settingsClientAsset(pathname);
    return settingsClient ? { body: settingsClient, contentType: "text/javascript; charset=utf-8", compact: true }
      : client ? { body: client, contentType: "text/javascript; charset=utf-8" }
      : styles ? { body: styles, contentType: "text/css; charset=utf-8" }
      : pathname === "/assets/molis-work-workbench.css" ? { body: renderMolisWorkWorkbenchStylesheet(), contentType: "text/css; charset=utf-8" }
      : pathname === "/assets/molis-work-workbench.js" ? { body: renderMolisWorkWorkbenchClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-mainline.js" ? { body: renderMolisWorkMainlineClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-capabilities.js" ? { body: renderMolisWorkCapabilitiesClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-settings-memory.js" ? { body: renderMolisWorkMemorySettingsClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-knowledge.js" ? { body: renderMolisWorkKnowledgeClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-kit.js" ? { body: renderMolisWorkKitClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-assistant-subtasks.js" ? { body: renderMolisWorkAssistantSubtasksClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-work-records.js" ? { body: renderMolisWorkWorkRecordsClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-evaluation.js" ? { body: renderMolisWorkEvaluationClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-chooser-search.js" ? { body: renderMolisWorkChooserSearchClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-carry.js" ? { body: renderMolisWorkCarryClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-note.js" ? { body: renderMolisWorkNoteClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-make.js" ? { body: renderMolisWorkMakeClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-publishing.js" ? { body: renderMolisWorkPublishingClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-setup-save.js" ? { body: renderMolisWorkSetupSaveClientScript(), contentType: "text/javascript; charset=utf-8" }
      : isSurfaceClientPath(pathname) ? { body: platformSurfaceClientScript(pathname), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-arrival.css" ? { ...arrivalSheet(), negotiateEncoding: true }
      : pathname === "/assets/molis-work-settings.css" ? { body: renderMolisWorkSettingsStylesheet(), contentType: "text/css; charset=utf-8" }
      : frameAsset(pathname, renderMolisWorkPluginBaseStylesheet);
  });

  function serveWorkbenchAsset(request: IncomingMessage, response: ServerResponse, pathname: string): boolean | Promise<true> {
    if (request.method !== "GET" && request.method !== "HEAD") return false;
    const script = pathname === "/assets/molis-work-arrival.js" ? arrivalScript : workbenchLanguageResource(pathname);
    if (script) return sendNegotiatedAsset(request, response, script, "text/javascript; charset=utf-8", script !== arrivalScript);
    if (awaitingStylesheet.size && pathname === "/assets/molis-work-workbench.css") response.once("finish", () => { for (const settle of [...awaitingStylesheet]) settle(); });
    return serve(request, response, pathname);
  }

  return {
    servePtyClient: (request: IncomingMessage, response: ServerResponse) => servePtyClientFile(ptyClientFilePath, request, response),
    serveWorkbenchAsset,
  };
}

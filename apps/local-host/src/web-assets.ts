import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { settingsClientAsset, renderPluginFrameClientScript, pluginWorkbenchClientAsset, pluginFrameServedStylesheet, renderMolisWorkPluginBaseStylesheet as defaultPluginBaseStylesheet, renderMolisWorkCapabilitiesClientScript, platformSurfaceClientScript, BUILTIN_PLUGIN_WORKBENCH, renderMolisWorkInstalledPluginStylesheet, renderMolisWorkMemorySettingsClientScript, renderMolisWorkKnowledgeClientScript, renderMolisWorkMainlineClientScript, renderMolisWorkKitClientScript, renderMolisWorkWorkRecordsClientScript, renderMolisWorkEvaluationClientScript, renderMolisWorkAssistantSubtasksClientScript, renderMolisWorkChooserSearchClientScript, renderMolisWorkPublishingClientScript } from "@molis-ai/molis-work-app-workbench";
import { createHash } from "node:crypto";
import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { constants, gzipSync } from "node:zlib";
import { ARRIVAL_CLIENT_SCRIPT, workbenchLanguageResource, type WorkbenchRenderer } from "@molis-ai/molis-work-app-workbench";
import type { PlatformSurfaceClientPath } from "@molis-ai/molis-work-ui-host";
import { BASELINE_REGISTRY, baselinePackageFile, COMPOSER_CLIENT_SCRIPT, selectChevronSvg } from "@molis-ai/molis-work-design-system";
import { appearanceSheet } from "./appearance-sheet.js";
import { tightenServedJs, tightenServedCss } from "./served-page-text.js";
import { sendLocalWebRefusal } from "./web-http.js";
import { currentLocale } from "./web-locale.js";

interface ScriptAsset { readonly body: string; readonly etag: string }
const compressedScripts = new WeakMap<ScriptAsset, { body: Buffer; etag: string }>();
const arrivalScript = { body: ARRIVAL_CLIENT_SCRIPT, etag: `"${createHash("sha256").update(ARRIVAL_CLIENT_SCRIPT).digest("base64url")}"` };

/** The addresses of the platform pages' programs. Spelled out here because the page-asset budget measures the literals of this file; the type keeps them the registration's. */
const SURFACE_CLIENT_PATHS: Readonly<Record<PlatformSurfaceClientPath, true>> = {
  "/assets/platform/characters.js": true,
  "/assets/platform/sessions.js": true,
};
const isSurfaceClientPath = (pathname: string): pathname is PlatformSurfaceClientPath => Object.hasOwn(SURFACE_CLIENT_PATHS, pathname);

export const APPEARANCE_STYLESHEET_HREF = "/assets/ui-skin/folio-1.css";

function preferredScriptEncoding(accepted: string | undefined): "gzip" | "identity" | null {
  const weights = new Map<string, number>();
  for (const entry of (accepted ?? "").split(",")) {
    const match = /^[\t ]*(gzip|identity|\*)(?:[\t ]*;[\t ]*q=(0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?))?[\t ]*$/iu.exec(entry);
    if (!match) continue;
    const coding = match[1]!.toLowerCase();
    // A repeated coding cannot override an explicit opt-out.
    weights.set(coding, Math.min(weights.get(coding) ?? 1, Number(match[2] ?? "1")));
  }
  const wildcard = weights.get("*"), identity = weights.get("identity");
  const gzip = weights.get("gzip") ?? wildcard ?? 0;
  // An unlisted identity is the fallback, unless the wildcard explicitly excludes it.
  if (gzip > 0 && (identity === undefined || gzip >= identity)) return "gzip";
  return (identity ?? (wildcard === 0 ? 0 : 1)) > 0 ? "identity" : null;
}

function gzipScript(script: ScriptAsset): { body: Buffer; etag: string } {
  let asset = compressedScripts.get(script);
  if (!asset) {
    const body = gzipSync(script.body, { level: constants.Z_BEST_SPEED });
    asset = { body, etag: `"${createHash("sha256").update(body).digest("base64url")}"` };
    compressedScripts.set(script, asset);
  }
  return asset;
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
  type Asset = { body: string | Buffer; contentType: string; etag: string; module?: boolean };
  // An asset is compacted once per process; requests that come while it is being compacted wait for the same result.
  const workbenchAssets = new Map<string, Asset | Promise<Asset>>();
  function servePtyClient(request: IncomingMessage, response: ServerResponse): boolean {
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
    if (request.headers["if-none-match"] === etag) {
      response.writeHead(304, headers);
      response.end();
      return true;
    }
    response.writeHead(200, headers);
    response.end(body);
    return true;
  }

  function arrivalSheet() {
    // Desktop distribution precompiles this fixed sheet. Development uses the live renderer.
    const file = new URL("./arrival.css", import.meta.url);
    if (fs.existsSync(file)) return { body: fs.readFileSync(file), contentType: "text/css; charset=utf-8", compact: true };
    return { body: renderMolisWorkArrivalStylesheet(), contentType: "text/css; charset=utf-8" };
  }

  function serveWorkbenchAsset(
    request: IncomingMessage,
    response: ServerResponse,
    pathname: string,
    declaresPlugin?: (id: string) => boolean,
  ): boolean | Promise<true> {
    if (request.method !== "GET" && request.method !== "HEAD") return false;
    const script = pathname === "/assets/molis-work-arrival.js" ? arrivalScript : workbenchLanguageResource(pathname);
    if (script) {
      const vary = "Accept-Encoding";
      const encoding = preferredScriptEncoding(request.headers["accept-encoding"]);
      if (encoding === null) { response.writeHead(406, { vary }); response.end(); return true; }
      const asset = encoding === "gzip" ? gzipScript(script) : script;
      const status = request.headers["if-none-match"] === asset.etag ? 304 : 200;
      const headers = { "content-type": "text/javascript; charset=utf-8", "cache-control": script === arrivalScript
          ? "private, max-age=0, must-revalidate" : "private, max-age=31536000, immutable",
        etag: asset.etag, "x-content-type-options": "nosniff", vary,
        ...(status === 200 && encoding === "gzip" ? { "content-encoding": "gzip" } : {}),
        ...(status === 200 ? { "content-length": Buffer.byteLength(asset.body) } : {}),
      };
      response.writeHead(status, headers); response.end(status === 200 && request.method === "GET" ? asset.body : undefined);
      return true;
    }
    const plugin = pathname.match(/^\/assets\/molis-work-plugins\/([a-z0-9.-]+)\.(js|css)$/);
    const id = plugin?.[1];
    let packs = BUILTIN_PLUGIN_WORKBENCH;
    if (isPluginUuid(id) && !packs.some(pack => pack.plugin_uuid === id)) {
      if (!declaresPlugin?.(id)) return false;
      // Only the Host's empty page and stylesheet are static. A package's own module is served by its pinned installation.
      packs = [{ plugin_uuid: id, contributions: [], clientFactory: "() => undefined", stylesheet: renderMolisWorkInstalledPluginStylesheet() }];
    }
    const key = pathname.endsWith(".woff2") ? pathname : currentLocale() + ":" + pathname;
    let asset = workbenchAssets.get(key);
    if (!asset) {
      const client = plugin?.[2] === "js" ? pluginWorkbenchClientAsset(plugin[1]!, packs) : null;
      const module = Boolean(client && packs.find(pack => pack.plugin_uuid === id)?.clientFactory instanceof URL);
      const styles = plugin?.[2] === "css" ? pluginFrameServedStylesheet(plugin[1]!, packs) : null;
      const settingsClient = settingsClientAsset(pathname);
      const loaded = settingsClient ? { body: settingsClient, contentType: "text/javascript; charset=utf-8" } : client ? { body: client, contentType: "text/javascript; charset=utf-8", ...(module ? { compact: true } : {}) } : styles ? { body: styles, contentType: "text/css; charset=utf-8" } : pathname === "/assets/molis-work-workbench.css"
      ? { body: renderMolisWorkWorkbenchStylesheet(), contentType: "text/css; charset=utf-8" }
      : pathname === "/assets/molis-work-plugin-base.css"
        ? { body: renderMolisWorkPluginBaseStylesheet(), contentType: "text/css; charset=utf-8" }
      : pathname === "/assets/molis-work-plugin-frame.js"
        ? { body: renderPluginFrameClientScript(), contentType: "text/javascript; charset=utf-8", compact: true }
      : pathname === "/assets/molis-work-workbench.js"
        ? { body: renderMolisWorkWorkbenchClientScript(), contentType: "text/javascript; charset=utf-8" }
      : pathname === "/assets/molis-work-mainline.js"
        ? { body: renderMolisWorkMainlineClientScript(), contentType: "text/javascript; charset=utf-8" }
        // The unified input's program: one file for the Workbench and every plugin frame, fetched on a document's first composer.
        : pathname === "/assets/molis-work-composer.js"
        ? { body: COMPOSER_CLIENT_SCRIPT, contentType: "text/javascript; charset=utf-8" }
        : pathname === "/assets/molis-work-capabilities.js"
        ? { body: renderMolisWorkCapabilitiesClientScript(), contentType: "text/javascript; charset=utf-8" }
        : pathname === "/assets/molis-work-settings-memory.js"
        ? { body: renderMolisWorkMemorySettingsClientScript(), contentType: "text/javascript; charset=utf-8" }
        : pathname === "/assets/molis-work-knowledge.js"
        ? { body: renderMolisWorkKnowledgeClientScript(), contentType: "text/javascript; charset=utf-8" }
        // 「能力包」's program, fetched only by a page that shows it (settings-kit.ts, the user's choice 2026-11-10).
        : pathname === "/assets/molis-work-kit.js"
        ? { body: renderMolisWorkKitClientScript(), contentType: "text/javascript; charset=utf-8" }
        // Work Records settings program, fetched only by a page that shows it (settings-work-records.ts).
        : pathname === "/assets/molis-work-assistant-subtasks.js"
        ? { body: renderMolisWorkAssistantSubtasksClientScript(), contentType: "text/javascript; charset=utf-8" }
        : pathname === "/assets/molis-work-work-records.js"
        ? { body: renderMolisWorkWorkRecordsClientScript(), contentType: "text/javascript; charset=utf-8" }
        // 设置 › 评测's program, fetched only by a page that shows it (settings-evaluation.ts, 63-2b).
        : pathname === "/assets/molis-work-evaluation.js"
        ? { body: renderMolisWorkEvaluationClientScript(), contentType: "text/javascript; charset=utf-8" }
        // The project list's personal search (BL-041), fetched on the first press of its button.
        : pathname === "/assets/molis-work-chooser-search.js"
        ? { body: renderMolisWorkChooserSearchClientScript(), contentType: "text/javascript; charset=utf-8" }
        // Publishing and a project's references (decision 105), fetched the first time one of them opens.
        : pathname === "/assets/molis-work-publishing.js"
        ? { body: renderMolisWorkPublishingClientScript(), contentType: "text/javascript; charset=utf-8" }
        // The platform's own pages' programs (角色, 外部会话), from their one registration (44C M15).
        : isSurfaceClientPath(pathname)
        ? { body: platformSurfaceClientScript(pathname), contentType: "text/javascript; charset=utf-8" }
        : pathname === "/assets/molis-work-arrival.css"
          ? arrivalSheet()
        : pathname === "/assets/molis-work-settings.css"
          ? { body: renderMolisWorkSettingsStylesheet(), contentType: "text/css; charset=utf-8" }
          : bundledAppearanceFile(pathname);
      if (!loaded) return false;
      const compacting = (async (): Promise<Asset> => {
        const body = "compact" in loaded && loaded.compact ? loaded.body
          : loaded.contentType.startsWith("text/javascript") ? await tightenServedJs(loaded.body.toString())
          : loaded.contentType.startsWith("text/css") ? await tightenServedCss(loaded.body.toString()) : loaded.body;
        return { body, module, contentType: loaded.contentType, etag: `"${createHash("sha256").update(body).digest("base64url")}"` };
      })();
      asset = compacting;
      workbenchAssets.set(key, compacting);
      void compacting.then(done => { if (workbenchAssets.get(key) === compacting) workbenchAssets.set(key, done); }, () => {
        if (workbenchAssets.get(key) === compacting) workbenchAssets.delete(key);
      });
    }
    // A compaction that failed, or a send that threw, answers this request; the failed compaction is not kept (above).
    if (asset instanceof Promise) return asset.then(ready => sendAsset(request, response, ready)).catch((error: unknown) => {
      if (!response.headersSent) sendLocalWebRefusal(response, new ActionError("actions.execution_failed", "Page asset generation failed", { text_key: "workbench.web.error.page-load" }));
      else response.destroy(error instanceof Error ? error : undefined);
      return true as const;
    });
    return sendAsset(request, response, asset);
  }
  function sendAsset(request: IncomingMessage, response: ServerResponse, asset: Asset): true {
    const { etag } = asset;
    const headers = {
      "content-type": asset.contentType,
      // Only the opaque frame imports the plugin module. It uses the same policy as a package client.
      ...(asset.module ? { "access-control-allow-origin": "null", vary: "Origin" } : {}),
      // Fonts and the shared mask are read from opaque srcdoc frames.
      ...(asset.contentType === "font/woff2" || asset.contentType === "image/svg+xml" ? { "access-control-allow-origin": "*" } : {}),
      "cache-control": "private, max-age=0, must-revalidate",
      etag,
      "x-content-type-options": "nosniff",
    };
    if (request.headers["if-none-match"] === etag) {
      response.writeHead(304, headers);
      response.end();
      return true;
    }
    response.writeHead(200, headers);
    response.end(request.method === "HEAD" ? undefined : asset.body);
    return true;
  }
  return { servePtyClient, serveWorkbenchAsset };
}

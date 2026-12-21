import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { browserErrors, isBrowserError } from "./errors.js";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readNativePluginJsonBody, writeNativePluginJsonResponse } from "../native-plugin-http.js";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { sendLocalWebRefusal, writeLocalJson } from "../web-http.js";
import { type BrowserHost } from "./browser-host.js";
import type { BrowserSiteDecisions } from "./browser-surfaces.js";

/**
 * The browser's HTTP side (spec §3.2): files the person picks for a page's file chooser, finished downloads, and the
 * page text 交给助理 takes. Mutations pass the Host's usual local control check before they reach here.
 */
interface BrowserHttpPorts {
  readonly browsers: () => BrowserHost;
  readonly projectExists: (projectId: string) => boolean | Promise<boolean>;
  /** The person's standing decisions about sites, and how a running runtime hears a change. */
  readonly sites?: BrowserSiteDecisions;
  readonly decideSite?: (decision: { scope: string; decision: "allow" | "block" | "forget" }) => void;
}

const MAX_UPLOAD_BYTES = 64 * 1024 * 1024;
/** The longest file name a file system holds (NAME_MAX), in UTF-8 bytes. */
const MAX_NAME_BYTES = 255;
const ROUTE = /^\/projects\/([^/]+)\/api\/browser\/(upload|capture|downloads\/([A-Za-z0-9-]{8,80}))$/u;
const SITE_ORIGIN_PATTERN = /^https?:\/\/[^/?#\s]+$/u;

export async function handleBrowserHttp(request: IncomingMessage, response: ServerResponse, url: URL, ports: BrowserHttpPorts): Promise<boolean> {
  const fail = (error: unknown) => {
    const failed = localizeActionErrorResponse(error);
    writeLocalJson(response, failed.status, failed.body);
  };
  if (url.pathname === "/api/browser/search-engine") {
    const search = ports.browsers().search;
    if (request.method === "POST") {
      try {
        const body = await readNativePluginJsonBody(request);
        search.select(body.engine);
      } catch (error) {
        if (!isBrowserError(error) && !(error instanceof ActionError)) throw error;
        fail(error);
        return true;
      }
    } else if (request.method !== "GET") {
      writeNativePluginJsonResponse(response, { status: 405, body: { error: "Method not allowed" } });
      return true;
    }
    writeNativePluginJsonResponse(response, { status: 200, body: { selected: search.selected()?.id ?? null, engines: search.choices } });
    return true;
  }
  if (url.pathname === "/api/browser/assistant" && ports.sites) {
    // Whether the Assistant may use the side panel browser at all; its next round reads this when it starts.
    if (request.method === "GET") { writeNativePluginJsonResponse(response, { status: 200, body: { enabled: ports.sites.assistantEnabled } }); return true; }
    if (request.method === "POST") {
      try {
        const body = await readNativePluginJsonBody(request, 1_000);
        if (typeof body.enabled !== "boolean") throw new ActionError("actions.input_invalid", "Expected a boolean browser setting", { text_key: "common.error.invalid" });
        ports.sites.setAssistantEnabled(body.enabled);
        writeNativePluginJsonResponse(response, { status: 200, body: { enabled: ports.sites.assistantEnabled } });
      } catch (error) { fail(error); }
      return true;
    }
  }
  if (url.pathname === "/api/browser/sites" && ports.sites) {
    // Sites the Assistant may use without asking, or never; read and changed only by the local person.
    if (request.method === "GET") { writeNativePluginJsonResponse(response, { status: 200, body: { sites: ports.sites.list() } }); return true; }
    if (request.method === "POST") {
      try {
        const body = await readNativePluginJsonBody(request, 10_000);
        const decision = body.decision === "allow" || body.decision === "block" || body.decision === "forget" ? body.decision : null;
        if (!decision || typeof body.scope !== "string") throw new ActionError("actions.input_invalid", "Invalid browser site decision or scope", { text_key: "common.error.invalid" });
        if (!SITE_ORIGIN_PATTERN.test(body.scope)) throw new ActionError("actions.input_invalid", "Expected an HTTP or HTTPS origin", { text_key: "workbench.browser.error.site-address" });
        const sites = ports.sites.set(body.scope, decision);
        ports.decideSite?.({ scope: body.scope, decision });
        writeNativePluginJsonResponse(response, { status: 200, body: { sites } });
      } catch (error) { fail(error); }
      return true;
    }
  }
  const match = ROUTE.exec(url.pathname);
  if (!match) return false;
  const projectId = decodeURIComponent(match[1]!);
  const json = (status: number, body: unknown) => writeNativePluginJsonResponse(response, { status, body });
  if (!await ports.projectExists(projectId)) {
    sendLocalWebRefusal(response, browserErrors.project_missing("Browser project not found", { key: "common.error.not-found" }));
    return true;
  }
  const page = ports.browsers().existingPage(projectId);
  try {
    if (match[2] === "capture" && request.method === "POST") {
      if (!page) throw browserErrors.page_missing("No browser page to capture", { key: "common.error.browser-no-page" });
      json(200, { capture: await page.capture() });
      return true;
    }
    if (match[2] === "upload" && request.method === "POST") {
      if (!page) throw browserErrors.page_missing("No browser page for upload", { key: "common.error.browser-no-page" });
      const body = await readNativePluginJsonBody(request, Math.ceil(MAX_UPLOAD_BYTES * 1.4));
      const files = Array.isArray(body.files) ? body.files as Array<{ name?: unknown; data?: unknown }> : [];
      if (!files.length) throw browserErrors.invalid("Browser upload has no files", { key: "common.error.invalid" });
      // C-03: a separator or control character cannot become part of a path on disk; otherwise the name is the person's, whole (decision 91).
      const names = files.map(file => String(file.name ?? "file").replace(/[\\/:*?"<>|\u0000-\u001f]/gu, "_") || "file");
      // L5: a file system holds a name of at most 255 bytes; a longer one is refused, never shortened.
      if (names.some(name => name === "." || name === ".." || Buffer.byteLength(name, "utf8") > MAX_NAME_BYTES)) {
        throw browserErrors.invalid("Invalid browser upload filename", { key: "workbench.desktop-shelf.invalid-filename" });
      }
      const dir = path.join(ports.browsers().uploadsRoot, randomUUID());
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      let total = 0;
      const written = files.map((file, index) => {
        const bytes = Buffer.from(String(file.data ?? ""), "base64");
        total += bytes.byteLength;
        if (total > MAX_UPLOAD_BYTES) throw browserErrors.load_failed("Browser upload exceeds the byte limit", { key: "common.error.browser-file-too-large" });
        const target = path.join(dir, names[index]!);
        fs.writeFileSync(target, bytes, { mode: 0o600 });
        return target;
      });
      await page.chooseFiles(String(body.chooser_id ?? ""), written);
      json(200, { chosen: written.map(file => path.basename(file)) });
      return true;
    }
    if (match[3] && request.method === "GET") {
      const download = page?.download(match[3]);
      const file = ports.browsers().downloadPath(match[3]);
      if (!download || download.state !== "completed" || !fs.existsSync(file)) throw browserErrors.download_missing("Browser download missing or incomplete", { key: "common.error.browser-download-missing" });
      response.writeHead(200, {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(download.filename)}`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      });
      fs.createReadStream(file).pipe(response);
      return true;
    }
    json(405, { error: "Method not allowed" });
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
}

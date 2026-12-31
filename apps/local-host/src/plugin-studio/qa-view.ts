import type { IncomingMessage, ServerResponse } from "node:http";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { escapeHtml, NO_FAVICON_LINK } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { currentLocale, htmlLang } from "../web-locale.js";
import { studioQaBrowserHandle } from "./qa-browser.js";

/**
 * What QA has in front of it, for the person who watches (S-studio-qa-browser): the frames of QA's own page as its browser draws them, on two
 * addresses signed for that one page.
 *
 * - `GET /studio-qa/<build_uuid>/view?v=<view>&k=<hmac>`: a document with the picture and nothing else; no script runs in it.
 * - `GET /studio-qa/<build_uuid>/frames?v=<view>&k=<hmac>`: the frames, one after another. Nothing keeps them: a frame the reader is too slow
 *   for is left out, and the answer ends when QA's page closes.
 *
 * Only the person is told the address (`plugin_builder.qa.watch`). It is served by the workbench alone, never by the listener QA's browser
 * may load from.
 */
const ROUTE = /^\/studio-qa\/([^/]+)\/(view|frames)$/u;
const BOUNDARY = "studio-qa-frame";

export function handlePluginStudioQaViewHttp(request: IncomingMessage, response: ServerResponse, url: URL, home: string | undefined): boolean {
  const match = ROUTE.exec(url.pathname);
  if (!match) return false;
  const [, buildUuid, what] = match, view = url.searchParams.get("v"), key = url.searchParams.get("k");
  const browser = home === undefined ? undefined : studioQaBrowserHandle(home);
  if (request.method !== "GET" || !isUuid(buildUuid) || !browser?.mayWatch(buildUuid, view, key)) {
    response.writeHead(404, { "cache-control": "no-store" });
    response.end();
    return true;
  }
  if (what === "view") {
    const title = escapeHtml(readWorkbenchText("workbench.plugin-studio.qa-view.title", currentLocale()));
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
      "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'" });
    response.end(`<!doctype html><html lang="${escapeHtml(htmlLang())}"><head><meta charset="utf-8">${NO_FAVICON_LINK}<title>${title}</title>`
      + "<style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}img{display:block;width:100%;height:100%;object-fit:contain;object-position:top center}</style></head>"
      + `<body><img src="frames?${escapeHtml(url.searchParams.toString())}" alt="${title}"></body></html>`);
    return true;
  }
  const ended = new AbortController();
  let ready = true;
  const stop = browser.watch(buildUuid, view, key, jpeg => {
    // A reader that is behind misses this one and gets the next: what it sees is what is there now.
    if (!ready || response.writableEnded) return;
    ready = response.write(Buffer.concat([Buffer.from(`--${BOUNDARY}\r\ncontent-type: image/jpeg\r\ncontent-length: ${jpeg.length}\r\n\r\n`), jpeg, Buffer.from("\r\n")]));
  }, () => ended.abort());
  response.on("drain", () => { ready = true; });
  response.once("close", stop);
  ended.signal.addEventListener("abort", () => { response.end(`--${BOUNDARY}--\r\n`); }, { once: true });
  response.writeHead(200, { "content-type": `multipart/x-mixed-replace; boundary=${BOUNDARY}`, "cache-control": "no-store", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin" });
  response.flushHeaders();
  return true;
}

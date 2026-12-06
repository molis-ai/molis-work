import type { ServerResponse } from "node:http";
import { NO_FAVICON_LINK, escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workbenchDisplayReader, workbenchPlatformText } from "./ui-text-provider.js";
import { currentLocale, htmlLang } from "./web-locale.js";

const WORDS = {
  connected: "workbench.connector-oauth-callback.connected",
  cancelled: "workbench.connector-oauth-callback.cancelled",
  failed: "workbench.connector-oauth-callback.failed",
} as const;

/**
 * Where a service's login comes back to when no page asked to be returned to: the window the login opened (a window the page opened,
 * or the system browser). It says how it ended and closes itself where the browser lets it; the page that started the login already
 * heard it on the Home's event stream (`platform` frame, topic `connections`) and reads the request again. A human-facing page,
 * not a JSON body, and nothing of the callback's address (code, state) leaves it.
 */
export function connectorAuthorizationEnded(response: ServerResponse, outcome: keyof typeof WORDS, ended: { service?: string; connection?: string } = {}): void {
  // Which service's request this ended and the connection it made, named only when the callback found its request.
  const word = workbenchDisplayReader(currentLocale()).text({ owner: workbenchPlatformText.owner, key: WORDS[outcome] });
  const named = (ended.service ? ` data-connector="${escapeHtml(ended.service)}"` : "") + (ended.connection ? ` data-connection="${escapeHtml(ended.connection)}"` : "");
  response.writeHead(outcome === "connected" ? 200 : 400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "referrer-policy": "no-referrer", "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'" });
  response.end(`<!doctype html><html lang="${htmlLang()}"><head><meta charset="utf-8"><meta name="color-scheme" content="light dark">${NO_FAVICON_LINK}`
    + `<title>Molis Work</title></head><body style="margin:24px;font:14px/1.6 system-ui,sans-serif;color:CanvasText;background:Canvas">`
    + `<p data-connector-authorization-ended="${outcome}"${named}>${escapeHtml(word)}</p><script>window.close()</script></body></html>`);
}

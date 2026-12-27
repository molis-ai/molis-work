import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { capturePageTransport, pageSessionForbidden, type PageTransport } from "@molis-ai/molis-work-host-base";
import { codeClientRequest, codeStyleRequest } from "../project-plugin-http.js";
import { requestHost } from "../web-http.js";
import type { LinkKit } from "./bundle.js";

interface Grant {
  readonly prefix: string;
  readonly host: string;
  readonly page: PageTransport;
  readonly kit: LinkKit;
}

/** One opaque address per issuing page lifetime. Cookie-less reads never enter a Home's request dispatcher. */
export function createBoardFiles(assertCurrent?: () => void) {
  const pages = new Map<AbortSignal, Grant>();

  function issue(request: IncomingMessage, kit: LinkKit) {
    const page = capturePageTransport(), host = requestHost(request);
    if (!page || !host) throw pageSessionForbidden();
    let grant = pages.get(page.signal);
    if (!grant) {
      grant = { host, kit, page, prefix: "/link-kit/" + randomUUID() + "/" };
      pages.set(page.signal, grant);
      page.signal.addEventListener("abort", () => pages.delete(page.signal), { once: true });
    }
    return grant.prefix + kit.board + "?standalone=0";
  }

  function serve(request: IncomingMessage, response: ServerResponse, url: URL, document: boolean) {
    const missing = () => response.writeHead(404, { "cache-control": "no-store", vary: "Origin" }).end();
    if (request.method !== "GET") return missing();
    const grant = Array.from(pages.values()).find(item => url.pathname.startsWith(item.prefix));
    if (!grant || requestHost(request) !== grant.host) return missing();
    const { kit, host, page, prefix } = grant, file = url.pathname.slice(prefix.length);
    if (!kit.boardAssets.has(file) || document !== (file === kit.board)) return missing();
    try {
      assertCurrent?.();
      if (document) page.assertCaller();
      else page.assertCurrent();
    } catch { return missing(); }
    const script = file.endsWith(".js");
    if (document) {
      if (url.search !== "?standalone=0" || request.headers["sec-fetch-dest"] !== "iframe" ||
        request.headers["sec-fetch-site"] !== "same-origin") return missing();
      const source = "http://" + host + prefix;
      response.setHeader("content-security-policy", [
        "sandbox allow-scripts allow-downloads", "default-src 'none'", "frame-ancestors 'self'", "base-uri 'none'", "form-action 'none'",
        "script-src " + source, "style-src 'unsafe-inline' " + source, "img-src data: blob:", "connect-src 'none'",
      ].join("; "));
      response.setHeader("permissions-policy", "camera=(), microphone=(), display-capture=(), geolocation=()");
    } else {
      if (url.search || !(script ? codeClientRequest : codeStyleRequest)(request.headers)) return missing();
      response.setHeader("access-control-allow-origin", "null");
    }
    response.writeHead(200, {
      "content-type": (document ? "text/html" : script ? "text/javascript" : "text/css") + "; charset=utf-8",
      "x-content-type-options": "nosniff", "referrer-policy": "no-referrer", "cache-control": "private, no-store", vary: "Origin",
    });
    response.end(kit.assets.get(file));
  }

  return {
    issue,
    document(request: IncomingMessage, response: ServerResponse, url: URL) { serve(request, response, url, true); },
    asset(request: IncomingMessage, response: ServerResponse, url: URL) { serve(request, response, url, false); },
    close() { pages.clear(); },
  };
}

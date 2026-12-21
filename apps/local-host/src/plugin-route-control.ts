import { captureWebSessionAuthority } from "./web-sessions.js";
import { requireSynchronous } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginExecutionControl } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginContextReader } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import { activeLocale } from "./web-locale.js";
import { assertPluginRoutePermissions } from "@molis-ai/molis-work-plugin-runtime";
import type { IncomingMessage } from "node:http";
import { requestHost } from "./web-http.js";

/** HTTP binds the local owner, page language and request lifetime; accepted background work retains installation authority. */
export function pluginRouteControl(signal: AbortSignal, assertCurrent: () => void, assertRequestCurrent?: () => void): PluginExecutionControl {
  const sessionCurrent = captureWebSessionAuthority();
  const check = () => { requireSynchronous(assertCurrent(), "Final route authorization must be synchronous"); assertPluginRoutePermissions(); };
  const request = () => { sessionCurrent(); signal.throwIfAborted(); check(); requireSynchronous(assertRequestCurrent?.(), "Request authorization must be synchronous"); };
  return { signal, locale: activeLocale() ?? undefined, beforeEffect: async () => { request(); }, assert_authority_current: request,
    retainBackgroundAuthority: () => {
      request();
      return Object.assign(async () => { check(); }, { assertCurrent: check });
    } };
}

/**
 * The page a route was called from, as the browser's same-origin Referer reports it: a client report that does not prove what was on
 * screen. Home and project routes report it alike (a plugin that moved into partitions in batch 108 still records where an entry came from).
 */
export function pageContextReader(request: IncomingMessage, url: URL, titleOf: (page: URL) => string | null = () => null): PluginContextReader | undefined {
  if (typeof request.headers.referer !== "string") return undefined;
  try {
    const page = new URL(request.headers.referer);
    if (page.protocol !== url.protocol || page.host !== requestHost(request)) return undefined;
    return { page: () => ({ url: page.pathname, title: titleOf(page), provenance: "client_reported" }) };
  } catch { return undefined; /* A Referer that is not a URL names no page. */ }
}

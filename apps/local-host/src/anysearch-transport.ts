import { request } from "node:https";
import { BlockList, isIP } from "node:net";
import { checkServerIdentity, type TLSSocket } from "node:tls";
import { SearchError, type SearchProviderExecutionResponse } from "@adeptify/search-evidence-layer";
import type { SearchHostTransportCall, SearchHostTransportPort } from "@adeptify/search-evidence-layer/host/node";
import { createAnySearchProvider } from "@adeptify/search-evidence-layer/providers/anysearch";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { WebSearchReader } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { isPublicAddress } from "@molis-ai/molis-work-contracts/platform/public-address";
import { WEB_SEARCH_BUILTIN_SOURCE } from "@molis-ai/molis-work-contracts/services/web-search";
import { resolveModelHostname } from "@molis-ai/molis-work-service-agent-host";
import type { RegisteredWebSearch } from "@molis-ai/molis-work-service-connectors";
import { holdProxyTunnel, pinnedHttpOptions } from "@molis-ai/molis-work-host-base/pinned-http";

/** The binding id the search runtime gives AnySearch's provider; the transport accepts only calls bound to it. */
export const ANYSEARCH_TRANSPORT_PROFILE_ID = "anysearch-mcp-v1";
const HOST = "api.anysearch.com";
const MAX_REQUEST = 65_536, MAX_RESPONSE = 1_048_576;

interface AnySearchTransportControl {
  beforeDispatch?: () => Promise<void>;
  assertCurrent?: () => void;
  /** SEL normalizes transport exceptions. Keep the local configuration error for the caller of this search. */
  onProxyError?: (error: ActionError) => void;
}

function unavailable(): SearchError {
  return new SearchError({ code: "provider_unavailable", retryable: false, sideEffectState: "none", recoveryAction: "none" });
}
function tooLarge(): SearchError {
  return new SearchError({ code: "content_too_large", retryable: false, sideEffectState: "none", recoveryAction: "none" });
}

// Word list: necessary fallback for AnySearch (third party). With its free quota gone it still answers HTTP 200 with an ordinary JSON-RPC
// result and no code, only this sentence. Anchored to the start of the text: real results open with a heading or JSON.
const QUOTA_EXHAUSTED_TEXT = /^\s*Free quota exhausted\b/iu;

function saysQuotaExhausted(body: unknown): boolean {
  const content = (body as { result?: { content?: unknown } } | null)?.result?.content;
  return Array.isArray(content) && content.some(block => block?.type === "text" && typeof block.text === "string" && QUOTA_EXHAUSTED_TEXT.test(block.text));
}

/**
 * The one way Molis Work reaches AnySearch (the built-in web search source of `connector-web-search.ts`, which a plugin's web query uses too): a public SEL Host
 * port restricted to one anonymous HTTPS endpoint. The host name is resolved by `resolveModelHostname`, so with a proxy variable set a
 * fake-IP answer (198.18.0.0/15) is replaced by the system DNS records where there are real ones. Every address is checked to be public;
 * that block stands for this one fixed name and counts, with or without the variable (user decision 2026-12-22). Direct TLS checks the
 * peer; a proxy tunnels to the pinned address.
 */
export function createAnySearchTransport(control?: AnySearchTransportControl): SearchHostTransportPort {
  const shutdown = new AbortController();
  const active = new Set<Promise<unknown>>();
  const sockets = new Set<Promise<void>>();
  let closing: Promise<void> | undefined;
  return {
    execute(call) {
      const signal = AbortSignal.any([call.signal, shutdown.signal]);
      const task = execute(call, signal, sockets, control).finally(() => active.delete(task));
      active.add(task);
      return task;
    },
    shutdown() {
      shutdown.abort();
      return closing ??= Promise.allSettled([...active, ...sockets]).then(() => undefined);
    },
  };
}

async function execute(call: SearchHostTransportCall, signal: AbortSignal, sockets: Set<Promise<void>>, control?: AnySearchTransportControl): Promise<SearchProviderExecutionResponse> {
  signal.throwIfAborted();
  if (call.appId !== "molis-work" || call.binding.providerId !== "anysearch" || call.request.providerId !== "anysearch"
    || call.binding.transportProfileId !== ANYSEARCH_TRANSPORT_PROFILE_ID || call.binding.credentialRef !== undefined
    || !["doctor", "search", "batch_search", "extract"].includes(call.request.operation)) throw unavailable();
  const body = Buffer.from(JSON.stringify(call.request.body), "utf8");
  if (body.byteLength > MAX_REQUEST) throw tooLarge();
  // A name that cannot be resolved (offline, or no verifiable answer) is AnySearch not reached.
  const addresses = await resolveModelHostname(HOST).catch(() => [] as string[]);
  signal.throwIfAborted();
  if (!addresses.length) throw unavailable();
  for (const address of addresses) {
    const family = isIP(address);
    if (family === 0 || address.includes("%") || !isPublicAddress(address, { fakeIpProxy: true })) throw unavailable();
  }
  const pinned = addresses[0]!;
  const family = isIP(pinned) as 4 | 6;
  const peer = new BlockList(); peer.addAddress(pinned, family === 4 ? "ipv4" : "ipv6");
  await control?.beforeDispatch?.();
  control?.assertCurrent?.();
  signal.throwIfAborted();
  let route: ReturnType<typeof pinnedHttpOptions>;
  try { route = pinnedHttpOptions(new URL(`https://${HOST}/mcp`), pinned); }
  catch (error) {
    if (error instanceof ActionError) control?.onProxyError?.(error);
    throw error;
  }
  const tunnel = holdProxyTunnel(route);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: unknown, response?: SearchProviderExecutionResponse) => {
      if (settled) return;
      settled = true; signal.removeEventListener("abort", abort);
      if (error) { req.destroy(); tunnel.close(unavailable()); reject(error); } else resolve(response!);
    };
    const abort = () => finish(signal.reason ?? unavailable());
    const req = request({
      protocol: "https:", hostname: HOST, port: 443, path: "/mcp", method: "POST", ...route,
      servername: HOST, rejectUnauthorized: true, maxHeaderSize: 16_384,
      checkServerIdentity: (hostname, certificate) => hostname === HOST ? checkServerIdentity(HOST, certificate) : unavailable(),
      headers: {
        Host: HOST, Accept: "application/json", "Content-Type": "application/json", "Accept-Encoding": "identity",
        "Content-Length": String(body.byteLength), "X-Anysearch-Client": "skill/3.0.1",
      },
    });
    let closed!: Promise<void>;
    closed = new Promise<void>(resolveClose => req.once("close", () => {
      sockets.delete(closed); resolveClose();
      if (!settled) finish(unavailable());
    }));
    sockets.add(closed);
    req.once("error", error => finish(error instanceof SearchError ? error : unavailable()));
    req.once("socket", socket => {
      tunnel.handOver();
      const tls = socket as TLSSocket;
      const send = () => {
        if (settled) return;
        if (signal.aborted) { abort(); return; }
        if (!tls.authorized || (route.agent === false && (!tls.remoteAddress || !peer.check(tls.remoteAddress, family === 4 ? "ipv4" : "ipv6")))) {
          finish(unavailable()); return;
        }
        try { control?.assertCurrent?.(); req.end(body); } catch (error) { finish(error); }
      };
      // Node hands out the tunneled TLS socket after its handshake. Direct connections emit secureConnect on this socket.
      if (route.agent === false) tls.once("secureConnect", send); else send();
    });
    req.once("response", response => {
      const status = response.statusCode ?? 0;
      if ((status >= 300 && status < 400) || response.headers["content-encoding"] && response.headers["content-encoding"] !== "identity") {
        finish(unavailable()); return;
      }
      if (Number(response.headers["content-length"]) > MAX_RESPONSE) { finish(tooLarge()); return; }
      const chunks: Buffer[] = []; let bytes = 0;
      response.on("data", (chunk: Buffer) => {
        if (settled) return;
        bytes += chunk.byteLength;
        if (bytes > MAX_RESPONSE) { finish(tooLarge()); return; }
        chunks.push(chunk);
      });
      response.once("error", error => finish(error instanceof SearchError ? error : unavailable()));
      response.once("aborted", () => finish(unavailable()));
      response.once("end", () => {
        if (settled) return;
        try {
          if (!response.complete) throw unavailable();
          const payload = status >= 200 && status < 300 ? JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks))) : null;
          if (saysQuotaExhausted(payload)) throw new SearchError({ code: "quota_exceeded", retryable: false, sideEffectState: "none", recoveryAction: "check_credential" });
          finish(undefined, { status, body: payload });
        } catch (error) { finish(error); }
      });
    });
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

const provider = createAnySearchProvider();
const reader: WebSearchReader = {
  async search({ query, count }, control) {
    let proxyError: ActionError | undefined;
    const transport = createAnySearchTransport({
      beforeDispatch: control.beforeEffect, assertCurrent: control.current, onProxyError: error => { proxyError = error; },
    });
    try {
      const { candidates } = await provider.search!({ lane: { id: "web", query }, limit: count, signal: control.signal }, {
        execute: req => transport.execute({
          appId: "molis-work",
          signal: control.signal,
          binding: {
            providerId: provider.descriptor.id,
            providerVersion: provider.descriptor.version,
            bindingRevision: 1,
            transportProfileFingerprint: ANYSEARCH_TRANSPORT_PROFILE_ID,
            transportProfileId: ANYSEARCH_TRANSPORT_PROFILE_ID,
          },
          request: { providerId: req.providerId, operation: req.operation, body: req.body },
        }),
      });
      return {
        ok: true,
        results: candidates.filter(item => /^https?:\/\//iu.test(item.url)).slice(0, count)
          .map(({ title, url, snippet }) => ({ title, url, snippet })),
      };
    } catch (error) {
      if (proxyError) throw proxyError;
      if (!(error instanceof SearchError)) throw error;
      const status = error.safeContext?.status;
      if (error.code === "quota_exceeded") return { ok: false, kind: "quota_exhausted", status };
      if (error.code === "rate_limited") return { ok: false, kind: "rate_limited", status };
      if (error.code === "provider_unavailable" || error.code === "deadline_exceeded") return { ok: false, kind: "network", status };
      return { ok: false, kind: "provider", status };
    } finally {
      await transport.shutdown?.().catch(() => undefined);
    }
  },
};

export const anonymousWebSearch: RegisteredWebSearch = {
  id: WEB_SEARCH_BUILTIN_SOURCE,
  title: "AnySearch",
  resolve: async () => reader,
};

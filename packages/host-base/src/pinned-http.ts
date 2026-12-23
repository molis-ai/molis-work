import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent, type RequestOptions } from "node:https";
import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import { materialSourceErrors } from "@molis-ai/molis-work-contracts/services/materials";

/** Environment variables governing system proxy selection and custom CA trust for upstream HTTPS proxies. */
export const SYSTEM_PROXY_ENV_NAMES = [
  "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
] as const;

export type SystemProxyChoice =
  | { readonly kind: "direct" }
  | { readonly kind: "proxy"; readonly url: URL }
  | { readonly kind: "socks" }
  | { readonly kind: "invalid" };

/** Select on the site's name before replacing it with the vetted IP. Both names can be exempted by NO_PROXY. */
export function selectSystemProxy(url: URL, address: string, env: NodeJS.ProcessEnv = process.env): SystemProxyChoice {
  const host = url.hostname.toLowerCase(), ip = isIP(address) === 6 ? `[${address}]` : address;
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const exempt = (env.no_proxy ?? env.NO_PROXY ?? "").toLowerCase().split(/[\s,]+/u).some(entry => {
    if (!entry) return false;
    if (entry === "*") return true;
    const parts = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/u.exec(entry);
    if (!parts || (parts[2] && parts[2] !== port)) return entry === address;
    const name = parts[1]!;
    return [host, ip].some(candidate => name.startsWith(".") || name.startsWith("*.")
      ? candidate.endsWith(name.replace(/^\*/u, "")) : candidate === name);
  });
  if (exempt || isLoopbackHostname(address)) return { kind: "direct" };
  const proxy = (url.protocol === "https:" ? env.https_proxy || env.HTTPS_PROXY : env.http_proxy || env.HTTP_PROXY) || env.all_proxy || env.ALL_PROXY;
  if (!proxy) return { kind: "direct" };
  const parsed = URL.parse(proxy.includes("://") ? proxy : `http://${proxy}`);
  if (parsed && ["http:", "https:"].includes(parsed.protocol)) return { kind: "proxy", url: parsed };
  if (parsed && ["socks:", "socks4:", "socks4a:", "socks5:", "socks5h:"].includes(parsed.protocol)) return { kind: "socks" };
  return { kind: "invalid" };
}

function systemProxy(url: URL, address: string): string | undefined {
  const choice = selectSystemProxy(url, address);
  if (choice.kind === "direct") return undefined;
  if (choice.kind === "proxy") return choice.url.href;
  // Node ignores unsupported schemes. Report the setting before creating a request.
  const reason = { reason: "proxy_configuration" };
  if (choice.kind === "socks") {
    throw materialSourceErrors.unavailable("Only a SOCKS proxy is configured", { key: "common.error.socks-proxy" }, reason);
  }
  throw materialSourceErrors.unavailable("The HTTP proxy setting is invalid", { key: "common.error.http-proxy-configuration" }, reason);
}

/** Select the system route for the original name. A proxy receives the checked IP as its destination, while Host and TLS identify the original site. */
export function pinnedHttpOptions(url: URL, address: string): RequestOptions {
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  const family = isIP(address);
  const target = new URL(url);
  target.hostname = family === 6 ? `[${address}]` : address;
  const proxy = systemProxy(url, address);
  if (!proxy) return {
    agent: false,
    lookup(name, options, callback) {
      if (name !== host) { callback(new Error("Unexpected DNS name for pinned connection"), "", family); return; }
      if (options.all) callback(null, [{ address, family }]); else callback(null, address, family);
    },
  };
  const options = { keepAlive: false, proxyEnv: { HTTP_PROXY: proxy, HTTPS_PROXY: proxy } };
  return { agent: url.protocol === "https:" ? new HttpsAgent(options) : new HttpAgent(options),
    hostname: address, servername: isIP(host) ? undefined : host,
    path: url.protocol === "http:" ? target.origin + target.pathname + target.search : url.pathname + url.search };
}

/**
 * Keep hold of the connection to the proxy while a request made with `pinnedHttpOptions` waits for its tunnel. Until the agent hands over the
 * tunneled socket, destroying the request neither closes that connection nor reports an error, so the caller ends the wait with `close`.
 * Call this before the request is created, and `handOver` when the request emits `socket`. A direct route has nothing to hold.
 */
export function holdProxyTunnel(route: RequestOptions): { handOver(): void; close(error: Error): void } {
  let tunnel: Duplex | null | undefined;
  if (route.agent instanceof HttpAgent) {
    const agent = route.agent, connect = agent.createConnection;
    agent.createConnection = (options, callback) => {
      tunnel = connect.call(agent, options, callback);
      tunnel?.on("error", () => undefined); // Reported through the request; Node drops its own listener once the proxy has answered.
      return tunnel;
    };
  }
  return {
    handOver() { tunnel = undefined; }, // The request owns the connection from here.
    close(error) { tunnel?.destroy(error); },
  };
}

import http, { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent, type RequestOptions } from "node:https";
import { isIP } from "node:net";
import type { Duplex } from "node:stream";
import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import { proxyConfigurationErrors } from "@molis-ai/molis-work-contracts/platform/public-address";

export {
  resolveHostWithFakeIpFallback,
  resolvePublicAddresses,
  resolveSystemAddressRecords,
  type FakeIpPolicy,
  type HostFakeIpFallbackPorts,
  type PublicAddressRejection,
  type PublicAddressResolution,
  type ResolvedHostAddress,
  type ResolvePublicAddressesOptions,
  type SystemAddressRecordOptions,
} from "./address-records.js";

/** Environment variables governing system proxy selection and custom CA trust for upstream HTTPS proxies. */
export const SYSTEM_PROXY_ENV_NAMES = [
  "HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
  "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR",
] as const;

/**
 * Which of these a program the person chose may inherit, so that it reaches its service, and what it downloads, the way this computer does.
 * A proxy whose address carries a sign-in stays with the Host.
 */
export function inheritedNetworkNames(env: NodeJS.ProcessEnv = process.env): string[] {
  return SYSTEM_PROXY_ENV_NAMES.filter(name => env[name] && !(/^(?:https?|all)_proxy$/iu.test(name) && env[name]!.includes("@")));
}

export type SystemProxyChoice =
  | { readonly kind: "direct" }
  | { readonly kind: "proxy"; readonly url: URL }
  | { readonly kind: "socks" }
  | { readonly kind: "invalid" };

/** Node decodes the user name and password of a proxy as it uses it; one it cannot decode would throw there. */
const readableSignIn = ({ username, password }: URL): boolean => { try { decodeURIComponent(username); decodeURIComponent(password); return true; } catch { return false; } };

/** Select on the site's name before replacing it with the vetted IP. Both names can be exempted by NO_PROXY. */
export function selectSystemProxy(url: URL, address: string, env: NodeJS.ProcessEnv = process.env): SystemProxyChoice {
  const host = url.hostname.toLowerCase(), ip = isIP(address) === 6 ? `[${address}]` : address;
  const port = url.port || (url.protocol === "https:" ? "443" : "80");
  const exempt = (env.no_proxy ?? env.NO_PROXY ?? "").toLowerCase().split(/[\s,]+/u).some(entry => {
    if (!entry) return false;
    if (entry === "*") return true;
    const parts = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/u.exec(entry);
    if (!parts || (parts[2] && parts[2] !== port)) return entry === address;
    // As curl, Git and Prologue read it: a name stands for itself and everything under it.
    const name = parts[1]!.replace(/^\*?\./u, "");
    return [host, ip].some(candidate => candidate === name || (!isIP(candidate.replace(/^\[|\]$/gu, "")) && candidate.endsWith(`.${name}`)));
  });
  if (exempt || isLoopbackHostname(address)) return { kind: "direct" };
  const proxy = (url.protocol === "https:" ? env.https_proxy || env.HTTPS_PROXY : env.http_proxy || env.HTTP_PROXY) || env.all_proxy || env.ALL_PROXY;
  if (!proxy) return { kind: "direct" };
  const parsed = URL.parse(proxy.includes("://") ? proxy : `http://${proxy}`);
  if (parsed && ["http:", "https:"].includes(parsed.protocol) && readableSignIn(parsed)) return { kind: "proxy", url: parsed };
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
    throw proxyConfigurationErrors.unavailable("Only a SOCKS proxy is configured", { key: "common.error.socks-proxy" }, reason);
  }
  throw proxyConfigurationErrors.unavailable("The HTTP proxy setting is invalid", { key: "common.error.http-proxy-configuration" }, reason);
}

const agentThrough = (proxy: string, tls: boolean) => {
  const options = { keepAlive: false, proxyEnv: { HTTP_PROXY: proxy, HTTPS_PROXY: proxy } };
  return tls ? new HttpsAgent(options) : new HttpAgent(options);
};

/**
 * The route through the system proxy for the original name, or nothing where the site is reached directly. The proxy receives a checked IP as
 * its destination, an IPv4 one where there is one, since it is asked once and few proxies reach IPv6; the caller's Host header and TLS
 * identify the original site.
 */
export function proxiedHttpOptions(url: URL, addresses: readonly string[]): RequestOptions | undefined {
  const address = addresses.find(one => isIP(one) === 4) ?? addresses[0]!, proxy = systemProxy(url, address);
  if (!proxy) return undefined;
  const host = url.hostname.replace(/^\[|\]$/gu, ""), target = new URL(url);
  target.hostname = isIP(address) === 6 ? `[${address}]` : address;
  return { agent: agentThrough(proxy, url.protocol === "https:"), hostname: address, servername: isIP(host) ? undefined : host,
    path: url.protocol === "http:" ? target.origin + target.pathname + target.search : url.pathname + url.search };
}

/** The system route to a site whose addresses were checked: through the proxy, or straight to those addresses and no other. */
export function pinnedHttpOptions(url: URL, checked: string | readonly string[]): RequestOptions {
  const addresses = (typeof checked === "string" ? [checked] : checked).map(address => ({ address, family: isIP(address) }));
  const [first] = addresses, host = url.hostname.replace(/^\[|\]$/gu, "");
  if (!first) throw new TypeError("A pinned request needs a checked address");
  return proxiedHttpOptions(url, addresses.map(one => one.address)) ?? {
    agent: false,
    // Answered on the next tick, as the system resolver does: a connection that fails at once would otherwise fail before anyone listens.
    lookup: (name, options, callback) => process.nextTick(() => {
      if (name !== host) callback(new Error("Unexpected DNS name for pinned connection"), "", first.family);
      else if (options?.all) callback(null, addresses); else callback(null, first.address, first.family);
    }),
  };
}

/**
 * For a client that opens its own connection by name (a WebSocket to the account's cloud): the agent through the system proxy, or none. Whoever
 * uses it holds the tunnel (`holdProxyTunnel`), as for any other route.
 */
export function systemProxyAgent(url: URL): HttpAgent | undefined {
  const tls = url.protocol === "https:" || url.protocol === "wss:";
  const choice = selectSystemProxy(new URL(url.href.replace(/^ws/iu, "http")), url.hostname);
  return choice.kind === "proxy" ? agentThrough(choice.url.href, tls) : undefined;
}

/** Node 24.14 and later; its published types do not name it yet. */
const nodeHttp = http as typeof http & { setGlobalProxyFromEnv(env: Record<string, string>): () => void };

/** Takes back what `followSystemProxy` had Node do before. */
let unfollow: (() => void) | undefined;
/**
 * Has Node's own `fetch` and default agents follow the same proxies. Loopback never goes through one, whether the person said so or not; a
 * proxy Node cannot use is left out, so those requests go directly.
 */
export function followSystemProxy(env: NodeJS.ProcessEnv = process.env): void {
  const through = (protocol: "http" | "https") => {
    const choice = selectSystemProxy(new URL(`${protocol}://proxied.invalid`), "proxied.invalid", { ...env, NO_PROXY: "", no_proxy: undefined });
    return choice.kind === "proxy" ? choice.url.href : undefined;
  };
  const plain = through("http"), secure = through("https"), exempt = env.no_proxy ?? env.NO_PROXY ?? "";
  // The setting may be another one than before, or none: nothing of the last stays.
  unfollow?.();
  unfollow = plain || secure ? nodeHttp.setGlobalProxyFromEnv({ ...(plain ? { HTTP_PROXY: plain } : {}), ...(secure ? { HTTPS_PROXY: secure } : {}),
    // Node takes `*` only on its own.
    NO_PROXY: exempt.split(/[\s,]+/u).includes("*") ? "*" : ["localhost", "127.0.0.1", "[::1]", "::1", exempt].filter(Boolean).join(",") }) : undefined;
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

import { Agent as HttpAgent } from "node:http";
import { Agent as HttpsAgent, type RequestOptions } from "node:https";
import { isIP } from "node:net";
import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import { materialSourceErrors } from "@molis-ai/molis-work-contracts/services/materials";

/** Select on the site's name before replacing it with the vetted IP. Both names can be exempted by NO_PROXY. */
function systemProxy(url: URL, address: string): string | undefined {
  const env = process.env, host = url.hostname.toLowerCase(), ip = isIP(address) === 6 ? `[${address}]` : address;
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
  if (exempt || isLoopbackHostname(address)) return undefined;
  const proxy = (url.protocol === "https:" ? env.https_proxy || env.HTTPS_PROXY : env.http_proxy || env.HTTP_PROXY) || env.all_proxy || env.ALL_PROXY;
  if (!proxy) return undefined;
  const parsed = URL.parse(proxy.includes("://") ? proxy : `http://${proxy}`);
  if (parsed && ["http:", "https:"].includes(parsed.protocol)) return parsed.href;
  // Node ignores unsupported schemes. Report the setting before creating a request.
  const reason = { reason: "proxy_configuration" };
  if (parsed && ["socks:", "socks4:", "socks4a:", "socks5:", "socks5h:"].includes(parsed.protocol)) {
    throw materialSourceErrors.unavailable("Only a SOCKS proxy is configured", reason, { key: "common.error.socks-proxy" });
  }
  throw materialSourceErrors.unavailable("The HTTP proxy setting is invalid", reason, { key: "common.error.http-proxy-configuration" });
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

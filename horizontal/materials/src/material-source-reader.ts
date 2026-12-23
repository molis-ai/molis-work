import { decodeMaterialHTMLEntities } from "@molis-ai/molis-work-plugin-sdk";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import { isIP } from "node:net";
import type { SiteResponse } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { materialSourceErrors } from "@molis-ai/molis-work-contracts/services/materials";
import { isLocalOnlyHostname, isLoopbackHostname, isPersonalNetworkAddress } from "@molis-ai/molis-work-contracts/platform/loopback";
import { resolveSystemAddressRecords } from "@molis-ai/molis-work-service-agent-host";
import { isHostEndpointPort, readEncodedBody } from "@molis-ai/molis-work-host-base";
import { holdProxyTunnel, pinnedHttpOptions } from "@molis-ai/molis-work-host-base/pinned-http";
import { isPublicAddress, isProxyPlaceholderAddress } from "@molis-ai/molis-work-contracts/platform/public-address";
import type { Readable } from "node:stream";

/** Public sources only, by the platform's one table (S-10). Every redirect is resolved again and pinned to its validated IP. */
export function isMaterialPublicAddress(address: string): boolean {
  return isPublicAddress(address);
}
// R8 L5-16: a public document response is buffered before parsing.
export const DEFAULT_SOURCE_BYTES = 4_000_000;

export interface MaterialPublicFetchOptions {
  maxBytes?: number; headers?: Record<string, string>; signal?: AbortSignal; beforeDispatch?(): void | Promise<void>;
  /** Exact host names (lowercase) the reader may contact: the first request and every redirect, before any lookup. Without it, every public host is allowed. */
  allowedHosts?: readonly string[];
  /** Exact URL offered by the trusted Host entry, never a plugin option. */
  pastedLink?: string;
}
export interface MaterialPublicResponse extends SiteResponse { data: Buffer; privateAddress?: boolean }
export function validateMaterialPublicURL(value: string, pasted = false): URL {
  let url: URL; try { url = new URL(value); } catch { throw materialSourceErrors.invalid_url("Invalid source URL", { key: "workbench.material.error.url" }); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || (!pasted && url.port && !["80", "443"].includes(url.port))) throw materialSourceErrors.invalid_url("Unsupported source URL scheme, credentials or port", { key: "workbench.material.error.public-url" });
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  // A pasted link may name the person's network (`nas.local`) or this machine by its exact loopback name; never another name for this machine.
  const localName = pasted ? isLocalOnlyHostname(host, { machineOnly: true }) && !isLoopbackHostname(host) : isLocalOnlyHostname(host);
  if (localName || (isIP(host) && !isMaterialPublicAddress(host) && !(pasted && isPersonalNetworkAddress(host)))) throw materialSourceErrors.private_address("Source resolves to a disallowed address", { key: "workbench.material.error.private-address" });
  return url;
}
/** Refuses a host outside the list the caller allowed, before anything is looked up or sent. */
export function assertMaterialHostAllowed(url: URL, allowedHosts: readonly string[] | undefined): void {
  if (allowedHosts && !allowedHosts.includes(url.hostname)) throw materialSourceErrors.domain_not_allowed("Source domain not allowed", { key: "workbench.material.error.domain", args: { domain: url.hostname } });
}
/** Where a redirect goes, if the reader may follow it: a location it can read, on a host the caller allowed. */
export function materialRedirectTarget(from: URL, location: string | undefined, allowedHosts: readonly string[] | undefined): string {
  if (!location) throw materialSourceErrors.redirect_invalid("Source redirect has no target", { key: "workbench.material.error.redirect" });
  let target: URL; try { target = new URL(location, from); } catch { throw materialSourceErrors.redirect_invalid("Invalid source redirect URL", { key: "workbench.material.error.redirect" }); }
  assertMaterialHostAllowed(target, allowedHosts);
  return target.href;
}
interface Address { address: string; family: number }
interface MaterialSourceResolverPorts {
  lookup?: (hostname: string) => Promise<Address[]>;
  lookupRecords?: (hostname: string, signal?: AbortSignal) => Promise<Address[]>;
}
async function systemRecords(hostname: string): Promise<Address[]> {
  try { return (await resolveSystemAddressRecords(hostname)).map(address => ({ address, family: isIP(address) })); }
  catch { throw materialSourceErrors.dns_unavailable("System DNS resolution failed", { key: "workbench.material.error.dns" }); }
}
/** Resolver seams are test-only; HTTP requests never bind them. Private answers cannot opt into fallback. */
export async function resolveMaterialPublicAddresses(hostname: string, signal?: AbortSignal, ports: MaterialSourceResolverPorts = {}, beforeDispatch?: () => void | Promise<void>, fakeIpProxy = false, pasted = false): Promise<Address[]> {
  if (signal?.aborted) throw materialSourceErrors.cancelled("Source read cancelled", { key: "common.error.cancelled" });
  await beforeDispatch?.(); signal?.throwIfAborted();
  const system = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await (ports.lookup ?? (value => lookup(value, { all: true, verbatim: true })))(hostname);
  await beforeDispatch?.(); signal?.throwIfAborted();
  let addresses = system;
  let allowFake = fakeIpProxy;
  if (!isIP(hostname) && system.length && system.every(value => isProxyPlaceholderAddress(value.address))
    && !(fakeIpProxy && system.every(value => isPublicAddress(value.address, { fakeIpProxy })))) {
    allowFake = false;
    addresses = await (ports.lookupRecords ?? systemRecords)(hostname, signal);
    if (signal?.aborted) throw materialSourceErrors.cancelled("Source read cancelled", { key: "common.error.cancelled" });
    if (addresses.some(value => isProxyPlaceholderAddress(value.address))) throw materialSourceErrors.private_address("Unverified proxy placeholder address", { key: "workbench.material.error.proxy-address" });
  }
  if (signal?.aborted) throw materialSourceErrors.cancelled("Source read cancelled", { key: "common.error.cancelled" });
  const loopbackHost = isLoopbackHostname(hostname);
  if (!addresses.length || addresses.some(({ address, family }) => isIP(address) !== family
    || isLoopbackHostname(address, { numeric: true }) !== loopbackHost
    || !(isPublicAddress(address, { fakeIpProxy: allowFake }) || (pasted && isPersonalNetworkAddress(address))))) {
    throw materialSourceErrors.private_address("Source resolves to a disallowed address", { key: "workbench.material.error.private-address" });
  }
  return addresses;
}
/** Both wire bytes and decoded bytes are bounded, including servers ignoring identity encoding (one reader with the public https door). */
export function readMaterialPublicBody(source: Readable, encoding: string, maxBytes: number): Promise<Buffer> {
  return readEncodedBody(source, encoding, maxBytes, {
    tooLarge: decoded => materialSourceErrors.too_large(decoded ? "Decoded source exceeds read limit" : "Source exceeds read limit",
      { key: decoded ? "workbench.material.error.decoded-large" : "workbench.material.error.page-large" }),
    unsupported: () => materialSourceErrors.unsupported_encoding("Unsupported source content encoding", { key: "workbench.material.error.page-format" }),
    invalid: () => materialSourceErrors.invalid_encoding("Source decompression failed", { key: "workbench.material.error.page-format" }),
    interrupted: () => materialSourceErrors.interrupted("Source response interrupted", { key: "workbench.material.error.interrupted" }),
    read: error => error,
  });
}
export async function fetchMaterialPublicBytes(value: string, options: MaterialPublicFetchOptions = {}, depth = 0, explicitDocument = options.pastedLink === value): Promise<MaterialPublicResponse> {
  if (depth > 4) throw materialSourceErrors.redirect_limit("Too many source redirects", { key: "workbench.material.error.redirect" });
  if (options.signal?.aborted) throw materialSourceErrors.cancelled("Source read cancelled", { key: "common.error.cancelled" });
  const pasted = options.pastedLink === value;
  const url = validateMaterialPublicURL(value, pasted); const maxBytes = options.maxBytes ?? DEFAULT_SOURCE_BYTES;
  assertMaterialHostAllowed(url, options.allowedHosts);
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > 25 * 1024 * 1024) throw materialSourceErrors.invalid_limit("Invalid source byte limit", { key: "common.error.invalid" });
  const addresses = await resolveMaterialPublicAddresses(url.hostname.replace(/^\[|\]$/gu, ""), options.signal, {}, options.beforeDispatch, options.allowedHosts !== undefined, pasted);
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  if (pasted && url.port && ![80, 443].includes(port) && !addresses.every(entry => isPersonalNetworkAddress(entry.address))) throw materialSourceErrors.invalid_url("Unsupported public source port", { key: "workbench.material.error.public-port" });
  const address = addresses[0]!;
  // A redirect to the public web must not expose the private URL that began this read.
  const privateAddress = pasted && isPersonalNetworkAddress(address.address);
  const headers: Record<string, string> = { accept: "text/html,text/plain,application/xhtml+xml,application/json", "accept-encoding": "identity", "user-agent": "MolisWork-Material/1.0" };
  // Site adapters can supply public representation headers, never credentials or cookies.
  for (const [key, value] of Object.entries(options.headers ?? {})) if (["accept", "accept-language", "user-agent", "referer"].includes(key.toLowerCase())) headers[key.toLowerCase()] = value;
  await options.beforeDispatch?.(); options.signal?.throwIfAborted();
  if (addresses.some(entry => isLoopbackHostname(entry.address, { numeric: true })) && isHostEndpointPort(port)) throw materialSourceErrors.private_address("Refusing the local service endpoint", { key: "workbench.material.error.own-address" });
  return new Promise((resolve, reject) => {
    const finish = (page: MaterialPublicResponse) => resolve(privateAddress ? { ...page, privateAddress: true } : page);
    const route = pinnedHttpOptions(url, address.address), tunnel = holdProxyTunnel(route);
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(url, { ...route, headers: { ...headers, host: url.host }, signal: options.signal }, response => {
      const status = response.statusCode;
      if (status === undefined) { response.destroy(); reject(materialSourceErrors.unavailable("Missing HTTP response status", { key: "common.error.invalid" })); return; }
      if ([301, 302, 303, 307, 308].includes(status)) {
        response.destroy();
        try {
          const next = materialRedirectTarget(url, response.headers.location, options.allowedHosts);
          const samePrivateOrigin = pasted && addresses.every(entry => isPersonalNetworkAddress(entry.address)) && new URL(next).origin === url.origin;
          void fetchMaterialPublicBytes(next, { ...options, pastedLink: samePrivateOrigin ? next : undefined }, depth + 1, explicitDocument).then(finish, reject);
        }
        catch (error) { reject(error); } return;
      }
      if (explicitDocument ? status < 200 || status >= 300 : status !== 200) { response.destroy(); reject(([401, 403, 412, 429].includes(status) ? materialSourceErrors.restricted : materialSourceErrors.unavailable)(`Source returned HTTP ${status}`, { key: "common.error.material-source-status", args: { status } }, { status })); return; }
      const declared = Number(response.headers["content-length"]);
      if (Number.isFinite(declared) && declared > maxBytes) { response.destroy(); reject(materialSourceErrors.too_large("Declared source length exceeds read limit", { key: "workbench.material.error.source-size", args: { limit: Math.round(maxBytes / 1024 / 1024) } })); return; }
      void readMaterialPublicBody(response, response.headers["content-encoding"] ?? "", maxBytes).then(data => finish({ data, type: response.headers["content-type"] ?? "", final_url: url.href, status }), reject);
    });
    // No wall clock (decision 88 D8): a remote that never answers is stopped by the caller's signal, which also ends the body read.
    // The signal destroys the request, which leaves a tunnel still being built open and silent. Ending that connection makes the request report its error.
    const abort = () => tunnel.close(materialSourceErrors.cancelled("Source read cancelled", { key: "common.error.cancelled" }));
    options.signal?.addEventListener("abort", abort, { once: true });
    req.on("close", () => options.signal?.removeEventListener("abort", abort));
    req.on("socket", () => tunnel.handOver());
    req.on("error", (error: NodeJS.ErrnoException) => {
      tunnel.close(error); // Node leaves the connection open when the proxy refuses the tunnel.
      if (options.signal?.aborted) reject(materialSourceErrors.cancelled("Source read cancelled", { key: "common.error.cancelled" }));
      else if (error.code === "ERR_PROXY_TUNNEL") reject(materialSourceErrors.unavailable("Proxy tunnel to source failed", { key: "workbench.material.error.proxy" }));
      else reject(error);
    });
    req.end();
  });
}
export function materialHTMLArticle(html: string): { text: string; title?: string } {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/iu)?.[1];
  const article = html.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/iu)?.[2] ?? html;
  const text = decodeMaterialHTMLEntities(article.replace(/<(script|style|nav|header|footer|noscript)\b[^>]*>[\s\S]*?<\/\1>/giu, "").replace(/<\/(?:p|div|h[1-6]|li|section)>|<br\s*\/?>/giu, "\n").replace(/<[^>]*>/gu, "")).replace(/[ \t]+/gu, " ").replace(/\n\s*\n\s*\n/gu, "\n\n").trim();
  return { text, ...(title ? { title: decodeMaterialHTMLEntities(title) } : {}) };
}

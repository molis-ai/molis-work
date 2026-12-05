import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import { isIP } from "node:net";
import { defineErrorCodes, type ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHostname, isPersonalNetworkAddress } from "@molis-ai/molis-work-contracts/platform/loopback";
import { resolveSystemAddressRecords } from "@molis-ai/molis-work-service-agent-host";
import { isHostEndpointPort } from "./host-endpoints.js";
import { pinnedHttpOptions } from "./pinned-http.js";
import { isPublicAddress, isProxyPlaceholderAddress } from "@molis-ai/molis-work-contracts/platform/public-address";
import type { Readable } from "node:stream";
import { readEncodedBody } from "./public-https.js";

/** Public sources only, by the platform's one table (S-10). Every redirect is resolved again and pinned to its validated IP. */
export function isMaterialPublicAddress(address: string): boolean {
  return isPublicAddress(address);
}
export interface MaterialPublicFetchOptions {
  maxBytes?: number; headers?: Record<string, string>; signal?: AbortSignal; beforeDispatch?(): void | Promise<void>;
  /** Exact host names (lowercase) the reader may contact: the first request and every redirect, before any lookup. Without it, every public host is allowed. */
  allowedHosts?: readonly string[];
  /** Exact URL offered by the trusted Host entry, never a plugin option. */
  pastedLink?: string;
}
export interface MaterialPublicResponse { data: Buffer; type: string; final_url: string; status: number }
/**
 * The source reader's error codes, every one `material.source.<reason>`. The kind is the sort of failure; the Host's edges turn it into the
 * status (plugin SDK `actionHttpStatus`). A source that cannot be read answered 422 before, which has no kind, so it is a request that
 * cannot be done (400) unless the code says too large (413) or cancelled (499).
 */
export const materialSourceErrors = defineErrorCodes("material.source", {
  cancelled: "cancelled",
  dns_unavailable: "invalid",
  domain_not_allowed: "forbidden",
  subtitles_missing: "invalid",
  insufficient: "invalid",
  interrupted: "invalid",
  invalid_encoding: "invalid",
  invalid_json: "invalid",
  invalid_limit: "invalid",
  invalid_media: "invalid",
  invalid_url: "invalid",
  note_mismatch: "invalid",
  private_address: "invalid",
  redirect_invalid: "invalid",
  redirect_limit: "invalid",
  redirect_mismatch: "invalid",
  restricted: "invalid",
  timeout: "invalid",
  too_large: "too_large",
  unavailable: "invalid",
  unsupported: "invalid",
  unsupported_encoding: "invalid",
});
/** Whether a failure is one of the source reader's (read by its code, not its class). */
export function isMaterialSourceFailure(error: unknown): error is ActionError {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" && code.startsWith("material.source.");
}
export function validateMaterialPublicURL(value: string, pasted = false): URL {
  let url: URL; try { url = new URL(value); } catch { throw materialSourceErrors.invalid_url("来源网址无效"); }
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || (!pasted && url.port && !["80", "443"].includes(url.port))) throw materialSourceErrors.invalid_url("只支持没有登录凭证的公开网页来源");
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  if (host.endsWith(".localhost") || (!pasted && (isLoopbackHostname(host) || host.endsWith(".local"))) || (isIP(host) && !isMaterialPublicAddress(host) && !(pasted && isPersonalNetworkAddress(host)))) throw materialSourceErrors.private_address("不能读取本机或内网地址");
  return url;
}
/** Refuses a host outside the list the caller allowed, before anything is looked up or sent. */
export function assertMaterialHostAllowed(url: URL, allowedHosts: readonly string[] | undefined): void {
  if (allowedHosts && !allowedHosts.includes(url.hostname)) throw materialSourceErrors.domain_not_allowed(`来源地址不在允许的域名内：${url.hostname}`);
}
/** Where a redirect goes, if the reader may follow it: a location it can read, on a host the caller allowed. */
export function materialRedirectTarget(from: URL, location: string | undefined, allowedHosts: readonly string[] | undefined): string {
  if (!location) throw materialSourceErrors.redirect_invalid("来源跳转地址缺失");
  let target: URL; try { target = new URL(location, from); } catch { throw materialSourceErrors.redirect_invalid("来源跳转地址无效"); }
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
  catch { throw materialSourceErrors.dns_unavailable("系统 DNS 解析不可用"); }
}
/** Resolver seams are test-only; HTTP requests never bind them. Private answers cannot opt into fallback. */
export async function resolveMaterialPublicAddresses(hostname: string, signal?: AbortSignal, ports: MaterialSourceResolverPorts = {}, beforeDispatch?: () => void | Promise<void>, fakeIpProxy = false, pasted = false): Promise<Address[]> {
  if (signal?.aborted) throw materialSourceErrors.cancelled("来源读取已取消");
  await beforeDispatch?.(); signal?.throwIfAborted();
  const system = isIP(hostname) ? [{ address: hostname, family: isIP(hostname) }] : await (ports.lookup ?? (value => lookup(value, { all: true, verbatim: true })))(hostname);
  await beforeDispatch?.(); signal?.throwIfAborted();
  let addresses = system;
  let allowFake = fakeIpProxy;
  if (!isIP(hostname) && system.length && system.every(value => isProxyPlaceholderAddress(value.address))
    && !(fakeIpProxy && system.every(value => isPublicAddress(value.address, { fakeIpProxy })))) {
    allowFake = false;
    addresses = await (ports.lookupRecords ?? systemRecords)(hostname, signal);
    if (signal?.aborted) throw materialSourceErrors.cancelled("来源读取已取消");
    if (addresses.some(value => isProxyPlaceholderAddress(value.address))) throw materialSourceErrors.private_address("不能读取未经核实的代理占位地址");
  }
  if (signal?.aborted) throw materialSourceErrors.cancelled("来源读取已取消");
  if (!addresses.length || addresses.some(({ address, family }) => isIP(address) !== family
    || !(isPublicAddress(address, { fakeIpProxy: allowFake }) || (pasted && isPersonalNetworkAddress(address)))
    || (isLoopbackHostname(hostname) && !isLoopbackHostname(address, { numeric: true })))) {
    throw materialSourceErrors.private_address("不能读取本机或内网地址");
  }
  return addresses;
}
/** Both wire bytes and decoded bytes are bounded, including servers ignoring identity encoding (one reader with the public https door). */
export function readMaterialPublicBody(source: Readable, encoding: string, maxBytes: number): Promise<Buffer> {
  return readEncodedBody(source, encoding, maxBytes, {
    tooLarge: decoded => materialSourceErrors.too_large(decoded ? "来源解压后超过读取限制" : "来源超过读取限制"),
    unsupported: () => materialSourceErrors.unsupported_encoding("来源响应使用不支持的压缩格式"),
    invalid: message => materialSourceErrors.invalid_encoding(`来源响应解压失败：${message}`),
    interrupted: () => materialSourceErrors.interrupted("来源读取中断"),
    read: error => error,
  });
}
export async function fetchMaterialPublicBytes(value: string, options: MaterialPublicFetchOptions = {}, depth = 0, explicitDocument = options.pastedLink === value): Promise<MaterialPublicResponse> {
  if (depth > 4) throw materialSourceErrors.redirect_limit("来源重定向过多");
  if (options.signal?.aborted) throw materialSourceErrors.cancelled("来源读取已取消");
  const pasted = options.pastedLink === value;
  const url = validateMaterialPublicURL(value, pasted); const maxBytes = options.maxBytes ?? 4_000_000;
  assertMaterialHostAllowed(url, options.allowedHosts);
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0 || maxBytes > 25 * 1024 * 1024) throw materialSourceErrors.invalid_limit("来源读取上限无效");
  const addresses = await resolveMaterialPublicAddresses(url.hostname.replace(/^\[|\]$/gu, ""), options.signal, {}, options.beforeDispatch, options.allowedHosts !== undefined, pasted);
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  if (pasted && url.port && ![80, 443].includes(port) && !addresses.every(entry => isPersonalNetworkAddress(entry.address))) throw materialSourceErrors.invalid_url("公开来源不支持这个端口");
  const address = addresses[0]!;
  const headers: Record<string, string> = { accept: "text/html,text/plain,application/xhtml+xml,application/json", "accept-encoding": "identity", "user-agent": "MolisWork-Material/1.0" };
  // Site adapters can supply public representation headers, never credentials or cookies.
  for (const [key, value] of Object.entries(options.headers ?? {})) if (["accept", "accept-language", "user-agent", "referer"].includes(key.toLowerCase())) headers[key.toLowerCase()] = value;
  await options.beforeDispatch?.(); options.signal?.throwIfAborted();
  if (addresses.some(entry => isLoopbackHostname(entry.address, { numeric: true })) && isHostEndpointPort(port)) throw materialSourceErrors.private_address("不能读取 Molis Work 自己的服务端口");
  return new Promise((resolve, reject) => {
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(url, { ...pinnedHttpOptions(url, address.address), headers: { ...headers, host: url.host }, signal: options.signal }, response => {
      const status = response.statusCode;
      if (status === undefined) { response.destroy(); reject(materialSourceErrors.unavailable("来源没有返回 HTTP 状态码")); return; }
      if ([301, 302, 303, 307, 308].includes(status)) {
        response.destroy();
        try {
          const next = materialRedirectTarget(url, response.headers.location, options.allowedHosts);
          const samePrivateOrigin = pasted && addresses.every(entry => isPersonalNetworkAddress(entry.address)) && new URL(next).origin === url.origin;
          void fetchMaterialPublicBytes(next, { ...options, pastedLink: samePrivateOrigin ? next : undefined }, depth + 1, explicitDocument).then(resolve, reject);
        }
        catch (error) { reject(error); } return;
      }
      if (explicitDocument ? status < 200 || status >= 300 : status !== 200) { response.destroy(); reject(([401, 403, 412, 429].includes(status) ? materialSourceErrors.restricted : materialSourceErrors.unavailable)(`来源返回 ${status}；原链接保留，可以粘贴原文或上传文件继续整理`, { status }, { key: "common.error.material-source-status", args: { status } })); return; }
      const declared = Number(response.headers["content-length"]);
      if (Number.isFinite(declared) && declared > maxBytes) { response.destroy(); reject(materialSourceErrors.too_large(`来源超过 ${Math.round(maxBytes / 1024 / 1024)} MB 读取限制`)); return; }
      void readMaterialPublicBody(response, response.headers["content-encoding"] ?? "", maxBytes).then(data => resolve({ data, type: response.headers["content-type"] ?? "", final_url: url.href, status }), reject);
    });
    const timer = setTimeout(() => req.destroy(materialSourceErrors.timeout("读取来源超时，请稍后重试")), 20_000);
    req.on("close", () => clearTimeout(timer)); req.on("error", (error: NodeJS.ErrnoException) => {
      if (options.signal?.aborted) reject(materialSourceErrors.cancelled("来源读取已取消"));
      else if (error.code === "ERR_PROXY_TUNNEL") reject(materialSourceErrors.unavailable("系统代理未能连接来源网站"));
      else reject(error);
    });
    req.end();
  });
}
export function decodeMaterialHTMLEntities(source: string): string {
  const named: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return source.replace(/&(#(?:x[\da-f]+|\d+)|nbsp|amp|lt|gt|quot|apos);/giu, (whole, token: string) => { if (!token.startsWith("#")) return named[token.toLowerCase()] ?? whole; const code = token[1]?.toLowerCase() === "x" ? parseInt(token.slice(2), 16) : Number(token.slice(1)); return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : ""; });
}
export function materialHTMLArticle(html: string): { text: string; title?: string } {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/iu)?.[1];
  const article = html.match(/<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/iu)?.[2] ?? html;
  const text = decodeMaterialHTMLEntities(article.replace(/<(script|style|nav|header|footer|noscript)\b[^>]*>[\s\S]*?<\/\1>/giu, "").replace(/<\/(?:p|div|h[1-6]|li|section)>|<br\s*\/?>/giu, "\n").replace(/<[^>]*>/gu, "")).replace(/[ \t]+/gu, " ").replace(/\n\s*\n\s*\n/gu, "\n\n").trim();
  if (text.length < 40) throw materialSourceErrors.insufficient("来源没有足够的可读正文，可能需要登录；原链接保留，可以粘贴原文继续");
  return { text, ...(title ? { title: decodeMaterialHTMLEntities(title) } : {}) };
}

import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import type { MaterialSourceContent } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SiteReader } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import { isProxyConfigurationError } from "@molis-ai/molis-work-contracts/platform/public-address";
import {
  isMaterialSourceFailure, materialSourceErrors,
  type MaterialExtraction, type MaterialSource,
} from "@molis-ai/molis-work-contracts/services/materials";
import { activeLocale, defaultPlatformLocale, isHostEndpointPort, pageLocale, platformLanguage, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { blobFromBytes, createExecutionLifetime, isAbortError } from "@molis-ai/molis-work-plugin-sdk";
import { extractHomeMaterial, extractMaterial, materialErrors, type HomeMaterialOptions } from "./material-extraction.js";
import { decodePageText } from "./material-text-core.js";
import { DEFAULT_SOURCE_BYTES, fetchMaterialPublicBytes, materialHTMLArticle, readMaterialPublicBody, validateMaterialPublicURL, type MaterialPublicFetchOptions, type MaterialPublicResponse } from "./material-source-reader.js";

const MAX_PAGE_BYTES = 4 * 1024 * 1024, MAX_PAGE_REDIRECTS = 5;

/**
 * The bounds a page read keeps (CODE-QUALITY §4): the body is buffered whole in the Host's memory before the extractor reads it, so its
 * wire and decoded bytes are bounded and a larger page is refused (`material.too_large`), never cut; the redirect count stops a loop. No
 * wall clock: the read runs until it ends or the caller's signal stops it (decision 88 D8).
 */
export const MATERIAL_PAGE_LIMITS = Object.freeze({ maxBytes: MAX_PAGE_BYTES, maxRedirects: MAX_PAGE_REDIRECTS });

/** What every reader of a fetched page accepts, and how its bytes become text: one place, so a local page reads like a public one. */
export function assertReadablePageType(type: string): void {
  if (type && !["text/html", "application/xhtml+xml", "application/xml", "text/xml", "text/plain"].includes(type)) {
    throw materialErrors.unsupported("Unexpected page content type", { key: "workbench.material.error.page-format" });
  }
}

export async function extractMaterialPage(type: string, bytes: Buffer, signal: AbortSignal): Promise<MaterialExtraction> {
  const result = await extractMaterial({ file_name: type === "text/plain" ? "page.txt" : "page.html", blob: blobFromBytes(bytes) },
    { signal, textFormat: "markdown", limits: { maxBytes: MAX_PAGE_BYTES, maxCharacters: 2_000_000, maxTextBytes: 4 * 1024 * 1024 } });
  signal.throwIfAborted();
  return result;
}

/**
 * The local-page reader's own refusals: an address that is not one of this machine's loopback names, and the Host's own endpoint.
 * Reading failures (a timeout, a status, a body too large) are `materialErrors`, the same words a public page gets.
 */
const materialLocalPageErrors = defineErrorCodes("material.local_page", {
  not_local: "invalid",
  own_endpoint: "forbidden",
});

interface LoopbackAddress { readonly address: string; readonly family: number }
interface MaterialLocalPageOptions {
  signal?: AbortSignal;
  /** Rechecks the caller's authority immediately before each connection. */
  beforeDispatch?(): void | Promise<void>;
  /** Test seam for the one name that needs resolving (`localhost`); a numeric address never resolves. */
  lookup?(hostname: string): Promise<readonly LoopbackAddress[]>;
}

/**
 * Plain HTTP to a loopback name, no credentials, and not a port this Host serves or owns. Nothing is resolved or sent before this
 * passes, and every redirect target is held to it again. The loopback judgment itself is the shared module's alone (S-09).
 */
function localPageUrl(value: string, reason = materialErrors.url): URL {
  let url: URL;
  try { url = new URL(value); } catch { throw reason("Invalid local page URL", { key: "workbench.material.error.url" }); }
  if (url.protocol !== "http:" || url.username || url.password || !isLoopbackHostname(url.hostname)) {
    throw materialLocalPageErrors.not_local("Expected a loopback HTTP URL without credentials", { key: "workbench.material.error.local-only" });
  }
  if (isHostEndpointPort(Number(url.port || 80))) throw materialLocalPageErrors.own_endpoint("Refusing the local service endpoint", { key: "workbench.material.error.own-address" });
  return url;
}

/** A numeric loopback address needs no resolver; `localhost` must resolve to loopback addresses only, each of which is then connected to directly. */
async function loopbackAddresses(url: URL, lookup: NonNullable<MaterialLocalPageOptions["lookup"]>): Promise<readonly LoopbackAddress[]> {
  const host = url.hostname.replace(/^\[|\]$/gu, "");
  if (host !== "localhost") return [{ address: host, family: host.includes(":") ? 6 : 4 }];
  let answers: readonly LoopbackAddress[];
  try { answers = await lookup(host); } catch { throw materialLocalPageErrors.not_local("Localhost did not resolve to a loopback address", { key: "workbench.material.error.local-unresolved" }); }
  if (!answers.length || answers.some(answer => !isLoopbackHostname(answer.address, { numeric: true }))) {
    throw materialLocalPageErrors.not_local("Localhost did not resolve to a loopback address", { key: "workbench.material.error.local-unresolved" });
  }
  return answers;
}

function sendLocalPageRequest(url: URL, address: string, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise<IncomingMessage>((resolve, reject) => {
    // No cookies and no request headers of the person's: the address is connected to directly, the Host header keeps the page's own name.
    const request = httpRequest({
      host: address, port: Number(url.port || 80), path: url.pathname + url.search, method: "GET", signal,
      headers: { host: url.host, accept: "text/html,application/xhtml+xml,text/plain", "accept-encoding": "identity", "user-agent": "MolisWork-Material/1.0" },
    }, resolve);
    request.once("error", error => reject(signal.aborted ? signal.reason : error));
    request.end();
  });
}

/** Tries the validated addresses in order; only "nothing is listening there" moves on to the next. */
async function connectFirstLoopback(addresses: readonly LoopbackAddress[], url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  let last: unknown;
  for (const { address } of addresses) {
    try { return await sendLocalPageRequest(url, address, signal); }
    catch (error) {
      if (signal.aborted || (error as NodeJS.ErrnoException).code !== "ECONNREFUSED") throw error;
      last = error;
    }
  }
  throw last;
}

// C-04: URL parsing can discard line breaks or encode a note as part of a request. Check the submitted
// address before parsing it. Redirects and links supplied by web pages follow their own URL rules.
function hasExtraText(value: string): boolean {
  if (typeof value !== "string") return true;
  const address = value.trim();
  return /[\s\p{Cc}]/u.test(address) || /^https?:(?!\/\/)/iu.test(address);
}

/**
 * Reads one page on this machine as text, for a plugin that declared and holds `materials:fetch_local`. It is the public reader's
 * twin with a different address rule: the same redirect count, body bound and content types, no cookies, no credentials; it runs until
 * the page ends or the caller's signal stops it.
 */
export async function readMaterialLocalPage(input: string, options: MaterialLocalPageOptions = {}): Promise<MaterialExtraction> {
  options.signal?.throwIfAborted();
  if (hasExtraText(input)) throw materialErrors.url("Expected a single local page URL", { key: "workbench.material.error.single-url" });
  const lookup = options.lookup ?? (hostname => dnsLookup(hostname, { all: true, verbatim: true }));
  const lifetime = createExecutionLifetime({ signal: options.signal });
  const { signal } = lifetime;
  let response: IncomingMessage | undefined;
  try {
    let url = localPageUrl(input);
    for (let hop = 0; ; hop++) {
      lifetime.assertActive();
      const addresses = await lifetime.wait(loopbackAddresses(url, lookup));
      await lifetime.wait(Promise.resolve(options.beforeDispatch?.()));
      signal.throwIfAborted();
      response = await lifetime.wait(connectFirstLoopback(addresses, url, signal));
      if (![301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) break;
      const location = response.headers.location;
      response.destroy(); response = undefined;
      if (!location || hop >= MATERIAL_PAGE_LIMITS.maxRedirects) throw materialErrors.redirect("Page redirect limit reached or target missing", { key: "workbench.material.error.redirect" });
      let target: string;
      try { target = new URL(location, url).href; } catch { throw materialErrors.redirect("Invalid page redirect URL", { key: "workbench.material.error.redirect" }); }
      url = localPageUrl(target, materialErrors.redirect);
    }
    const status = response.statusCode ?? 0;
    if (status < 200 || status > 299) throw materialErrors.http("Local page returned an unsuccessful status", { key: "workbench.material.error.unreadable-page" });
    const type = response.headers["content-type"]?.split(";", 1)[0]!.trim().toLowerCase() ?? "";
    assertReadablePageType(type);
    const bytes = await lifetime.wait(readMaterialPublicBody(response, response.headers["content-encoding"] ?? "", MATERIAL_PAGE_LIMITS.maxBytes)
      .catch(error => { throw isMaterialSourceFailure(error) && error.code === "material.source.too_large" ? materialErrors.too_large("Page body exceeds 4 MiB", { key: "workbench.material.error.page-limit" }) : error; }));
    return await extractMaterialPage(type, bytes, signal);
  } finally {
    lifetime.dispose();
    response?.destroy();
  }
}

/** A plugin's reader of one site: whether it may still read, and when a permission is withdrawn, stay the Host's to say. */
export interface MaterialSiteReader {
  readonly reader: SiteReader;
  /** Throws once the reader's activation has ended or the permission (`materials:fetch` unless named) was withdrawn. */
  current(permission?: "materials:fetch" | "materials:read"): void;
  /** Calls back after any permission of the Home is withdrawn; the returned function stops it. */
  onPermissionRevoked(changed: () => void): () => void;
}

export interface MaterialSourceOptions extends HomeMaterialOptions {
  /** Exact host names the whole read may contact (the page, its redirects, the API and images it follows to); unset, every public host. */
  allowed_hosts?: readonly string[];
  /** URL supplied by the Host after checking the direct caller and gesture. */
  pastedLink?: string;
  /** The installed reader of a public page's site, lent by the Host for the partition the read runs in; unset, every page is read as an article. */
  siteReader?(hostname: string): Promise<MaterialSiteReader | undefined>;
  /** Dependency seams for offline parser/adapter regressions; HTTP routes never bind these fields. */
  fetch?: (url: string, options?: MaterialPublicFetchOptions) => Promise<MaterialPublicResponse>;
  extractMaterial?: (source: MaterialSource, options?: HomeMaterialOptions) => Promise<MaterialExtraction>;
}

const sourceLocale = () => activeLocale() ?? pageLocale() ?? defaultPlatformLocale();
// R8: HTTP content negotiation for public documents and the active workbench locale.
function acceptLanguageHeader(tag: string): string {
  const intl = platformLanguage(tag)?.intl ?? tag;
  const base = new Intl.Locale(intl).language;
  if (base === "en") return `${intl},en;q=0.9`;
  return `${intl},${base};q=0.9,en;q=0.5`;
}

function pageHeaders(locale: string): Record<string, string> {
  return { "accept-language": acceptLanguageHeader(locale), accept: "text/html,application/xhtml+xml,text/markdown,text/plain,application/json,application/pdf,*/*;q=0.8" };
}

function checkAborted(options: MaterialSourceOptions): void {
  if (options.signal?.aborted) throw materialSourceErrors.cancelled("Source extraction cancelled", { key: "common.error.cancelled" });
}

function isSourceControlFailure(error: unknown): boolean {
  if (isProxyConfigurationError(error)) return true;
  if (isAbortError(error)) return true;
  if (error instanceof ActionError && (error.kind === "forbidden" || error.kind === "cancelled")) return true;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== "string") return false;
  return code.startsWith("actions.")
    || code.startsWith("plugin.")
    || code === "material.source.invalid_limit"
    || code === "material.source.invalid_url"
    || code === "material.source.private_address"
    || code === "material.source.domain_not_allowed"
    || code === "material.source.cancelled";
}

function coverage(issues: string[], sufficient: boolean): MaterialExtraction["coverage"] {
  return { status: !sufficient ? "insufficient" : issues.length ? "partial" : "sufficient", processed_pages: 1, total_pages: 1, issues };
}

export async function readMaterialSource(source: string, options: MaterialSourceOptions = {}): Promise<MaterialSourceContent> {
  checkAborted(options);
  if (hasExtraText(source)) throw materialSourceErrors.invalid_url("Expected a single source URL", { key: "workbench.material.error.single-url" });
  const url = validateMaterialPublicURL(source, options.pastedLink === source);
  const locale = sourceLocale();
  const headers = pageHeaders(locale);
  const fetch = options.fetch ?? fetchMaterialPublicBytes;
  await options.beforeEffect?.();
  checkAborted(options);
  const response = await fetch(source, {
    maxBytes: DEFAULT_SOURCE_BYTES, headers, signal: options.signal,
    allowedHosts: options.allowed_hosts, beforeDispatch: options.beforeEffect, pastedLink: options.pastedLink,
  });
  checkAborted(options);
  const site = response.privateAddress ? undefined : await options.siteReader?.(url.hostname);
  if (site) {
    // The first Host refusal ends this read, even if the worker catches it or keeps a port.
    const stop = new AbortController();
    let extracting = false;
    const granted = () => { site.current(); if (extracting) site.current("materials:read"); };
    const lifetime = createExecutionLifetime({
      signal: options.signal ? AbortSignal.any([options.signal, stop.signal]) : stop.signal,
      watch: { check: granted, subscribe: changed => site.onPermissionRevoked(changed) },
    });
    const { signal } = lifetime;
    const current = () => { checkAborted(options); lifetime.assertActive(); granted(); };
    const beforeEffect = async () => {
      try { current(); await options.beforeEffect?.(); current(); }
      catch (error) { stop.abort(error); throw error; }
    };
    async function effect<T>(run: () => Promise<T>) {
      await beforeEffect();
      try { const value = await run(); current(); return value; }
      catch (error) {
        if (isSourceControlFailure(error)) stop.abort(error);
        current();
        if (error instanceof ActionError) throw error;
        throw materialSourceErrors.unavailable("Source reader operation failed", { key: "workbench.material.error.unreadable-page" });
      }
    }
    try {
      await beforeEffect();
      const material = await lifetime.wait(site.reader.read(source, response, {
        locale: platformLanguage(locale)?.intl ?? locale, signal,
        fetch: async (target, request) => effect(() => fetch(target, {
          maxBytes: request?.maxBytes ?? DEFAULT_SOURCE_BYTES, headers: { ...headers, ...request?.headers },
          allowedHosts: options.allowed_hosts, signal, beforeDispatch: beforeEffect,
        })),
        extract: async material => effect(() => {
          extracting = true;
          current();
          return (options.extractMaterial ?? extractHomeMaterial)(material, { signal, beforeEffect });
        }),
        text: (key, args) => readWorkbenchText(key, locale, args),
      }));
      await beforeEffect();
      if (material && typeof material.text === "string" && material.coverage) return material;
    } catch (error) {
      current();
      if ((error instanceof ActionError && error.code.startsWith("material.source.")) || isProxyConfigurationError(error)) throw error;
      // An unavailable reader leaves the already fetched article to the ordinary parser.
    } finally { lifetime.dispose(); }
  }
  const material = { source_url: source, status: response.status, provider: "article" };
  const mime = response.type.split(";", 1)[0]!.trim().toLowerCase();
  const file = (!mime || mime === "application/octet-stream") ? new URL(response.final_url).pathname.toLowerCase() : "";
  const pasted = options.pastedLink === source;
  if (pasted && [204, 205].includes(response.status)) return { ...material, text: "", extractor: "public-text", coverage: coverage([], false) };
  if (pasted && (mime === "application/pdf" || file.endsWith(".pdf"))) {
    const pdf = await extractHomeMaterial({ file_name: "source.pdf", blob: blobFromBytes(response.data) }, options);
    return { ...pdf, ...material };
  }
  if (mime === "text/html" || mime === "application/xhtml+xml") {
    const article = materialHTMLArticle(decodePageText(response.data, response.type));
    return { ...material, ...article, extractor: "public-html", coverage: coverage([readWorkbenchText("workbench.material.article-text", locale)], Boolean(article.text)) };
  }
  if (["text/plain", "text/markdown"].includes(mime) || (pasted && (["text/x-markdown", "application/json"].includes(mime) || mime.endsWith("+json") || /\.(?:md|markdown|json)$/u.test(file)))) {
    const text = decodePageText(response.data, response.type);
    return { ...material, text, extractor: "public-text", coverage: coverage([], !!text.trim()) };
  }
  throw materialSourceErrors.unsupported("Unsupported source content type", { key: "workbench.material.error.page-format" });
}

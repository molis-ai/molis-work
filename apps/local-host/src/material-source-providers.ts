import { materialSiteFor } from "./builtin-drivers.js";
import type { MaterialSiteDriver } from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { DEFAULT_SOURCE_BYTES, decodeMaterialHTMLEntities, fetchMaterialPublicBytes, materialHTMLArticle, validateMaterialPublicURL, type MaterialPublicFetchOptions, type MaterialPublicResponse } from "./material-source-reader.js";
import { extractHomeMaterial } from "./material-home.js";
import { extractUploadedMaterial, type UploadedMaterial, type MaterialUploadOptions } from "./material-upload.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { MaterialSourceContent } from "@molis-ai/molis-work-contracts/platform/plugin";
import { materialSourceErrors, isMaterialProxyConfigurationError, type MaterialUpload } from "@molis-ai/molis-work-contracts/services/materials";
import { activeLocale, DEFAULT_WEB_LOCALE, pageLocale, webLanguage } from "./web-locale.js";

import { localizeWebErrorMessage, readWorkbenchText } from "./ui-error-words.js";

export interface MaterialSourceOptions extends MaterialUploadOptions {
  /** Exact host names the whole read may contact (the page, its redirects, the API and images it follows to); unset, every public host. */
  allowed_hosts?: readonly string[];
  /** URL supplied by the Host after checking the direct caller and gesture. */
  pastedLink?: string;
  /** Dependency seams for offline parser/adapter regressions; HTTP routes never bind these fields. */
  siteFor?: (url: URL) => MaterialSiteDriver | undefined;
  fetch?: (url: string, options?: MaterialPublicFetchOptions) => Promise<MaterialPublicResponse>;
  extractMaterial?: (upload: MaterialUpload, options?: MaterialUploadOptions) => Promise<UploadedMaterial>;
}
const sourceLocale = () => activeLocale() ?? pageLocale() ?? DEFAULT_WEB_LOCALE;
// R8: HTTP content negotiation for public documents and the active workbench locale.
function acceptLanguageHeader(tag: string): string {
  const intl = webLanguage(tag)?.intl ?? tag;
  const base = new Intl.Locale(intl).language;
  if (base === "en") return `${intl},en;q=0.9`;
  return `${intl},${base};q=0.9,en;q=0.5`;
}
function pageHeaders(locale: string): Record<string, string> {
  return { "accept-language": acceptLanguageHeader(locale), accept: "text/html,application/xhtml+xml,text/markdown,text/plain,application/json,application/pdf,*/*;q=0.8" };
}
function publicHttps(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // A value that is not a public https address is not an address to fetch.
  try { const url = validateMaterialPublicURL(value.startsWith("//") ? `https:${value}` : value); return url.protocol === "https:" ? url.href : null; } catch { return null; }
}
function checkAborted(options: MaterialSourceOptions): void { if (options.signal?.aborted) throw materialSourceErrors.cancelled("来源提取已取消"); }
function isSourceControlFailure(error: unknown): boolean {
  if (isMaterialProxyConfigurationError(error)) return true;
  if (error instanceof Error && error.name === "AbortError") return true;
  if (error instanceof ActionError && (error.kind === "forbidden" || error.kind === "cancelled")) return true;
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code !== "string") return false;
  return code.startsWith("actions.")
    || code.startsWith("plugin.")
    || code === "material.cancelled"
    || code === "material.source.private_address"
    || code === "material.source.domain_not_allowed"
    || code === "material.source.cancelled";
}
function rethrowSourceControlFailure(error: unknown, options: MaterialSourceOptions): void {
  checkAborted(options);
  if (isSourceControlFailure(error)) throw error;
}
function coverage(issues: string[], sufficient: boolean): UploadedMaterial["coverage"] { return { status: !sufficient ? "insufficient" : issues.length ? "partial" : "sufficient", processed_pages: 1, total_pages: 1, issues }; }
function fetcher(options: MaterialSourceOptions) {
  return async (url: string, request: MaterialPublicFetchOptions) => {
    checkAborted(options); await options.beforeEffect?.(); checkAborted(options);
    return (options.fetch ?? fetchMaterialPublicBytes)(url, { ...request, ...(options.allowed_hosts ? { allowedHosts: options.allowed_hosts } : {}), beforeDispatch: options.beforeEffect });
  };
}
export async function readMaterialSource(source: string, options: MaterialSourceOptions = {}): Promise<MaterialSourceContent> {
  checkAborted(options);
  const url = validateMaterialPublicURL(source, options.pastedLink === source);
  const driver = (options.siteFor ?? materialSiteFor)(url);
  const fetch = fetcher(options);
  const locale = sourceLocale();
  const headers = { ...pageHeaders(locale), ...driver?.headers };
  const response = await fetch(source, { maxBytes: DEFAULT_SOURCE_BYTES, headers, signal: options.signal, pastedLink: options.pastedLink });
  if (driver) {
    const material = await driver.read(source, response, {
      locale: webLanguage(locale)?.intl ?? locale,
      fetch: (target, request) => fetch(target, { maxBytes: request.maxBytes ?? DEFAULT_SOURCE_BYTES,
        headers: { ...headers, ...request.headers }, signal: options.signal }),
      extract: material => (options.extractMaterial ?? extractUploadedMaterial)({
        file_name: material.file_name, data_base64: Buffer.from(material.bytes).toString("base64"),
      }, options),
      publicHttps, decodeEntities: decodeMaterialHTMLEntities,
      text: (key, args) => readWorkbenchText(key, locale, args),
      errorMessage: error => localizeWebErrorMessage(error, "common.error.internal"),
      checkAborted: () => checkAborted(options),
      rethrowControlFailure: error => rethrowSourceControlFailure(error, options),
    });
    checkAborted(options);
    return material;
  }
  const material = { source_url: source, status: response.status, provider: "article" };
  const mime = response.type.split(";", 1)[0]!.trim().toLowerCase();
  const file = (!mime || mime === "application/octet-stream") ? new URL(response.final_url).pathname.toLowerCase() : "";
  const pasted = options.pastedLink === source;
  if (pasted && [204, 205].includes(response.status)) return { ...material, text: "", extractor: "public-text", coverage: coverage([], false) };
  if (pasted && (mime === "application/pdf" || file.endsWith(".pdf"))) {
    const pdf = await extractHomeMaterial({ file_name: "source.pdf", bytes: response.data }, { ...options, pdfMode: "text" });
    return { ...pdf, ...material };
  }
  if (mime === "text/html" || mime === "application/xhtml+xml") {
    const article = materialHTMLArticle(response.data.toString("utf8"));
    return { ...material, ...article, extractor: "public-html", coverage: coverage([readWorkbenchText("workbench.material.article-text", locale)], Boolean(article.text)) };
  }
  if (["text/plain", "text/markdown"].includes(mime) || pasted && (["text/x-markdown", "application/json"].includes(mime) || mime.endsWith("+json") || /\.(?:md|markdown|json)$/u.test(file))) {
    const text = response.data.toString("utf8");
    return { ...material, text, extractor: "public-text", coverage: coverage([], !!text.trim()) };
  }
  throw materialSourceErrors.unsupported("来源不属于可读网页；可以上传文件继续");
}

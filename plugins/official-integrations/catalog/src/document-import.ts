/** One-time document reads. Credentials never leave the selected provider's API origin. */
import { ActionError, createExecutionLifetime, defineErrorCodes, type ExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import type { DocumentReader } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { NOTION_VERSION } from "./services/notion/version.js";
import { catalogFallback } from "./fallback-text.js";

export type ExternalDocumentSource = "notion" | "feishu" | "lark" | "google-docs";

/**
 * What reading a document from a connected service refuses, every code `catalog_integration.<reason>` (this package's owner name).
 * The kind is the sort of failure, and the Host's edge turns it into the status (SDK `actionHttpStatus`): a connection that needs
 * authorizing again is `unavailable` (as `actions.reauthorize` is) and not a 401, which would say the caller is not signed in;
 * a document that arrived empty, unsupported or incomplete is `invalid` (it was a 422).
 */
export const externalDocumentErrors = defineErrorCodes("catalog_integration", {
  invalid_url: "invalid",
  needs_auth: "unavailable",
  permission_denied: "forbidden",
  not_found: "not_found",
  rate_limited: "rate_limited",
  network: "upstream",
  provider: "upstream",
  too_large: "too_large",
  incomplete_content: "invalid",
  empty_content: "invalid",
  unsupported_document: "invalid",
}, { needs_auth: "reconnect" });

const RESOURCE_ID = /^[A-Za-z0-9_-]{10,128}$/u;
const NOTION_ID = /(?:^|-)([a-f\d]{32}|[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12})$/iu;

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function string(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isHost(host: string, base: string): boolean {
  return host === base || host.endsWith(`.${base}`);
}

function documentReference(input: { source: ExternalDocumentSource; url: string }) {
  let url: URL;
  try {
    if (typeof input.url !== "string" || input.url.length > 2048) throw new Error("Invalid document URL type or length");
    url = new URL(input.url.trim());
  } catch {
    throw externalDocumentErrors.invalid_url("Missing or invalid document URL", { key: "workbench.import.enter-document-s-https-url" });
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) {
    throw externalDocumentErrors.invalid_url("Document URL requires HTTPS without credentials or a custom port", { key: "workbench.import.error.unsafe-link" });
  }
  const host = url.hostname.toLowerCase();
  const path = url.pathname.replace(/\/$/u, "");
  let id = "";
  let wiki = false;
  switch (input.source) {
    case "notion": {
      if (isHost(host, "notion.so") || isHost(host, "notion.site")) {
        const matched = NOTION_ID.exec(path.split("/").at(-1) ?? "");
        if (matched) {
          const compact = matched[1]!.replaceAll("-", "").toLowerCase();
          id = `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
        }
      }
      break;
    }
    case "feishu":
    case "lark": {
      const validHost = input.source === "feishu"
        ? isHost(host, "feishu.cn") : isHost(host, "larksuite.com") || isHost(host, "larkoffice.com");
      const matched = /^\/(docx|wiki)\/([A-Za-z0-9_-]{10,128})$/u.exec(path);
      if (validHost && matched) {
        id = matched[2]!;
        wiki = matched[1] === "wiki";
      }
      break;
    }
    case "google-docs": {
      const matched = /^\/document\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{10,128})(?:\/(?:edit|view|preview|copy))?$/u.exec(path);
      if (host === "docs.google.com" && matched) id = matched[1]!;
      break;
    }
  }
  if (!id) throw externalDocumentErrors.invalid_url("Document URL does not match a supported source", { key: "workbench.import.error.source-mismatch" });
  // Sharing parameters can contain sensitive tokens. Keep only the document location.
  url.search = "";
  url.hash = "";
  return { id, wiki, sourceUrl: url.toString() };
}

function checkCode(code: unknown): void {
  if (typeof code === "number" && code !== 0) {
    if ([99991661, 99991663, 99991664, 99991668].includes(code)) {
      throw externalDocumentErrors.needs_auth("Document service rejected the credentials", { key: "common.service.reauth-required" }, { credential_refused: true });
    }
    if ([99991672, 99991679, 1770032, 131006].includes(code)) {
      throw externalDocumentErrors.permission_denied("Document or wiki access denied", { key: "workbench.import.error.read-permission" });
    }
    if ([1770002, 131005].includes(code)) throw externalDocumentErrors.not_found("Document not found or inaccessible", { key: "workbench.import.error.not-found" });
    throw externalDocumentErrors.provider("Document read refused by provider", { key: "workbench.import.error.read-permission" });
  }
}

function createReader(control: ConnectorCallControl, lifetime: ExecutionLifetime) {
  async function text(url: string, headers?: Record<string, string>): Promise<string> {
    lifetime.assertActive();
    await lifetime.wait(control.beforeEffect());
    if (!control.account) throw externalDocumentErrors.needs_auth("No account selected for document import", { key: "workbench.import.document-tool-not-connected-yet-connect-capabilities-connections" }, { credential_refused: true });
    let response;
    try {
      response = await lifetime.wait(control.account.request({ url, headers }));
    } catch (error) {
      lifetime.assertActive();
      if (error instanceof ActionError) {
        if (error.code === "connector.connection.invalid") throw externalDocumentErrors.needs_auth("Invalid app credentials for document import", { key: "workbench.import.error.app-credentials" }, { credential_refused: true });
        if (error.details?.exchange_refused) {
          checkCode(error.details.provider_code);
          throw externalDocumentErrors.needs_auth("Document access token exchange failed", { key: "workbench.import.error.app-credentials" }, { credential_refused: true });
        }
        if (error.code === "connector.plugin_requests.too_large") throw externalDocumentErrors.too_large("Document response exceeds the import limit", { key: "workbench.import.error.too-large", args: { limit: 2 } });
        if (error.code !== "connector.plugin_requests.upstream") throw error;
      }
      throw externalDocumentErrors.network("Document request failed", { key: "workbench.import.error.network" });
    }
    if (response.status === 401) throw externalDocumentErrors.needs_auth("Document request returned HTTP 401", { key: "common.service.reauth-required" }, { credential_refused: true });
    if (response.status === 403) throw externalDocumentErrors.permission_denied("Document request returned HTTP 403", { key: "workbench.import.error.read-permission" });
    if (response.status === 404) throw externalDocumentErrors.not_found("Document request returned HTTP 404", { key: "workbench.import.error.not-found" });
    if (response.status === 429) throw externalDocumentErrors.rate_limited("Document request returned HTTP 429", { key: "common.service.rate-limited" });
    if (response.status < 200 || response.status >= 300) throw externalDocumentErrors.provider(`Document request returned HTTP ${response.status}`, { key: "common.error.upstream" });
    return response.body;
  }
  async function json(url: string, headers?: Record<string, string>): Promise<Record<string, unknown>> {
    const content = await text(url, headers);
    let value: unknown;
    try { value = JSON.parse(content); }
    catch { throw externalDocumentErrors.provider("Invalid document response JSON", { key: "common.error.upstream" }); }
    const result = record(value);
    checkCode(result.code);
    return result;
  }
  return { text, json };
}

type Reader = ReturnType<typeof createReader>;

async function notionDocument(id: string, reader: Reader) {
  const headers = { "Notion-Version": NOTION_VERSION };
  const page = await reader.json(`https://api.notion.com/v1/pages/${id}`, headers);
  if (page.object !== "page" || page.archived === true || page.in_trash === true) {
    throw externalDocumentErrors.not_found("Notion page missing, archived or trashed", { key: "workbench.import.error.page-missing" });
  }
  const data = await reader.json(`https://api.notion.com/v1/pages/${id}/markdown`, headers);
  if (data.object !== "page_markdown" || typeof data.markdown !== "string"
    || typeof data.truncated !== "boolean" || !Array.isArray(data.unknown_block_ids)) throw externalDocumentErrors.provider("Invalid Notion markdown response", { key: "common.error.upstream" });
  if (data.truncated === true || (Array.isArray(data.unknown_block_ids) && data.unknown_block_ids.length > 0)) {
    throw externalDocumentErrors.incomplete_content("Notion markdown is truncated or has unknown blocks", { key: "workbench.import.error.incomplete" });
  }
  const titleProperty = Object.values(record(page.properties)).map(record).find((item) => item.type === "title");
  const title = Array.isArray(titleProperty?.title)
    ? titleProperty.title.map((item) => string(record(item).plain_text) || string(record(record(item).text).content)).join("").trim() : "";
  return {
    title: title || catalogFallback("catalog.fallback.notion-document"),
    content: data.markdown,
    format: "markdown" as const,
    warnings: [{ key: "workbench.import.warning-notion-snapshot" }, ...(/<unknown\b/u.test(data.markdown)
      ? [{ key: "workbench.import.warning-notion-unknown-blocks" }] : [])],
  };
}

async function feishuDocument(source: "feishu" | "lark", reference: ReturnType<typeof documentReference>, reader: Reader) {
  const origin = source === "feishu" ? "https://open.feishu.cn" : "https://open.larksuite.com";
  let id = reference.id;
  if (reference.wiki) {
    const result = await reader.json(`${origin}/open-apis/wiki/v2/spaces/get_node?token=${encodeURIComponent(id)}`);
    const node = record(record(result.data).node);
    if (node.obj_type !== "docx") throw externalDocumentErrors.unsupported_document("Wiki node is not a docx document", { key: "workbench.import.error.unsupported" });
    id = string(node.obj_token);
    if (!RESOURCE_ID.test(id)) throw externalDocumentErrors.provider("Invalid wiki document token", { key: "common.error.upstream" });
  }
  const page = await reader.json(`${origin}/open-apis/docx/v1/documents/${id}`);
  const document = record(record(page.data).document);
  if (string(document.document_id) !== id) throw externalDocumentErrors.provider("Document ID does not match the requested document", { key: "common.error.upstream" });
  const body = await reader.json(`${origin}/open-apis/docx/v1/documents/${id}/raw_content`);
  if (typeof record(body.data).content !== "string") throw externalDocumentErrors.provider("Document response has no body text", { key: "common.error.upstream" });
  return {
    source_id: id,
    title: string(document.title).trim() || catalogFallback(source === "feishu" ? "catalog.fallback.feishu-document" : "catalog.fallback.lark-document"),
    content: string(record(body.data).content),
    format: "text" as const,
    warnings: [{ key: "workbench.import.warning-lark-snapshot" }],
  };
}

async function googleDocument(id: string, reader: Reader) {
  const page = await reader.json(`https://www.googleapis.com/drive/v3/files/${id}?fields=id,name,mimeType,capabilities(canDownload)&supportsAllDrives=true`);
  if (page.id !== id || page.mimeType !== "application/vnd.google-apps.document") throw externalDocumentErrors.unsupported_document("Drive file does not match a Google document", { key: "workbench.import.error.unsupported" });
  if (record(page.capabilities).canDownload === false) throw externalDocumentErrors.permission_denied("Document owner disabled downloads", { key: "workbench.import.error.download-disabled" });
  const content = await reader.text(`https://www.googleapis.com/drive/v3/files/${id}/export?mimeType=text%2Fplain`);
  return {
    title: string(page.name).trim() || catalogFallback("catalog.fallback.google-document"), content, format: "text" as const,
    warnings: [{ key: "workbench.import.warning-google-docs-snapshot" }],
  };
}

async function readExternalDocument(input: { source: ExternalDocumentSource; url: string }, control: ConnectorCallControl) {
  control.signal.throwIfAborted();
  const reference = documentReference(input);
  const lifetime = createExecutionLifetime({ signal: control.signal });
  try {
    const reader = createReader(control, lifetime);
    const content = input.source === "notion" ? await notionDocument(reference.id, reader)
      : input.source === "google-docs" ? await googleDocument(reference.id, reader)
        : await feishuDocument(input.source, reference, reader);
    lifetime.assertActive();
    if (!content.content.trim()) throw externalDocumentErrors.empty_content("Document has no importable text", { key: "workbench.import.error.empty" });
    return { source_id: reference.id, source_url: reference.sourceUrl, ...content };
  } finally { lifetime.dispose(); }
}

export function catalogDocuments(manifest: PluginManifest): Record<string, DocumentReader> {
  const readers: Record<string, DocumentReader> = {};
  for (const { document_source, integration_id } of manifest.integrations ?? []) {
    if (document_source) readers[integration_id] = { read: ({ url }, control) =>
      readExternalDocument({ source: document_source as ExternalDocumentSource, url }, control) };
  }
  return readers;
}

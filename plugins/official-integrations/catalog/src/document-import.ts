/** One-time document reads. Credentials never leave the selected provider's API origin. */
import { ActionError, createExecutionLifetime, defineErrorCodes, type ExecutionLifetime } from "@molis-ai/molis-work-plugin-sdk";
import type { DocumentReader } from "@molis-ai/molis-work-contracts/platform/plugin-readers";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { serviceRefusal } from "./refusals.js";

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

type ReadDocument = Awaited<ReturnType<DocumentReader["read"]>>;

/** Where a link points among one service's documents: the document's ID, and whether the link names a wiki node holding it. */
export interface DocumentLocation {
  readonly id: string;
  readonly wiki: boolean;
}

/** Static full-key lookup table per document-import service plugin (Dec 97). */
const IMPORT_ERROR_KEYS = {
  notion: {
    invalidUrl: "notion.import.enter-document-s-https-url",
    unsafeLink: "notion.import.error.unsafe-link",
    sourceMismatch: "notion.import.error.source-mismatch",
    readPermission: "notion.import.error.read-permission",
    notFound: "notion.import.error.not-found",
    notConnected: "notion.import.document-tool-not-connected-yet-connect-capabilities-connections",
    appCredentials: "notion.import.error.app-credentials",
    tooLarge: "notion.import.error.too-large",
    network: "notion.import.error.network",
    empty: "notion.import.error.empty",
  },
  feishu: {
    invalidUrl: "feishu.import.enter-document-s-https-url",
    unsafeLink: "feishu.import.error.unsafe-link",
    sourceMismatch: "feishu.import.error.source-mismatch",
    readPermission: "feishu.import.error.read-permission",
    notFound: "feishu.import.error.not-found",
    notConnected: "feishu.import.document-tool-not-connected-yet-connect-capabilities-connections",
    appCredentials: "feishu.import.error.app-credentials",
    tooLarge: "feishu.import.error.too-large",
    network: "feishu.import.error.network",
    empty: "feishu.import.error.empty",
  },
  lark: {
    invalidUrl: "lark.import.enter-document-s-https-url",
    unsafeLink: "lark.import.error.unsafe-link",
    sourceMismatch: "lark.import.error.source-mismatch",
    readPermission: "lark.import.error.read-permission",
    notFound: "lark.import.error.not-found",
    notConnected: "lark.import.document-tool-not-connected-yet-connect-capabilities-connections",
    appCredentials: "lark.import.error.app-credentials",
    tooLarge: "lark.import.error.too-large",
    network: "lark.import.error.network",
    empty: "lark.import.error.empty",
  },
  "google-docs": {
    invalidUrl: "google-drive.import.enter-document-s-https-url",
    unsafeLink: "google-drive.import.error.unsafe-link",
    sourceMismatch: "google-drive.import.error.source-mismatch",
    readPermission: "google-drive.import.error.read-permission",
    notFound: "google-drive.import.error.not-found",
    notConnected: "google-drive.import.document-tool-not-connected-yet-connect-capabilities-connections",
    appCredentials: "google-drive.import.error.app-credentials",
    tooLarge: "google-drive.import.error.too-large",
    network: "google-drive.import.error.network",
    empty: "google-drive.import.error.empty",
  },
} as const;

/**
 * How one service's documents are read: where a link of its points (null when the link is not one of its documents), and the document
 * read there through the selected account. Each service's plugin carries only its own (plugin.ts).
 */
export interface DocumentSourceReading {
  locate(host: string, path: string): DocumentLocation | null;
  read(location: DocumentLocation, reader: DocumentRequests): Promise<Omit<ReadDocument, "source_id" | "source_url"> & { source_id?: string }>;
}

export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

export function string(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function isHost(host: string, base: string): boolean {
  return host === base || host.endsWith(`.${base}`);
}

function documentReference(input: { url: string }, source: DocumentSourceReading, sourceId: ExternalDocumentSource) {
  let url: URL;
  try {
    if (typeof input.url !== "string" || input.url.length > 2048) throw new Error("Invalid document URL type or length");
    url = new URL(input.url.trim());
  } catch {
    throw externalDocumentErrors.invalid_url("Missing or invalid document URL", { key: IMPORT_ERROR_KEYS[sourceId].invalidUrl });
  }
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) {
    throw externalDocumentErrors.invalid_url("Document URL requires HTTPS without credentials or a custom port", { key: IMPORT_ERROR_KEYS[sourceId].unsafeLink });
  }
  const location = source.locate(url.hostname.toLowerCase(), url.pathname.replace(/\/$/u, ""));
  if (!location) throw externalDocumentErrors.invalid_url("Document URL does not match a supported source", { key: IMPORT_ERROR_KEYS[sourceId].sourceMismatch });
  // Sharing parameters can contain sensitive tokens. Keep only the document location.
  url.search = "";
  url.hash = "";
  return { ...location, sourceUrl: url.toString() };
}

function checkCode(code: unknown, sourceId: ExternalDocumentSource): void {
  if (typeof code === "number" && code !== 0) {
    if ([99991661, 99991663, 99991664, 99991668].includes(code)) {
      throw externalDocumentErrors.needs_auth("Document service rejected the credentials", { key: "common.service.reauth-required" }, { credential_refused: true });
    }
    if ([99991672, 99991679, 1770032, 131006].includes(code)) {
      throw externalDocumentErrors.permission_denied("Document or wiki access denied", { key: IMPORT_ERROR_KEYS[sourceId].readPermission });
    }
    if ([1770002, 131005].includes(code)) throw externalDocumentErrors.not_found("Document not found or inaccessible", { key: IMPORT_ERROR_KEYS[sourceId].notFound });
    throw externalDocumentErrors.provider("Document read refused by provider", { key: "common.error.upstream" });
  }
}

function createReader(control: ConnectorCallControl, lifetime: ExecutionLifetime, sourceId: ExternalDocumentSource) {
  async function text(url: string, headers?: Record<string, string>): Promise<string> {
    lifetime.assertActive();
    await lifetime.wait(control.beforeEffect());
    if (!control.account) throw externalDocumentErrors.needs_auth("No account selected for document import", { key: IMPORT_ERROR_KEYS[sourceId].notConnected }, { credential_refused: true });
    let response;
    try {
      response = await lifetime.wait(control.account.request({ url, headers }));
    } catch (error) {
      lifetime.assertActive();
      if (error instanceof ActionError) {
        if (error.code === "connector.connection.invalid") throw externalDocumentErrors.needs_auth("Invalid app credentials for document import", { key: IMPORT_ERROR_KEYS[sourceId].appCredentials }, { credential_refused: true });
        if (error.details?.exchange_refused) {
          checkCode(error.details.provider_code, sourceId);
          throw externalDocumentErrors.needs_auth("Document access token exchange failed", { key: IMPORT_ERROR_KEYS[sourceId].appCredentials }, { credential_refused: true });
        }
        if (error.code === "connector.plugin_requests.too_large") throw externalDocumentErrors.too_large("Document response exceeds the import limit", { key: IMPORT_ERROR_KEYS[sourceId].tooLarge, args: { limit: 2 } });
        if (error.code !== "connector.plugin_requests.upstream") throw error;
      }
      throw externalDocumentErrors.network("Document request failed", { key: IMPORT_ERROR_KEYS[sourceId].network });
    }
    if (response.status === 401) throw externalDocumentErrors.needs_auth("Document request returned HTTP 401", { key: "common.service.reauth-required" }, { credential_refused: true });
    if (response.status === 403 && sourceId === "google-docs") {
      const reason = await lifetime.wait(serviceRefusal(new Response(response.body, { status: 403, headers: response.headers })));
      if (reason === "rate_limited") throw externalDocumentErrors.rate_limited("Drive request limit reached", { key: "common.service.rate-limited" });
      if (reason === "service_disabled") throw externalDocumentErrors.provider("Drive API disabled", { key: "google-drive.import.error.api-disabled" });
    }
    if (response.status === 403) throw externalDocumentErrors.permission_denied("Document request returned HTTP 403", { key: IMPORT_ERROR_KEYS[sourceId].readPermission });
    if (response.status === 404) throw externalDocumentErrors.not_found("Document request returned HTTP 404", { key: IMPORT_ERROR_KEYS[sourceId].notFound });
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
    checkCode(result.code, sourceId);
    return result;
  }
  return { text, json };
}

/** The selected account's requests for one document read: its body as text, or as JSON with the service's error codes checked. */
export type DocumentRequests = ReturnType<typeof createReader>;

async function readExternalDocument(input: { url: string }, control: ConnectorCallControl, source: DocumentSourceReading, sourceId: ExternalDocumentSource): Promise<ReadDocument> {
  control.signal.throwIfAborted();
  const reference = documentReference(input, source, sourceId);
  const lifetime = createExecutionLifetime({ signal: control.signal });
  try {
    const reader = createReader(control, lifetime, sourceId);
    const content = await source.read(reference, reader);
    lifetime.assertActive();
    if (!content.content.trim()) throw externalDocumentErrors.empty_content("Document has no importable text", { key: IMPORT_ERROR_KEYS[sourceId].empty });
    return { source_id: reference.id, source_url: reference.sourceUrl, ...content };
  } finally { lifetime.dispose(); }
}

/** The readers of the documents a service's Manifest declares, each read the way `readings` says for its document source. */
export function documentReaders(readings: Partial<Record<ExternalDocumentSource, DocumentSourceReading>>) {
  return (manifest: PluginManifest): Record<string, DocumentReader> => {
    const readers: Record<string, DocumentReader> = {};
    for (const { document_source, integration_id } of manifest.integrations ?? []) {
      const sourceId = document_source as ExternalDocumentSource | undefined;
      const source = sourceId ? readings[sourceId] : undefined;
      if (sourceId && source) readers[integration_id] = { read: ({ url }, control) => readExternalDocument({ url }, control, source, sourceId) };
    }
    return readers;
  };
}

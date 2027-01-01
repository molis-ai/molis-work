import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import fs, { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import type { ImportedDocumentWarning } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialFormatOf, type MaterialExtraction, type MaterialExtractionOptions } from "@molis-ai/molis-work-contracts/services/materials";
import {
  ARTIFACTS_PLUGIN_ID, documentErrors, importArtifactDocument,
  type ArtifactDocumentImportPorts, type ArtifactDocumentSourceOffer, type LibraryAssetWriter, type OfferedOriginal,
} from "@molis-ai/molis-work-module-artifacts";
import { blobFromBytes, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { isPathWithin, openAssetBlobStore } from "@molis-ai/molis-work-storage";
import {
  ApiOAuthError, catalogLabel, listConnectorConnectionViews, resolveApiConnection, withAccount, withConnectorConnections, withConnectorRequest,
} from "@molis-ai/molis-work-service-connectors";
import { hostErrors, readErrorWord } from "@molis-ai/molis-work-host-base";
import { homeIntegrationRegistry } from "./integration-registry.js";
import { withDeclaringPlugins } from "./partition-plugin-hosts.js";
import { extractHomeMaterial, isMaterialFailure, readMaterialHtml, runMaterialWorker } from "@molis-ai/molis-work-service-materials";
import { resolveConfiguredHome } from "./product-home.js";

/** The import waits for the text (user 2026-10-19: during import, with a time limit); past it the original is kept without text. */
const LIMIT_MS = { office: 60_000, pdf: 120_000, image: 60_000 };

type OriginalText = { text: string; warnings: ImportedDocumentWarning[] };
interface OriginalTextOptions { signal?: AbortSignal }
const nameOnly = (key: string): OriginalText => ({ text: "", warnings: [{ key }] });
const unreadable = () => nameOnly("workbench.import.warning-unreadable");

/** The bytes as text when they are a text file with something in it; null otherwise. */
const wordsIn = (bytes: Buffer): string | null => {
  const text = fileText(bytes);
  return text?.trim() ? text : null;
};

/** What the import says when the recognizer gave nothing. */
const NOT_RECOGNIZED = { unavailable: "workbench.import.warning-ocr-unavailable", timeout: "workbench.import.warning-ocr-timeout", failed: "workbench.import.warning-ocr-failed" } as const;

/** Why the macOS helper gave no text, said as the import's warning (a failure the person can act on keeps its own words). */
function nativeFailure(error: unknown): OriginalText {
  if (!isMaterialFailure(error)) return unreadable();
  return nameOnly(NOT_RECOGNIZED[error.code === "material.native_unavailable" ? "unavailable" : error.code === "material.timeout" ? "timeout" : "failed"]);
}

/**
 * The text of an original the import keeps as it is (specs/project-knowledge PMAT-14, PMAT-44, PMAT-47): Office, OpenDocument, RTF
 * and EPUB as Markdown (officeparser, in a worker); a PDF's text layer, recognized when it has none; an image's recognized text
 * (the macOS helper); and any other file that is plain UTF-8 text. Audio and video, and any file it cannot read, are still imported,
 * with a note saying why and no text (they then get a card from their name and are not sent to a model).
 */
export async function readOriginalText(file: { filename: string; bytes: Buffer }, options: OriginalTextOptions = {}): Promise<OriginalText> {
  const { signal } = options;
  const format = materialFormatOf(file.filename), type = format?.extractor;
  const source = { file_name: file.filename, blob: blobFromBytes(file.bytes) };
  const within = (timeoutMs: number) => ({ ...(signal ? { signal } : {}), timeoutMs });
  const imageText = async (extractOptions: MaterialExtractionOptions): Promise<OriginalText> => {
    let read: MaterialExtraction;
    try { read = await extractHomeMaterial(source, extractOptions); }
    catch (error) { signal?.throwIfAborted(); return nativeFailure(error); }
    const firstOnly = read.coverage.processed_pages === 1 && read.coverage.total_pages > 1;
    if (!read.text.trim()) return nameOnly(firstOnly ? "workbench.import.warning-first-frame-empty" : "workbench.import.warning-empty-image");
    return { text: read.text, warnings: [{ key: firstOnly ? "workbench.import.warning-first-frame" : "workbench.import.warning-ocr-text" }] };
  };
  try {
    if (format?.office) {
      const read = await runMaterialWorker<{ text: string }>("material-office-worker.js", { bytes: new Uint8Array(file.bytes), type: format.office }, within(LIMIT_MS.office), "Document");
      return read.text ? { text: read.text, warnings: [] } : nameOnly("workbench.import.warning-empty-document");
    }
    if (type === "image") return await imageText(within(LIMIT_MS.image));
    if (type !== "pdf") {
      // Any other file that is plain UTF-8 text (a CSV, JSON, YAML, source code) is its own text; anything else keeps only its name.
      const text = wordsIn(file.bytes);
      return text !== null ? { text, warnings: [] } : unreadable();
    }
    const { text, coverage } = await extractHomeMaterial(source, { ...within(LIMIT_MS.pdf), textFormat: "markdown" });
    const { status, recognition, processed_pages, total_pages } = coverage;
    if (!text.trim()) return nameOnly(recognition && recognition !== "used" ? NOT_RECOGNIZED[recognition] : "workbench.import.warning-empty-pdf");
    const incomplete = status !== "sufficient" || coverage.truncated || processed_pages < total_pages;
    if (recognition === "used") {
      return { text, warnings: [{ key: incomplete ? "workbench.import.warning-scanned-pdf-partial" : "workbench.import.warning-scanned-pdf" }] };
    }
    return { text, warnings: incomplete ? [{ key: "workbench.import.warning-partial-pdf" }] : [] };
  } catch (error) {
    signal?.throwIfAborted();
    if (isMaterialFailure(error) && error.code === "material.locked_office") return nameOnly("workbench.import.warning-office-locked");
    if (isMaterialFailure(error) && error.code === "material.office_too_old") return nameOnly("workbench.import.warning-office-too-old");
    return unreadable();
  }
}

/**
 * What the Host's side of the document import refuses: reading the request, the HTML file and the connected service. Every code is
 * `artifacts.document.<reason>`, the family the plugin declares the rest of (`documentErrors`, which the too-large request below also raises);
 * what is wrong with the request is `invalid`, as the 422s that stood for the connection were.
 */
const artifactImportErrors = defineErrorCodes("artifacts.document", {
  request_invalid: "invalid",
  request_aborted: "invalid",
  html_invalid: "invalid",
  connection_revoked: "invalid",
  connection_required: "invalid",
  credentials_unavailable: "invalid",
  driver_unavailable: "unavailable",
}, { connection_revoked: "reconnect", credentials_unavailable: "reconnect" });

/** Why a declared document_import source cannot read documents in this partition right now (BL-1003). */
export interface DocumentImportProblem {
  readonly code: string;
  readonly reason: string;
  readonly text_key: string;
}

function documentReaderProblem(
  registry: Awaited<ReturnType<typeof homeIntegrationRegistry>>,
  integrationId: string,
  partitionId: string,
  locale?: string | null,
): DocumentImportProblem | null {
  try {
    const provider = registry.accountRead("documents", integrationId, partitionId);
    provider.current();
    if (!provider.scope.requestService) {
      return { code: "artifacts.document.driver_unavailable", text_key: "common.error.unavailable", reason: readErrorWord("common.error.unavailable", locale) };
    }
    return null;
  } catch (error) {
    if (error instanceof ActionError && error.code === "plugin.grant_denied") {
      return { code: "plugin.grant_denied", text_key: "common.error.forbidden", reason: readErrorWord("common.error.forbidden", locale) };
    }
    return { code: "artifacts.document.driver_unavailable", text_key: "common.error.unavailable", reason: readErrorWord("common.error.unavailable", locale) };
  }
}

/**
 * List only providers that can answer in the importing partition, together with whether an actual readable
 * implementation and `connections:use` grant are present now (BL-1003). A registry failure fails the call.
 */
export async function documentImports(home: string, partitionId: string, locale?: string | null) {
  const registry = await homeIntegrationRegistry(home);
  return Object.fromEntries(registry.listIntegrations("document_import", partitionId).map(entry => [entry.declaration.document_source!,
    {
      id: entry.declaration.integration_id,
      service: entry.declaration.service_id,
      methods: entry.declaration.connection_methods as readonly string[],
      problem: documentReaderProblem(registry, entry.declaration.integration_id, partitionId, locale),
    }]));
}

/** The sources a person can pick, with the name each was declared with: its own, or its service's. */
export async function documentImportOffers(home: string, partitionId: string, locale?: string | null): Promise<ArtifactDocumentSourceOffer[]> {
  const registry = await homeIntegrationRegistry(home), services = registry.connectionServices();
  return registry.listIntegrations("document_import", partitionId).flatMap(({ declaration }) => {
    const service = services.find(item => item.declaration.service_id === declaration.service_id);
    if (!service) return [];
    const problem = documentReaderProblem(registry, declaration.integration_id, partitionId, locale);
    return [{
      source: declaration.document_source!,
      service_id: declaration.service_id,
      ...catalogLabel(service, declaration.title),
      ...(problem ? { problem: { code: problem.code, text_key: problem.text_key, reason: problem.reason } } : {}),
    }];
  });
}

type ConnectionView = ReturnType<typeof listConnectorConnectionViews>[number];
const readsWith = (row: ConnectionView, entry: { service: string; methods: readonly string[] }) =>
  row.service_id === entry.service && entry.methods.includes(row.auth_method);

export async function documentImportConnections(home: string, partitionId: string) {
  const imports = Object.values(await documentImports(home, partitionId)).filter(entry => entry.problem === null);
  return listConnectorConnectionViews(home).filter(row => imports.some(entry => readsWith(row, entry)));
}

export async function documentImportConnectionStatus(home: string, partitionId: string): Promise<Record<string, boolean>> {
  const imports = await documentImports(home, partitionId), connections = listConnectorConnectionViews(home);
  return Object.fromEntries(Object.entries(imports).map(([source, entry]) => [
    source,
    entry.problem === null && connections.some(row => readsWith(row, entry) && row.state === "connected"),
  ]));
}

export async function importLocalArtifactDocument(input: Record<string, unknown>, ports: Omit<ArtifactDocumentImportPorts, "readExternal" | "readHtml" | "offered" | "assets"> & {
  /**
   * The file the person gave the Host for this import (`ActionCallContext.original_file`, checked by the caller: the person's own call,
   * offered to the 成果库), read here and, over the inline size, kept as the 成果库's asset for the version. Never read from the input.
   */
  offeredPath?: string;
  beforeDispatch?(): void | Promise<void>;
}) {
  const home = resolveConfiguredHome();
  let checkReader: (() => void) | undefined;
  let usedConnection: string | undefined;
  let usedRevision: string | undefined;
  const assertConnection = () => {
    checkReader?.();
    if (!usedConnection) return;
    const active = withConnectorConnections(home, store => { const row = store.require(usedConnection!); return store.state(row) === "connected" && row.updated_at === usedRevision; }, "required");
    if (!active) throw artifactImportErrors.connection_revoked("Document connection changed during import", { key: "workbench.artifacts.error.connection-changed" });
  };
  const offered = ports.offeredPath ? await offeredOriginal(ports.offeredPath, ports.signal) : undefined;
  let cachedImports: ReturnType<typeof documentImports> | undefined;
  const loadImports = () => (cachedImports ??= documentImports(home, ports.projectId));
  return withDeclaringPlugins(home, ports.projectId, one => one.kind === "document_import" && one.document_source === input.source, () => importArtifactDocument(input, {
    ...ports,
    externalSources: ports.externalSources ?? (async () => Object.keys(await loadImports())),
    ...offered ? { offered } : {},
    assets: libraryAssets(home),
    async beforeSave() {
      await ports.beforeSave?.();
      ports.signal?.throwIfAborted();
      assertConnection();
    },
    async readHtml(html) {
      try { const parsed = await readMaterialHtml(html, { signal: ports.signal }); return { title: parsed.title ?? "", content: parsed.text }; }
      catch { ports.signal?.throwIfAborted(); throw artifactImportErrors.html_invalid("HTML import failed", { key: "workbench.artifacts.error.html-unreadable" }); }
    },
    readFileText: file => readOriginalText(file, ports.signal ? { signal: ports.signal } : {}),
    async readExternal(document) {
      const imports = await loadImports(), entry = imports[document.source], service = entry?.service;
      if (!entry) throw documentErrors.source_invalid("Unsupported document source", { key: "workbench.artifacts.error.source-required" });
      const registry = await homeIntegrationRegistry(home);
      const wrapReaderCheck = (verify: () => void) => () => {
        try { verify(); }
        catch (error) {
          if (error instanceof ActionError && error.code === "plugin.integration_unavailable") {
            throw artifactImportErrors.driver_unavailable("Document reader unavailable", { key: "common.error.unavailable" });
          }
          throw error;
        }
      };
      let provider: ReturnType<typeof registry.accountRead<"documents">>;
      try {
        provider = registry.accountRead("documents", entry.id, ports.projectId);
      } catch (error) {
        if (error instanceof ActionError && error.code === "plugin.integration_unavailable") {
          throw artifactImportErrors.driver_unavailable("Document reader unavailable", { key: "common.error.unavailable" });
        }
        throw error;
      }
      checkReader = wrapReaderCheck(provider.current);
      checkReader();
      const candidates = listConnectorConnectionViews(home, entry.service).filter(row => readsWith(row, entry) && row.state === "connected");
      const id = document.connection_id || (candidates.length === 1 ? candidates[0]!.connection_id : undefined);
      if (!id) throw candidates.length
        ? artifactImportErrors.connection_required("Multiple document accounts available", { key: "workbench.artifacts.error.choose-connection" })
        : artifactImportErrors.connection_required("Document connection required", { key: "workbench.artifacts.error.connect" });
      const selected = candidates.find(row => row.connection_id === id);
      if (!selected) throw artifactImportErrors.credentials_unavailable("Document credentials unavailable", { key: "workbench.artifacts.error.reauthorize" });
      usedConnection = id;
      usedRevision = withConnectorConnections(home, store => store.require(id, service).updated_at, "required");
      try {
        return await withConnectorRequest(home, id, ports.signal, async signal => {
          const beforeDispatch = async () => { await ports.beforeDispatch?.(); signal.throwIfAborted(); assertConnection(); };
          await beforeDispatch();
          const control = { signal, beforeEffect: beforeDispatch, current: () => { signal.throwIfAborted(); assertConnection(); } };
          const resolveAccess = async (refresh = false) => {
            try { return await resolveApiConnection(home, id, control, service, refresh); }
            catch (error) {
              signal.throwIfAborted();
              const known = error instanceof ActionError ? error : undefined, oauth = error instanceof ApiOAuthError ? error : undefined;
              // Only a sign-in that is gone or refused is mended by signing in again.
              if (oauth?.refused || known?.text_key === "workbench.connectors.error.reconnect") {
                throw artifactImportErrors.credentials_unavailable("Document credentials unavailable", { key: "workbench.artifacts.error.reauthorize" });
              }
              if (known && !(oauth?.status && oauth.status >= 500)) throw known;
              throw artifactImportErrors.driver_unavailable("Document service unreachable", { key: "common.error.unavailable" });
            }
          };
          let access = await resolveAccess();
          const read = async () => {
            const result = await withAccount(home, provider.service.declaration, { kind: "document_import", access }, provider.scope, control,
              call => provider.reader.read({ url: document.url }, call));
            const { source_id, source_url, title, content, format, warnings } = result ?? {};
            if (typeof source_id !== "string" || !source_id || typeof source_url !== "string" || typeof title !== "string"
              || typeof content !== "string" || (format !== "text" && format !== "markdown") || !Array.isArray(warnings)
              || warnings.some(warning => typeof warning?.key !== "string")) {
              throw artifactImportErrors.driver_unavailable("Document reader unavailable", { key: "common.error.unavailable" });
            }
            return { source: document.source, source_id, source_url, title, content, format, warnings, connection_id: id };
          };
          try { return await read(); }
          catch (error) {
            signal.throwIfAborted();
            assertConnection();
            if (access.connection.auth_method !== "oauth" || !(error instanceof ActionError) || error.details?.credential_refused !== true) throw error;
            await beforeDispatch();
            access = await resolveAccess(true);
            return read();
          }
        });
      } catch (error) {
        ports.signal?.throwIfAborted();
        // A refused renewal also marks the connection, so it no longer reads as connected: say what happened, not that it changed.
        if (!(error instanceof ActionError && error.code === "artifacts.document.credentials_unavailable")) assertConnection();
        throw error;
      }
    },
  }));
}

/** The offered file as the import reads it: its size now, its bytes, or, streamed and never whole in memory, its digest and its bytes in order. */
async function offeredOriginal(path: string, signal?: AbortSignal): Promise<OfferedOriginal> {
  const info = await stat(path).catch(() => undefined);
  if (!info?.isFile()) throw documentErrors.original_not_offered("Offered original is missing", { key: "workbench.artifacts.error.original-missing" });
  const stream = () => createReadStream(path, signal ? { signal } : {});
  return {
    size_bytes: info.size, read: () => readFile(path, signal ? { signal } : {}), stream,
    async hash() {
      const hash = createHash("sha256");
      let size_bytes = 0;
      for await (const chunk of stream() as AsyncIterable<Buffer>) { hash.update(chunk); size_bytes += chunk.length; }
      return { sha256: hash.digest("hex"), size_bytes };
    },
  };
}

/** The Home's asset store, as the 成果库 (`system.artifacts`): where an import keeps a version's body and its original over the inline size. */
function libraryAssets(home: string): LibraryAssetWriter {
  const store = openAssetBlobStore(home);
  return { put: (input, write) => store.put(input, write), release: uuids => { store.release(ARTIFACTS_PLUGIN_ID, uuids); } };
}

// L5-16: bound the complete JSON request buffer. Larger files can use the raw upload route.
const ARTIFACT_IMPORT_BODY_BYTES = 12 * 1024 * 1024 + 16_384;

export async function readArtifactImportBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const maxBytes = ARTIFACT_IMPORT_BODY_BYTES;
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let rejected = false;
    request.on("data", (chunk: Buffer) => {
      if (rejected) return;
      size += chunk.length;
      if (size > maxBytes) {
        rejected = true;
        chunks.length = 0;
        reject(documentErrors.too_large("Inline document exceeds request size limit", { key: "workbench.artifacts.error.import-limit", args: { limit: maxBytes } }, { max_bytes: maxBytes }));
      } else chunks.push(chunk);
    });
    request.on("end", () => {
      if (rejected) return;
      try {
        const raw = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
        const body: unknown = JSON.parse(raw);
        if (!isRecord(body)) throw new Error("object required");
        resolve(body as Record<string, unknown>);
      } catch { reject(artifactImportErrors.request_invalid("Expected a UTF-8 JSON object for document import", { key: "common.error.invalid" })); }
    });
    request.on("error", reject);
    request.on("aborted", () => reject(artifactImportErrors.request_aborted("Document import request aborted", { key: "workbench.artifacts.error.interrupted" })));
  });
}

/** Reading a `project://` reference from the project's workspace: bounded, contained in the root, text only. */
const MAX_PROJECT_REFERENCE_BYTES = 512 * 1024;

function splitProjectLocator(locator: string): { path: string; anchor: string | null } {
  const hashIndex = locator.indexOf("#");
  const locatorPath = hashIndex >= 0 ? locator.slice(0, hashIndex) : locator;
  let anchor: string | null = null;
  if (hashIndex >= 0) {
    try { anchor = decodeURIComponent(locator.slice(hashIndex + 1)); }
    catch { throw hostErrors.project_reference_invalid("Malformed Markdown anchor", { key: "common.error.invalid" }); }
  }
  return { path: locatorPath, anchor };
}

function projectReferenceSegments(locator: string): string[] {
  const { path: locatorPath } = splitProjectLocator(locator.trim());
  const encodedPath = locatorPath.startsWith("project://") ? locatorPath.slice("project://".length) : locatorPath;
  if (!locatorPath) throw hostErrors.project_reference_invalid("Empty project reference", { key: "common.error.invalid" });
  if (locatorPath.startsWith("project://") && /^[/\\]/.test(encodedPath)) throw hostErrors.project_reference_invalid("Absolute project reference", { key: "workbench.project.error.relative-path" });
  if (!locatorPath.startsWith("project://") && /^[a-z][a-z0-9+.-]*:/i.test(locatorPath)) throw hostErrors.project_reference_invalid("Project reference is not relative", { key: "workbench.project.error.relative-path" });
  if (path.isAbsolute(encodedPath) || encodedPath.includes("\0")) throw hostErrors.project_reference_invalid("Unsafe project reference", { key: "workbench.project.error.relative-path" });
  const segments = encodedPath.replaceAll("\\", "/").split("/").filter(segment => segment && segment !== ".");
  if (!segments.length || segments.some(segment => segment === "..")) throw hostErrors.project_reference_invalid("Project reference escapes its root", { key: "workbench.project.error.relative-path" });
  return segments;
}

function resolveProjectReference(projectRoot: string, locator: string, authorizePath?: (resourcePath: string) => void) {
  let realRoot: string;
  try { realRoot = fs.realpathSync(path.resolve(projectRoot)); }
  catch { throw hostErrors.project_reference_not_found("Project reference root is unavailable", { key: "workbench.project.error.root-unavailable" }); }
  const candidate = path.resolve(realRoot, ...projectReferenceSegments(locator));
  if (!isPathWithin(realRoot, candidate)) throw hostErrors.project_reference_invalid("Project reference escapes its root", { key: "workbench.project.error.relative-path" });
  let realFile: string;
  try { realFile = fs.realpathSync(candidate); }
  catch {
    authorizePath?.(candidate);
    throw hostErrors.project_reference_not_found("Referenced project file is missing", { key: "workbench.project.error.file-missing" });
  }
  if (!isPathWithin(realRoot, realFile)) throw hostErrors.project_reference_invalid("Project link resolves outside its root", { key: "workbench.project.error.relative-path" });
  authorizePath?.(realFile);
  const statResult = fs.statSync(realFile);
  if (!statResult.isFile()) throw hostErrors.project_reference_invalid("Project reference is not a regular file", { key: "workbench.project.error.text-only" });
  return { fileName: (path.basename(realFile) || "reference.txt").replace(/[\r\n"]/g, ""), realFile, anchor: splitProjectLocator(locator).anchor, size: statResult.size };
}

export function readProjectReference(projectRoot: string, locator: string, authorizePath?: (resourcePath: string) => void): { content: Buffer; fileName: string; realFile: string; anchor: string | null } {
  const resolved = resolveProjectReference(projectRoot, locator, authorizePath);
  if (resolved.size > MAX_PROJECT_REFERENCE_BYTES) throw hostErrors.project_reference_too_large("Project reference exceeds the file size limit", { key: "workbench.project.error.reference-size", args: { limit: MAX_PROJECT_REFERENCE_BYTES } });
  const content = fs.readFileSync(resolved.realFile);
  if (content.includes(0) || !isUtf8(content)) throw hostErrors.project_reference_invalid("Project reference is not a text file", { key: "workbench.project.error.text-only" });
  return { content, fileName: resolved.fileName, realFile: resolved.realFile, anchor: resolved.anchor };
}

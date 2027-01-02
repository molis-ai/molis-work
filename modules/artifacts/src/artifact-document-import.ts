import { ARTIFACT_ORIGINAL_INLINE_MAX_BYTES, IMPORTED_DOCUMENT_SCHEMA_VERSION, isImportedDocumentVersion, type ArtifactJsonValue, type ArtifactsApplicationApi, type ImportedDocumentWarning } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";
import { ownedTextRef, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ArtifactExternalImport, ArtifactFileImport } from "./action-schema.js";
import { artifactVersionPath } from "./artifact-browser.js";
import { ARTIFACT_PRODUCER, DOCUMENT_ARTIFACT_TYPE } from "./artifact-provider.js";
import { artifactContentDigest, canonicalArtifactJson, libraryBodyOf, libraryOriginalAsset, normalizeArtifactPayload, sha256Hex, withLibraryLine, type LibraryAsset } from "./library-bodies.js";
import { libraryVersionUuid, MEDIA_TYPE_PATTERN, UNSAFE_FILENAME_PATTERN } from "./registration.js";

export { DOCUMENT_ARTIFACT_TYPE } from "./artifact-provider.js";

export interface ImportedArtifactDocument {
  source: string;
  source_id: string;
  source_url: string | null;
  connection_id?: string;
  title: string;
  content: string;
  /** `file`: kept as original bytes (A3); `content` holds extracted text when available (PDF, DOCX: PMAT-14). */
  format: "markdown" | "text" | "file";
  warnings: ImportedDocumentWarning[];
  original_html?: string;
  original_file?: ArtifactOriginalFile;
}

/** Original bytes inline up to `ARTIFACT_ORIGINAL_INLINE_MAX_BYTES`, or stored as a separate library asset above it. */
export type ArtifactOriginalFile = { filename: string; mime: string; data_base64: string }
  | { filename: string; mime: string; sha256: string; size_bytes: number };

/** File supplied to the Host for this import (`ActionCallContext.original_file`), never business input. */
export interface OfferedOriginal {
  size_bytes: number;
  read(): Promise<Buffer>;
  hash(): Promise<{ sha256: string; size_bytes: number }>;
  stream(): AsyncIterable<Uint8Array>;
}

/** Where an import keeps a version's body and large original in the Home's asset store as `system.artifacts`. */
export interface LibraryAssetWriter {
  put(input: LibraryAsset & { readonly content: Uint8Array | AsyncIterable<Uint8Array> },
    write: { readonly beforeEffect: () => void | Promise<void>; readonly signal?: AbortSignal }): Promise<{ readonly sha256: string; readonly size: number }>;
  release(assetUuids: readonly string[]): void;
}

/** Document import errors (`artifacts.document.<reason>`); Host edge maps kinds to HTTP status. */
export const documentErrors = defineErrorCodes("artifacts.document", {
  source_invalid: "invalid",
  content_invalid: "invalid",
  filename_invalid: "invalid",
  input_invalid: "invalid",
  original_invalid: "invalid",
  original_not_offered: "invalid",
  empty: "invalid",
  binary: "invalid",
  too_large: "too_large",
  unsupported_version: "unavailable",
});

export interface ArtifactDocumentImportPorts {
  projectId: string;
  actorId: string;
  ownerActorId: string;
  routePrefix: string;
  artifacts: ArtifactsApplicationApi;
  readExternal(input: ArtifactExternalImport): Promise<ImportedArtifactDocument>;
  externalSources?: readonly string[] | (() => readonly string[] | Promise<readonly string[]>);
  readHtml(html: string): { title: string; content: string } | Promise<{ title: string; content: string }>;
  readFileText?(file: { filename: string; bytes: Buffer }): Promise<{ text: string; warnings: ImportedDocumentWarning[] } | null>;
  offered?: OfferedOriginal;
  assets: LibraryAssetWriter;
  signal?: AbortSignal;
  beforeSave?: () => void | Promise<void>;
}

interface PendingOriginal {
  filename: string;
  mime: string;
  offered: OfferedOriginal;
  sourceFilename?: string;
  /** Set only when the Host read the original to extract text. Explicit excerpts are independent. */
  extractedFrom?: string;
}

function changedOriginal() {
  return documentErrors.original_invalid("Original changed during import", { key: "workbench.artifacts.error.original-changed" });
}

type RawFields<T> = Partial<Record<keyof T, unknown>>;
type RawOriginal = RawFields<NonNullable<ArtifactFileImport["original_file"]>>;

/** An explicit import creates a personal snapshot of the person; no scheduler or source write-back. */
export async function importArtifactDocument(input: RawFields<ArtifactFileImport> & RawFields<ArtifactExternalImport>, ports: ArtifactDocumentImportPorts) {
  const source = input.source;
  let document: ImportedArtifactDocument;
  let pendingOriginal: PendingOriginal | undefined;
  const readFileText = ports.readFileText;
  ports.signal?.throwIfAborted();
  const localFile = source === "file" && !Object.hasOwn(input, "url");
  if (localFile) {
    const read = await readFileDocument(input, { readHtml: ports.readHtml, ...readFileText ? { readFileText } : {}, ...ports.offered ? { offered: ports.offered } : {} });
    document = read.document;
    pendingOriginal = read.pendingOriginal;
  } else if (typeof source === "string") {
    const allowed = ports.externalSources
      ? (typeof ports.externalSources === "function" ? await ports.externalSources() : ports.externalSources)
      : [];
    if (!allowed.includes(source)) throw documentErrors.source_invalid("Unsupported document source", { key: "workbench.artifacts.error.source-unsupported" });
    const url = requiredString(input.url, () => documentErrors.input_invalid("Invalid document URL", { key: "workbench.import.enter-document-s-https-url" }), 4096);
    const connection_id = input.connection_id === undefined ? undefined : requiredString(input.connection_id, () => documentErrors.input_invalid("Missing document connection ID", { key: "workbench.artifacts.error.connection-required" }));
    document = await ports.readExternal({ source, url, ...(connection_id ? { connection_id } : {}) });
  } else throw documentErrors.source_invalid("Unsupported document source", { key: "workbench.artifacts.error.source-unsupported" });

  if (document.format !== "file" && !document.content.trim()) throw documentErrors.empty("Document import returned no text", { key: "workbench.artifacts.error.document-empty" });
  await ports.beforeSave?.();
  ports.signal?.throwIfAborted();
  const filename = localFile ? String(input.filename) : undefined;
  if (!pendingOriginal) return saveDocument(ports, document, filename);
  const { sha256, size_bytes } = await pendingOriginal.offered.hash();
  ports.signal?.throwIfAborted();
  if (size_bytes <= ARTIFACT_ORIGINAL_INLINE_MAX_BYTES || size_bytes !== pendingOriginal.offered.size_bytes
    || (pendingOriginal.extractedFrom !== undefined && pendingOriginal.extractedFrom !== sha256)) throw changedOriginal();
  document = {
    ...document,
    ...(pendingOriginal.sourceFilename !== undefined ? { source_id: `${pendingOriginal.sourceFilename}:${sha256}` } : {}),
    original_file: { filename: pendingOriginal.filename, mime: pendingOriginal.mime, sha256, size_bytes },
  };
  return saveDocument(ports, document, filename, pendingOriginal.offered);
}

/** Saves the document as a library-kept version (batch 111-3b), reusing the latest version when content matches. */
async function saveDocument(ports: ArtifactDocumentImportPorts, document: ImportedArtifactDocument, filename?: string, offered?: OfferedOriginal) {
  const told = () => ({ text_available: document.content.trim().length > 0 });
  const identity = [ports.projectId, document.source, document.source_id];
  if (filename === undefined && document.source === "file") identity.push("document_import");
  const artifactId = `document-${sha256Hex(JSON.stringify(identity))}`;
  return withLibraryLine(ports.projectId, artifactId, async () => {
    const current = async () => { await ports.beforeSave?.(); ports.signal?.throwIfAborted(); };
    ports.signal?.throwIfAborted();
    const latest = ports.artifacts.query.latestArtifactVersion(ports.projectId, artifactId);
    if (latest && !isImportedDocumentVersion(latest)) throw documentErrors.unsupported_version("Unsupported version of a previously imported document", { key: "workbench.artifacts.error.version-unsupported" });
    const warnings = document.warnings.map(warning => ownedTextRef(warning, WORKBENCH_TEXT_OWNER));
    const payload = JSON.parse(JSON.stringify(document)) as { [key: string]: ArtifactJsonValue };
    const digestOf = (body: ArtifactJsonValue) => artifactContentDigest(canonicalArtifactJson(normalizeArtifactPayload(body)));
    const sameContent = latest !== null && digestOf({ ...payload, source_url: latest.metadata.source_url ?? null }) === latest.content_digest;
    if (latest?.schema_version === IMPORTED_DOCUMENT_SCHEMA_VERSION && sameContent && latest.lifecycle_state === "active" && latest.availability === "available") {
      // This import may have waited for another writer. Reuse has no asset write to recheck authority for us.
      await current();
      return { version_uuid: latest.version_uuid, artifact_id: artifactId, version: latest.version, title: latest.title, reused: true,
        url: ports.routePrefix + artifactVersionPath(latest), warnings, ...told() };
    }
    const version = (latest?.version ?? 0) + 1;
    const record = { project_id: ports.projectId, artifact_id: artifactId, version_uuid: libraryVersionUuid(artifactId, version, digestOf(payload)) };
    const body = libraryBodyOf(record, payload);
    const write = { beforeEffect: current, ...ports.signal ? { signal: ports.signal } : {} };
    const put: string[] = [];
    try {
      const original = document.original_file && "sha256" in document.original_file ? document.original_file : null;
      if (original) {
        if (!offered) throw documentErrors.original_not_offered("Import lacks the original file", { key: "workbench.artifacts.error.original-missing" });
        const asset = libraryOriginalAsset(record, original.mime);
        put.push(asset.asset_uuid);
        const kept = await ports.assets.put({ ...asset, content: offered.stream() }, write);
        if (kept.sha256 !== original.sha256 || kept.size !== original.size_bytes) throw changedOriginal();
      }
      put.push(body.asset.asset_uuid);
      await ports.assets.put(body.asset, write);
      await current();
      const result = ports.artifacts.commands.registerVersion({
        project_id: ports.projectId, actor_id: ports.actorId, owner_actor_id: ports.ownerActorId, artifact_id: artifactId, version_uuid: record.version_uuid, version,
        artifact_type_id: DOCUMENT_ARTIFACT_TYPE, schema_version: IMPORTED_DOCUMENT_SCHEMA_VERSION,
        producer: ARTIFACT_PRODUCER, content: body.content,
        metadata: { source: document.source, source_id: document.source_id, source_url: document.source_url,
          title: document.title, ...(document.connection_id ? { connection_id: document.connection_id } : {}) },
        supersedes_version: latest?.version ?? null,
        origin: { kind: "imported", file_name: filename ?? document.title },
        title: document.title, media_type: document.format === "file" ? document.original_file!.mime
          : document.format === "text" ? "text/plain" : "text/markdown",
      }, { beforeCommit: () => ports.signal?.throwIfAborted() });
      return { version_uuid: result.artifact.version_uuid, artifact_id: artifactId, version: result.artifact.version, title: result.artifact.title, reused: false, made_version_uuid: result.artifact.version_uuid,
        url: ports.routePrefix + artifactVersionPath(result.artifact), warnings, ...told() };
    } catch (error) {
      if (put.length && !ports.artifacts.query.getArtifactVersion(ports.projectId, { version_uuid: record.version_uuid })) ports.assets.release(put);
      throw error;
    }
  });
}

const mediaType = /^(?:audio|video)\//iu;

async function readFileDocument(
  input: RawFields<ArtifactFileImport>,
  ports: Pick<ArtifactDocumentImportPorts, "readHtml" | "readFileText" | "offered">,
): Promise<{ document: ImportedArtifactDocument; pendingOriginal?: PendingOriginal }> {
  const filename = requiredFilename(input.filename);
  if (UNSAFE_FILENAME_PATTERN.test(filename)) throw documentErrors.filename_invalid("Invalid document filename", { key: "workbench.native-folder-files.file-name-isnt-valid" });
  const format = materialFormatOf(filename), type = format?.extractor, html = type === "html";
  const originalFields: RawOriginal | undefined = input.original_file && typeof input.original_file === "object" ? input.original_file : undefined;
  const originalType = originalFields?.mime;
  const media = mediaType.test(format?.mime ?? "") || (typeof originalType === "string" && mediaType.test(originalType));
  if ((type !== "text" && !html) || media) {
    const resolved = await originalFileOf(input.original_file, ports.offered);
    const held = !media && ports.readFileText ? await resolved.bytes().catch(error => {
      if ((error as { code?: unknown } | null)?.code === "ERR_FS_FILE_TOO_LARGE") return null;
      throw error;
    }) : null;
    const read = held ? await ports.readFileText!({ filename, bytes: held }) ?? null : null;
    const unread = !media && ports.readFileText !== undefined && held === null;
    const text = read?.text ?? "";
    const title = givenTitle(input.title) ?? (filename.replace(/\.[^.]+$/u, "") || filename);
    const warnings = [...media ? [{ key: "workbench.import.warning-media-original-only" }] : [], ...unread ? [{ key: "workbench.import.warning-original-too-big" }] : [],
      ...read?.warnings ?? []];
    if ("original" in resolved) {
      const original = resolved.original;
      return {
        document: {
          source: "file",
          source_id: input.source_id === undefined ? `${filename}:${"sha256" in original ? original.sha256 : sha256Hex(original.data_base64)}` : sourceId(input.source_id),
          source_url: null, title, content: text, format: "file", warnings, original_file: original,
        },
      };
    }
    const explicitSourceId = input.source_id === undefined ? undefined : sourceId(input.source_id);
    return {
      document: { source: "file", source_id: explicitSourceId ?? "", source_url: null, title, content: text, format: "file", warnings },
      pendingOriginal: { ...resolved.pending, ...(explicitSourceId === undefined ? { sourceFilename: filename } : {}) },
    };
  }
  const resolved = input.original_file === undefined ? undefined : await originalFileOf(input.original_file, ports.offered);
  const content = typeof input.content === "string" ? input.content : resolved ? await readOriginalText(resolved.bytes) : undefined;
  if (content === undefined) throw documentErrors.content_invalid("Expected a UTF-8 text file", { key: "workbench.import.file-cannot-be-read-save-text-files-utf" });
  const original = content.replace(/^\uFEFF/u, "");
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(original)) throw documentErrors.binary("Binary data in text file", { key: "workbench.import.file-cannot-be-read-save-text-files-utf" });
  const extracted = html ? await ports.readHtml(original) : null;
  const title = givenTitle(input.title) ?? (extracted?.title || filename.replace(/\.[^.]+$/u, ""));
  const originalFile = resolved && "original" in resolved ? resolved.original : undefined;
  const pendingOriginal = resolved && "pending" in resolved ? resolved.pending : undefined;
  return {
    document: {
      source: "file",
      source_id: input.source_id === undefined ? `${filename}:${sha256Hex(originalFile && "data_base64" in originalFile ? originalFile.data_base64 : original)}` : sourceId(input.source_id),
      source_url: null, title,
      content: extracted?.content ?? original,
      format: format?.document === "text" ? "text" : "markdown",
      warnings: html ? [{ key: "workbench.import.warning-html-snapshot" }] : [],
      ...(html ? { original_html: original } : {}),
      ...(originalFile ? { original_file: originalFile } : {}),
    },
    ...(pendingOriginal ? { pendingOriginal: { ...pendingOriginal, ...(input.source_id === undefined ? { sourceFilename: filename } : {}) } } : {}),
  };
}

async function readOriginalText(read: () => Promise<Buffer>): Promise<string> {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await read());
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ERR_FS_FILE_TOO_LARGE" || code === "ERR_STRING_TOO_LONG") {
      throw documentErrors.too_large("Text file exceeds the local read limit", { key: "workbench.artifacts.error.text-too-large" });
    }
    if (code === "ERR_ENCODING_INVALID_ENCODED_DATA") throw documentErrors.content_invalid("Expected a UTF-8 text file", { key: "workbench.import.file-cannot-be-read-save-text-files-utf" });
    throw error;
  }
}

async function originalFileOf(value: unknown, offered: OfferedOriginal | undefined): Promise<
  | { original: ArtifactOriginalFile; bytes: () => Promise<Buffer> }
  | { pending: PendingOriginal; bytes: () => Promise<Buffer> }
> {
  if (!value || typeof value !== "object") throw documentErrors.original_invalid("Invalid original file snapshot", { key: "common.error.invalid" });
  const file: RawOriginal = value;
  const name = requiredFilename(file.filename);
  if (UNSAFE_FILENAME_PATTERN.test(name)) throw documentErrors.original_invalid("Invalid original filename", { key: "workbench.native-folder-files.file-name-isnt-valid" });
  const mime = requiredString(file.mime, () => documentErrors.input_invalid("Invalid original media type", { key: "common.error.invalid" }), 128).toLowerCase();
  if (!MEDIA_TYPE_PATTERN.test(mime)) throw documentErrors.original_invalid("Invalid original media type", { key: "common.error.invalid" });
  const data = file.data_base64;
  if (data === undefined) {
    if (!offered) throw documentErrors.original_not_offered("Import lacks the original file", { key: "workbench.artifacts.error.original-missing" });
    if (offered.size_bytes <= ARTIFACT_ORIGINAL_INLINE_MAX_BYTES) {
      const bytes = await offered.read();
      if (bytes.byteLength !== offered.size_bytes) throw changedOriginal();
      return { original: { filename: name, mime, data_base64: bytes.toString("base64") }, bytes: async () => bytes };
    }
    const pending: PendingOriginal = { filename: name, mime, offered };
    return { pending, bytes: async () => {
      const bytes = await offered.read();
      pending.extractedFrom = sha256Hex(bytes);
      return bytes;
    } };
  }
  if (typeof data !== "string" || data.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(data)
    || Buffer.from(data, "base64").toString("base64") !== data) {
    throw documentErrors.original_invalid("Original file has invalid base64", { key: "common.error.invalid" });
  }
  if (data.length > 8_000_000 || Buffer.from(data, "base64").length > ARTIFACT_ORIGINAL_INLINE_MAX_BYTES) {
    throw new ActionError("artifacts.document.original_invalid", "Original file exceeds the inline limit", {
      kind: "too_large", text_key: "workbench.artifacts.error.original-invalid", text_args: { max: ARTIFACT_ORIGINAL_INLINE_MAX_BYTES / 1_000_000 },
    });
  }
  return { original: { filename: name, mime, data_base64: data }, bytes: async () => Buffer.from(data, "base64") };
}

function requiredFilename(value: unknown): string {
  const max = 255;
  return requiredString(value, () => documentErrors.input_invalid("Missing or oversized document filename",
    { key: "workbench.artifacts.error.filename-limit", args: { max } }), max);
}

function sourceId(value: unknown): string {
  return requiredString(value, () => documentErrors.input_invalid("Invalid document source ID", { key: "common.error.invalid" }), 512);
}

function requiredString(value: unknown, invalid: () => ActionError, maxLength?: number): string {
  if (typeof value !== "string" || !value.trim() || maxLength !== undefined && value.length > maxLength) throw invalid();
  return value.trim();
}

function givenTitle(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null;
}

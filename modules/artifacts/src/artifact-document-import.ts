import { createHash } from "node:crypto";
import { ARTIFACT_ORIGINAL_INLINE_MAX_BYTES, IMPORTED_DOCUMENT_SCHEMA_VERSION, isImportedDocumentVersion, type ArtifactsApplicationApi, type ArtifactJsonValue, type ImportedDocumentWarning } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { materialFormatOf } from "@molis-ai/molis-work-contracts/services/materials";
import { ownedTextRef, WORKBENCH_TEXT_OWNER } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ArtifactExternalImport, ArtifactFileImport } from "./action-schema.js";
import { ARTIFACT_PRODUCER } from "./artifact-provider.js";
import { artifactVersionPath } from "./artifact-browser.js";
import { artifactContentDigest, canonicalArtifactJson, normalizeArtifactPayload } from "./content.js";
import { libraryBodyOf, libraryOriginalAsset, withLibraryLine, type LibraryAsset } from "./library-bodies.js";
import { libraryVersionUuid } from "./registration.js";

import { DOCUMENT_ARTIFACT_TYPE } from "./artifact-document-type.js";
export { DOCUMENT_ARTIFACT_TYPE } from "./artifact-document-type.js";

export interface ImportedArtifactDocument {
  source: string;
  source_id: string;
  source_url: string | null;
  connection_id?: string;
  title: string;
  content: string;
  /**
   * `file`: any other file, kept as its original bytes (A3). Its `content` is the text the Host read out of it (PDF, DOCX:
   * specs/project-knowledge PMAT-14), or empty when it reads none.
   */
  format: "markdown" | "text" | "file";
  warnings: ImportedDocumentWarning[];
  original_html?: string;
  original_file?: ArtifactOriginalFile;
}

/**
 * An imported file's original: its bytes inline in the body up to `ARTIFACT_ORIGINAL_INLINE_MAX_BYTES`, or, bigger, kept as the 成果库's own
 * asset for the version (`libraryOriginalAsset`) and named in the body by digest and size. Two current shapes chosen by size, not an old and a
 * new one.
 */
export type ArtifactOriginalFile = { filename: string; mime: string; data_base64: string }
  | { filename: string; mime: string; sha256: string; size_bytes: number };

/**
 * The file the person gave the Host for this import (`ActionCallContext.original_file`), as the Host reads it: never business input. One over
 * the inline size is read through twice, never whole in memory: `hash` for what the body names, `stream` for the asset that keeps it.
 */
export interface OfferedOriginal {
  size_bytes: number;
  read(): Promise<Buffer>;
  hash(): Promise<{ sha256: string; size_bytes: number }>;
  stream(): AsyncIterable<Uint8Array>;
}

/**
 * Where an import keeps a version's body and big original: the Home's asset store, as the 成果库 (`system.artifacts`), supplied by the trusted
 * Host. `put` keeps nothing unless `beforeEffect` still passes right before it would, and answers what it kept.
 */
export interface LibraryAssetWriter {
  put(input: LibraryAsset & { readonly content: Uint8Array | AsyncIterable<Uint8Array> },
    write: { readonly beforeEffect: () => void | Promise<void>; readonly signal?: AbortSignal }): Promise<{ readonly sha256: string; readonly size: number }>;
  /** Lets go of the 成果库's assets an import put and no version names. */
  release(assetUuids: readonly string[]): void;
}

/**
 * What the document import refuses, every code `artifacts.document.<reason>`. The kind is the sort of failure, and the Host's edge turns it into
 * the status (SDK `actionHttpStatus`): what is wrong with the request or the document is `invalid` (400, also for the files that were 415
 * and the documents that were 422), and a document over its size is `too_large` (413). The Host's reading of a connected service raises
 * the rest of the family (`artifactImportErrors` in apps/local-host/src/artifact-document-import.ts).
 */
export const documentErrors = defineErrorCodes("artifacts.document", {
  source_invalid: "invalid",
  content_invalid: "invalid",
  filename_invalid: "invalid",
  input_invalid: "invalid",
  /** The original file's snapshot is not a safe name, a media type or valid base64. (Over its size the same code is `too_large`, below.) */
  original_invalid: "invalid",
  /** An `original_file` without its bytes, where the Host was given no file for this import (or not by the person, for the 成果库). */
  original_not_offered: "invalid",
  empty: "invalid",
  binary: "invalid",
  too_large: "too_large",
  unsupported_version: "unavailable",
});

export interface ArtifactDocumentImportPorts {
  projectId: string;
  /** Who imports (a person, a workflow, an Agent, an MCP client): the producer, kept as the version's `created_by`. */
  actorId: string;
  /** Who the snapshot belongs to: the Home's person, whoever imported it. The same source then has one line of snapshots. */
  ownerActorId: string;
  routePrefix: string;
  artifacts: ArtifactsApplicationApi;
  readExternal(input: ArtifactExternalImport): Promise<ImportedArtifactDocument>;
  /** Allowed external document sources declared by the active integration registry. Without a catalog only local files are accepted. */
  externalSources?: readonly string[] | (() => readonly string[] | Promise<readonly string[]>);
  readHtml(html: string): { title: string; content: string } | Promise<{ title: string; content: string }>;
  /** The text of a file kept as its original (PDF, DOCX), read by the Host's extraction; null for a kind it does not read. */
  readFileText?(file: { filename: string; bytes: Buffer }): Promise<{ text: string; warnings: ImportedDocumentWarning[] } | null>;
  /** The file the Host was given for this import, when an `original_file` comes without its bytes. */
  offered?: OfferedOriginal;
  /** Where the version's body (and an original over the inline size) is kept before the version is registered (batch 111-3b). */
  assets: LibraryAssetWriter;
  signal?: AbortSignal;
  /** Trusted Host checks cancellation/revocation again after external reads and before writes. */
  beforeSave?: () => void | Promise<void>;
}

/** An offered original over the inline size: named in the body by its digest once it is hashed, kept as an asset once the version is known. */
interface PendingOriginal {
  filename: string;
  mime: string;
  offered: OfferedOriginal;
  sourceFilename?: string;
}

/** The import is also called without the action, so its values arrive unchecked; the field names still come from the schema. */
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
  // An original over the inline size is only read here (R-05 / F-modules-server-07): it is kept once the version is known, after the checks.
  const { sha256, size_bytes } = await pendingOriginal.offered.hash();
  ports.signal?.throwIfAborted();
  if (size_bytes <= ARTIFACT_ORIGINAL_INLINE_MAX_BYTES) throw documentErrors.original_invalid("Original changed during import", { key: "workbench.artifacts.error.original-missing" });
  document = {
    ...document,
    ...(pendingOriginal.sourceFilename !== undefined ? { source_id: `${pendingOriginal.sourceFilename}:${sha256}` } : {}),
    original_file: { filename: pendingOriginal.filename, mime: pendingOriginal.mime, sha256, size_bytes },
  };
  return saveDocument(ports, document, filename, pendingOriginal.offered);
}

/**
 * Saves the document as a version the 成果库 keeps itself (batch 111-3b): the same content as the line's latest version reuses it; otherwise
 * the original over the inline size and then the body are put in the asset store, each behind the import's checks, and the version is
 * registered as a reference to that body. What a failed or cancelled import put is let go of again, unless a version names it.
 */
async function saveDocument(ports: ArtifactDocumentImportPorts, document: ImportedArtifactDocument, filename?: string, offered?: OfferedOriginal) {
  const told = () => ({ text_available: document.content.trim().length > 0 });
  // Project-scoped identity: the same source can be independently imported into two projects.
  const identity = [ports.projectId, document.source, document.source_id];
  // R8 catalog data. A declared document_import named "file" has a separate identity from an uploaded file with the same id.
  if (filename === undefined && document.source === "file") identity.push("document_import");
  const artifactId = `document-${digest(JSON.stringify(identity))}`;
  // One write of a line at a time in this Host: a second import of the same file waits, then finds the first one's version (`reused`), and a
  // failed one lets go of its assets only while no other write of the line can have put the same ones (`withLibraryLine`).
  return withLibraryLine(ports.projectId, artifactId, async () => {
    const latest = ports.artifacts.query.latestArtifactVersion(ports.projectId, artifactId);
    if (latest && !isImportedDocumentVersion(latest)) throw documentErrors.unsupported_version("Unsupported version of a previously imported document", { key: "workbench.artifacts.error.version-unsupported" });
    const warnings = document.warnings.map(warning => ownedTextRef(warning, WORKBENCH_TEXT_OWNER));
    const payload = JSON.parse(JSON.stringify(document)) as { [key: string]: ArtifactJsonValue };
    const digestOf = (body: ArtifactJsonValue) => artifactContentDigest(canonicalArtifactJson(normalizeArtifactPayload(body)));
    // The same content is the same version, whatever URL it was read from. The row's metadata records the URL its body was read from, so the
    // body compared is this one with that URL, by the digest the row keeps: no body is read to tell.
    const sameContent = latest !== null && digestOf({ ...payload, source_url: latest.metadata.source_url ?? null }) === latest.content_digest;
    if (latest?.schema_version === IMPORTED_DOCUMENT_SCHEMA_VERSION && sameContent && latest.lifecycle_state === "active" && latest.availability === "available") {
      return { version_uuid: latest.version_uuid, artifact_id: artifactId, version: latest.version, title: latest.title, reused: true,
        url: ports.routePrefix + artifactVersionPath(latest), warnings, ...told() };
    }
    const version = (latest?.version ?? 0) + 1;
    const record = { project_id: ports.projectId, artifact_id: artifactId, version_uuid: libraryVersionUuid(artifactId, version, digestOf(payload)) };
    const body = libraryBodyOf(record, payload);
    const current = async () => { await ports.beforeSave?.(); ports.signal?.throwIfAborted(); };
    const write = { beforeEffect: current, ...ports.signal ? { signal: ports.signal } : {} };
    const put: string[] = [];
    try {
      const original = document.original_file && "sha256" in document.original_file ? document.original_file : null;
      if (original) {
        if (!offered) throw documentErrors.original_not_offered("Import lacks the original file", { key: "workbench.artifacts.error.original-missing" });
        const asset = libraryOriginalAsset(record, original.mime);
        put.push(asset.asset_uuid);
        const kept = await ports.assets.put({ ...asset, content: offered.stream() }, write);
        // The file changed after it was hashed: the version would name bytes it does not have.
        if (kept.sha256 !== original.sha256 || kept.size !== original.size_bytes) throw documentErrors.original_invalid("Original changed during import", { key: "workbench.artifacts.error.original-missing" });
      }
      put.push(body.asset.asset_uuid);
      await ports.assets.put(body.asset, write);
      await current();
      const result = ports.artifacts.commands.registerVersion({
        project_id: ports.projectId, actor_id: ports.actorId, owner_actor_id: ports.ownerActorId, artifact_id: artifactId, version_uuid: record.version_uuid, version,
        artifact_type_id: DOCUMENT_ARTIFACT_TYPE, schema_version: IMPORTED_DOCUMENT_SCHEMA_VERSION,
        producer: ARTIFACT_PRODUCER,
        content: body.content,
        // The version’s created_at records the import time. Metadata is compared across independent imports.
        metadata: { source: document.source, source_id: document.source_id, source_url: document.source_url,
          title: document.title, ...(document.connection_id ? { connection_id: document.connection_id } : {}) },
        scope: "personal", supersedes_version: latest?.version ?? null,
        // An imported document keeps its file name and the type of the text it was read into (artifact-positioning A1).
        origin: { kind: "imported", file_name: filename ?? document.title },
        title: document.title, media_type: document.format === "file" ? document.original_file!.mime
          : document.format === "text" ? "text/plain" : "text/markdown",
      }, { beforeCommit: () => ports.signal?.throwIfAborted() });
      return { version_uuid: result.artifact.version_uuid, artifact_id: artifactId, version: result.artifact.version, title: result.artifact.title, reused: false,
        url: ports.routePrefix + artifactVersionPath(result.artifact), warnings, ...told() };
    } catch (error) {
      // Another import of the same content may have registered this very version meanwhile: what it names stays.
      if (put.length && !ports.artifacts.query.getArtifactVersion(ports.projectId, { version_uuid: record.version_uuid })) ports.assets.release(put);
      throw error;
    }
  });
}

const mediaType = /^(?:audio|video)\//iu;

async function readFileDocument(input: RawFields<ArtifactFileImport>, ports: Pick<ArtifactDocumentImportPorts, "readHtml" | "readFileText" | "offered">): Promise<{ document: ImportedArtifactDocument; pendingOriginal?: PendingOriginal }> {
  const filename = requiredFilename(input.filename);
  if (/[\\/\u0000-\u001f]/u.test(filename)) throw documentErrors.filename_invalid("Invalid document filename", { key: "workbench.native-folder-files.file-name-isnt-valid" });
  // Words and web pages (the text and HTML readers) become the version's own text. Any other file is kept as it is: its original
  // bytes and media type, no text read out of it (A3).
  const format = materialFormatOf(filename), type = format?.extractor, html = type === "html";
  const originalFields: RawOriginal | undefined = input.original_file && typeof input.original_file === "object" ? input.original_file : undefined;
  const originalType = originalFields?.mime;
  const media = mediaType.test(format?.mime ?? "") || (typeof originalType === "string" && mediaType.test(originalType));
  if ((type !== "text" && !html) || media) {
    const resolved = await originalFileOf(input.original_file, ports.offered);
    // The Host reads the text of what it can (PDF, DOCX); the original stays the snapshot, and its text is what agents find and read.
    // A file too big to hold in memory (over 2 GB) is still kept whole in the store; only its text is not read.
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
          source_id: input.source_id === undefined ? `${filename}:${"sha256" in original ? original.sha256 : digest(original.data_base64)}` : sourceId(input.source_id),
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
      // A filename is not a durable remote document ID. Different files with the same name remain separate snapshots.
      source_id: input.source_id === undefined ? `${filename}:${digest(originalFile && "data_base64" in originalFile ? originalFile.data_base64 : original)}` : sourceId(input.source_id),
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

/**
 * The original of an imported file: a safe name and a media type, with either its bytes (valid base64, at most the inline size) or,
 * without them, the file the Host was given for this import. That one stays inline up to the same size; above it, it is kept as its own
 * asset once `beforeSave` / abort checks pass, so a version's shape follows only from the original's size.
 */
async function originalFileOf(value: unknown, offered: OfferedOriginal | undefined): Promise<
  | { original: ArtifactOriginalFile; bytes: () => Promise<Buffer> }
  | { pending: PendingOriginal; bytes: () => Promise<Buffer> }
> {
  if (!value || typeof value !== "object") throw documentErrors.original_invalid("Invalid original file snapshot", { key: "common.error.invalid" });
  const file: RawOriginal = value;
  const name = requiredFilename(file.filename);
  if (/[\\/\u0000-\u001f]/u.test(name)) throw documentErrors.original_invalid("Invalid original filename", { key: "workbench.native-folder-files.file-name-isnt-valid" });
  const mime = requiredString(file.mime, () => documentErrors.input_invalid("Invalid original media type", { key: "common.error.invalid" }), 128).toLowerCase();
  if (!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/u.test(mime)) throw documentErrors.original_invalid("Invalid original media type", { key: "common.error.invalid" });
  const data = file.data_base64;
  if (data === undefined) {
    if (!offered) throw documentErrors.original_not_offered("Import lacks the original file", { key: "workbench.artifacts.error.original-missing" });
    if (offered.size_bytes <= ARTIFACT_ORIGINAL_INLINE_MAX_BYTES) {
      const bytes = await offered.read();
      return { original: { filename: name, mime, data_base64: bytes.toString("base64") }, bytes: async () => bytes };
    }
    return { pending: { filename: name, mime, offered }, bytes: () => offered.read() };
  }
  if (typeof data !== "string" || data.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/u.test(data)
    || Buffer.from(data, "base64").toString("base64") !== data) {
    throw new ActionError("artifacts.document.original_invalid", "Original file has invalid base64", {
      kind: "invalid", text_key: "common.error.invalid",
    });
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

/** A title the person typed, kept whole; a blank one means "name it for me", so the caller falls back to the file's own name. */
function givenTitle(value: unknown): string | null {
  return typeof value === "string" ? value.trim() || null : null;
}

function digest(text: string): string { return createHash("sha256").update(text).digest("hex"); }

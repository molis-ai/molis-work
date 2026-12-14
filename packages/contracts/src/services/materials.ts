import { defineErrorCodes, type ActionError } from "../platform/action-errors.js";
import type { PluginManifest } from "../platform/plugin-manifest.js";
import catalog from "./material-catalog.json" with { type: "json" };
import { CONVERSATION_ATTACHMENT_IMAGE_TYPES, type ConversationAttachment, type ConversationAttachmentContent, type ConversationAttachmentImageType, type MaterialCoverageStatus } from "./conversation-attachments.js";

export { CONVERSATION_ATTACHMENT_IMAGE_TYPES, type ConversationAttachment, type ConversationAttachmentContent, type ConversationAttachmentImageType, type MaterialCoverageStatus };

/** Host extraction consumes already-authorized bytes, never an arbitrary filesystem path. */
export interface MaterialSource { file_name: string; bytes: Uint8Array }
export interface MaterialLine { text: string; confidence: number | null }
export interface MaterialPage { number: number; text: string; method: string; confidence: number | null; lines?: MaterialLine[] }
export interface MaterialExtraction {
  text: string;
  title?: string;
  extractor: string;
  pages: MaterialPage[];
  /** Timed captions a public source publishes with its video (never a transcription made on this machine). */
  segments?: { start_seconds: number; end_seconds: number; text: string }[];
  coverage: {
    status: MaterialCoverageStatus;
    /** True when a configured page or text budget stopped extraction. */
    truncated?: boolean;
    processed_pages: number;
    total_pages: number;
    issues: string[];
  };
}
export interface MaterialLimits {
  maxBytes: number;
  maxCharacters: number;
  maxTextBytes: number;
  maxPages: number;
}
export interface MaterialExtractionOptions {
  signal?: AbortSignal;
  limits?: Partial<MaterialLimits>;
  /** 1-based first page of this PDF text-layer window (default 1). Does not apply to native OCR. */
  startPage?: number;
  timeoutMs?: number;
  textFormat?: "text" | "markdown";
  pdfMode?: "text" | "ocr";
  /** Explicit BCP 47 recognition languages, in order. Otherwise the native engine auto-detects, preferring the active UI language. */
  ocrLanguages?: readonly string[];
}
/** Source identity, saved originals, business conversions and citation rules remain with consumers. */
export type MaterialExtractor = (source: MaterialSource, options?: MaterialExtractionOptions) => Promise<MaterialExtraction>;

/**
 * The source reader's error codes, every one `material.source.<reason>`. The kind is the sort of failure; the Host's edges turn it into the
 * status (plugin SDK `actionHttpStatus`). A source that cannot be read answered 422 before, which has no kind, so it is a request that
 * cannot be done (400) unless the code says too large (413) or cancelled (499).
 */
export const materialSourceErrors = defineErrorCodes("material.source", {
  cancelled: "cancelled",
  dns_unavailable: "invalid",
  domain_not_allowed: "forbidden",
  interrupted: "invalid",
  invalid_encoding: "invalid",
  invalid_limit: "invalid",
  invalid_url: "invalid",
  private_address: "invalid",
  redirect_invalid: "invalid",
  redirect_limit: "invalid",
  restricted: "invalid",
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

/** A local proxy setting prevented dispatch. Readers can present the Host's remedy even across plugin boundaries. */
export function isMaterialProxyConfigurationError(error: unknown): boolean {
  const failure = error as { code?: unknown; details?: { reason?: unknown } } | null;
  return failure?.code === "material.source.unavailable" && failure.details?.reason === "proxy_configuration";
}

/** Read an explicitly authorized HTTP(S) page; the Host owns bounded transport and HTML extraction. */
export type MaterialWebsiteReader = (url: string, options?: { signal?: AbortSignal; beforeDispatch?(): void | Promise<void> }) => Promise<MaterialExtraction & { status?: number }>;

/** Transport form; the Host validates and decodes it before parsing. */
export interface MaterialUpload { file_name: string; data_base64: string }
export interface MaterialDocument {
  name: string;
  format: "markdown" | "html" | "text" | "csv";
  content: string;
  /** Semantic content has no stable page number; do not invent one for DOCX or archive entries. */
  coverage: Pick<MaterialExtraction["coverage"], "status" | "issues" | "truncated">;
}
export interface MaterialDocumentBatch { documents: MaterialDocument[]; warnings: string[] }
export interface MaterialDocumentOptions { signal?: AbortSignal; timeoutMs?: number }
export type MaterialDocumentReader = (sources: readonly MaterialSource[], options?: MaterialDocumentOptions) => Promise<MaterialDocumentBatch>;

/** The readable content and provenance of a fetched source; business conversions remain with the plugin. */
export interface MaterialSourceContent {
  text: string;
  title?: string;
  source_url: string;
  /** Actual status of the final HTTP response to the source URL. */
  status?: number;
  provider: string;
  extractor: string;
  coverage: MaterialExtraction["coverage"];
  pages?: MaterialExtraction["pages"];
  segments?: MaterialExtraction["segments"];
}

export type MaterialType = "text" | "data" | "html" | "pdf" | "image";
export type MaterialAttachmentClass = "document" | "unparsed_sheet" | "unparsed_office";
export interface MaterialFormat {
  readonly extensions: readonly string[];
  readonly extractor?: MaterialType;
  readonly mime?: string;
  readonly office?: string;
  readonly document?: MaterialDocument["format"] | "word" | "archive";
  readonly attachment?: MaterialAttachmentClass;
  readonly linked_media?: boolean;
  readonly editable_source?: boolean;
  readonly skip_onboarding?: boolean;
}

// R8 catalog data: suffixes, MIME types and reader capabilities describe supported file formats.
// Desktop embeds the same catalog to filter entries before reading bytes from a granted folder.
export const materialFormats = catalog.formats as readonly MaterialFormat[];
const byExtension = new Map(materialFormats.flatMap(format => format.extensions.map(ext => [ext, format] as const)));
export function materialFormatOf(fileName: string): MaterialFormat | undefined {
  const suffix = /(?<=[^/\\])\.[^./\\]+$/u.exec(fileName)?.[0]?.toLowerCase();
  return suffix ? byExtension.get(suffix) : undefined;
}

export function materialTypeOf(fileName: string): MaterialType | null {
  return materialFormatOf(fileName)?.extractor ?? null;
}

export const documentExtensions = materialFormats.filter(format => format.document).flatMap(format => format.extensions);

export type MaterialWalk = "material" | "workspace" | "mentions" | "linked";

// R8 catalog data: preserve the directory exclusions and the recognized hidden files of each reader.
export const materialFileRules = {
  directories: catalog.directories,
  hiddenFilesKept: catalog.hidden_files_kept,
  unreadable: materialFormats.filter(format => format.skip_onboarding).flatMap(format => format.extensions),
};

/** A capability listing, with the provider identity needed to disambiguate equal action IDs. */
export interface MaterialExtractorEntry {
  readonly plugin_uuid: string | null;
  readonly extractor: string;
  readonly extensions: readonly string[];
  readonly mime_types: readonly string[];
  readonly skip_directories: readonly string[];
  readonly skip_hidden_directories: boolean;
}

export interface MaterialExtractorQuery { path: string; mime_type?: string }

const hostReaders = new Map<string, { extensions: string[]; mime_types: Set<string> }>();
for (const format of materialFormats) {
  const readers = [format.extractor, format.office && "office", format.document && "documents"];
  for (const reader of readers) {
    if (!reader) continue;
    const entry = hostReaders.get(reader) ?? { extensions: [], mime_types: new Set<string>() };
    entry.extensions.push(...format.extensions);
    if (format.mime) entry.mime_types.add(format.mime);
    hostReaders.set(reader, entry);
  }
}

/** All readers in the caller's effective partition, optionally matched to one file. Overlapping declarations are kept. */
export function materialExtractors(manifests: readonly Pick<PluginManifest, "plugin_uuid" | "file_handlers">[], file?: MaterialExtractorQuery): MaterialExtractorEntry[] {
  const skip = materialFileRules.directories.filter(group => group.walks.includes("material")).flatMap(group => group.names);
  const readers: MaterialExtractorEntry[] = Array.from(hostReaders, ([extractor, format]) => ({
    plugin_uuid: null, extractor, extensions: [...format.extensions], mime_types: [...format.mime_types],
    skip_directories: skip, skip_hidden_directories: true,
  }));
  for (const manifest of manifests) for (const handler of manifest.file_handlers ?? []) {
    if (handler.extract_action) readers.push({
      plugin_uuid: manifest.plugin_uuid, extractor: handler.extract_action, extensions: [...handler.extensions ?? []],
      mime_types: [...handler.mime_types ?? []], skip_directories: [...handler.skip_directories ?? []], skip_hidden_directories: false,
    });
  }
  if (!file) return readers;
  const directories = file.path.split(/[\\/]/u), name = (directories.pop() ?? "").toLowerCase();
  const mime = file.mime_type?.split(";", 1)[0]?.trim().toLowerCase();
  return readers.filter(reader => {
    if (directories.some(dir => reader.plugin_uuid === null ? isSkippedFolder(dir) : reader.skip_directories.includes(dir))) return false;
    if (reader.extensions.some(ext => name.length > ext.length && name.endsWith(ext))) return true;
    // Host parsers dispatch by filename. Plugin file_handlers may independently opt into MIME matching.
    return reader.plugin_uuid !== null && !!mime
      && reader.mime_types.some(pattern => pattern.endsWith("/*") ? mime.startsWith(pattern.slice(0, -1)) : mime === pattern);
  });
}

export function isSkippedFolder(name: string, walk: MaterialWalk = "material"): boolean {
  if (walk !== "mentions" && name.startsWith(".")) return true;
  const key = walk === "material" ? name.toLowerCase() : name;
  return materialFileRules.directories.some(group => group.walks.includes(walk) && group.names.includes(key));
}

/**
 * Which files of a folder the person chose onboarding takes in (specs/onboarding-coverage §3.14, ONB-37). Not a list of the kinds it
 * may read: a file is taken unless it is under a folder that is never material (dependencies, build output, version control, any
 * hidden folder), it is a secret by its name, or it is a kind whose body cannot be read as text or parsed (images, media, archives,
 * programs, fonts, the office formats without a reader). Everything else, a stranger suffix or none at all, is read for what it holds;
 * the reader says why a file it takes turns out not to be text (`decodeMaterialText`), so nothing readable disappears unseen.
 *
 * The onboarding page embeds this function, isSkippedFolder and materialFileRules. The Host checks the selection with
 * the same rules. The desktop shell embeds the format catalog when walking a granted folder.
 */
export function contextFileSkip(path: string): "ignored" | "secret" | "unreadable" | null {
  const parts = path.split("/"), name = (parts.at(-1) ?? "").toLowerCase(), envTpl = /^\.env\.(example|sample|template)$/u.test(name);
  if (parts.slice(0, -1).some(part => isSkippedFolder(part))) return "ignored";
  const hiddenKept = materialFileRules.hiddenFilesKept;
  // R8 C-02/C-03: veto credential and private-key names before any file bytes enter onboarding.
  if ((!envTpl && /^\.env(\..+)?$/u.test(name)) || /\.(pem|key|p12|pfx|keystore|jks|tfvars)$/u.test(name) || /\.tfstate(\..+)?$/u.test(name)
    || /^(id_(rsa|ed25519|ecdsa|dsa)(\.pub)?|(credentials|service[-_]account|client_secret).*\.json|auth\.json|\.(npmrc|netrc|pypirc|pgpass)|secrets?\..+)$/u.test(name)) return "secret";
  if (!envTpl && name.startsWith(".") && !hiddenKept.some(kept => name === kept || name.startsWith(kept + "."))) return "ignored";
  const ext = /\.([a-z0-9]+)$/u.exec(name)?.[1] ?? "";
  return materialFileRules.unreadable.includes("." + ext) ? "unreadable" : null;
}

/**
 * Which rule name (`node_modules`, `.git`, `.DS_Store`, ...) caused `contextFileSkip` to return `"ignored"`.
 * Self-contained for the same reason as `contextFileSkip`: the onboarding page runs it as its source text.
 */
export function contextSkipRuleName(path: string): string {
  const parts = String(path || "").split("/");
  for (const part of parts.slice(0, -1)) {
    if (isSkippedFolder(part)) return part.startsWith(".") ? part : part.toLowerCase();
  }
  const last = parts.at(-1) ?? "";
  return last.startsWith(".") ? last : "";
}

/**
 * Whether a file at the top of a folder marks it as the root of code: a build or package file (ONB-44). Only a folder the person
 * chose themself (`custom`) and whose own top holds one is offered at adoption to a plugin that declares it takes a code folder
 * (batch12-design §7), and only when the person ticks it; Downloads, Documents and Desktop are never offered, however much code
 * they hold. Self-contained for the same
 * reason as `contextFileSkip`: the onboarding page runs it as its source text.
 */
export function codeRootFile(path: string): boolean {
  const roots = ["package.json", "cargo.toml", "go.mod", "pyproject.toml", "setup.py", "requirements.txt", "pom.xml", "build.gradle",
    "build.gradle.kts", "makefile", "cmakelists.txt", "package.swift", "gemfile", "composer.json", "deno.json", "mix.exs", "pubspec.yaml"];
  const name = path.toLowerCase();
  return !name.includes("/") && (roots.includes(name) || /\.(?:sln|csproj|fsproj)$/u.test(name));
}

/**
 * A file the person brings into a conversation (the assistant, Coding, a subagent's input; platform capability audit 2026-11-14 §6):
 * kept by the platform's material service as a material of its own, so it is read once, can be looked at again, and is still there
 * after a restart. The bytes never change: the subject id is `ca_` and their lowercase sha256, and the pin's `read_revision` is that sha256. It belongs to the
 * caller that attached it (its installation, and its project or the Home) and only that caller reads it back; the platform reads it
 * for that caller when a round shows it to the model. Nothing here is a 成果: an attachment never enters the 成果库.
 */
export const CONVERSATION_ATTACHMENT_SUBJECT_KIND = "conversation_attachment";
export const CONVERSATION_ATTACHMENT_LIMITS = {
  /** A picture: what the model providers take in one image. */
  image_bytes: 5 * 1024 * 1024,
  /** A document read for its text (PDF, Office, text, a picture's words). */
  document_bytes: 25 * 1024 * 1024,
  /** A name as the person sees it. */
  title_chars: 200,
} as const;

/** Pure JSON-serializable format tables derived from `material-catalog.json` for browser composer attachment preflight. */
export interface ConversationAttachmentFormats {
  readonly mime_by_extension: Readonly<Record<string, string>>;
  readonly shown_image_mimes: readonly ConversationAttachmentImageType[];
  readonly image_extensions: readonly string[];
  readonly document_extensions: readonly string[];
  readonly document_mimes: readonly string[];
  readonly unparsed_sheet_extensions: readonly string[];
  readonly unparsed_office_extensions: readonly string[];
  readonly text_extensions: readonly string[];
  readonly accept: string;
}

const bareSuffixes = (predicate: (format: MaterialFormat) => boolean): string[] =>
  materialFormats.filter(predicate).flatMap(format => format.extensions.map(ext => ext.slice(1).toLowerCase()));

const isTextualAttachmentFormat = (format: MaterialFormat): boolean =>
  format.extractor === "text" || format.extractor === "data" || format.extractor === "html" || format.editable_source === true;

// R8 catalog projection: single source of truth shared with the Workbench composer attachment preflight script.
export const CONVERSATION_ATTACHMENT_FORMATS: ConversationAttachmentFormats = (() => {
  const mime_by_extension: Record<string, string> = {};
  for (const format of materialFormats) {
    if (!format.mime) continue;
    for (const ext of format.extensions) mime_by_extension[ext.slice(1).toLowerCase()] = format.mime;
  }
  const shownImageSet = new Set<string>(CONVERSATION_ATTACHMENT_IMAGE_TYPES);
  const transcodableImages = materialFormats.filter(format => format.extractor === "image" && !!format.mime && !shownImageSet.has(format.mime));
  const documentFormats = materialFormats.filter(format => format.attachment === "document");
  const acceptTokens = new Set<string>([
    ...materialFormats.filter(isTextualAttachmentFormat).flatMap(format => format.extensions),
    ...documentFormats.flatMap(format => [...format.extensions, ...(format.mime ? [format.mime] : [])]),
    "text/*",
    ...CONVERSATION_ATTACHMENT_IMAGE_TYPES,
    ...transcodableImages.flatMap(format => [...format.extensions, ...(format.mime ? [format.mime] : [])]),
  ]);
  return {
    mime_by_extension,
    shown_image_mimes: [...CONVERSATION_ATTACHMENT_IMAGE_TYPES],
    image_extensions: bareSuffixes(format => Boolean(format.mime?.startsWith("image/"))),
    document_extensions: bareSuffixes(format => format.attachment === "document"),
    document_mimes: [...new Set(documentFormats.flatMap(format => (format.mime ? [format.mime] : [])))],
    unparsed_sheet_extensions: bareSuffixes(format => format.attachment === "unparsed_sheet"),
    unparsed_office_extensions: bareSuffixes(format => format.attachment === "unparsed_office"),
    text_extensions: bareSuffixes(isTextualAttachmentFormat),
    accept: [...acceptTokens].join(","),
  };
})();

/** How one caller reads back what it attached. */
export interface ConversationAttachmentRequest { signal?: AbortSignal; as: "text" | "image" }
/** A caller with an image-only entry can refuse other files before any extraction or write. */
export interface ConversationAttachmentUploadRequest { signal?: AbortSignal; expected_kind?: "image" }

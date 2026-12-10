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
  timeoutMs?: number;
  textFormat?: "text" | "markdown";
  pdfMode?: "text" | "ocr";
  /** Recognition languages are selected by the consuming feature; omission retains the Host defaults. */
  ocrLanguages?: readonly ("zh-Hans" | "zh-Hant" | "en-US" | "ja-JP")[];
}
/** Source identity, saved originals, business conversions and citation rules remain with consumers. */
export type MaterialExtractor = (source: MaterialSource, options?: MaterialExtractionOptions) => Promise<MaterialExtraction>;

/** Header naming the URL field of an authenticated workbench paste. It carries no caller identity. */
export const MATERIAL_PASTED_FIELD_HEADER = "x-molis-work-pasted-field";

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

/**
 * The kinds of file the Host's material extractor reads, by lowercase suffix with its dot: the one list (hardcoding-remediation P7).
 * Every reader and picker asks here (`materialTypeOf`) rather than keeping its own, so a kind the extractor learns is taken
 * everywhere at once. `text` is words as written (plain text, Markdown); `data` is text kept as written (a table, JSON, a log);
 * `html` is a web page read for its visible text; `pdf` is read by its text layer, recognized on this Mac when it has none;
 * `image` is recognized for its words on this Mac. Audio, video and anything else are kept as originals with no text read out.
 */
export function extractableMaterialTypes() {
  return {
    text: [".txt", ".md", ".markdown"],
    data: [".csv", ".json", ".log"],
    html: [".html", ".htm"],
    pdf: [".pdf"],
    image: [".png", ".jpg", ".jpeg", ".webp", ".heic", ".heif", ".tif", ".tiff", ".bmp", ".gif"],
  } as const;
}
export type MaterialType = keyof ReturnType<typeof extractableMaterialTypes>;

/** The kind of material a file is by its name's suffix (`extractableMaterialTypes`); null when the extractor does not read it. */
export function materialTypeOf(fileName: string): MaterialType | null {
  const suffix = /(?<=[^/\\])\.[^./\\]+$/u.exec(fileName)?.[0]?.toLowerCase() ?? "";
  const types: Readonly<Record<MaterialType, readonly string[]>> = extractableMaterialTypes();
  return (Object.keys(types) as MaterialType[]).find(type => types[type].includes(suffix)) ?? null;
}

/**
 * A folder that is never walked for material, wherever a folder is walked (onboarding, a knowledge import): any hidden folder, and
 * dependencies, build output and caches by these names, in any case. The one list (hardcoding-remediation P7). Self-contained for
 * the same reason as `contextFileSkip`: the onboarding page runs it as its source text.
 */
export function isSkippedFolder(name: string): boolean {
  const skipped = ["node_modules", "vendor", "dist", "build", "target", "out", "coverage", "__pycache__", "venv", "pods", "carthage"];
  return name.startsWith(".") || skipped.includes(name.toLowerCase());
}

/**
 * Which files of a folder the person chose onboarding takes in (specs/onboarding-coverage §3.14, ONB-37). Not a list of the kinds it
 * may read: a file is taken unless it is under a folder that is never material (dependencies, build output, version control, any
 * hidden folder), it is a secret by its name, or it is a kind whose body cannot be read as text or parsed (images, media, archives,
 * programs, fonts, the office formats without a reader). Everything else, a stranger suffix or none at all, is read for what it holds;
 * the reader says why a file it takes turns out not to be text (`decodeMaterialText`), so nothing readable disappears unseen.
 *
 * Self-contained on purpose, but for `isSkippedFolder`: the onboarding page runs this same function as its source text (beside
 * `isSkippedFolder`), and the Host checks the selection with it, so the page and the Host never keep two lists (as `platform/loopback` is the one test of a local address). The desktop
 * shell walks a granted folder natively with its own copy (`apps/desktop/adapters/tauri/src/context_directory_files.rs`), held to
 * the same cases by its test `file_rule_matches_the_hosts`.
 */
export function contextFileSkip(path: string): "ignored" | "secret" | "unreadable" | null {
  const parts = path.split("/"), name = (parts.at(-1) ?? "").toLowerCase(), envTpl = /^\.env\.(example|sample|template)$/u.test(name);
  if (parts.slice(0, -1).some(isSkippedFolder)) return "ignored";
  const hiddenKept = [".gitignore", ".gitattributes", ".editorconfig", ".dockerignore", ".prettierrc", ".eslintrc", ".nvmrc", ".node-version", ".tool-versions"];
  if ((!envTpl && /^\.env(\..+)?$/u.test(name)) || /\.(pem|key|p12|pfx|keystore|jks|tfvars)$/u.test(name) || /\.tfstate(\..+)?$/u.test(name)
    || /^(id_(rsa|ed25519|ecdsa|dsa)(\.pub)?|(credentials|service[-_]account|client_secret).*\.json|auth\.json|\.(npmrc|netrc|pypirc|pgpass)|secrets?\..+)$/u.test(name)) return "secret";
  if (!envTpl && name.startsWith(".") && !hiddenKept.some(kept => name === kept || name.startsWith(kept + "."))) return "ignored";
  const ext = /\.([a-z0-9]+)$/u.exec(name)?.[1] ?? "";
  const bin = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff", "heic", "heif", "ico", "icns", "psd", "sketch", "fig", "mp3", "wav", "m4a", "aac", "aiff", "aif", "flac", "ogg", "mp4", "mov", "m4v", "webm", "avi", "mkv", "zip", "gz", "tgz", "bz2", "xz", "7z", "rar", "tar", "dmg", "pkg", "iso", "jar", "war", "exe", "dll", "so", "dylib", "a", "o", "obj", "class", "pyc", "wasm", "bin", "dat", "db", "sqlite", "sqlite3", "woff", "woff2", "ttf", "otf", "eot", "doc", "xls", "ppt", "numbers", "pages"];
  return bin.includes(ext) ? "unreadable" : null;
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
  /** Materials one Send carries beside its words (files, pictures, picks and passages together). */
  round_materials: 20,
  /** All the text one Send's materials give the model together, in UTF-16 units (a pick is read by its owner and not counted). */
  round_text_chars: 100_000,
  /** The most of one file's text a round is given, in UTF-16 units: a longer one brings its beginning and says so. */
  material_text_chars: 60_000,
  /** A picture: what the model providers take in one image. */
  image_bytes: 5 * 1024 * 1024,
  /** A document read for its text (PDF, Office, text, a picture's words). */
  document_bytes: 25 * 1024 * 1024,
  /** The most of a document's text that is read out and kept with the attachment. */
  text_chars: 200_000,
  /** A name as the person sees it. */
  title_chars: 200,
} as const;

/** How one caller reads back what it attached. */
export interface ConversationAttachmentRequest { signal?: AbortSignal; as: "text" | "image" }
/** A caller with an image-only entry can refuse other files before any extraction or write. */
export interface ConversationAttachmentUploadRequest { signal?: AbortSignal; expected_kind?: "image" }

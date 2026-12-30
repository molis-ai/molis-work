import { fileText } from "@molis-ai/molis-work-plugin-sdk/file-text";
import { bindFileEntriesHandler, bindSearchEntriesHandler, createActionDefinition, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import {
  ActionError, bindActionHandler, defineFileContentAction, defineFileEntriesAction, defineSearchEntriesAction, defineSubjectContextAction,
  fileContentOf, searchRevisionOf, searchText, SUBJECT_CONTEXT_INPUT_SCHEMA, SUBJECT_CONTEXT_OUTPUT_SCHEMA,
  type ActionCallContext, type ActionDefinition, type ActionHandlerBinding, type ActionSubjectContext,
  type ExactActionReference, type InferActionInput, type SearchEntry, type SubjectContextRequest,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import { materialFormatOf, type MaterialExtractor } from "@molis-ai/molis-work-contracts/services/materials";
import { SEARCH_PROVIDER_ID, searchActions } from "@molis-ai/molis-work-contracts/services/search";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { clipLabel } from "../action-schema.js";
import { SHELF_PLUGIN_ID, type ShelfItemRecord, type ShelfSnapshot, type ShelfSlide, type ShelfTextMaterial } from "../contract.js";
import { sha256 } from "../copy-tree.js";
import { isShelfFailure, shelfErrors } from "../index.js";
import { mimeFor } from "../item-names.js";
import { partialReason } from "../material-use.js";
import { itemWords, readerName } from "../readable.js";

const CLIPBOARD_SEARCH_PARENTS = new Set<string>([
  searchActions.open.capability_id,
  searchActions.query.capability_id,
  searchActions.rebuild.capability_id,
]);

function isAllowedParent(parent: unknown, allowed: (capabilityId: string) => boolean): boolean {
  if (parent === undefined) return true;
  if (!parent || typeof parent !== "object") return false;
  const candidate = parent as Partial<ExactActionReference>;
  return candidate.provider_id === SEARCH_PROVIDER_ID && typeof candidate.capability_id === "string" && allowed(candidate.capability_id);
}

function isDirectCallerWithParent(caller: ActionCallContext, allowed: (capabilityId: string) => boolean): boolean {
  return caller.audience === "user"
    && isDirectHuman(caller)
    && !caller.calling_plugin_uuid
    && isAllowedParent("parent_action" in caller ? caller.parent_action : undefined, allowed)
    && !("enclosing_plugins" in caller && Array.isArray(caller.enclosing_plugins) && caller.enclosing_plugins.length > 0);
}

/** Only a person acting directly (or via trusted `system.search` `search.open`) may read sensitive Shelf copies (C-03). */
export const isDirectShelfHuman = (caller: ActionCallContext): boolean =>
  isDirectCallerWithParent(caller, (capabilityId) => capabilityId === searchActions.open.capability_id);

/** Narrower clipboard-search check (C-03): also permits owner-scoped `search.query` and `search.rebuild` parents. */
const isShelfClipboardSearchCaller = (caller: ActionCallContext): boolean =>
  isDirectCallerWithParent(caller, (capabilityId) => CLIPBOARD_SEARCH_PARENTS.has(capabilityId));

export function assertSensitiveReadable(item: ShelfItemRecord | undefined, caller: ActionCallContext): void {
  if (item?.sensitive && !isDirectShelfHuman(caller)) {
    throw shelfErrors.forbidden("Only the owner can read sensitive material", { key: "shelf.error.sensitive-read" }, { floor: "C-03" });
  }
}

/** Read full current bytes, never the shortened preview or original import hash. */
export function shelfTextMaterial(file: { item: ShelfItemRecord; bytes: Buffer }) {
  const { item, bytes } = file;
  if (item.hidden || item.status !== "done" || !item.relative_path) throw shelfErrors.invalid("Material removed or has no readable content", { key: "shelf.error.material-unreadable" });
  if (!itemWords(item)) {
    // An archive or a film has no text the Shelf could extract: it is not told to.
    const format = materialFormatOf(readerName(item));
    throw shelfErrors.not_text("Project material needs an extracted text copy", { key: format?.extractor || format?.office ? "shelf.error.extract-first" : "shelf.error.convert-to-text" });
  }
  const text = fileText(bytes);
  if (text === null) throw shelfErrors.not_text("Material is not text", { key: "shelf.error.convert-to-text" });
  const payload: ShelfTextMaterial = {
    title: item.name,
    text,
    content_hash: sha256(bytes),
    source: { item_id: item.item_id, kind: item.kind, group: item.group, source_item_ids: [...item.source_item_ids], job_id: item.job_id, ...(item.artifact_source ? { artifact: structuredClone(item.artifact_source) } : {}) },
  };
  return { payload, fingerprint: sha256(JSON.stringify(payload)) };
}

const ACTION_TEXT = {
  "search-entries": ["shelf.action.search-entries.title", "shelf.action.search-entries.description"],
  "clipboard-search-entries": ["shelf.action.clipboard-search-entries.title", "shelf.action.clipboard-search-entries.description"],
  "subject-read": ["shelf.action.subject-read.title", "shelf.action.subject-read.description"],
  "documents-read": ["shelf.action.documents-read.title", "shelf.action.documents-read.description"],
  "files-entries": ["shelf.action.files-entries.title", "shelf.action.files-entries.description"],
  "files-content": ["shelf.action.files-content.title", "shelf.action.files-content.description"],
} as const;

const withActionText = <I, O>(definition: ActionDefinition<I, O>, slug: keyof typeof ACTION_TEXT): ActionDefinition<I, O> => ({
  ...definition,
  action: {
    ...definition.action,
    title_text: { key: ACTION_TEXT[slug][0] },
    description_text: { key: ACTION_TEXT[slug][1] },
  },
});

const entries = defineSearchEntriesAction("shelf.search.entries",
  [{ kind: "shelf_item", title: "Shelf material", title_text: { key: "shelf.search.item-kind" }, surface: SHELF_PLUGIN_ID }], "Shelf materials", ["shelf:read"], "home", ["user", "agent", "workflow", "mcp"]);
export const shelfSearchEntriesAction = withActionText({ ...entries, action: { ...entries.action, space: "home" as const } }, "search-entries");
export const shelfClipboardSearchEntriesAction = withActionText(defineSearchEntriesAction("shelf.clipboard.search.entries",
  [{ kind: "shelf_clip", title: "Clipboard", title_text: { key: "shelf.search.clipboard" }, surface: SHELF_PLUGIN_ID }], "clipboard history", ["shelf:read"], "home", ["user"]), "clipboard-search-entries");

const sharedRead = { execution: { cost: "none" }, audiences: ["user", "workflow", "agent", "mcp"], space: "home" } as const;
const reader = defineSubjectContextAction("shelf.subject.read", "shelf_item", "Shelf material", ["shelf:read"], "home");
export const shelfSubjectAction = withActionText({ ...reader, action: { ...reader.action, ...sharedRead } }, "subject-read");

const documentInput = { ...SUBJECT_CONTEXT_INPUT_SCHEMA, properties: { ...SUBJECT_CONTEXT_INPUT_SCHEMA.properties,
  slide: { type: "integer", minimum: 1, description: "One slide to preview in the personal Shelf view, starting at 1." },
} } as const;
type DocumentPage = ActionSubjectContext & { slide?: ShelfSlide };
const documentOutput = { ...SUBJECT_CONTEXT_OUTPUT_SCHEMA, properties: { ...SUBJECT_CONTEXT_OUTPUT_SCHEMA.properties,
  slide: { type: "object", required: ["number", "total"], properties: {
    number: { type: "integer" }, total: { type: "integer" },
    preview: { type: "object", required: ["mime", "base64"], properties: { mime: { enum: ["image/jpeg", "image/png"] }, base64: { type: "string" } } },
  } },
} };
// Reuse the page schemas without registering a second default subject reader for shelf_item.
export const shelfDocumentsReadAction = withActionText(createActionDefinition<InferActionInput<typeof documentInput>, DocumentPage>("shelf.documents.read", "query", {
  ...sharedRead, scope: "home", scheduling: "concurrent", subject_kinds: ["shelf_item"], permissions: ["shelf:read", "materials:read"],
  title: "Read Shelf document text", description: "Extract text from a PDF, Office file or other document saved on the Shelf, with optional paging.",
  input_schema: documentInput, output_schema: documentOutput,
}), "documents-read");

type ReadShelfFile = (itemId: string) => { item: ShelfItemRecord; bytes: Buffer };
type OpenShelfFile = import("../service.js").ShelfService["openFile"];
type DocumentRead = { openFile: OpenShelfFile; extract?: MaterialExtractor; signal?: AbortSignal; slide?: number };

function textCopyMedia(kind: ShelfItemRecord["kind"]) {
  if (kind === "markdown") return "text/markdown";
  if (kind === "text" || kind === "url" || kind === "website") return "text/plain";
  return undefined;
}

function shelfMedia(item: ShelfItemRecord) {
  const mime = textCopyMedia(item.kind) ?? mimeFor(item.kind, item.name, item.mime);
  return /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(mime) ? mime : "application/octet-stream";
}

async function subjectText(item: ShelfItemRecord, readFile: ReadShelfFile, documents?: DocumentRead): Promise<{ text: string; truncated?: boolean; slide?: ShelfSlide }> {
  const plain = textCopyMedia(item.kind) !== undefined;
  const format = materialFormatOf(item.name);
  const image = item.kind === "image" || shelfMedia(item).startsWith("image/") || (!plain && format?.extractor === "image");
  if (item.reference_only || item.kind === "folder" || image) return { text: item.preview_text ?? "" };
  if (!item.relative_path && item.status === "failed") return { text: "" };
  if (!plain && item.kind !== "pdf" && !format?.extractor && !format?.office) {
    return { text: tryUiText("shelf.subject.unsupported") ?? "Unable to read text: this file format is not supported." };
  }
  if (!plain && !documents) {
    return { text: tryUiText("shelf.subject.document") ?? "This is a document. Use shelf.documents.read to read its full text." };
  }
  let copy: ReturnType<ReadShelfFile | OpenShelfFile> | undefined;
  try {
    if (item.relative_path) copy = !plain && documents ? documents.openFile(item.item_id) : readFile(item.item_id);
  } catch (error) {
    if (!isShelfFailure(error) || error.code !== "shelf.missing_output") throw error;
  }
  if (!copy) {
    if (!plain) return { text: tryUiText("shelf.subject.document-missing") ?? "Unable to read text: the Shelf copy is missing." };
    const missing = tryUiText("shelf.subject.copy-missing") ?? "The copy file is missing. Showing the saved preview instead.";
    return { text: [missing, item.preview_text].filter(Boolean).join("\n"), truncated: true };
  }
  if (copy.item.sensitive || copy.item.reference_only) return { text: "" };
  if ("bytes" in copy) return { text: fileText(copy.bytes) ?? (tryUiText("shelf.error.convert-to-text") ?? "") };
  if (!documents?.extract) return { text: tryUiText("shelf.subject.unavailable") ?? "Unable to read text: extraction service is unavailable." };
  const { extract, signal } = documents;
  signal?.throwIfAborted();
  try {
    const slide = format?.office === "pptx" ? documents.slide : undefined;
    const extracted = await extract({ file_name: readerName(item), blob: copy.blob }, {
      signal, limits: { maxBytes: copy.blob.info.size }, ...(slide && { slidePreview: true, startPage: slide }),
    });
    signal?.throwIfAborted();
    const { text, coverage } = extracted;
    if (slide && extracted.extractor === "pptx-slide") {
      const preview = extracted.pages[0]?.preview;
      return { text, truncated: coverage.truncated, slide: { number: slide, total: coverage.total_pages, ...(preview && { preview }) } };
    }
    const truncated = coverage.truncated === true || coverage.processed_pages < coverage.total_pages || (coverage.status === "partial" && partialReason(extracted) !== undefined);
    return { text: text.trim() ? text : tryUiText("shelf.subject.no-text") ?? "Unable to read text: no extractable text found in this file.", truncated };
  } catch (error) {
    signal?.throwIfAborted();
    // S-39: cancellation and lost authority must escape the reader. Never expose raw parser diagnostics or paths.
    if (error instanceof ActionError && !error.code.startsWith("material.")) throw error;
    if (error instanceof ActionError && error.code === "material.locked_pdf") {
      return { text: tryUiText("shelf.subject.locked-pdf") ?? "Unable to read text: this PDF is password-protected." };
    }
    if (error instanceof ActionError && error.code === "material.locked_office") {
      return { text: tryUiText("shelf.subject.locked-office") ?? "Unable to read text: this file is password-protected or locked." };
    }
    if (error instanceof ActionError && error.code === "material.office_too_old") {
      return { text: tryUiText("shelf.subject.office-too-old") ?? "Unable to read text: this file uses an older pre-Office 97 format." };
    }
    return { text: tryUiText("shelf.subject.extraction-failed") ?? "Unable to read text: failed to parse this copy." };
  }
}

async function shelfSubjectContext(snapshot: ShelfSnapshot, request: SubjectContextRequest, caller: ActionCallContext, readFile: ReadShelfFile, documents?: DocumentRead): Promise<DocumentPage> {
  const id = request.subject_id;
  const item = [...snapshot.materials, ...snapshot.results].find(entry => entry.item_id === id);
  if (!item) throw shelfErrors.not_found("Shelf item not found", { key: "shelf.snapshot.this-material-is-no-longer" });
  assertSensitiveReadable(item, caller);
  const { text, truncated = false, slide } = item.sensitive ? { text: "" } : await subjectText(item, readFile, documents);
  const content = item.sensitive ? "" : [text, item.failure_reason].filter(Boolean).join("\n");
  const result = subjectContextPage({
    subject: { kind: "shelf_item", id },
    revision: searchRevisionOf([item.status, item.name, content]),
    title: item.name,
    content,
    truncated,
    open: { surface: SHELF_PLUGIN_ID, id },
  }, request, caller);
  return slide ? { ...result, slide } : result;
}

function shelfSearchEntries(snapshot: ShelfSnapshot, caller: ActionCallContext): SearchEntry[] {
  const human = isDirectShelfHuman(caller);
  return [...snapshot.materials, ...snapshot.results]
    .filter(item => !item.hidden && (!item.sensitive || human))
    .map((item): SearchEntry => {
      const summary = item.sensitive ? "" : searchText([item.preview_text, item.failure_reason].filter(Boolean).join("\n"), 4000);
      return {
        subject: { kind: "shelf_item", id: item.item_id },
        revision: searchRevisionOf([item.status, item.name, summary]),
        title: item.name,
        summary,
        updated_at: item.created_at,
        content: "summary",
        open: { surface: SHELF_PLUGIN_ID, id: item.item_id },
      };
    });
}

function shelfClipboardSearchEntries(snapshot: ShelfSnapshot, caller: ActionCallContext): SearchEntry[] {
  if (!isShelfClipboardSearchCaller(caller)) {
    throw shelfErrors.forbidden("Only the owner can search clipboard history", { key: "shelf.error.sensitive-read" }, { floor: "C-03" });
  }
  const untitled = tryUiText("shelf.search.clipboard") ?? "Clipboard";
  return snapshot.clipboard.map((clip): SearchEntry => ({
    subject: { kind: "shelf_clip", id: clip.clip_id },
    revision: clip.fingerprint,
    title: clipLabel(clip) || untitled,
    summary: searchText(clip.body, 4000),
    updated_at: clip.created_at,
    content: "summary",
    open: { surface: SHELF_PLUGIN_ID, id: clip.clip_id },
  }));
}

const shelfFileKinds = [{ kind: "shelf_item", title: "Shelf material", surface: SHELF_PLUGIN_ID }];
export const shelfFileEntriesAction = withActionText(defineFileEntriesAction("shelf.files.entries", shelfFileKinds, "Shelf", ["shelf:read"], "home"), "files-entries");
export const shelfFileContentAction = withActionText(defineFileContentAction("shelf.files.content", shelfFileKinds, "Shelf", ["shelf:read", "materials:read"], "home"), "files-content");

const canPage = (item: ShelfItemRecord, caller: ActionCallContext) =>
  isDirectShelfHuman(caller) && caller.permissions.includes("materials:read") && !item.sensitive && materialFormatOf(item.name)?.office === "pptx";

function shelfFileEntries(snapshot: ShelfSnapshot, caller: ActionCallContext) {
  const human = isDirectShelfHuman(caller);
  const resultFolder = tryUiText("shelf.board-specimens.results") ?? "Results";
  const materialFolder = tryUiText("shelf.board-specimens.materials") ?? "Materials";
  return [...snapshot.materials, ...snapshot.results]
    .filter(item => !item.hidden && !item.reference_only && (!item.sensitive || human) && item.kind !== "folder" && item.status !== "failed")
    .map(item => ({
      subject: { kind: "shelf_item", id: item.item_id },
      revision: searchRevisionOf([item.status, item.name, item.origin_hash, item.relative_path]),
      title: item.name,
      ...(canPage(item, caller) && { paged: true as const }),
      folder: [item.group === "result" ? resultFolder : materialFolder],
      media_type: shelfMedia(item),
      size: item.size_bytes || null,
      updated_at: item.created_at,
      open: { surface: SHELF_PLUGIN_ID, id: item.item_id },
    }));
}

export function createShelfSearchHandlers(snapshot: () => ShelfSnapshot | Promise<ShelfSnapshot>, readFile: ReadShelfFile, openFile: OpenShelfFile, extract?: MaterialExtractor): ActionHandlerBinding[] {
  return [
    bindActionHandler(shelfSubjectAction, async (input, caller) => shelfSubjectContext(await snapshot(), input, caller, readFile)),
    bindActionHandler(shelfDocumentsReadAction, async (input, caller) => shelfSubjectContext(await snapshot(), input, caller, readFile, {
      openFile, extract, signal: caller.signal, slide: isDirectShelfHuman(caller) ? input.slide : undefined,
    })),
    bindSearchEntriesHandler(shelfSearchEntriesAction, async caller => shelfSearchEntries(await snapshot(), caller)),
    bindSearchEntriesHandler(shelfClipboardSearchEntriesAction, async caller => shelfClipboardSearchEntries(await snapshot(), caller)),
    bindFileEntriesHandler(shelfFileEntriesAction, async caller => shelfFileEntries(await snapshot(), caller)),
    bindActionHandler(shelfFileContentAction, async ({ subject, name_only, preview_page }, caller) => {
      const current = await snapshot();
      const item = [...current.materials, ...current.results].find(entry => entry.item_id === subject.id);
      if (!item) throw shelfErrors.not_found("Shelf item not found", { key: "shelf.snapshot.this-material-is-no-longer" });
      assertSensitiveReadable(item, caller);
      if (name_only) {
        return { ...fileContentOf({ subject, revision: searchRevisionOf([item.status, item.name, item.origin_hash, item.relative_path]), title: item.name, media_type: shelfMedia(item), text: "" }),
          sensitive: item.sensitive === true };
      }
      if (item.kind === "folder") throw shelfErrors.invalid_file("A folder is not one file", { key: "shelf.error.folder-not-file", args: { name: item.name } });
      if (item.reference_only) throw shelfErrors.missing_output("Reference-only item has no local copy", { key: "shelf.error.reference-only" });
      const media = shelfMedia(item), revision = searchRevisionOf([item.status, item.name, item.origin_hash, item.relative_path]);
      if (preview_page && canPage(item, caller)) {
        const { slide, text, truncated } = await subjectText(item, readFile, { openFile, extract, signal: caller.signal, slide: preview_page });
        if (slide) return {
          ...fileContentOf({ subject, revision, title: item.name, media_type: media, text }),
          truncated: !!truncated, page: slide, sensitive: false,
        };
      }
      const { bytes } = readFile(item.item_id), page = item.kind === "url" || item.kind === "website";
      const file = { subject, revision, title: item.name, media_type: page && !media.startsWith("text/") ? "text/plain" : media };
      const text = page || media.startsWith("text/") ? fileText(bytes) : null;
      return { ...fileContentOf(text === null ? { ...file, bytes: new Uint8Array(bytes) } : { ...file, text }),
        sensitive: item.sensitive === true };
    }),
  ];
}

import { SHELF_PLUGIN_ID } from "../contract.js";
import { bindFileEntriesHandler, bindSearchEntriesHandler, createActionDefinition, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import {
  ActionError, bindActionHandler, defineFileContentAction, defineFileEntriesAction, defineSearchEntriesAction, defineSubjectContextAction,
  fileContentOf, searchRevisionOf, searchText, SUBJECT_CONTEXT_INPUT_SCHEMA, SUBJECT_CONTEXT_OUTPUT_SCHEMA,
  type ActionCallContext, type ActionDefinition, type ActionHandlerBinding, type ActionSubjectContext, type InferActionInput, type SearchEntry, type SubjectContextRequest,
} from "@molis-ai/molis-work-contracts/platform/actions";
import { materialFormatOf, type MaterialExtractor } from "@molis-ai/molis-work-contracts/services/materials";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ShelfItemRecord, ShelfSnapshot } from "../contract.js";
import { clipLabel } from "../clip-label.js";
import { isShelfFailure, shelfErrors } from "../index.js";
import { isDirectShelfHuman, isShelfClipboardSearchCaller } from "./direct-human.js";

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

/**
 * Shelf's part in the system search. Original files stay on the shelf; only text the shelf already shows is indexed.
 * Materials reach as far as `shelf.items.read` does (no plugins: the shelf is the person's Home-wide store, not a space's). Clipboard history stays with the local person, like every other
 * clipboard action, so it is its own source open to `user` only: no Agent, workflow or external client finds it.
 */
const entries = defineSearchEntriesAction("shelf.search.entries", 
  [{ kind: "shelf_item", title: "置物架材料", surface: SHELF_PLUGIN_ID }], "Shelf materials", ["shelf:read"], "home", ["user", "agent", "workflow", "mcp"]);
export const shelfSearchEntriesAction = withActionText({ ...entries, action: { ...entries.action, space: "home" as const } }, "search-entries");
export const shelfClipboardSearchEntriesAction = withActionText(defineSearchEntriesAction("shelf.clipboard.search.entries", 
  [{ kind: "shelf_clip", title: "剪贴板", surface: SHELF_PLUGIN_ID }], "clipboard history", ["shelf:read"], "home", ["user"]), "clipboard-search-entries");

const sharedRead = { execution: { cost: "none" }, audiences: ["user", "workflow", "agent", "mcp"], space: "home" } as const;
const reader = defineSubjectContextAction("shelf.subject.read", "shelf_item", "Shelf material", ["shelf:read"], "home");
export const shelfSubjectAction = withActionText(
  { ...reader, action: { ...reader.action, ...sharedRead } },
  "subject-read",
);

// Reuse the page schemas without registering a second default subject reader for shelf_item.
export const shelfDocumentsReadAction = withActionText(createActionDefinition<InferActionInput<typeof SUBJECT_CONTEXT_INPUT_SCHEMA>, ActionSubjectContext>("shelf.documents.read", "query", {
  ...sharedRead, scope: "home", scheduling: "concurrent", subject_kinds: ["shelf_item"], permissions: ["shelf:read", "materials:read"],
  title: "读取置物架文档正文", description: "Extract text from a PDF, Office file or other document saved on the Shelf, with optional paging.",
  input_schema: SUBJECT_CONTEXT_INPUT_SCHEMA, output_schema: SUBJECT_CONTEXT_OUTPUT_SCHEMA,
}), "documents-read");

type ReadShelfFile = (itemId: string) => { item: ShelfItemRecord; bytes: Buffer };
type DocumentRead = { extract?: MaterialExtractor; signal?: AbortSignal };

// An uploaded MIME type can disagree with Shelf's classification, e.g. a PDF labeled text/plain.
function textCopyMedia(kind: ShelfItemRecord["kind"]) {
  if (kind === "markdown") return "text/markdown";
  if (kind === "text" || kind === "url" || kind === "website") return "text/plain";
  return undefined;
}

async function subjectText(item: ShelfItemRecord, readFile: ReadShelfFile, documents?: DocumentRead): Promise<{ text: string; truncated?: boolean }> {
  const plain = textCopyMedia(item.kind) !== undefined;
  const format = materialFormatOf(item.name);
  const image = item.kind === "image" || shelfMedia(item).startsWith("image/") || (!plain && format?.extractor === "image");
  if (item.reference_only || item.kind === "folder" || image) {
    return { text: item.preview_text ?? "" };
  }
  if (!item.relative_path && item.status === "failed") return { text: "" };
  if (!plain && item.kind !== "pdf" && !format?.extractor && !format?.office) {
    return { text: tryUiText("shelf.subject.unsupported") ?? "无法读取文字：不支持这种文件格式。" };
  }
  if (!plain && !documents) {
    return { text: tryUiText("shelf.subject.document") ?? "这是一份文档。请用 shelf.documents.read 读取正文。" };
  }
  let copy: ReturnType<ReadShelfFile> | undefined;
  try {
    if (item.relative_path) copy = readFile(item.item_id);
  } catch (error) {
    if (!isShelfFailure(error) || error.code !== "shelf.missing_output") throw error;
  }
  if (!copy) {
    if (!plain) return { text: tryUiText("shelf.subject.document-missing") ?? "无法读取文字：置物架副本已丢失。" };
    const missing = tryUiText("shelf.subject.copy-missing") ?? "副本文件已丢失，以下是保存的预览。";
    return { text: [missing, item.preview_text].filter(Boolean).join("\n"), truncated: true };
  }
  if (copy.item.sensitive || copy.item.reference_only) return { text: "" };
  if (plain) return { text: copy.bytes.toString("utf8") };
  if (!documents?.extract) return { text: tryUiText("shelf.subject.unavailable") ?? "无法读取文字：提取服务不可用。" };
  const { extract, signal } = documents;
  // Shelf also recognizes PDFs by MIME. The Host dispatches by filename.
  const file_name = item.kind === "pdf" && format?.extractor !== "pdf" ? "source.pdf" : item.name;
  signal?.throwIfAborted();
  try {
    // The authorized copy already fits Shelf's byte buffer. Leave text and page budgets to the reader.
    const { text, coverage } = await extract({ file_name, bytes: copy.bytes }, { signal, limits: { maxBytes: copy.bytes.byteLength } });
    signal?.throwIfAborted();
    const truncated = coverage.truncated === true || coverage.processed_pages < coverage.total_pages || coverage.status === "partial";
    return { text: text.trim() ? text : tryUiText("shelf.subject.no-text") ?? "无法读取文字：文件中没有可提取的文字。", truncated };
  } catch (error) {
    signal?.throwIfAborted();
    // S-39: cancellation and lost authority must escape the reader. Never expose raw parser diagnostics or paths.
    if (error instanceof ActionError && (!error.code.startsWith("material.") || error.code === "material.cancelled")) throw error;
    if (error instanceof ActionError && error.code === "material.locked_pdf") {
      return { text: tryUiText("shelf.subject.locked-pdf") ?? "无法读取文字：PDF 已加密。" };
    }
    return { text: tryUiText("shelf.subject.extraction-failed") ?? "无法读取文字：提取器未能解析这份副本。" };
  }
}

async function shelfSubjectContext(snapshot: ShelfSnapshot, request: SubjectContextRequest, caller: ActionCallContext, readFile: ReadShelfFile, documents?: DocumentRead): Promise<ActionSubjectContext> {
  const id = request.subject_id;
  const item = [...snapshot.materials, ...snapshot.results].find(entry => entry.item_id === id);
  if (!item) throw shelfErrors.not_found("Shelf item not found", { key: "shelf.snapshot.this-material-is-no-longer" });
  if (item.sensitive && !isDirectShelfHuman(caller)) {
    throw shelfErrors.forbidden("Only the owner can read sensitive material", { key: "workbench.shelf.error.sensitive-read" }, { floor: "C-03" });
  }
  const { text, truncated = false } = item.sensitive ? { text: "" } : await subjectText(item, readFile, documents);
  const content = item.sensitive ? "" : [text, item.failure_reason].filter(Boolean).join("\n");
  return subjectContextPage({ subject: { kind: "shelf_item", id }, revision: searchRevisionOf([item.status, item.name, content]), title: item.name, content, truncated,
    open: { surface: SHELF_PLUGIN_ID, id } }, request, caller);
}

function shelfSearchEntries(snapshot: ShelfSnapshot, caller: ActionCallContext): SearchEntry[] {
  const human = isDirectShelfHuman(caller);
  return [...snapshot.materials, ...snapshot.results]
    .filter(item => !item.hidden && (!item.sensitive || human))
    .map((item): SearchEntry => {
      const summary = item.sensitive ? "" : searchText([item.preview_text, item.failure_reason].filter(Boolean).join("\n"), 4000);
      return { subject: { kind: "shelf_item", id: item.item_id }, revision: searchRevisionOf([item.status, item.name, summary]), title: item.name, summary,
        updated_at: item.created_at, content: "summary", open: { surface: SHELF_PLUGIN_ID, id: item.item_id } };
    });
}

function shelfClipboardSearchEntries(snapshot: ShelfSnapshot, caller: ActionCallContext): SearchEntry[] {
  if (!isShelfClipboardSearchCaller(caller)) {
    throw shelfErrors.forbidden("Only the owner can search clipboard history", { key: "workbench.shelf.error.sensitive-read" }, { floor: "C-03" });
  }
  const untitled = tryUiText("shelf.search.clipboard") ?? "Clipboard";
  return snapshot.clipboard.map((clip): SearchEntry => ({ subject: { kind: "shelf_clip", id: clip.clip_id }, revision: clip.fingerprint,
    title: clipLabel(clip) || untitled, summary: searchText(clip.body, 4000), updated_at: clip.created_at, content: "summary", open: { surface: SHELF_PLUGIN_ID, id: clip.clip_id } }));
}

/** The side panel's file tab (specs/archive/side-panel): what is on the shelf, originals previewed as themselves. Folders stay on the shelf. */
const shelfFileKinds = [{ kind: "shelf_item", title: "Shelf material", surface: SHELF_PLUGIN_ID }];
export const shelfFileEntriesAction = withActionText(defineFileEntriesAction("shelf.files.entries", shelfFileKinds, "Shelf", ["shelf:read"], "home"), "files-entries");
export const shelfFileContentAction = withActionText(defineFileContentAction("shelf.files.content", shelfFileKinds, "Shelf", ["shelf:read"], "home"), "files-content");

const shelfMedia = (item: ShelfItemRecord) => textCopyMedia(item.kind)
  ?? (/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(item.mime) ? item.mime : "application/octet-stream");

function shelfFileEntries(snapshot: ShelfSnapshot, caller: ActionCallContext) {
  const human = isDirectShelfHuman(caller);
  const resultFolder = tryUiText("shelf.board-specimens.results") ?? "Results";
  const materialFolder = tryUiText("shelf.board-specimens.materials") ?? "Materials";
  return [...snapshot.materials, ...snapshot.results]
    .filter(item => !item.hidden && !item.reference_only && (!item.sensitive || human) && item.kind !== "folder" && item.status !== "failed")
    .map(item => ({
      subject: { kind: "shelf_item", id: item.item_id }, revision: searchRevisionOf([item.status, item.name, item.origin_hash, item.relative_path]), title: item.name,
      folder: [item.group === "result" ? resultFolder : materialFolder], media_type: shelfMedia(item), size: item.size_bytes || null, updated_at: item.created_at,
      open: { surface: SHELF_PLUGIN_ID, id: item.item_id } }));
}

export function createShelfSearchHandlers(snapshot: () => ShelfSnapshot | Promise<ShelfSnapshot>, readFile: ReadShelfFile, extract?: MaterialExtractor): ActionHandlerBinding[] {
  return [bindActionHandler(shelfSubjectAction, async (input, caller) => shelfSubjectContext(await snapshot(), input, caller, readFile)),
    bindActionHandler(shelfDocumentsReadAction, async (input, caller) => shelfSubjectContext(await snapshot(), input, caller, readFile, { extract, signal: caller.signal })),
    bindSearchEntriesHandler(shelfSearchEntriesAction, async caller => shelfSearchEntries(await snapshot(), caller)),
    bindSearchEntriesHandler(shelfClipboardSearchEntriesAction, async caller => shelfClipboardSearchEntries(await snapshot(), caller)),
    bindFileEntriesHandler(shelfFileEntriesAction, async caller => shelfFileEntries(await snapshot(), caller)),
    bindActionHandler(shelfFileContentAction, async ({ subject }, caller) => {
      const current = await snapshot();
      const item = [...current.materials, ...current.results].find(entry => entry.item_id === subject.id);
      if (!item) throw shelfErrors.not_found("Shelf item not found", { key: "shelf.snapshot.this-material-is-no-longer" });
      if (item.sensitive && !isDirectShelfHuman(caller)) {
        throw shelfErrors.forbidden("Only the owner can read sensitive material", { key: "workbench.shelf.error.sensitive-read" }, { floor: "C-03" });
      }
      if (item.reference_only) {
        throw shelfErrors.missing_output("Reference-only item has no local copy", { key: "workbench.shelf.error.reference-only" });
      }
      const media = shelfMedia(item), revision = searchRevisionOf([item.status, item.name, item.origin_hash, item.relative_path]);
      // Links and captured text show as text (a link in it opens in the side panel's browser); files as their bytes.
      if (item.kind === "url" || item.kind === "website") {
        // The whole stored copy: the catalog's preview is display-only and may stop early.
        const { bytes } = readFile(item.item_id);
        return fileContentOf({ subject, revision, title: item.name, media_type: media.startsWith("text/") ? media : "text/plain", text: bytes.toString("utf8") });
      }
      const { bytes } = readFile(item.item_id);
      return media.startsWith("text/") ? fileContentOf({ subject, revision, title: item.name, media_type: media, text: bytes.toString("utf8") })
        : fileContentOf({ subject, revision, title: item.name, media_type: media, bytes: new Uint8Array(bytes) });
    })];
}

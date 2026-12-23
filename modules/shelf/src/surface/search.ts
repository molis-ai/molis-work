import { bindFileEntriesHandler, bindSearchEntriesHandler, blobFromBytes, createActionDefinition, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import {
  ActionError, bindActionHandler, defineFileContentAction, defineFileEntriesAction, defineSearchEntriesAction, defineSubjectContextAction,
  fileContentOf, searchRevisionOf, searchText, SUBJECT_CONTEXT_INPUT_SCHEMA, SUBJECT_CONTEXT_OUTPUT_SCHEMA,
  type ActionCallContext, type ActionDefinition, type ActionHandlerBinding, type ActionSubjectContext,
  type ExactActionReference, type InferActionInput, type SearchEntry, type SubjectContextRequest,
} from "@molis-ai/molis-work-contracts/platform/actions";
import type { BlobSource } from "@molis-ai/molis-work-contracts/platform/asset-ref";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import { materialFormatOf, type MaterialExtractor } from "@molis-ai/molis-work-contracts/services/materials";
import { SEARCH_PROVIDER_ID, searchActions } from "@molis-ai/molis-work-contracts/services/search";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { clipLabel } from "../action-schema.js";
import { SHELF_PLUGIN_ID, type ShelfItemRecord, type ShelfSnapshot, type ShelfTextMaterial } from "../contract.js";
import { sha256 } from "../copy-tree.js";
import { isEditableShelfItem, isShelfFailure, shelfErrors } from "../index.js";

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
    throw shelfErrors.forbidden("Only the owner can read sensitive material", { key: "workbench.shelf.error.sensitive-read" }, { floor: "C-03" });
  }
}

/** Read full current bytes, never the shortened preview or original import hash. */
export function shelfTextMaterial(file: { item: ShelfItemRecord; bytes: Buffer }) {
  const { item, bytes } = file;
  if (item.hidden || item.status !== "done" || !item.relative_path) throw shelfErrors.invalid("Material removed or has no readable content", { key: "workbench.shelf.error.material-unreadable" });
  if (!isEditableShelfItem(item)) throw shelfErrors.not_text("Project material needs an extracted text copy", { key: "workbench.shelf.error.extract-first" });
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw shelfErrors.not_text("Material is not UTF-8 text", { key: "workbench.shelf.error.convert-to-text" }); }
  if (text.includes("\0")) throw shelfErrors.not_text("Material contains binary data", { key: "workbench.shelf.error.convert-to-text" });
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
  [{ kind: "shelf_item", title: "置物架材料", surface: SHELF_PLUGIN_ID }], "Shelf materials", ["shelf:read"], "home", ["user", "agent", "workflow", "mcp"]);
export const shelfSearchEntriesAction = withActionText({ ...entries, action: { ...entries.action, space: "home" as const } }, "search-entries");
export const shelfClipboardSearchEntriesAction = withActionText(defineSearchEntriesAction("shelf.clipboard.search.entries",
  [{ kind: "shelf_clip", title: "剪贴板", surface: SHELF_PLUGIN_ID }], "clipboard history", ["shelf:read"], "home", ["user"]), "clipboard-search-entries");

const sharedRead = { execution: { cost: "none" }, audiences: ["user", "workflow", "agent", "mcp"], space: "home" } as const;
const reader = defineSubjectContextAction("shelf.subject.read", "shelf_item", "Shelf material", ["shelf:read"], "home");
export const shelfSubjectAction = withActionText({ ...reader, action: { ...reader.action, ...sharedRead } }, "subject-read");

// Reuse the page schemas without registering a second default subject reader for shelf_item.
export const shelfDocumentsReadAction = withActionText(createActionDefinition<InferActionInput<typeof SUBJECT_CONTEXT_INPUT_SCHEMA>, ActionSubjectContext>("shelf.documents.read", "query", {
  ...sharedRead, scope: "home", scheduling: "concurrent", subject_kinds: ["shelf_item"], permissions: ["shelf:read", "materials:read"],
  title: "读取置物架文档正文", description: "Extract text from a PDF, Office file or other document saved on the Shelf, with optional paging.",
  input_schema: SUBJECT_CONTEXT_INPUT_SCHEMA, output_schema: SUBJECT_CONTEXT_OUTPUT_SCHEMA,
}), "documents-read");

type ReadShelfFile = (itemId: string) => { item: ShelfItemRecord; bytes: Buffer };
type OpenShelfFile = (itemId: string) => { item: ShelfItemRecord; blob: BlobSource };
type DocumentRead = { extract?: MaterialExtractor; signal?: AbortSignal; openFile?: OpenShelfFile };

function textCopyMedia(kind: ShelfItemRecord["kind"]) {
  if (kind === "markdown") return "text/markdown";
  if (kind === "text" || kind === "url" || kind === "website") return "text/plain";
  return undefined;
}

const shelfMedia = (item: ShelfItemRecord) => textCopyMedia(item.kind)
  ?? (/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(item.mime) ? item.mime : "application/octet-stream");

async function subjectText(item: ShelfItemRecord, readFile: ReadShelfFile, documents?: DocumentRead): Promise<{ text: string; truncated?: boolean }> {
  const plain = textCopyMedia(item.kind) !== undefined;
  const format = materialFormatOf(item.name);
  const image = item.kind === "image" || shelfMedia(item).startsWith("image/") || (!plain && format?.extractor === "image");
  if (item.reference_only || item.kind === "folder" || image) return { text: item.preview_text ?? "" };
  if (!item.relative_path && item.status === "failed") return { text: "" };
  if (!plain && item.kind !== "pdf" && !format?.extractor && !format?.office) {
    return { text: tryUiText("shelf.subject.unsupported") ?? "无法读取文字：不支持这种文件格式。" };
  }
  if (!plain && !documents) {
    return { text: tryUiText("shelf.subject.document") ?? "这是一份文档。请用 shelf.documents.read 读取正文。" };
  }
  if (plain) {
    let copy: ReturnType<ReadShelfFile> | undefined;
    try {
      if (item.relative_path) copy = readFile(item.item_id);
    } catch (error) {
      if (!isShelfFailure(error) || error.code !== "shelf.missing_output") throw error;
    }
    if (!copy) {
      const missing = tryUiText("shelf.subject.copy-missing") ?? "副本文件已丢失，以下是保存的预览。";
      return { text: [missing, item.preview_text].filter(Boolean).join("\n"), truncated: true };
    }
    if (copy.item.sensitive || copy.item.reference_only) return { text: "" };
    return { text: copy.bytes.toString("utf8") };
  }
  let opened: { item: ShelfItemRecord; blob: BlobSource } | undefined;
  try {
    if (item.relative_path) {
      if (documents?.openFile) opened = documents.openFile(item.item_id);
      else {
        const copy = readFile(item.item_id);
        opened = { item: copy.item, blob: blobFromBytes(copy.bytes) };
      }
    }
  } catch (error) {
    if (!isShelfFailure(error) || error.code !== "shelf.missing_output") throw error;
  }
  if (!opened) return { text: tryUiText("shelf.subject.document-missing") ?? "无法读取文字：置物架副本已丢失。" };
  if (opened.item.sensitive || opened.item.reference_only) return { text: "" };
  if (!documents?.extract) return { text: tryUiText("shelf.subject.unavailable") ?? "无法读取文字：提取服务不可用。" };
  const { extract, signal } = documents;
  // Shelf also recognizes PDFs by MIME. The Host dispatches by filename.
  const file_name = item.kind === "pdf" && format?.extractor !== "pdf" ? "source.pdf" : item.name;
  signal?.throwIfAborted();
  try {
    const { text, coverage } = await extract({ file_name, blob: opened.blob }, { signal, limits: { maxBytes: opened.blob.info.size } });
    signal?.throwIfAborted();
    const truncated = coverage.truncated === true || coverage.processed_pages < coverage.total_pages || coverage.status === "partial";
    return { text: text.trim() ? text : tryUiText("shelf.subject.no-text") ?? "无法读取文字：文件中没有可提取的文字。", truncated };
  } catch (error) {
    signal?.throwIfAborted();
    // S-39: cancellation and lost authority must escape the reader. Never expose raw parser diagnostics or paths.
    if (error instanceof ActionError && !error.code.startsWith("material.")) throw error;
    if (error instanceof ActionError && error.code === "material.locked_pdf") {
      return { text: tryUiText("shelf.subject.locked-pdf") ?? "无法读取文字：PDF 已加密。" };
    }
    if (error instanceof ActionError && error.code === "material.locked_office") {
      return { text: tryUiText("shelf.subject.locked-office") ?? "无法读取文字：文件设了密码或保护。" };
    }
    if (error instanceof ActionError && error.code === "material.office_too_old") {
      return { text: tryUiText("shelf.subject.office-too-old") ?? "无法读取文字：文件是 Office 97 以前的格式。" };
    }
    return { text: tryUiText("shelf.subject.extraction-failed") ?? "无法读取文字：提取器未能解析这份副本。" };
  }
}

async function shelfSubjectContext(snapshot: ShelfSnapshot, request: SubjectContextRequest, caller: ActionCallContext, readFile: ReadShelfFile, documents?: DocumentRead): Promise<ActionSubjectContext> {
  const id = request.subject_id;
  const item = [...snapshot.materials, ...snapshot.results].find(entry => entry.item_id === id);
  if (!item) throw shelfErrors.not_found("Shelf item not found", { key: "shelf.snapshot.this-material-is-no-longer" });
  assertSensitiveReadable(item, caller);
  const { text, truncated = false } = item.sensitive ? { text: "" } : await subjectText(item, readFile, documents);
  const content = item.sensitive ? "" : [text, item.failure_reason].filter(Boolean).join("\n");
  return subjectContextPage({
    subject: { kind: "shelf_item", id },
    revision: searchRevisionOf([item.status, item.name, content]),
    title: item.name,
    content,
    truncated,
    open: { surface: SHELF_PLUGIN_ID, id },
  }, request, caller);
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
    throw shelfErrors.forbidden("Only the owner can search clipboard history", { key: "workbench.shelf.error.sensitive-read" }, { floor: "C-03" });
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
export const shelfFileContentAction = withActionText(defineFileContentAction("shelf.files.content", shelfFileKinds, "Shelf", ["shelf:read"], "home"), "files-content");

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
      folder: [item.group === "result" ? resultFolder : materialFolder],
      media_type: shelfMedia(item),
      size: item.size_bytes || null,
      updated_at: item.created_at,
      open: { surface: SHELF_PLUGIN_ID, id: item.item_id },
    }));
}

export function createShelfSearchHandlers(snapshot: () => ShelfSnapshot | Promise<ShelfSnapshot>, readFile: ReadShelfFile, extract?: MaterialExtractor, openFile?: OpenShelfFile): ActionHandlerBinding[] {
  return [
    bindActionHandler(shelfSubjectAction, async (input, caller) => shelfSubjectContext(await snapshot(), input, caller, readFile)),
    bindActionHandler(shelfDocumentsReadAction, async (input, caller) => shelfSubjectContext(await snapshot(), input, caller, readFile, { extract, signal: caller.signal, openFile })),
    bindSearchEntriesHandler(shelfSearchEntriesAction, async caller => shelfSearchEntries(await snapshot(), caller)),
    bindSearchEntriesHandler(shelfClipboardSearchEntriesAction, async caller => shelfClipboardSearchEntries(await snapshot(), caller)),
    bindFileEntriesHandler(shelfFileEntriesAction, async caller => shelfFileEntries(await snapshot(), caller)),
    bindActionHandler(shelfFileContentAction, async ({ subject, name_only }, caller) => {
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
      const { bytes } = readFile(item.item_id), page = item.kind === "url" || item.kind === "website";
      const file = { subject, revision, title: item.name, media_type: page && !media.startsWith("text/") ? "text/plain" : media };
      return { ...fileContentOf(page || media.startsWith("text/") ? { ...file, text: bytes.toString("utf8") } : { ...file, bytes: new Uint8Array(bytes) }),
        sensitive: item.sensitive === true };
    }),
  ];
}

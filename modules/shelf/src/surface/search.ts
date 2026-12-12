import { bindFileEntriesHandler, bindSearchEntriesHandler, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { type ActionCallContext, bindActionHandler, type SubjectContextRequest, defineFileContentAction, defineFileEntriesAction, defineSearchEntriesAction, defineSubjectContextAction, fileContentOf, searchRevisionOf, searchText, type ActionDefinition, type ActionHandlerBinding, type ActionSubjectContext, type SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectHuman } from "@molis-ai/molis-work-contracts/platform/permissions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { materialFormatOf, type MaterialExtractor } from "@molis-ai/molis-work-contracts/services/materials";
import { extractionText } from "../extract.js";
import type { ShelfSnapshot } from "../contract.js";
import { clipLabel } from "../clip-label.js";
import { isShelfFailure, shelfErrors } from "../index.js";

const withActionText = <I, O>(definition: ActionDefinition<I, O>, slug: string): ActionDefinition<I, O> => ({
  ...definition,
  action: {
    ...definition.action,
    title_text: { key: `shelf.action.${slug}.title` },
    description_text: { key: `shelf.action.${slug}.description` },
  },
});

/**
 * Shelf's part in the system search. Original files stay on the shelf; only text the shelf already shows is indexed.
 * Materials reach as far as `shelf.items.read` does (no plugins: the shelf is the person's Home-wide store, not a space's). Clipboard history stays with the local person, like every other
 * clipboard action, so it is its own source open to `user` only: no Agent, workflow or external client finds it.
 */
const entries = defineSearchEntriesAction("shelf.search.entries", 
  [{ kind: "shelf_item", title: "置物架材料", surface: "shelf" }], "置物架材料", ["shelf:read"], "home", ["user", "agent", "workflow", "mcp"]);
export const shelfSearchEntriesAction = withActionText({ ...entries, action: { ...entries.action, space: "home" as const } }, "search-entries");
export const shelfClipboardSearchEntriesAction = withActionText(defineSearchEntriesAction("shelf.clipboard.search.entries", 
  [{ kind: "shelf_clip", title: "剪贴板", surface: "shelf" }], "剪贴板", ["shelf:read"], "home", ["user"]), "clipboard-search-entries");

/**
 * One Shelf material by the shared subject protocol: where it is, its name and the contents of its text copy. It
 * reaches as far as `shelf.items.read` (no plugins); a copy deleted from the shelf answers `shelf.not_found`.
 */
const reader = defineSubjectContextAction("shelf.subject.read", "shelf_item", "置物架材料", ["shelf:read", "materials:read"], "home");
export const shelfSubjectAction: ActionDefinition<SubjectContextRequest, ActionSubjectContext> = withActionText(
  { ...reader, action: { ...reader.action, execution: { cost: "none" }, audiences: ["user", "workflow", "agent", "mcp"], space: "home" } },
  "subject-read",
);

function isDirectShelfHuman(caller: ActionCallContext): boolean {
  return caller.audience === "user"
    && isDirectHuman(caller)
    && !("parent_action" in caller && caller.parent_action)
    && !("enclosing_plugins" in caller && Array.isArray(caller.enclosing_plugins) && caller.enclosing_plugins.length > 0);
}

type ReadShelfFile = (itemId: string) => { item: ShelfSnapshot["materials"][number]; bytes: Buffer };

async function shelfSubjectContext(snapshot: ShelfSnapshot, request: SubjectContextRequest, caller: ActionCallContext, readFile: ReadShelfFile, extract?: MaterialExtractor, signal?: AbortSignal): Promise<ActionSubjectContext> {
  const id = request.subject_id;
  const item = [...snapshot.materials, ...snapshot.results].find(entry => entry.item_id === id);
  if (!item) throw shelfErrors.not_found("这份材料已不在 Shelf 中");
  if (item.sensitive && !isDirectShelfHuman(caller)) {
    throw shelfErrors.forbidden("敏感材料仅本人可见，AI 与插件不可读取内容", { floor: "C-03" });
  }
  let text = item.preview_text ?? "", missing: string | undefined;
  const format = materialFormatOf(item.name);
  const plain = shelfMedia(item).startsWith("text/");
  const document = format?.office || format?.extractor === "pdf" || format?.extractor === "data";
  if (!item.sensitive && item.relative_path && !item.reference_only && (plain || document)) {
    try {
      const copy = readFile(id);
      if (copy.item.sensitive) throw shelfErrors.forbidden("敏感材料仅本人可见，AI 与插件不可读取内容", { floor: "C-03" });
      if (plain) text = copy.bytes.toString("utf8");
      else {
        if (!extract) throw shelfErrors.extraction_unavailable("材料提取服务不可用");
        const result = await extract({ file_name: item.name, bytes: copy.bytes }, { signal, pdfMode: "text", textFormat: "markdown" });
        if (!result.text.trim()) throw shelfErrors.no_text("没有可提取的正文，请先识别文字");
        text = extractionText(result);
      }
    } catch (error) {
      if (!isShelfFailure(error) || error.code !== "shelf.missing_output") throw error;
      missing = tryUiText("shelf.subject.copy-missing") ?? "副本文件已丢失，以下是保存的预览。";
    }
  }
  if (!item.sensitive && !plain && !document && !text && !item.failure_reason) throw shelfErrors.no_text("该材料没有可读取的正文");
  const content = item.sensitive ? "" : [missing, text, item.failure_reason].filter(Boolean).join("\n");
  return subjectContextPage({ subject: { kind: "shelf_item", id }, revision: searchRevisionOf([item.status, item.name, content]), title: item.name, content,
    open: { surface: "shelf", id } }, request, caller);
}

function shelfSearchEntries(snapshot: ShelfSnapshot, caller: ActionCallContext): SearchEntry[] {
  const human = isDirectShelfHuman(caller);
  return [...snapshot.materials, ...snapshot.results]
    .filter(item => !item.hidden && (!item.sensitive || human))
    .map((item): SearchEntry => {
      const summary = item.sensitive ? "" : searchText([item.preview_text, item.failure_reason].filter(Boolean).join("\n"), 4000);
      return { subject: { kind: "shelf_item", id: item.item_id }, revision: searchRevisionOf([item.status, item.name, summary]), title: item.name, summary,
        updated_at: item.created_at, content: "summary", open: { surface: "shelf", id: item.item_id } };
    });
}

function shelfClipboardSearchEntries(snapshot: ShelfSnapshot): SearchEntry[] {
  const untitled = tryUiText("shelf.search.clipboard") ?? "剪贴板";
  return snapshot.clipboard.map((clip): SearchEntry => ({ subject: { kind: "shelf_clip", id: clip.clip_id }, revision: clip.fingerprint,
    title: clipLabel(clip) || untitled, summary: searchText(clip.body, 4000), updated_at: clip.created_at, content: "summary", open: { surface: "shelf", id: clip.clip_id } }));
}

/** The side panel's file tab (specs/archive/side-panel): what is on the shelf, originals previewed as themselves. Folders stay on the shelf. */
const shelfFileKinds = [{ kind: "shelf_item", title: "置物架材料", surface: "shelf" }];
export const shelfFileEntriesAction = withActionText(defineFileEntriesAction("shelf.files.entries", shelfFileKinds, "置物架", ["shelf:read"], "home"), "files-entries");
export const shelfFileContentAction = withActionText(defineFileContentAction("shelf.files.content", shelfFileKinds, "置物架", ["shelf:read"], "home"), "files-content");

const shelfMedia = (item: ShelfSnapshot["materials"][number]) => item.kind === "markdown" ? "text/markdown" : item.kind === "text" || item.kind === "url" || item.kind === "website" ? "text/plain"
  : /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(item.mime) ? item.mime : "application/octet-stream";

function shelfFileEntries(snapshot: ShelfSnapshot, caller: ActionCallContext) {
  const human = isDirectShelfHuman(caller);
  const resultFolder = tryUiText("shelf.board-specimens.results") ?? "结果";
  const materialFolder = tryUiText("shelf.board-specimens.materials") ?? "材料";
  return [...snapshot.materials, ...snapshot.results]
    .filter(item => !item.hidden && !item.reference_only && (!item.sensitive || human) && item.kind !== "folder" && item.status !== "failed")
    .map(item => ({
      subject: { kind: "shelf_item", id: item.item_id }, revision: searchRevisionOf([item.status, item.name, item.origin_hash]), title: item.name,
      folder: [item.group === "result" ? resultFolder : materialFolder], media_type: shelfMedia(item), size: item.size_bytes || null, updated_at: item.created_at,
      open: { surface: "shelf", id: item.item_id } }));
}

export function createShelfSearchHandlers(snapshot: () => ShelfSnapshot | Promise<ShelfSnapshot>, readFile: ReadShelfFile, extract?: MaterialExtractor): ActionHandlerBinding[] {
  return [bindActionHandler(shelfSubjectAction, async (input, caller) => shelfSubjectContext(await snapshot(), input, caller, readFile, extract, caller.signal)),
    bindSearchEntriesHandler(shelfSearchEntriesAction, async caller => shelfSearchEntries(await snapshot(), caller)),
    bindSearchEntriesHandler(shelfClipboardSearchEntriesAction, async () => shelfClipboardSearchEntries(await snapshot())),
    bindFileEntriesHandler(shelfFileEntriesAction, async caller => shelfFileEntries(await snapshot(), caller)),
    { capability_id: shelfFileContentAction.capability_id, handle: async (caller, input) => {
      const subject = (input as { subject: { kind: string; id: string } }).subject;
      const current = await snapshot();
      const item = [...current.materials, ...current.results].find(entry => entry.item_id === subject.id);
      if (!item) throw shelfErrors.not_found("这份材料已不在 Shelf 中");
      if (item.sensitive && !isDirectShelfHuman(caller)) {
        throw shelfErrors.forbidden("敏感材料仅本人可见，AI 与插件不可读取内容", { floor: "C-03" });
      }
      if (item.reference_only) {
        throw shelfErrors.missing_output("此材料仅保存本机原件引用，无内置副本内容");
      }
      const media = shelfMedia(item), revision = searchRevisionOf([item.status, item.name, item.origin_hash]);
      // Links and captured text show as text (a link in it opens in the side panel's browser); files as their bytes.
      if (item.kind === "url" || item.kind === "website") {
        // The whole stored copy: the catalog's preview is display-only and may stop early.
        const { bytes } = readFile(item.item_id);
        return fileContentOf({ subject, revision, title: item.name, media_type: media.startsWith("text/") ? media : "text/plain", text: bytes.toString("utf8") });
      }
      const { bytes } = readFile(item.item_id);
      return media.startsWith("text/") ? fileContentOf({ subject, revision, title: item.name, media_type: media, text: bytes.toString("utf8") })
        : fileContentOf({ subject, revision, title: item.name, media_type: media, bytes: new Uint8Array(bytes) });
    } }];
}

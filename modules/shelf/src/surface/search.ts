import { bindFileEntriesHandler, bindSearchEntriesHandler, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { type ActionCallContext, bindActionHandler, type SubjectContextRequest, defineFileContentAction, defineFileEntriesAction, defineSearchEntriesAction, defineSubjectContextAction, fileContentOf, searchRevisionOf, searchText, type ActionDefinition, type ActionHandlerBinding, type ActionSubjectContext, type SearchEntry } from "@molis-ai/molis-work-contracts/platform/actions";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ShelfSnapshot } from "../contract.js";
import { shelfErrors } from "../index.js";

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
const entries = defineSearchEntriesAction("shelf.search.entries", 1,
  [{ kind: "shelf_item", title: "置物架材料", surface: "shelf" }], "置物架材料", ["shelf:read"], "home", ["user", "agent", "workflow", "mcp"]);
export const shelfSearchEntriesAction = withActionText({ ...entries, action: { ...entries.action, space: "home" as const } }, "search-entries");
export const shelfClipboardSearchEntriesAction = withActionText(defineSearchEntriesAction("shelf.clipboard.search.entries", 1,
  [{ kind: "shelf_clip", title: "剪贴板", surface: "shelf" }], "剪贴板", ["shelf:read"], "home", ["user"]), "clipboard-search-entries");

/**
 * One Shelf material by the shared subject protocol: where it is, its name and the text the shelf already shows. It
 * reaches as far as `shelf.items.read` (no plugins); a copy deleted from the shelf answers `shelf.not_found`.
 */
const reader = defineSubjectContextAction("shelf.subject.read", 1, "shelf_item", "置物架材料", ["shelf:read"], "home");
export const shelfSubjectAction: ActionDefinition<SubjectContextRequest, ActionSubjectContext> = withActionText(
  { ...reader, action: { ...reader.action, execution: { cost: "none" }, audiences: ["user", "workflow", "agent", "mcp"], space: "home" } },
  "subject-read",
);

function shelfSubjectContext(snapshot: ShelfSnapshot, request: SubjectContextRequest, caller: ActionCallContext): ActionSubjectContext {
  const id = request.subject_id;
  const item = [...snapshot.materials, ...snapshot.results].find(entry => entry.item_id === id);
  if (!item) throw shelfErrors.not_found("这份材料已不在 Shelf 中");
  const content = [item.preview_text, item.failure_reason].filter(Boolean).join("\n");
  return subjectContextPage({ subject: { kind: "shelf_item", id }, revision: searchRevisionOf([item.status, item.name, content]), title: item.name, content,
    open: { surface: "shelf", id } }, request, caller);
}

function shelfSearchEntries(snapshot: ShelfSnapshot): SearchEntry[] {
  return [...snapshot.materials, ...snapshot.results].filter(item => !item.hidden).map((item): SearchEntry => {
    const summary = searchText([item.preview_text, item.failure_reason].filter(Boolean).join("\n"), 4000);
    return { subject: { kind: "shelf_item", id: item.item_id }, revision: searchRevisionOf([item.status, item.name, summary]), title: item.name, summary,
      updated_at: item.created_at, content: "summary", open: { surface: "shelf", id: item.item_id } };
  });
}

function shelfClipboardSearchEntries(snapshot: ShelfSnapshot): SearchEntry[] {
  const untitled = tryUiText("shelf.search.clipboard") ?? "剪贴板";
  return snapshot.clipboard.map((clip): SearchEntry => ({ subject: { kind: "shelf_clip", id: clip.clip_id }, revision: clip.fingerprint,
    title: clip.title || searchText(clip.body, 80) || untitled, summary: searchText(clip.body, 4000), updated_at: clip.created_at, content: "summary", open: { surface: "shelf", id: clip.clip_id } }));
}

/** The side panel's file tab (specs/archive/side-panel): what is on the shelf, originals previewed as themselves. Folders stay on the shelf. */
const shelfFileKinds = [{ kind: "shelf_item", title: "置物架材料", surface: "shelf" }];
export const shelfFileEntriesAction = withActionText(defineFileEntriesAction("shelf.files.entries", 1, shelfFileKinds, "置物架", ["shelf:read"], "home"), "files-entries");
export const shelfFileContentAction = withActionText(defineFileContentAction("shelf.files.content", 1, shelfFileKinds, "置物架", ["shelf:read"], "home"), "files-content");

const shelfMedia = (item: ShelfSnapshot["materials"][number]) => item.kind === "markdown" ? "text/markdown" : item.kind === "text" || item.kind === "url" || item.kind === "website" ? "text/plain"
  : /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/u.test(item.mime) ? item.mime : "application/octet-stream";

function shelfFileEntries(snapshot: ShelfSnapshot) {
  const resultFolder = tryUiText("shelf.board-specimens.results") ?? "结果";
  const materialFolder = tryUiText("shelf.board-specimens.materials") ?? "材料";
  return [...snapshot.materials, ...snapshot.results].filter(item => !item.hidden && item.kind !== "folder" && item.status !== "failed").map(item => ({
    subject: { kind: "shelf_item", id: item.item_id }, revision: searchRevisionOf([item.status, item.name, item.origin_hash]), title: item.name,
    folder: [item.group === "result" ? resultFolder : materialFolder], media_type: shelfMedia(item), size: item.size_bytes || null, updated_at: item.created_at,
    open: { surface: "shelf", id: item.item_id } }));
}

export function createShelfSearchHandlers(snapshot: () => ShelfSnapshot | Promise<ShelfSnapshot>, readFile?: (itemId: string) => { item: ShelfSnapshot["materials"][number]; bytes: Buffer }): ActionHandlerBinding[] {
  return [bindActionHandler(shelfSubjectAction, async (input, caller) => shelfSubjectContext(await snapshot(), input, caller)),
    bindSearchEntriesHandler(shelfSearchEntriesAction, async () => shelfSearchEntries(await snapshot())),
    bindSearchEntriesHandler(shelfClipboardSearchEntriesAction, async () => shelfClipboardSearchEntries(await snapshot())),
    bindFileEntriesHandler(shelfFileEntriesAction, async () => shelfFileEntries(await snapshot())),
    { capability_id: shelfFileContentAction.capability_id, version: shelfFileContentAction.version, handle: async (_caller, input) => {
      const subject = (input as { subject: { kind: string; id: string } }).subject;
      const current = await snapshot();
      const item = [...current.materials, ...current.results].find(entry => entry.item_id === subject.id);
      if (!item) throw shelfErrors.not_found("这份材料已不在 Shelf 中");
      const media = shelfMedia(item), revision = searchRevisionOf([item.status, item.name, item.origin_hash]);
      // Links and captured text show as text (a link in it opens in the side panel's browser); files as their bytes.
      if (item.kind === "url" || item.kind === "website" || !readFile)
        return fileContentOf({ subject, revision, title: item.name, media_type: media.startsWith("text/") ? media : "text/plain", text: item.preview_text ?? "" });
      const { bytes } = readFile(item.item_id);
      return media.startsWith("text/") ? fileContentOf({ subject, revision, title: item.name, media_type: media, text: bytes.toString("utf8") })
        : fileContentOf({ subject, revision, title: item.name, media_type: media, bytes: new Uint8Array(bytes) });
    } }];
}

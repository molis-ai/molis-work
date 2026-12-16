import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { bindFileEntriesHandler, bindSearchEntriesHandler, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { defineFileEntriesAction, defineSearchEntriesAction, bindActionHandler, defineSubjectContextAction, searchText, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { PPT_PLUGIN_ID, PPT_SUBJECT_KIND, type PptRecord } from "./contract.js";
import type { PptStore } from "./store.js";
import { pptErrors } from "./error.js";

const subjectReader = defineSubjectContextAction("ppt.subject.read", PPT_SUBJECT_KIND, "presentation", ["ppt:read"]);

const entries = defineSearchEntriesAction("ppt.search.entries", [{ kind: PPT_SUBJECT_KIND, title: "演示稿", surface: PPT_PLUGIN_ID, glyph: "note" }], "presentations", ["ppt:read"]);

/** PPT's part in the system search: title, description and every slide's title, bullets and notes. */
export const pptSearchActions = {
  /** The search source's refresh policy sits on the source action itself: re-list when the person comes back to the page. */
  entries: { ...entries, action: { ...entries.action, search_source: { ...entries.action.search_source!, refresh: { revalidate_on_visible: true } } } },
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
  /** The side panel's file tab (specs/archive/side-panel): each deck; its preview is the outline `subject` reads. */
  files: defineFileEntriesAction("ppt.files.entries", [{ kind: PPT_SUBJECT_KIND, title: "演示稿", surface: PPT_PLUGIN_ID }], "演示稿", ["ppt:read"]),
};

function pptSearchContent(presentation: PptRecord): string {
  return [presentation.description, ...[...presentation.slides].sort((a, b) => a.order - b.order)
    .map(slide => [slide.title, ...slide.bullets, slide.notes].filter(Boolean).join("\n"))].filter(Boolean).join("\n\n");
}

export function createPptSearchHandlers(withStore: <T>(run: (store: PptStore) => T) => T): ActionHandlerBinding[] {
  return [
    bindFileEntriesHandler(pptSearchActions.files, () => withStore(store => store.list().map(presentation => ({
      subject: { kind: PPT_SUBJECT_KIND, id: presentation.id }, revision: String(presentation.version), title: presentation.title || t.text("ppt.deck.untitled"), folder: [],
      media_type: "text/markdown", size: null, updated_at: presentation.updated_at, open: { surface: PPT_PLUGIN_ID, id: presentation.id } })))),
    bindSearchEntriesHandler(pptSearchActions.entries, () => withStore(store => store.list().map(presentation => ({
      subject: { kind: PPT_SUBJECT_KIND, id: presentation.id }, revision: String(presentation.version), title: presentation.title || t.text("ppt.deck.untitled"), summary: searchText(presentation.description, 400),
      updated_at: presentation.updated_at, content: "context" as const, open: { surface: PPT_PLUGIN_ID, id: presentation.id } })))),
    bindActionHandler(pptSearchActions.subject, (input, caller) => withStore(store => {
      let presentation: PptRecord;
      try { presentation = store.get(input.subject_id); }
      catch (error) {
        if ((error as { code?: string })?.code === "ppt.not_found") throw pptErrors.not_found("Presentation subject not found", { key: "ppt.error.not-found" });
        throw error;
      }
      return subjectContextPage({ subject: { kind: PPT_SUBJECT_KIND, id: presentation.id }, revision: String(presentation.version), title: presentation.title || t.text("ppt.deck.untitled"),
        content: pptSearchContent(presentation), open: { surface: PPT_PLUGIN_ID, id: presentation.id } }, input, caller);
    })),
  ];
}

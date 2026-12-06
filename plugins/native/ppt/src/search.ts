import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindFileEntriesHandler, bindSearchEntriesHandler, defineFileEntriesAction, defineSearchEntriesAction, defineSubjectContextAction, searchText, subjectContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { PPT_PROJECT_PLUGIN_ID, PPT_SUBJECT_KIND, type PptRecord } from "./contract.js";
import type { PptStore } from "./store.js";
import { pptErrors } from "./error.js";

export const pptSearchSource = { list_action: "ppt.search.entries", kinds: [{ kind: PPT_SUBJECT_KIND, title: "演示稿", surface: PPT_PROJECT_PLUGIN_ID, glyph: "note" }], refresh: {} };

const subjectReader = defineSubjectContextAction("ppt.subject.read", 1, PPT_SUBJECT_KIND, "演示稿", ["ppt:read"]);

/** PPT's part in the system search: title, description and every slide's title, bullets and notes. */
export const pptSearchActions = {
  entries: defineSearchEntriesAction(pptSearchSource.list_action, 1, pptSearchSource.kinds, "演示稿", ["ppt:read"]),
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
  /** The side panel's file tab (specs/archive/side-panel): each deck; its preview is the outline `subject` reads. */
  files: defineFileEntriesAction("ppt.files.entries", 1, [{ kind: PPT_SUBJECT_KIND, title: "演示稿", surface: PPT_PROJECT_PLUGIN_ID }], "演示稿", ["ppt:read"]),
};

function pptSearchContent(presentation: PptRecord): string {
  return [presentation.description, ...[...presentation.slides].sort((a, b) => a.order - b.order)
    .map(slide => [slide.title, ...slide.bullets, slide.notes].filter(Boolean).join("\n"))].filter(Boolean).join("\n\n");
}

export function createPptSearchHandlers(withStore: <T>(run: (store: PptStore) => T) => T): ActionHandlerBinding[] {
  return [
    bindFileEntriesHandler(pptSearchActions.files, () => withStore(store => store.list().map(presentation => ({
      subject: { kind: PPT_SUBJECT_KIND, id: presentation.id }, revision: String(presentation.version), title: presentation.title || "演示稿", folder: [],
      media_type: "text/markdown", size: null, updated_at: presentation.updated_at, open: { surface: PPT_PROJECT_PLUGIN_ID, id: presentation.id } })))),
    bindSearchEntriesHandler(pptSearchActions.entries, () => withStore(store => store.list().map(presentation => ({
      subject: { kind: PPT_SUBJECT_KIND, id: presentation.id }, revision: String(presentation.version), title: presentation.title, summary: searchText(presentation.description, 400),
      updated_at: presentation.updated_at, content: "context" as const, open: { surface: PPT_PROJECT_PLUGIN_ID, id: presentation.id } })))),
    { ...pptSearchActions.subject, handle: (_caller, input) => withStore(store => {
      let presentation: PptRecord;
      try { presentation = store.get((input as { subject_id: string }).subject_id); }
      catch (error) {
        if ((error as { code?: string })?.code === "ppt.not_found") throw pptErrors.not_found("演示稿已删除");
        throw error;
      }
      return subjectContext({ subject: { kind: PPT_SUBJECT_KIND, id: presentation.id }, revision: String(presentation.version), title: presentation.title,
        content: pptSearchContent(presentation), open: { surface: PPT_PROJECT_PLUGIN_ID, id: presentation.id } });
    }) },
  ];
}

export function indexed<I, O>(definition: ActionDefinition<I, O>): ActionDefinition<I, O> {
  return { ...definition, action: { ...definition.action, invalidates: ["self", "search"] } };
}

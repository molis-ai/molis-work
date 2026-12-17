import { bindSearchEntriesHandler, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { defineSearchEntriesAction, bindActionHandler, defineSubjectContextAction, searchText, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { FORM_PLUGIN_ID, type FormRecord } from "./contract.js";
import type { FormStore } from "./store.js";
import { formErrors } from "./error.js";

const subjectReader = defineSubjectContextAction("form.subject.read", "form", "form", ["form:read"]);

const entries = defineSearchEntriesAction("form.search.entries", [{ kind: "form", title: "问卷", surface: FORM_PLUGIN_ID, glyph: "note" }], "forms", ["form:read"]);

/**
 * Form's part in the system search: the questionnaire itself (title, description, questions and options).
 * Answers belong to the people who filled them in and stay in Form's results.
 */
export const formSearchActions = {
  /** The search source's refresh policy sits on the source action itself: re-list when the person comes back to the page. */
  entries: { ...entries, action: { ...entries.action, search_source: { ...entries.action.search_source!, refresh: { revalidate_on_visible: true } } } },
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
};

function formSearchContent(form: FormRecord): string {
  return [form.description, ...form.questions.map(question => [question.title, ...(question.options ?? []).map(option => option.label)].filter(Boolean).join("\n"))]
    .filter(Boolean).join("\n\n");
}

export function createFormSearchHandlers(withStore: <T>(run: (store: FormStore) => T) => T): ActionHandlerBinding[] {
  return [
    bindSearchEntriesHandler(formSearchActions.entries, () => withStore(store => store.list().map(form => ({
      subject: { kind: "form", id: form.id }, revision: String(form.version), title: form.title || t.text("form.untitled"), summary: searchText(form.description, 400),
      updated_at: form.updated_at, content: "context" as const, open: { surface: FORM_PLUGIN_ID, id: form.id } })))),
    bindActionHandler(formSearchActions.subject, (input, caller) => withStore(store => {
      const id = input.subject_id;
      let form: FormRecord;
      try { form = store.get(id); }
      catch (error) {
        if (error && typeof error === "object" && (error as { code?: string }).code === "form.not_found") throw formErrors.not_found("Form not found", { key: "form.error.not-found" });
        throw error;
      }
      return subjectContextPage({ subject: { kind: "form", id: form.id }, revision: String(form.version), title: form.title || t.text("form.untitled"), content: formSearchContent(form), open: { surface: FORM_PLUGIN_ID, id: form.id } }, input, caller);
    })),
  ];
}

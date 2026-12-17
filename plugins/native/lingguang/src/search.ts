import { bindSearchEntriesHandler, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { defineSearchEntriesAction, bindActionHandler, defineSubjectContextAction, searchText, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { LINGGUANG_PLUGIN_ID, type LingguangSpark } from "./contract.js";
import type { LingguangStore } from "./store.js";
import { lingguangErrors } from "./error.js";

const searchKinds = [{ kind: "lingguang_spark", title: "灵光", surface: LINGGUANG_PLUGIN_ID, glyph: "idea" }];
const subjectReader = defineSubjectContextAction("lingguang.subject.read", "lingguang_spark", "Lingguang idea", ["lingguang:read"]);
const entries = defineSearchEntriesAction("lingguang.search.entries", searchKinds, "Lingguang ideas", ["lingguang:read"]);

/** 灵光's part in the system search: sparks that are still kept. A discarded spark is no longer searchable or readable here. */
export const lingguangSearchActions = {
  // Its own refresh policy marks a source that announces its changes: the index trusts a listed revision until told otherwise.
  entries: { ...entries, action: { ...entries.action, search_source: { kinds: searchKinds, refresh: {} } } },
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
};

/** A spark's version as every reader, result and page names it: a change of text or of status is a new version. */
export const revisionOf = (spark: Pick<LingguangSpark, "updated_at" | "status">) => `${spark.updated_at}:${spark.status}`;

export function createLingguangSearchHandlers(withStore: <T>(run: (store: LingguangStore) => T) => T): ActionHandlerBinding[] {
  return [
    bindSearchEntriesHandler(lingguangSearchActions.entries, () => withStore(store => store.list().map(spark => ({
      subject: { kind: "lingguang_spark", id: spark.id }, revision: revisionOf(spark), title: spark.title || searchText(spark.summary, 80) || t.text("lingguang.untitled"), summary: "",
      updated_at: spark.updated_at, content: "context" as const, open: { surface: LINGGUANG_PLUGIN_ID, id: spark.id } })))),
    // The body is read a page at a time (the platform's `subjectContext` paging), never whole.
    bindActionHandler(lingguangSearchActions.subject, (input, caller) => withStore(store => {
      let spark: LingguangSpark;
      try { spark = store.get(input.subject_id); }
      catch (error) {
        if ((error as { code?: string })?.code === "lingguang.not_found") throw lingguangErrors.not_found("Spark not found", { key: "lingguang.error.gone" });
        throw error;
      }
      if (spark.status === "discarded") throw lingguangErrors.not_found("The spark was discarded", { key: "lingguang.error.gone" });
      return subjectContextPage({ subject: { kind: "lingguang_spark", id: spark.id }, revision: revisionOf(spark), title: spark.title || searchText(spark.body, 80) || t.text("lingguang.untitled"),
        content: spark.body, open: { surface: LINGGUANG_PLUGIN_ID, id: spark.id } }, input, caller);
    })),
  ];
}

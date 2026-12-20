import { bindFileEntriesHandler, bindSearchEntriesHandler, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { defineFileEntriesAction, defineSearchEntriesAction, bindActionHandler, defineSubjectContextAction, searchText, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { CogniaStore } from "./store.js";
import { COGNIA_PLUGIN_ID, cogniaErrors, type Material } from "./types.js";

const searchKinds = [{ kind: "cognia_material", title: "Material", surface: COGNIA_PLUGIN_ID }];
const subjectReader = defineSubjectContextAction("cognia.subject.read", "cognia_material", "Cognia material", ["cognia:read"], "project");
const entries = defineSearchEntriesAction("cognia.search.entries", searchKinds, "Cognia materials", ["cognia:read"], "project");

/** Cognia's part in the system search: the person's imported knowledge (not attachments), in the partition it is enabled in. */
export const cogniaSearchActions = {
  // Its own refresh policy marks a source that announces its changes: the index trusts a listed revision until told otherwise.
  entries: { ...entries, action: { ...entries.action, search_source: { kinds: searchKinds, refresh: {} } } },
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
  /** The side panel's file tab (specs/archive/side-panel): the person's knowledge by folder; previews read `subject`. */
  files: defineFileEntriesAction("cognia.files.entries", [{ kind: "cognia_material", title: "Material", surface: COGNIA_PLUGIN_ID }], "Cognia materials", ["cognia:read"], "project"),
};

const revisionOf = (material: Material) => `${material.revision}:${material.hash}`;
const titleOf = (material: Material) => material.title || material.path.split("/").at(-1) || material.id;

export function createCogniaSearchHandlers(withStore: <T>(run: (store: CogniaStore) => T) => T): ActionHandlerBinding[] {
  return [
    bindSearchEntriesHandler(cogniaSearchActions.entries, () => withStore(store => store.materials().filter(material => material.role !== "attachment").map(material => ({
      subject: { kind: "cognia_material", id: material.id }, revision: revisionOf(material), title: titleOf(material),
      summary: searchText([...material.tags, ...material.aliases, material.path].join(" "), 600), updated_at: material.updated_at, content: "context" as const,
      open: { surface: COGNIA_PLUGIN_ID, id: material.id } })))),
    bindFileEntriesHandler(cogniaSearchActions.files, () => withStore(store => store.materials().filter(material => material.role !== "attachment").map(material => ({
      subject: { kind: "cognia_material", id: material.id }, revision: revisionOf(material), title: titleOf(material),
      folder: material.path.split("/").slice(0, -1).filter(Boolean).slice(0, 32), media_type: "text/markdown", size: null, updated_at: material.updated_at,
      open: { surface: COGNIA_PLUGIN_ID, id: material.id } })))),
    bindActionHandler(cogniaSearchActions.subject, (input, caller) => withStore(store => {
      let material: Material;
      try { material = store.read(input.subject_id); }
      catch (error) {
        if ((error as { code?: string })?.code === "cognia.not_found") throw cogniaErrors.not_found("Material not found", { key: "cognia.error.material-not-found" });
        throw error;
      }
      return subjectContextPage({ subject: { kind: "cognia_material", id: material.id }, revision: revisionOf(material), title: titleOf(material),
        content: material.role === "attachment" ? "" : material.body, open: { surface: COGNIA_PLUGIN_ID, id: material.id } }, input, caller);
    })),
  ];
}

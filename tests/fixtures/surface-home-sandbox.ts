import { defineSubjectContextAction, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { definePresentationOverviewAction, definePresentationValuesAction } from "@molis-ai/molis-work-contracts/platform/presentation";
import { newPublisher, signedPackage } from "./code-package.js";

/**
 * A signed code package that presents its notes: an overview with a starting point (the add command's `intake.start`, whose form opens
 * on the stage's `editor` panel), and with `editorDialog` the subject context and field readers for its notes. Each delegated action is
 * consumed, and the command calls it before it appends. The page itself is the plugin's own `client.mjs` (none here): the old component
 * tree with its dialog editor and component submit went with the sandbox format (batch 113 X-2a).
 */
export function presentingPackage(scope: "project" | "home", delegated: readonly ActionDefinition[], options: { editorDialog?: boolean; distinctForms?: boolean; objectCard?: boolean } = {}) {
  const { editorDialog, distinctForms, objectCard } = options;
  const kind = "sandbox-home-note", secondKind = "sandbox-home-appendix";
  const prefix = "fixture.notes", alternate = delegated[1];
  const start = (id: string) => ({ capability_id: prefix + "." + id, version: 1 });
  const output = { summary: { literal: "Add your first note" }, subjects: [], start: [start("add")] };
  return signedPackage(newPublisher(), (files, manifest) => {
    const [list, add] = manifest.actions!;
    const intake = (id: string, title: string, hint: string, panel: string) => ({ intake_id: id, item_kind: kind, title, verb: title, describe: hint,
      accepts: [], examples: [], start: { title, hint, open: { view_id: "app", panel } } });
    const writer = (id: string, title: string, hint: string, panel: string) =>
      ({ ...add!, capability_id: prefix + "." + id, action: { ...add!.action, scope, intake: intake(id, title, hint, panel) } });
    const overview = definePresentationOverviewAction(prefix + ".overview", 1, "Notes overview", [], scope);
    const actions: unknown[] = [{ ...list!, action: { ...list!.action, scope } }, writer("add", "New note", "Write a note", "editor"), overview];
    if (alternate) actions.push(writer("alternate", "Another note", "Write it another way", "alternate-editor"));
    if (editorDialog) {
      actions.push(defineSubjectContextAction(prefix + ".context", 1, kind, "Note context", [], scope),
        definePresentationValuesAction(prefix + ".values", 1, distinctForms ? [kind, secondKind] : [kind], "Note fields", [], scope));
      if (distinctForms) actions.push(defineSubjectContextAction(prefix + ".appendix", 1, secondKind, "Appendix context", [], scope));
    }
    manifest.actions = actions as PluginManifest["actions"];
    manifest.capabilities = { ...manifest.capabilities, consumes: delegated.map(definition => definition.capability_id) };
    manifest.ui = { contributions: [], views: [{ view_id: "app", slot: "stage", title: "Notes" }] } as unknown as PluginManifest["ui"];
    manifest.presentation = {
      objects: editorDialog ? [{ kind, fields: [{ key: "title", role: "title" }], forms: { row: { fields: ["title"] }, ...(objectCard ? { card: { fields: ["title"] } } : {}) } },
        ...(distinctForms ? [{ kind: secondKind, fields: [{ key: "title", role: "title" }, { key: "summary", role: "summary" }], forms: { row: { fields: ["title", "summary"] } } }] : [])] : [],
      overview: { capability_id: overview.capability_id, version: overview.version, start: [start("add"), ...(alternate ? [start("alternate")] : [])] },
    } as PluginManifest["presentation"];
    files[PLUGIN_PACKAGE_FILES.entry] = `const P = ${JSON.stringify(prefix)}, declared = new Set(${JSON.stringify((actions as Array<{ capability_id: string }>).map(action => action.capability_id))});
const noteKind = ${JSON.stringify(kind)}, appendixKind = ${JSON.stringify(distinctForms ? secondKind : null)};
const overview = ${JSON.stringify(output)}, delegated = ${JSON.stringify(delegated.map(definition => ({ capability_id: definition.capability_id, version: definition.version })))};
export default {
  start(context) {
    const { storage, actions } = context.services;
    const notes = () => JSON.parse(storage.get("notes") ?? "[]");
    const writer = delegate => async (_caller, input) => {
      if (delegate) await actions.invoke(delegate, null);
      const rows = notes();
      rows.push({ id: String(rows.length + 1), text: input.text });
      storage.set("notes", JSON.stringify(rows));
      return true;
    };
    const noteContext = (_caller, { subject_id }) => {
      const note = notes().find(note => note.id === subject_id);
      if (!note) throw Error("Note not found");
      return { subject: { kind: noteKind, id: note.id }, revision: note.id, title: note.text, content: note.text, truncated: false, open: { surface: "workbench", id: note.id } };
    };
    return { kind: "app", views: [], actions: [
      { capability_id: P + ".list", version: 1, handle: () => notes() },
      { capability_id: P + ".add", version: 1, handle: writer(delegated[0]) },
      { capability_id: P + ".alternate", version: 1, handle: writer(delegated[1]) },
      { capability_id: P + ".overview", version: 1, handle: () => ({ ...overview, subjects: ${editorDialog ? "notes().slice(-2).flatMap(note => [noteKind, appendixKind].filter(Boolean).map(kind => ({ kind, id: note.id })))" : "[]"} }) },
      { capability_id: P + ".context", version: 1, handle: noteContext },
      { capability_id: P + ".values", version: 1, handle: (_caller, { subjects, fields }) => {
        const rows = notes();
        return { items: subjects.map(subject => {
          const note = rows.find(note => note.id === subject.id);
          return note ? { subject, revision: note.id, state: "ok", values: {
            ...(fields.includes("title") ? { title: note.text } : {}),
            ...(fields.includes("summary") ? { summary: "Only the appendix row requested this field" } : {}),
          } } : { subject, revision: "0", state: "deleted" };
        }) };
      } },
      { capability_id: P + ".appendix", version: 1, handle: (caller, input) => {
        const result = noteContext(caller, input);
        return { ...result, subject: { ...result.subject, kind: appendixKind } };
      } },
    ].filter(action => declared.has(action.capability_id)) };
  },
};
`;
  }, { scope });
}

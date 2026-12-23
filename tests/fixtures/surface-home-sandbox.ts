import { defineSubjectContextAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { definePresentationOverviewAction, definePresentationValuesAction } from "@molis-ai/molis-work-contracts/platform/presentation";
import { packageAuthor, PACKAGE_ACTIONS, codeBundle, withSubjectReader } from "./code-package.js";

/**
 * A signed code package that presents its notes: an overview on the project's first page, and with `editorDialog` the subject context and
 * field readers for its notes. Its page (`client.mjs`) lists the notes it keeps and, when the workbench opens one of them
 * (`molis-work:select-item`), marks and focuses that record. With `startPanel` its stage declares the editor overlay named
 * by the add action's intake. A note is kept by calling the package's own action.
 */
export function presentingPackage(scope: "project" | "home", options: { editorDialog?: boolean; distinctForms?: boolean; objectCard?: boolean; startPanel?: boolean } = {}) {
  const { editorDialog, distinctForms, objectCard } = options;
  const kind = "sandbox-home-note", secondKind = "sandbox-home-appendix";
  const prefix = "fixture.notes";
  const start = { capability_id: PACKAGE_ACTIONS.add };
  const output = { summary: { literal: "Add your first note" }, items: [], next_cursor: null, start: [start] };
  return codeBundle(packageAuthor(), (files, manifest) => {
    const [list, add] = manifest.actions!;
    const overview = definePresentationOverviewAction(prefix + ".overview", "Notes overview", [], scope);
    // The overview's starting point is the add action: its intake says the stage opens to write one (the stage's own page decides how).
    const intake = { intake_id: "add", item_kind: kind, title: "New note", verb: "New note", describe: "Write a note", accepts: [], examples: [],
      start: { title: "New note", hint: "Write a note", open: { view_id: "app", panel: "editor" } } };
    const actions: unknown[] = [{ ...list!, action: { ...list!.action, scope } }, { ...add!, action: { ...add!.action, scope, intake } }, overview];
    if (editorDialog) {
      actions.push(defineSubjectContextAction(prefix + ".context", kind, "Note context", [], scope),
        definePresentationValuesAction(prefix + ".values", distinctForms ? [kind, secondKind] : [kind], "Note fields", [], scope));
      if (distinctForms) actions.push(defineSubjectContextAction(prefix + ".appendix", secondKind, "Appendix context", [], scope));
    }
    manifest.actions = actions as PluginManifest["actions"];
    const contributionId = manifest.plugin_uuid + ".app";
    manifest.ui = { contributions: [contributionId], views: [{ view_id: "app", slot: "stage", title: "Notes", contribution_id: contributionId }] } as PluginManifest["ui"];
    manifest.presentation = {
      objects: editorDialog ? [{ kind, fields: [{ key: "title", role: "title" }], forms: { row: { fields: ["title"] }, ...(objectCard ? { card: { fields: ["title"] } } : {}) } },
        ...(distinctForms ? [{ kind: secondKind, fields: [{ key: "title", role: "title" }, { key: "summary", role: "summary" }], forms: { row: { fields: ["title", "summary"] } } }] : [])] : [],
      overview: { capability_id: overview.capability_id, start: [start] },
    } as PluginManifest["presentation"];
    const descriptor = { contribution_id: contributionId, kind: "primary-page", label: "Notes",
      surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
        ...(options.startPanel ? [{ surface_id: "editor", target_slot_id: "workbench.overlay", format: "declarative-html" }] : [])], slots: [] };
    files[PLUGIN_PACKAGE_FILES.entry] = withSubjectReader(`const P = ${JSON.stringify(prefix)}, descriptor = ${JSON.stringify(descriptor)}, declared = new Set(${JSON.stringify((actions as Array<{ capability_id: string }>).map(action => action.capability_id))});
const noteKind = ${JSON.stringify(kind)}, appendixKind = ${JSON.stringify(distinctForms ? secondKind : null)};
const overview = ${JSON.stringify(output)};
export default {
  start(context) {
    const { storage } = context.services;
    const notes = () => JSON.parse(storage.get("notes") ?? "[]");
    const noteContext = (_caller, input) => {
      const { subject_id } = input;
      const note = notes().find(note => note.id === subject_id);
      if (!note) throw Error("Note not found");
      return fixtureSubjects.subjectContext({ subject: { kind: noteKind, id: note.id }, revision: note.id, title: note.text, content: note.text, open: { surface: "workbench", id: note.id } }, input);
    };
    return { views: [{ descriptor }], actions: [
      { capability_id: P + ".list", version: 1, handle: () => notes() },
      { capability_id: P + ".add", version: 1, handle: (_caller, input) => {
        const rows = notes();
        rows.push({ id: String(rows.length + 1), text: input.text });
        storage.set("notes", JSON.stringify(rows));
        return true;
      } },
      { capability_id: P + ".overview", version: 1, handle: () => ({ ...overview, items: ${editorDialog ? "notes().slice(-2).flatMap(note => [noteKind, appendixKind].filter(Boolean).map(kind => ({ kind, id: note.id })))" : "[]"} }) },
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
`);
    files[PLUGIN_PACKAGE_FILES.client] = `const LIST = { capability_id: ${JSON.stringify(PACKAGE_ACTIONS.list)}, version: 1 };
export default host => {
  const task = host.view.task;
  if (task) {
    const close = document.createElement("button");
    close.textContent = "Close";
    close.onclick = () => task.close();
    const history = document.createElement("output");
    const show = input => { history.append(input.id); };
    show(task.input);
    host.scope.own(task.subscribe(show));
    host.root.replaceChildren(history, close);
    return;
  }
  const list = document.createElement("ul");
  host.root.replaceChildren(list);
  let wanted = null;
  const mark = () => {
    for (const item of list.children) {
      const current = item.dataset.recordId === wanted;
      item.toggleAttribute("aria-current", current);
      if (current) { item.setAttribute("aria-current", "true"); item.focus(); }
    }
  };
  host.root.addEventListener("molis-work:select-item", event => {
    event.preventDefault();
    if (event.detail?.panel === "editor") {
      const dialog = document.createElement("dialog");
      const input = document.createElement("input");
      input.name = "note";
      const save = document.createElement("button");
      save.textContent = "Save";
      save.onclick = async () => {
        await host.invokeAction({ capability_id: ${JSON.stringify(PACKAGE_ACTIONS.add)}, version: 1 }, { text: input.value });
        dialog.close();
      };
      dialog.append(input, save);
      dialog.onclose = () => { dialog.remove(); mark(); };
      host.root.append(dialog);
      dialog.showModal();
      return;
    }
    wanted = event.detail?.itemId ?? null;
    mark();
  });
  host.invokeAction(LIST, {}).then(notes => {
    list.replaceChildren(...notes.map(note => {
      const item = document.createElement("li");
      item.tabIndex = -1; item.textContent = note.text; item.dataset.recordId = note.id;
      const open = document.createElement("button");
      open.id = "open-" + note.id;
      open.textContent = "Open";
      open.onclick = () => host.view.openTask({ id: note.id });
      item.append(open);
      return item;
    }));
    mark();
  });
};
`;
  }, { scope });
}

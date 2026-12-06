import { defineSubjectContextAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_PACKAGE_FILES, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { newPublisher, signedPackage, withSubjectReader } from "./code-package.js";

type ReaderFixture = { title: string; content: string; invalidOpenId: string };

/** The fixture's actions: the references it keeps, and (with a reader) its own subject-context read of one. */
export const SLOT_ACTIONS = { list: "fixture.references.list", save: "fixture.references.save", context: "fixture.references.context" } as const;
/** The position its stage declares for other plugins' objects, drawn by the trusted shell. */
export const ORIGINALS_SLOT = "references.originals";
/** The element its page hands the shell for that position. */
export const SLOT_ELEMENT = "[data-reference-slot]";

/**
 * A signed code package whose stage keeps object references and declares one object slot (`references.originals`, card form). Its page
 * (`client.mjs`) only reserves that position for the references it keeps; the shell reads and draws the objects outside the page. With a
 * reader, the package also answers its own subject-context read, opening a stage that does not exist for `invalidOpenId`.
 */
export function signedObjectSlot(pluginId: string, kind: string, reader?: ReaderFixture, publisher = newPublisher()) {
  const contributionId = pluginId + ".app";
  const descriptor = { contribution_id: contributionId, kind: "primary-page", label: "Original references",
    surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }],
    slots: [{ slot_id: ORIGINALS_SLOT, accepts: [], accepts_forms: ["card"] }] };
  const entry = `const kind = ${JSON.stringify(kind)}, reader = ${JSON.stringify(reader ?? null)}, descriptor = ${JSON.stringify(descriptor)};
export default {
  start(context) {
    const storage = context.services.storage;
    const references = () => JSON.parse(storage.get("references") ?? "[]");
    const actions = [
      { capability_id: ${JSON.stringify(SLOT_ACTIONS.list)}, version: 1, handle: () => references() },
      { capability_id: ${JSON.stringify(SLOT_ACTIONS.save)}, version: 1, handle: (_caller, input) => { storage.set("references", JSON.stringify([{ kind, id: input.id }])); return true; } },
    ];
    if (reader) actions.push({ capability_id: ${JSON.stringify(SLOT_ACTIONS.context)}, version: 1, handle: (_caller, input) => {
      const { subject_id } = input;
      const subject = references().find(entry => entry.id === subject_id);
      if (!subject) throw Error("The owner no longer holds this object");
      return fixtureSubjects.subjectContext({ subject, title: reader.title, content: reader.content, revision: "1",
        open: { surface: subject_id === reader.invalidOpenId ? "foreign-stage" : "workbench", id: subject_id } }, input);
    } });
    return { kind: "app", views: [{ descriptor, render: () => "" }], actions };
  },
};
`;
  const client = `const LIST = { capability_id: ${JSON.stringify(SLOT_ACTIONS.list)}, version: 1 };
export default host => {
  const slot = document.createElement("div");
  slot.setAttribute("data-reference-slot", "");
  host.root.replaceChildren(slot);
  host.invokeAction(LIST, {}).then(subjects => { host.view.surfaceSlot(slot, { slot_id: ${JSON.stringify(ORIGINALS_SLOT)}, subjects }); });
};
`;
  const common = { scope: "project", audiences: ["user", "agent", "workflow", "mcp"], permissions: ["storage:private"], subject_kinds: [] } as const;
  const reference = { type: "object", properties: { kind: { type: "string" }, id: { type: "string" } }, required: ["kind", "id"] };
  const actions: unknown[] = [
    { capability_id: SLOT_ACTIONS.list, version: 1, operation: "query", action: { ...common, title: "List references", description: "Read the references this plugin keeps.",
      kind: "query", effect: "read", input_schema: { type: "object", properties: {} }, output_schema: { type: "array", items: reference } } },
    { capability_id: SLOT_ACTIONS.save, version: 1, operation: "command", action: { ...common, title: "Keep a reference", description: "Keep one original reference.",
      kind: "operation", effect: "local_write", input_schema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] }, output_schema: { type: "boolean" } } },
  ];
  if (reader) {
    // A free reader: the shell may draw its title as a fallback in a slot (horizontal/surfaces `isSurfaceFallbackReader`).
    const context = defineSubjectContextAction(SLOT_ACTIONS.context, 1, kind, "Reference context", [], "project");
    actions.push({ ...context, action: { ...context.action, execution: { cost: "none" } } });
  }
  return signedPackage(publisher, (files, manifest) => {
    files[PLUGIN_PACKAGE_FILES.entry] = reader ? withSubjectReader(entry) : entry;
    files[PLUGIN_PACKAGE_FILES.client] = client;
    return { ...manifest, actions: actions as PluginManifest["actions"],
      ui: { contributions: [contributionId], views: [{ view_id: "app", slot: "stage", title: "Original references", contribution_id: contributionId }] } } as PluginManifest;
  }, { pluginId, name: "Original references" });
}

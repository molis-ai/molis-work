import { PLUGIN_PACKAGE_FILES } from "@molis-ai/molis-work-contracts/platform/plugin";
import { defineArtifactCompareAction, defineArtifactContinueAction, defineArtifactPinAction } from "@molis-ai/molis-work-plugin-sdk";
import { artifactPreview } from "./artifact-preview.js";
import { codeBundle, PACKAGE_PLUGIN_ID } from "./code-package.js";
import { servicesCode } from "./code-package-services.js";

/** An installed package whose notes the person can publish: what an outside author writes for it, and nothing the platform knows of. */
export const PACKAGE_NOTE_KIND = "package_note", PACKAGE_NOTE_TYPE = "package.note";
export const packageNotePermissions = ["storage:private", "artifact:write", "notes:read", "notes:write"];
const id = (name: string) => `${PACKAGE_PLUGIN_ID}.${name}`;
export const packageNotes = { save: id("save"), list: id("list"), pin: id("pin"), compare: id("compare"), resume: id("continue") };

const save = `await services.database.transaction(caller.beforeEffect, tx => {
    tx.run("INSERT INTO notes (id, text) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET text = excluded.text", [input.id, input.text]); });
  return { id: input.id };`;
const pin = `const note = services.database.get("SELECT text FROM notes WHERE id = ?", [input.subject_id]);
  if (!note) throw Object.assign(new Error("gone"), { name: "ActionError", code: "package.not_found", kind: "not_found" });
  const kept = await services.fixedVersions.fix({ object_kind: kind, object_id: input.subject_id, title: "Note", artifact_type_id: type, schema_version: 1, content: { json: snapshot(note, input.subject_id) } });
  return { artifact: { version_uuid: kept.version.version_uuid }, recovered: !kept.created };`;
const preview = `const content = await services.fixedVersions.readJson(input.artifact.version_uuid, type);
  return { subject: { kind: "artifact", id: input.artifact.version_uuid }, revision: String(input.artifact.version), title: input.artifact.title, media_type: "text/plain", encoding: "utf8", data: content.text, truncated: false };`;
const resume = `const content = await services.fixedVersions.readJson(input.artifact.version_uuid, type), id = input.request_id;
  await services.database.transaction(caller.beforeEffect, tx => { tx.run("INSERT OR IGNORE INTO notes (id, text) VALUES (?, ?)", [id, content.text]); });
  return { open: { surface: plugin, id, title: input.artifact.title } };`;

const compare = `const note = services.database.get("SELECT text FROM notes WHERE id = ?", [input.artifact.origin.subject.id]);
  return { state: !note ? "missing" : services.fixedVersions.matchesJson(input.artifact.version_uuid, type, snapshot(note, input.artifact.origin.subject.id)) ? "same" : "changed" };`;

export function publishingBundle() {
  return codeBundle(undefined, (files, manifest) => {
    const shown = artifactPreview(PACKAGE_PLUGIN_ID, PACKAGE_NOTE_TYPE), permissions = packageNotePermissions;
    const actions = [shown.definition, defineArtifactPinAction(packageNotes.pin, PACKAGE_NOTE_KIND, "Note", permissions), defineArtifactCompareAction(packageNotes.compare, "Note", ["notes:read"]),
      defineArtifactContinueAction(packageNotes.resume, "Note", permissions, { item_kind: PACKAGE_NOTE_KIND, artifact_types: [{ artifact_type_id: PACKAGE_NOTE_TYPE, schema_version: 1 }] }),
      ...[["save", "command", "local_write", { id: { type: "string" }, text: { type: "string" } }], ["list", "query", "read", {}]].map(([name, operation, effect, properties]) => ({
        capability_id: id(name as string), operation, action: { title: "Notes", description: "Keep or list notes", kind: operation === "query" ? "query" : "operation", scope: "project", effect,
          audiences: ["user"], permissions, scheduling: "concurrent", subject_kinds: [], input_schema: { type: "object", properties } } }))];
    files[PLUGIN_PACKAGE_FILES.entry] = servicesCode({ [packageNotes.save]: save, [packageNotes.list]: 'return services.database.all("SELECT id, text FROM notes ORDER BY id").map(row => ({ ...row }));',
      [packageNotes.pin]: pin, [packageNotes.compare]: compare, [packageNotes.resume]: resume, [shown.definition.capability_id]: preview },
    `const kind = ${JSON.stringify(PACKAGE_NOTE_KIND)}, type = ${JSON.stringify(PACKAGE_NOTE_TYPE)}, plugin = ${JSON.stringify(PACKAGE_PLUGIN_ID)};
    const snapshot = (note, id) => ({ text: note.text, folder_id: "personal-folder", ...(id === "note-1" ? { links: [{ kind, id: "private-peer" }] } : {}) });`);
    return { ...manifest, permissions: permissions.map(permission => ({ permission, reason: "Keep notes" })),
      databases: { partition: { version: 1, read_permission: "notes:read", write_permission: "notes:write", schema: "CREATE TABLE notes (id TEXT PRIMARY KEY, text TEXT NOT NULL);" } },
      artifacts: { produces: [{ ...shown.type, pin: { capability_id: packageNotes.pin }, compare: { capability_id: packageNotes.compare } }], consumes: [] },
      push: { kinds: [{ kind: PACKAGE_NOTE_KIND, pin_action: packageNotes.pin, preview_action: shown.definition.capability_id, continue_action: packageNotes.resume, local_refs: [{ path: "/folder_id", on_push: "strip" }, { path: "/links", on_push: "remap" }] }] },
      // Keeping a version and writing a copy both wait: an action that does says so, or its writes are refused.
      actions: actions.map(item => item.operation === "command" ? { ...item, action: { ...item.action, scheduling: "concurrent" } } : item) } as never;
  });
}

import { ActionError, attentionEntries, bindActionHandler, bindArtifactPreview, bindFileEntriesHandler, bindPluginActionRoute, bindSearchEntriesHandler, isRecord, type PluginDefinition, type UiPageContribution } from "@molis-ai/molis-work-plugin-sdk";
import { PROBE_KEEP_JOB, PROBE_PLUGIN_ID, PROBE_SUBJECT_KIND, probeActions, type ProbeNote } from "./actions.js";
import { CREATED, NOTE_TYPE, PAGE, attention, probeManifest } from "./manifest.js";
import { probeMethods, probePromptBodies } from "./methods.js";
import { readNotes, serviceCalls } from "./service.js";
import { notebookSettings } from "./settings.js";

export const page: UiPageContribution = {
  descriptor: { contribution_id: PAGE, kind: "primary-page", label: "Probe", slots: [],
    surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
      { surface_id: "aside", target_slot_id: "workbench.side", format: "declarative-html" }] },
};

export function createProbePlugin(): PluginDefinition {
  return {
    manifest: probeManifest, methods: probeMethods, prompt_bodies: probePromptBodies,
    event_types: [{ ...CREATED, validate(payload) {
      if (typeof payload !== "string") throw new ActionError("actions.input_invalid", "Note event requires a note ID", { text_key: "common.error.invalid" });
      return payload;
    } }],
    async start(context) {
      const { database, storage, background, events, outputs, fixedVersions, notifications, due } = context.services ?? {};
      if (!database || !storage || !background || !events || !outputs || !fixedVersions || !notifications || !due) {
        throw new ActionError("actions.unredeemed", "Required note services are unavailable", { text_key: "common.error.unavailable" });
      }
      background.keep(PROBE_KEEP_JOB, control => new Promise<void>(resolve => {
        if (control.signal.aborted) resolve(); else control.signal.addEventListener("abort", () => resolve(), { once: true });
      }));
      const read = () => database.all("SELECT * FROM notes ORDER BY created_at, id") as ProbeNote[];
      const find = (id: string) => {
        const note = database.get("SELECT * FROM notes WHERE id = ?", [id]) as ProbeNote | null;
        if (!note) throw new ActionError("actions.not_found", "Note not found", { text_key: "probe.error.note-missing" });
        return note;
      };
      const entry = (note: ProbeNote) => ({ subject: { kind: PROBE_SUBJECT_KIND, id: note.id }, revision: note.updated_at,
        updated_at: note.updated_at, open: { surface: PROBE_PLUGIN_ID, id: note.id } });
      let delivered: string | null = null, received: string | null = null;
      const notebook = notebookSettings(storage, context.install_id);
      return { views: [page], ...serviceCalls(probeManifest),
        onEvent(event) { delivered = String(event.payload); },
        onUpstreamReady(inputs) { received = inputs.received.version_uuid; },
        onDue() { return { reminder: null }; },
        routes: [
          bindPluginActionRoute(context, probeActions.list, () => ({})),
          bindPluginActionRoute(context, probeActions.create, request => {
            if (!isRecord(request.body) || typeof request.body.title !== "string") {
              throw new ActionError("actions.input_invalid", "Note creation requires a string title", { text_key: "common.error.invalid" });
            }
            return { title: request.body.title };
          }),
        ],
        actions: [
          readNotes.handler,
          notebook.read, notebook.write,
          bindActionHandler(probeActions.list, () => ({ notes: read(), delivered, received, due: due.list().items.map(item => item.entry_key) })),
          bindActionHandler(probeActions.create, async ({ title }, caller) => {
            const now = new Date().toISOString(), id = crypto.randomUUID();
            await database.transaction(caller.beforeEffect, tx => tx.run("INSERT INTO notes VALUES (?, ?, ?, ?)", [id, title, now, now]));
            events.publish({ ...CREATED, payload: id });
            return { note: find(id) };
          }),
          bindActionHandler(probeActions.remove, async ({ id, expected_updated_at }, caller) => {
            if (find(id).updated_at !== expected_updated_at) throw new ActionError("actions.conflict", "Note changed before removal", { text_key: "probe.error.note-changed" });
            await database.transaction(caller.beforeEffect, tx => tx.run("DELETE FROM notes WHERE id = ?", [id]));
            return { ok: true };
          }),
          bindActionHandler(probeActions.share, async ({ id }, caller) => {
            const note = find(id);
            await database.transaction(caller.beforeEffect, tx => attentionEntries(tx, attention).create({ subject_type: PROBE_SUBJECT_KIND, subject_id: id, reason: "shared" }));
            due.register({ entry_key: id, due_at: new Date(Date.now() + 86_400_000).toISOString() });
            // The note is fixed as the probe keeps it (`services.fixedVersions`); the 成果库 lists the version and the port carries it.
            const { version } = await fixedVersions.fix({ ...NOTE_TYPE, object_kind: PROBE_SUBJECT_KIND, object_id: id, title: note.title,
              content: { json: { text: note.title } }, source_revision: note.updated_at });
            const { version_uuid } = outputs.select({ port: "shared", reference: { version_uuid: version.version_uuid }, expected_reference: null });
            const receipt = await notifications.send({ key: id, title: note.title, summary: note.title, body: note.title });
            return { version_uuid, notified: receipt.created };
          }),
          bindArtifactPreview(probeActions.preview, NOTE_TYPE.artifact_type_id, artifact => ({ media_type: "text/plain", text: artifact.title })),
          bindSearchEntriesHandler(probeActions.search, () => read().map(note => ({ ...entry(note), title: note.title, summary: "", content: "summary" }))),
          bindFileEntriesHandler(probeActions.files, () => read().map(note => ({ ...entry(note), title: note.title + ".txt", folder: [], media_type: "text/plain", size: null }))),
        ],
      };
    },
  };
}

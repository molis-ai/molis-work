import { ActionError, attentionEntries, bindActionHandler, createCreationTokenStore, bindArtifactPreview, bindFileEntriesHandler, bindPluginActionRoute, bindSearchEntriesHandler, isRecord, type PluginDatabaseReader, type PluginDefinition, type UiPageContribution } from "@molis-ai/molis-work-plugin-sdk";
import { PROBE_KEEP_JOB, PROBE_PLUGIN_ID, PROBE_SUBJECT_KIND, probeActions, type ProbeNote } from "./actions.js";
import { CREATED, NOTE_TYPE, PAGE, attention, probeManifest } from "./manifest.js";
import { probeMethods, probePromptBodies } from "./methods.js";
import { readNotes, serviceCalls } from "./service.js";
import { notebookSettings } from "./settings.js";

// Only the call that created an unchanged note can take it back. The ledger is local to this installation, outside the sync projection.
const creations = createCreationTokenStore({
  table: "probe_creations", idColumn: "note_id", versionColumn: "created_version",
  errors: {
    invalidToken: () => new ActionError("actions.forbidden", "No matching note creation receipt", { text_key: "probe.error.undo-unavailable" }),
    edited: () => new ActionError("actions.conflict", "Note changed before removal", { text_key: "probe.error.note-changed" }),
  },
});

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
      const find = (id: string, reader: PluginDatabaseReader = database) => {
        const note = reader.get("SELECT * FROM notes WHERE id = ?", [id]) as ProbeNote | null;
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
          bindActionHandler(probeActions.create, async ({ title }) => {
            const now = new Date().toISOString(), id = crypto.randomUUID();
            const creation_token = await database.transaction(tx => {
              tx.run("INSERT INTO notes VALUES (?, ?, ?, ?)", [id, title, now, now]);
              return creations.keep(tx, id, Date.parse(now));
            });
            events.publish({ ...CREATED, payload: id });
            return { note: { id, title, created_at: now, updated_at: now }, creation_token };
          }),
          bindActionHandler(probeActions.remove, async ({ id, creation_token }) => {
            await database.transaction(tx => {
              creations.consume(tx, id, creation_token, { readCurrentVersion() {
                const current = tx.get("SELECT updated_at FROM notes WHERE id = ?", [id]);
                if (!current) throw new ActionError("actions.not_found", "Note not found", { text_key: "probe.error.note-missing" });
                return Date.parse(String(current.updated_at));
              } });
              tx.run("DELETE FROM notes WHERE id = ?", [id]);
              attentionEntries(tx, attention).deleteSubject(PROBE_SUBJECT_KIND, id);
            });
            due.cancel(id);
            await notifications.settle({ id });
            return { ok: true };
          }),
          bindActionHandler(probeActions.share, async ({ id }, caller) => {
            const note = find(id);
            // The note is fixed as the probe keeps it (`services.fixedVersions`); the 成果库 lists the version and the port carries it.
            const { version } = await fixedVersions.fix({ ...NOTE_TYPE, object_kind: PROBE_SUBJECT_KIND, object_id: id, title: note.title,
              content: { json: { text: note.title } }, source_revision: note.updated_at });
            // Pinning can finish after undo. Never re-create the mark or announce a note that no longer exists.
            await database.transaction(tx => {
              find(id, tx);
              attentionEntries(tx, attention).create({ subject_type: PROBE_SUBJECT_KIND, subject_id: id, reason: "shared" });
            });
            await caller.beforeEffect();
            find(id);
            due.register({ entry_key: id, due_at: new Date(Date.now() + 86_400_000).toISOString() });
            const { version_uuid } = outputs.select({ port: "shared", reference: { version_uuid: version.version_uuid } });
            const receipt = await notifications.send({ channel_id: "shared", key: version_uuid, title: { key: "probe.notification.is-shared" }, body: note.title, open: { surface: PROBE_PLUGIN_ID, id, title: note.title } });
            return { version_uuid, notified: receipt.outcome !== "same" };
          }),
          bindArtifactPreview(probeActions.preview, NOTE_TYPE.artifact_type_id, artifact => ({ media_type: "text/plain", text: artifact.title })),
          bindSearchEntriesHandler(probeActions.search, () => read().map(note => ({ ...entry(note), title: note.title, summary: "", content: "summary" }))),
          bindFileEntriesHandler(probeActions.files, () => read().map(note => ({ ...entry(note), title: note.title + ".txt", folder: [], media_type: "text/plain", size: null }))),
        ],
      };
    },
  };
}

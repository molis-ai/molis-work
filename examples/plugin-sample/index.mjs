import { ObjectChanges, sha256Json, blobFromBytes, pageCaller, subjectContextPage, pageByKey, defineErrorCodes, definePlugin, pollingSource, defineAction, bindActionHandler, bindOwnerPluginAction, bindPluginActionRoute, bindArtifactPreview, directoryList, localDate } from "@molis-ai/molis-work-plugin-sdk";
import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { defineStateMachine } from "@molis-ai/molis-work-plugin-sdk/state-machine";
import manifest from "./manifest.json" with { type: "json" };

const GREETING_LIMIT = 80;
const noteErrors = defineErrorCodes("notes", {
  attachment_changed: "conflict",
  file_empty: "invalid",
  file_unsupported: "invalid",
  not_found: "not_found",
  result_missing: "not_found",
  setting_invalid: "invalid",
  words_missing: "invalid",
});

const resultMachine = defineStateMachine({
  ...manifest.state_machines[0],
  transitions: { save: { from: ["empty", "saved"], to: "saved" } },
});

export default definePlugin({
  manifest,
  async start(context) {
    const services = context.services;
    if (!services?.storage || !services.actions) throw new Error("This sample requires the Molis Work application Host");
    const storage = services.storage;
    // A result is one fixed version of the sample's counter: the plugin keeps it itself (`services.fixedVersions`), and the 成果库 lists it.
    const RESULT_TYPE = "com.example.note", COUNTER = { object_kind: "counter", object_id: "sample" };
    function fixedVersions() {
      if (!services.fixedVersions) throw new Error("Saving a result requires a Molis Work Home partition");
      return services.fixedVersions;
    }
    // Action names are the sample's own words, not derived from its UUID.
    const definition = name => manifest.actions.find(action => action.capability_id === "com.example.notes." + name);
    const healthAction = definition("health"), readAction = definition("results.read"), publishAction = definition("results.publish"), previewAction = definition("results.preview");
    // Publish the count, fixed version and its title in a single write. A background poll has no page language.
    function savedResult() {
      const value = storage.get("saved-result");
      if (value === null) return null;
      const saved = JSON.parse(value);
      if (!Number.isSafeInteger(saved?.count) || saved.count < 1 || typeof saved.version_uuid !== "string" || typeof saved.title !== "string") {
        throw new Error("Invalid saved result");
      }
      return saved;
    }
    // A version is named by its UUID; its ordinal is the number the sample shows.
    async function resultAt(version_uuid) {
      const fixed = fixedVersions(), result = fixed.get(version_uuid);
      // A refusal a person may see names its words; the message is English, for developers to debug.
      if (!result) throw noteErrors.result_missing("Published result could not be read", { key: "notes.error.result-missing" });
      return { version_uuid, version: result.ordinal, payload: await fixed.readJson(version_uuid, RESULT_TYPE) };
    }
    // Keep the read, fix and count together for this activation. Identical content is one version, even across overlapping calls.
    let publishing = Promise.resolve();
    function publishInOrder(caller) {
      const result = publishing.then(() => publishResult(caller));
      publishing = result.then(() => undefined, () => undefined);
      return result;
    }
    async function publishResult(caller) {
      caller.signal?.throwIfAborted();
      const count = savedResult()?.count ?? 0;
      resultMachine.assert(count === 0 ? "empty" : "saved", "save");
      const sequence = count + 1, payload = { title: t.text("notes.result.title"), sequence };
      // The platform keeps the bytes first and the record second; the same content fixed again answers the version it already has.
      const { version } = await fixedVersions().fix({ ...COUNTER, artifact_type_id: RESULT_TYPE, schema_version: 1, title: payload.title,
        content: { json: payload }, source_revision: String(sequence) });
      // Recheck cancel/revocation before updating the private counter after the async fix() call.
      await caller.beforeEffect();
      storage.set("saved-result", JSON.stringify({ count: sequence, version_uuid: version.version_uuid, title: payload.title }));
      return { version_uuid: version.version_uuid, version: version.ordinal, payload };
    }
    const health = message => ({ ok: true, status: "connected", message });
    // The declarations every plugin can make, the same as the built-in ones (batch 44 PEQ-05): a blank starting point, 「挂到…」 on its own
    // notes, a resume summary for outside Agents, a write the person confirms in the platform's decision, and a settings section.
    const notes = sampleNotes(storage, services.database, manifest.plugin_uuid, services.materials, services.due, services.ui);
    // The machines this code runs; the platform checks them against the Manifest's state_machines before the plugin starts.
    return {
      views: [{
        descriptor: {
          contribution_id: manifest.ui.contributions[0],
          kind: "primary-page", label: manifest.name, slots: [],
          surfaces: [
            { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
            { surface_id: "checklist", target_slot_id: "workbench.side", format: "declarative-html" },
            { surface_id: "detail", target_slot_id: "workbench.side", format: "declarative-html" },
            // A block the person may put on their home, drawn by this plugin itself.
            { surface_id: "glance", target_slot_id: "workbench.home", format: "declarative-html" },
          ],
        },
      }],
      sources: {
        "sample-results": pollingSource({ manifest, createProvider: () => ({
          type: "notes",
          // The driver returns diagnostics to the CLI. The public action below answers in the caller's language.
          async health() { return health("Local sample is ready"); },
          async sync() {
            const saved = savedResult();
            return { ok: true, mode: "live", cursor: saved?.count ?? 0, items: saved ? [
              { externalId: String(saved.count), kind: "update", title: saved.title, summary: String(saved.count) },
            ] : [] };
          },
        }) }),
      },
      state_machines: [resultMachine.describe()],
      actions: [
        defineAction(healthAction, () => health(t.text("notes.health.ready"))).handler,
        bindOwnerPluginAction(context, readAction, async () => {
          const saved = savedResult();
          return { count: saved?.count ?? 0, latest: saved ? await resultAt(saved.version_uuid) : null };
        }),
        bindOwnerPluginAction(context, publishAction, (_input, _beforeWrite, caller) => publishInOrder(caller)),
        // The owner's half of the preview the 成果库 and the side panel show: this plugin's own type, as text, read from the version it keeps.
        bindArtifactPreview(previewAction, RESULT_TYPE, (_artifact, result) => ({
          media_type: "text/markdown", text: "# " + result.title + "\n\n" + t.text("notes.result.version", { number: result.sequence }) + "\n",
        }), version_uuid => fixedVersions().readJson(version_uuid, RESULT_TYPE)),
        // The Manifest was checked whole when the plugin was parsed: the 「挂到…」 parts name each other, so each is bound as declared.
        ...Object.entries(notes.actions).map(([name, handle]) => bindActionHandler(definition(name), (input, context) => handle(context, input))),
        // Has the helper do a piece of work, and answers once it is under way. It has a goal, so it goes on until `helper.check` says it is
        // reached: a reply that only claims the note is sent back. The same `request_id` finds the same work, also after a restart.
        bindActionHandler(definition("helper.run"), ({ request_id, request }) =>
          services.agents.start({ request_id, role: "helper", title: t.text("notes.helper.title"), task: request, goal: request })),
        bindActionHandler(definition("helper.read"), ({ id }) => services.agents.read(id)),
        bindActionHandler(definition("helper.stop"), async ({ id }) => { await services.agents.stop(id); return {}; }),
        bindActionHandler(definition("helper.say"), async ({ session_id }, caller) => {
          if (!caller.original_input) throw noteErrors.words_missing("The person's words come as original_input, through the route", { key: "common.error.invalid" });
          const { input_id, text, written_by, occurred_at } = caller.original_input;
          // The role is the one the conversation was made with, and what it needs of the project it looks up itself.
          await services.actions.invoke({ capability_id: "agent.run.start" }, ["prologue", { session: { runtime_id: "prologue", session_id }, task: text,
            original_input: { input_id, text, written_by, occurred_at } }], caller);
          return {};
        }),
        bindActionHandler(definition("helper.questions"), async ({ questions }) =>
          ({ questions: await Promise.all(questions.map(async question => ({ ...question, view: await services.interaction.question(question) }))) })),
      ],
      routes: [bindPluginActionRoute(context, definition("helper.say"), request => request.body)],
      // A time set with `notes.remind` has come. The answer names a kind the Manifest declares: without one nothing is told, and the platform
      // tries the same time again.
      async onDue({ entry_key }) {
        const note = notes.byId(entry_key);
        return { reminder: note ? { channel_id: "time-came", title: note.title, open: { surface: manifest.plugin_uuid, id: note.id } } : null };
      },
    };
  },
});

const NOTE = "sample_note";

/** The sample's notes, kept in its project database (or private KV fallback): `{ id, title, bindings }`, with a revision that moves on every write. */
function sampleNotes(storage, projectDatabase, pluginId, materials, due, ui) {
  const read = (database = projectDatabase) => {
    const stored = database ? database.get("SELECT state_json FROM sample_notes_state WHERE id = 1")?.state_json : storage.get("notes");
    return stored == null ? { revision: 0, notes: [], cleared_requests: [] } : JSON.parse(stored);
  };
  const write = async (context, mutate) => {
    const apply = database => {
      const state = read(database), before = JSON.stringify(state);
      const outcome = mutate(state);
      if (JSON.stringify(state) === before) return outcome;
      state.revision += 1;
      const next = JSON.stringify(state);
      if (database) database.run(
        "INSERT INTO sample_notes_state (id, state_json) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET state_json = excluded.state_json",
        [next],
      );
      else storage.set("notes", next);
      return outcome;
    };
    if (projectDatabase) return projectDatabase.transaction(apply);
    await context?.beforeEffect?.();
    return apply();
  };
  const add = async (context, titleOf, text) => {
    const note = await write(context, state => {
      const created = { id: "note-" + (state.revision + 1), title: titleOf(state), made_at: new Date().toISOString(), bindings: [], ...(text ? { text } : {}) };
      state.notes.push(created);
      return created;
    });
    return { note: { id: note.id, title: note.title } };
  };
  const find = (state, id) => {
    const note = state.notes.find(item => item.id === id);
    if (!note) throw noteErrors.not_found("Sample note not found", { key: "notes.error.note-missing" });
    return note;
  };
  const item = note => ({ subject: { kind: NOTE, id: note.id }, title: note.title, next_hint: "", status_label: t.text(note.bindings.length ? "notes.status.attached" : "notes.status.unattached"),
    open: { surface: pluginId, id: note.id } });
  const attachmentKey = ({ kind, id }) => JSON.stringify([kind, id]);
  const targetNote = (state, target) => {
    if (target.kind !== NOTE) throw noteErrors.not_found("Not a sample note", { key: "notes.error.note-missing" });
    return find(state, target.id);
  };
  const attachedTo = (state, key) => ({ targets: state.notes.filter(note => note.bindings.some(binding => binding.key === key)).map(note => ({ kind: NOTE, id: note.id })) });
  const setting = layer => storage.get("setting:greeting:" + layer);
  const values = () => {
    const project = setting("project"), personal = setting("personal"), revision = JSON.stringify([project, personal]);
    const value = personal ?? project ?? "Hello", source = personal !== null ? "personal" : project !== null ? "project" : "provider_default";
    return { values: [{ key: "greeting", revision, state: "ok", value, source, layers: { provider_default: "Hello", ...(project !== null ? { project } : {}), ...(personal !== null ? { personal } : {}) } }] };
  };
  const actions = {
    "notes.list": (caller, input) => pageByKey(read().notes.map(({ id, title }) => ({ id, title })),
      input, 50, note => note.id, pageCaller(caller), ["sample-notes"]),
    // What the workbench's one directory lists while this plugin's page is in front: names only, in the plugin's own order.
    "directory.list": (_caller, input) => directoryList([{ rows: read().notes.map(({ id, title }) => ({ id, title })) }], input.limit),
    // What another page may show of these notes (`presentation.blocks`): figures by day. The platform picks the looks they can take and draws them.
    "presentation.daily": () => {
      const days = new Map();
      for (const { made_at } of read().notes) if (made_at) { const day = localDate(new Date(made_at)); days.set(day, (days.get(day) ?? 0) + 1); }
      // The last 31 days up to the newest note, days without one too: 0 is a fact here, and a line must not run over a day as if it had some.
      const last = [...days.keys()].sort().at(-1), points = [];
      for (let back = 30; last && back >= 0; back--) {
        const at = new Date(Date.parse(last) - back * 86_400_000).toISOString().slice(0, 10), value = days.get(at) ?? 0;
        if (value || points.length) points.push({ name: { literal: at }, value, at });
      }
      return { as_of: new Date().toISOString(), unit: { key: "notes.presentation.daily-unit" }, points };
    },
    "notes.read": (caller, input) => {
      const state = read(), note = find(state, input.subject_id);
      return subjectContextPage({ subject: { kind: NOTE, id: note.id }, revision: String(state.revision), title: note.title, content: note.text ?? "", open: { surface: pluginId, id: note.id } }, input, caller);
    },
    "notes.create": context => add(context, state => t.text("notes.note.title", { number: state.notes.length + 1 })),
    // The platform picks the reader by the file name's suffix, on this machine. `reads` says beforehand whether there is one: the platform's
    // own readers have no `plugin_uuid`, and `documents` is what `readDocuments` takes. A picture also needs a machine that recognizes text. The bytes are in memory here, so the SDK makes the
    // handle; a fixed version or an own file has one already (`fixedVersions.open`, `ownerFiles.open`), passed on without reading it.
    "notes.from-file": async (context, { file_name, data_base64 }) => {
      const reads = materials.extractors({ path: file_name }).some(reader => reader.plugin_uuid === null && reader.extractor !== "documents"
        && (reader.extractor !== "image" || materials.imageTextAvailable?.()));
      if (!reads) throw noteErrors.file_unsupported("No platform reader takes this file format", { key: "notes.error.file-unsupported", args: { name: file_name } });
      const { text, coverage } = await materials.extract({ file_name, blob: blobFromBytes(Buffer.from(data_base64, "base64")) }, { signal: context.signal, textFormat: "markdown" });
      if (!text.trim()) throw noteErrors.file_empty("The file has no text to read", { key: "notes.error.file-empty", args: { name: file_name } });
      // Say so when only part of it was read (`coverage`); never pass a part off as the whole.
      return { ...await add(context, () => file_name, text), partial: coverage.truncated || coverage.processed_pages < coverage.total_pages };
    },
    // The platform keeps the time and wakes the plugin then (`onDue`), whether or not the project is open. The key is the note, so one note has one time.
    "notes.remind": (_context, input) => {
      const note = find(read(), input.subject_id);
      return { due_at: due.register({ entry_key: note.id, due_at: input.at }).due_at };
    },
    "notes.write": (context, input) => add(context, () => input.title, input.text),
    // The plugin's own say on the helper's goal (`agent.conversation.done`): a note was written since the helper was asked. It goes by what the
    // plugin keeps, never by what the model said.
    "helper.check": (_context, { goal }) => ({ status: read().notes.some(note => note.made_at >= goal.set_at) ? "met" : "continue" }),
    // 「挂到…」: another object hung on one of the sample's notes, in the platform's relation shape (`definePlacementRelationAction`):
    // both ends are subjects, and each part answers what the object is attached to after the call. Nothing of that object is copied.
    "attach.bind": async (context, input) => {
      const key = attachmentKey(input.subject);
      return write(context, state => {
        const note = targetNote(state, input.target);
        if (!note.bindings.some(binding => binding.key === key)) note.bindings.push({ key, title: input.read?.title ?? "" });
        return attachedTo(state, key);
      });
    },
    "attach.list": (_context, input) => attachedTo(read(), attachmentKey(input.subject)),
    "attach.release": async (context, input) => {
      const key = attachmentKey(input.subject);
      return write(context, state => {
        const note = targetNote(state, input.target);
        note.bindings = note.bindings.filter(binding => binding.key !== key);
        return attachedTo(state, key);
      });
    },
    "attach.candidates": (caller, input) => {
      const key = attachmentKey(input.subject), notes = read().notes, on = note => note.bindings.some(binding => binding.key === key);
      return pageByKey(notes.map(note => ({ subject: { kind: NOTE, id: note.id }, current: on(note) })), input, 50,
        target => (target.current ? "0" : "1") + target.subject.id, pageCaller(caller), ["placement.candidates", input.subject.kind, input.subject.id]);
    },
    // A new note named so, with the object on it; the same request makes the same note. The new one is named first.
    "attach.create": async (context, input) => {
      const key = attachmentKey(input.subject);
      const request = input.request_id === undefined ? undefined : sha256Json(input.request_id);
      const implicit = JSON.stringify([key, input.name]);
      return write(context, state => {
        if (request && state.cleared_requests.includes(request)) {
          throw noteErrors.attachment_changed("The note made by this request was cleared", { key: "notes.error.attachment-cleared" });
        }
        let note = state.notes.find(entry => request ? entry.request_digest === request : entry.source_key === implicit);
        if (note) {
          if (note.source_subject !== key || note.title !== input.name || !note.bindings.some(binding => binding.key === key)) {
            throw noteErrors.attachment_changed("The original note or its link no longer matches this request", { key: "notes.error.attachment-changed" });
          }
        } else {
          note = { id: "note-" + (state.revision + 1), title: input.name, made_at: new Date().toISOString(),
            ...(request ? { request_digest: request } : { source_key: implicit }), source_subject: key, bindings: [{ key, title: input.read?.title ?? "" }] };
          state.notes.push(note);
        }
        const after = attachedTo(state, key).targets.filter(target => target.id !== note.id);
        return { targets: [{ kind: NOTE, id: note.id }, ...after] };
      });
    },
    "resume.summary": () => {
      const all = read().notes, first = all[0];
      return { title: t.text("notes.main.title"), focus: first ? item(first) : null, next: all.slice(1, 6).map(item) };
    },
    // What the person confirms before a clear: every note it removes, at the revision they saw. The platform holds the decision.
    "notes.clear.review": () => {
      const state = read();
      return { request: { summary: t.text("notes.clear.summary", { count: state.notes.length }), requirements: [], approver: { kind: "person" }, expires_at: null,
        choices: [{ id: "clear", label: { key: "notes.clear.choice" }, availability: { available: true }, accepts: [], returns: [] }] },
        target: { subject: { kind: NOTE, id: "all" }, version: String(state.revision) }, commands: { clear: {} } };
    },
    "notes.clear": async context => {
      const cleared = await write(context, state => {
        // Keep only a digest of explicit request IDs so a late retry cannot recreate what the person cleared.
        for (const note of state.notes) if (note.request_digest) state.cleared_requests.push(note.request_digest);
        return state.notes.splice(0).map(note => note.id);
      });
      const changes = new ObjectChanges();
      for (const id of cleared) changes.gone(NOTE, id);
      changes.tell(ui);
      // Nothing is left to open, so the times set for these notes are over too.
      for (const id of cleared) due.cancel(id);
      return { cleared: cleared.length };
    },
    "settings.read": (_caller, input) => {
      const requested = input?.keys;
      if (requested === undefined) return values();
      if (requested.some(key => key !== "greeting")) throw noteErrors.setting_invalid("Read of undeclared sample setting", { key: "common.error.invalid" });
      if (requested.length === 0) return { values: [] };
      const [entry] = values().values;
      return { values: requested.map(() => entry) };
    },
    "settings.write": async (context, input) => {
      if (input.key !== "greeting") throw noteErrors.setting_invalid("Unknown sample setting", { key: "common.error.invalid" });
      if ("set" in input.change && (typeof input.change.set !== "string" || input.change.set.length > GREETING_LIMIT)) {
        throw noteErrors.setting_invalid("Invalid greeting type or length", { key: "notes.error.greeting-invalid", args: { limit: GREETING_LIMIT } });
      }
      await context?.beforeEffect?.();
      const prior = setting(input.layer);
      const previous = prior !== null ? { set: prior } : { inherit: true };
      if ("set" in input.change) storage.set("setting:greeting:" + input.layer, input.change.set);
      else storage.delete("setting:greeting:" + input.layer);
      return { ...values(), previous };
    },
  };
  return { actions, byId: id => read().notes.find(note => note.id === id) };
}

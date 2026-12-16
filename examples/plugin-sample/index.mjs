import { pageCaller, subjectContextPage, pageByKey, defineErrorCodes, definePlugin, pollingSource, defineAction, bindActionHandler, bindOwnerPluginAction, bindArtifactPreview, directoryList } from "@molis-ai/molis-work-plugin-sdk";
import { format, listArg, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { defineStateMachine } from "@molis-ai/molis-work-plugin-sdk/state-machine";
import manifest from "./manifest.json" with { type: "json" };

const noteErrors = defineErrorCodes("notes", {
  not_found: "not_found",
  result_missing: "not_found",
  setting_invalid: "invalid",
});

/** Where the sample says its results come from. */
const SAMPLE_SOURCES = ["Tom's R&D notes", "Team digest"];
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
    const artifactId = context.install_id + ":sample-result";
    // Action names are the sample's own words, not derived from its UUID.
    const definition = name => manifest.actions.find(action => action.capability_id === "com.example.notes." + name);
    const healthAction = definition("health"), readAction = definition("results.read"), publishAction = definition("results.publish"), previewAction = definition("results.preview");
    function savedCount() {
      const value = storage.get("saved-count");
      const count = value === null ? 0 : Number(value);
      if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid saved counter");
      return count;
    }
    // A version is named by its UUID; the line (`artifactId`) and the number are the sample's own way to find its latest one.
    function resultAt(version_uuid) {
      const result = services.artifacts.read({ version_uuid });
      // A refusal a person may see names its words; the message is English, for developers to debug.
      if (!result) throw noteErrors.result_missing("Published result could not be read", undefined, { key: "notes.error.result-missing" });
      return { version_uuid, version: result.version, payload: result.payload };
    }
    function publishResult() {
      const count = savedCount();
      resultMachine.assert(count === 0 ? "empty" : "saved", "save");
      const version = count + 1;
      const { artifact } = services.artifacts.publish({
        artifact_id: artifactId, version, artifact_type_id: "com.example.note", schema_version: 1,
        content: { kind: "inline", payload: { title: "Local sample result", sequence: version } },
        // A 成果 says what it pins, what it is called and what its content is.
        origin: { kind: "pinned", subject: { kind: "counter", id: "sample" }, revision: String(version) },
        title: "Local sample result", media_type: "application/json",
      });
      // Publish first: if interrupted before this write, the same version/content can replay safely.
      storage.set("saved-count", String(version));
      return resultAt(artifact.version_uuid);
    }
    // The standalone "plugin dev" preview. The workbench mounts the declared views returned below.
    services.ui.register({
      descriptor: {
        contribution_id: manifest.ui.contributions[0],
        kind: "primary-page", label: manifest.name, slots: [],
        surfaces: [{ surface_id: "main", target_slot_id: "plugin.main", format: "html" }],
      },
      render() {
        // The words are in locales/<language>.json; `t` takes the language from the page. A name may hold ' and &: `t` escapes it for HTML.
        const count = savedCount();
        return "<section><h2>" + t("notes.main.title") + "</h2><p>" + t("notes.main.saved", { count }) + "</p><p>" + t("notes.main.saved-count", { count })
          + "</p><p>" + t("notes.main.source", { names: listArg(SAMPLE_SOURCES) })
          + "</p><p>" + format.list(manifest.ui.locales.available) + "</p></section>";
      },
    });
    const health = async () => ({ ok: true, status: "connected", message: "Local sample is ready" });
    // The declarations every plugin can make, the same as the built-in ones (batch 44 PEQ-05): a blank starting point, 「挂到…」 on its own
    // notes, a resume summary for outside Agents, a write the person confirms in the platform's decision, and a settings section.
    const notes = sampleNotes(storage, services.database, manifest.plugin_uuid);
    // The machines this code runs; the platform checks them against the Manifest's state_machines before the plugin starts.
    return {
      views: [{
        descriptor: {
          contribution_id: manifest.ui.contributions[1],
          kind: "primary-page", label: manifest.name, slots: [],
          surfaces: [
            { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
            { surface_id: "checklist", target_slot_id: "workbench.side", format: "declarative-html" },
            { surface_id: "detail", target_slot_id: "workbench.side", format: "declarative-html" },
          ],
        },
        // An installed code package draws its controls in client.mjs.
        render: () => "",
      }],
      sources: {
        "sample-results": pollingSource({ manifest, createProvider: () => ({
          type: "notes", health,
          async sync() {
            const count = savedCount();
            return { ok: true, mode: "live", cursor: count, items: count ? [
              { externalId: String(count), kind: "update", title: "Latest saved result", summary: String(count) },
            ] : [] };
          },
        }) }),
      },
      state_machines: [resultMachine.describe()],
      actions: [
        defineAction(healthAction, () => health()).handler,
        bindOwnerPluginAction(context, readAction, () => { const count = savedCount(), head = count ? services.artifacts.head(artifactId) : null; return { count, latest: head ? resultAt(head.version_uuid) : null }; }),
        bindOwnerPluginAction(context, publishAction, () => publishResult()),
        // The owner's half of the preview the 成果库 and the side panel show: this plugin's own type, as text.
        bindArtifactPreview(previewAction, "com.example.note", artifact => ({
          media_type: "text/markdown", text: "# " + artifact.payload.title + "\n\nResult " + artifact.payload.sequence + "\n",
        })),
        // The Manifest was checked whole when the plugin was parsed: the 「挂到…」 parts name each other, so each is bound as declared.
        ...Object.entries(notes).map(([name, handle]) => bindActionHandler(definition(name), (input, context) => handle(context, input))),
      ],
      async onDue(delivery, dueContext) {
        dueContext.beforeEffect();
        return { reminder: { title: delivery.entry_key } };
      },
    };
  },
});

const NOTE = "sample_note";

/** The sample's notes, kept in its project database (or private KV fallback): `{ id, title, bindings }`, with a revision that moves on every write. */
function sampleNotes(storage, projectDatabase, pluginId) {
  const read = () => {
    if (projectDatabase) {
      const row = projectDatabase.get("SELECT revision, notes_json FROM sample_notes_state WHERE id = 1");
      if (!row) return { revision: 0, notes: [] };
      return { revision: Number(row.revision ?? 0), notes: JSON.parse(String(row.notes_json ?? "[]")) };
    }
    return JSON.parse(storage.get("notes") ?? '{"revision":0,"notes":[]}');
  };
  const write = async (context, mutate) => {
    if (projectDatabase) {
      return await projectDatabase.transaction(() => context?.beforeEffect?.() ?? Promise.resolve(), tx => {
        const row = tx.get("SELECT revision, notes_json FROM sample_notes_state WHERE id = 1");
        const state = row ? { revision: Number(row.revision ?? 0), notes: JSON.parse(String(row.notes_json ?? "[]")) } : { revision: 0, notes: [] };
        const outcome = mutate(state);
        state.revision += 1;
        tx.run(
          "INSERT INTO sample_notes_state (id, revision, notes_json) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, notes_json = excluded.notes_json",
          [state.revision, JSON.stringify(state.notes)],
        );
        return outcome;
      });
    }
    await context?.beforeEffect?.();
    const state = read();
    const outcome = mutate(state);
    state.revision += 1;
    storage.set("notes", JSON.stringify(state));
    return outcome;
  };
  const find = (state, id) => {
    const note = state.notes.find(item => item.id === id);
    if (!note) throw noteErrors.not_found("No such sample note");
    return note;
  };
  const item = note => ({ subject: { kind: NOTE, id: note.id }, title: note.title, next_hint: "", status_label: note.bindings.length ? "attached" : "blank",
    open: { surface: pluginId, id: note.id } });
  const attachedTo = (state, key) => ({ targets: state.notes.filter(note => note.bindings.some(binding => binding.key === key)).map(note => ({ kind: NOTE, id: note.id })) });
  const setting = layer => storage.get("setting:greeting:" + layer);
  const values = () => {
    const project = setting("project"), personal = setting("personal"), revision = JSON.stringify([project, personal]);
    const value = personal ?? project ?? "Hello", source = personal !== null ? "personal" : project !== null ? "project" : "provider_default";
    return { values: [{ key: "greeting", revision, state: "ok", value, source, layers: { provider_default: "Hello", ...(project !== null ? { project } : {}), ...(personal !== null ? { personal } : {}) } }] };
  };
  return {
    "notes.list": (caller, input) => pageByKey(read().notes.map(({ id, title }) => ({ id, title })),
      input, 50, note => note.id, pageCaller(caller), ["sample-notes"]),
    // What the workbench's one directory lists while this plugin's page is in front: names only, in the plugin's own order.
    "directory.list": (_caller, input) => directoryList([{ rows: read().notes.map(({ id, title }) => ({ id, title })) }], input.limit),
    "notes.read": (caller, input) => {
      const state = read(), note = find(state, input.subject_id);
      return subjectContextPage({ subject: { kind: NOTE, id: note.id }, revision: String(state.revision), title: note.title, content: "", open: { surface: pluginId, id: note.id } }, input, caller);
    },
    "notes.create": async context => {
      const note = await write(context, state => {
        const created = { id: "note-" + (state.revision + 1), title: t.text("notes.note.title", { number: state.notes.length + 1 }), bindings: [] };
        state.notes.push(created);
        return created;
      });
      return { note: { id: note.id, title: note.title } };
    },
    // 「挂到…」: another object hung on one of the sample's notes, in the platform's relation shape (`definePlacementRelationAction`):
    // both ends are subjects, and each part answers what the object is attached to after the call. Nothing of that object is copied.
    "attach.bind": async (context, input) => {
      const key = input.subject.kind + ":" + input.subject.id;
      await write(context, state => {
        const note = find(state, input.target.id);
        if (!note.bindings.some(binding => binding.key === key)) note.bindings.push({ key, title: input.read?.title ?? "" });
      });
      return attachedTo(read(), key);
    },
    "attach.list": (_context, input) => attachedTo(read(), input.subject.kind + ":" + input.subject.id),
    "attach.release": async (context, input) => {
      const key = input.subject.kind + ":" + input.subject.id;
      await write(context, state => {
        const note = find(state, input.target.id);
        note.bindings = note.bindings.filter(binding => binding.key !== key);
      });
      return attachedTo(read(), key);
    },
    "attach.candidates": (caller, input) => {
      const key = input.subject.kind + ":" + input.subject.id, notes = read().notes, on = note => note.bindings.some(binding => binding.key === key);
      return pageByKey(notes.map(note => ({ subject: { kind: NOTE, id: note.id }, current: on(note) })), input, 50,
        target => (target.current ? "0" : "1") + target.subject.id, pageCaller(caller), ["placement.candidates", input.subject.kind, input.subject.id]);
    },
    // A new note named so, with the object on it; the same request makes the same note. The new one is named first.
    "attach.create": async (context, input) => {
      const key = input.subject.kind + ":" + input.subject.id, request = input.request_id ?? key + ":" + input.name;
      const note = await write(context, state => {
        let existing = state.notes.find(entry => entry.source_key === request);
        if (!existing) {
          existing = { id: "note-" + (state.revision + 1), title: input.name, source_key: request, bindings: [{ key, title: input.read?.title ?? "" }] };
          state.notes.push(existing);
        }
        return existing;
      });
      const after = attachedTo(read(), key).targets.filter(target => target.id !== note.id);
      return { targets: [{ kind: NOTE, id: note.id }, ...after] };
    },
    "resume.summary": (_context, input) => {
      const all = read().notes, focused = input.focus?.kind === NOTE ? all.find(note => note.id === input.focus.id) : undefined, first = focused ?? all[0];
      return { title: "Sample notes", focus: first ? item(first) : null, next: all.filter(note => note !== first).slice(0, 5).map(item) };
    },
    // What the person confirms before a clear: every note it removes, at the revision they saw. The platform holds the decision.
    "notes.clear.review": () => {
      const state = read();
      return { request: { summary: "Clear " + state.notes.length + " sample notes", requirements: [], approver: { kind: "person" }, expires_at: null,
        choices: [{ id: "clear", label: { key: "notes.clear.choice" }, availability: { available: true }, accepts: [], returns: [] }] },
        target: { subject: { kind: NOTE, id: "all" }, version: String(state.revision) }, commands: { clear: {} } };
    },
    "notes.clear": async context => {
      const cleared = await write(context, state => {
        const count = state.notes.length;
        state.notes = [];
        return count;
      });
      return { cleared };
    },
    "settings.read": () => values(),
    "settings.write": async (context, input) => {
      if (input.key !== "greeting") throw noteErrors.setting_invalid("No such setting");
      if ("set" in input.change && (typeof input.change.set !== "string" || input.change.set.length > 80)) {
        throw noteErrors.setting_invalid("A greeting is text of at most 80");
      }
      await context?.beforeEffect?.();
      const prior = setting(input.layer);
      const previous = prior !== null ? { set: prior } : { inherit: true };
      if ("set" in input.change) storage.set("setting:greeting:" + input.layer, input.change.set);
      else storage.delete("setting:greeting:" + input.layer);
      return { ...values(), previous };
    },
  };
}

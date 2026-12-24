import { writeFileSync } from "node:fs";
import {
  arraySchema,
  createActionDefinition,
  defineArtifactPreviewAction,
  defineDirectoryListAction,
  defineGoalCheckAction,
  definePlacementRelationAction,
  defineResumeSummaryAction,
  defineSettingsActions,
  defineSubjectContextAction,
  localizeManifestActions,
  localizeManifestPermissions,
  nullableSchema,
  objectSchema,
  parsePluginManifest,
  withResultItems,
} from "@molis-ai/molis-work-plugin-sdk";

const PLUGIN_UUID = "a4d6e0e9-9848-4b54-a96d-de5cf5f1c1c9";
const CONTRIBUTION_ID = `${PLUGIN_UUID}.workbench`;
const NOTE_KIND = "sample_note";
const RESULT_TYPE = "com.example.note";
const id = (name) => `com.example.notes.${name}`;

const text = { type: "string" };
const nonEmptyText = { type: "string", minLength: 1 };
const emptyInput = objectSchema({});
const noteRowSchema = objectSchema({ id: text, title: text });
const noteListInput = objectSchema({ cursor: nullableSchema(text), page_size: { type: "integer", minimum: 1 } }, []);
const noteListOutput = objectSchema({ items: arraySchema(noteRowSchema), next_cursor: nullableSchema(text) });
const resultPayloadSchema = objectSchema({ title: text, sequence: { type: "integer", minimum: 1 } });
const resultVersionSchema = objectSchema({
  version_uuid: { type: "string", format: "uuid" },
  version: { type: "integer", minimum: 1 },
  payload: resultPayloadSchema,
});

const previewAction = defineArtifactPreviewAction(id("results.preview"), "a sample result", ["artifact:read"]);
const notesReadAction = defineSubjectContextAction(id("notes.read"), NOTE_KIND, "a sample note", ["storage:private"]);
const settingsActions = defineSettingsActions({
  scope: "project",
  read: {
    capability_id: id("settings.read"),
    title: "Read sample settings",
    description: "Reads the sample's settings.",
    permissions: ["storage:private"],
  },
  write: {
    capability_id: id("settings.write"),
    title: "Change a sample setting",
    description: "Changes one of the sample's settings.",
    permissions: ["storage:private"],
    effect: "local_write",
  },
});

const actions = localizeManifestActions([
  createActionDefinition(id("health"), "query", {
    title: "Sample health",
    description: "Read the sample connector's health without accessing private results.",
    audiences: ["user", "workflow", "mcp"],
    permissions: [],
    subject_kinds: [],
    input_schema: emptyInput,
    output_schema: objectSchema({ ok: { type: "boolean" }, status: { enum: ["connected"] }, message: text }),
  }),
  createActionDefinition(id("results.read"), "query", {
    owner_only: true,
    title: "Read my sample results",
    description: "Read the startup owner's private count and latest personal Artifact.",
    audiences: ["user"],
    permissions: ["storage:private", "artifact:read"],
    subject_kinds: [],
    input_schema: emptyInput,
    output_schema: objectSchema({ count: { type: "integer", minimum: 0 }, latest: nullableSchema(resultVersionSchema) }),
  }),
  createActionDefinition(id("results.publish"), "local_write", {
    owner_only: true,
    scheduling: "concurrent",
    title: "Save my sample result",
    description: "Publish the next personal Artifact version and update the original private counter.",
    audiences: ["user", "plugin"],
    permissions: ["storage:private", "artifact:read", "artifact:write"],
    subject_kinds: [],
    input_schema: emptyInput,
    output_schema: resultVersionSchema,
    result_view: { summary: "Sample result saved", title_pointer: "/payload/title" },
  }),
  {
    ...previewAction,
    action: {
      ...previewAction.action,
      plugin: false,
      title: "Preview a sample result",
      description: "Show one saved version of a sample result as readable text; changes nothing.",
    },
  },
  withResultItems(createActionDefinition(id("notes.list"), "query", {
    title: "List sample notes",
    description: "Read the IDs and titles of sample notes in this project.",
    audiences: ["user"],
    permissions: ["storage:private"],
    subject_kinds: [],
    input_schema: noteListInput,
    output_schema: noteListOutput,
  }), { list: "items", id: "id", title: "title" }),
  defineDirectoryListAction(id("directory.list"), ["storage:private"]),
  {
    ...notesReadAction,
    action: {
      ...notesReadAction.action,
      title: "Read a sample note",
      description: "Read the current text, revision, and links of a sample note.",
    },
  },
  createActionDefinition(id("notes.create"), "local_write", {
    title: "New sample note",
    description: "Makes a blank sample note.",
    invalidates: ["view:workbench", "view:checklist"],
    audiences: ["user"],
    permissions: ["storage:private"],
    subject_kinds: [NOTE_KIND],
    input_schema: emptyInput,
    output_schema: objectSchema({ note: noteRowSchema }),
    intake: {
      intake_id: "note",
      item_kind: NOTE_KIND,
      title: "Sample note",
      title_text: { key: "notes.start.noun" },
      verb: "New",
      describe: "A blank sample note.",
      accepts: [],
      examples: [],
      start: {
        title: "New sample note",
        title_text: { key: "notes.start.title" },
        hint: "Start a blank note in the sample",
        hint_text: { key: "notes.start.hint" },
      },
    },
  }),
  // Reading a file asks the platform's readers through `services.materials.extract`: the action lists `materials:read` and runs concurrently.
  createActionDefinition(id("notes.from-file"), "local_write", {
    title: "Make a note from a file",
    description: "Read the text of one file (PDF, Word, Excel, web page, text and other formats the platform reads) and keep it as a sample note. Tells whether only part of it was read.",
    invalidates: ["view:workbench", "view:checklist"],
    scheduling: "concurrent",
    audiences: ["user"],
    permissions: ["storage:private", "materials:read"],
    subject_kinds: [NOTE_KIND],
    input_schema: objectSchema({ file_name: nonEmptyText, data_base64: { ...nonEmptyText, contentEncoding: "base64" } }),
    output_schema: objectSchema({ note: noteRowSchema, partial: { type: "boolean" } }),
  }),
  definePlacementRelationAction("note", "bind", id("attach.bind"), {
    kinds: [],
    audiences: ["user"],
    title: "Attach to a sample note",
    description: "Attach an object to a sample note without copying or moving it; attaching again adds no duplicate.",
    permissions: ["storage:private"],
  }),
  definePlacementRelationAction("note", "list", id("attach.list"), {
    kinds: [],
    audiences: ["user"],
    title: "Read what a thing is attached to",
    description: "Read which sample notes an object is currently attached to. Read only.",
    permissions: ["storage:private"],
    target: { kind: NOTE_KIND, noun: "Sample note", noun_text: { key: "notes.attach.noun" } },
  }),
  definePlacementRelationAction("note", "release", id("attach.release"), {
    kinds: [],
    audiences: ["user"],
    title: "Take an attachment off",
    description: "Detach an object from a sample note without changing the original object.",
    permissions: ["storage:private"],
  }),
  definePlacementRelationAction("note", "candidates", id("attach.candidates"), {
    kinds: [],
    audiences: ["user"],
    title: "List sample notes to attach to",
    description: "List sample notes available to attach to, with already attached notes first. Read only.",
    permissions: ["storage:private"],
  }),
  definePlacementRelationAction("note", "create", id("attach.create"), {
    kinds: [],
    audiences: ["user"],
    title: "Make a sample note to attach to",
    description: "Create a new sample note and attach the object to it.",
    permissions: ["storage:private"],
  }),
  defineResumeSummaryAction(id("resume.summary"), [NOTE_KIND], "Sample notes: where things stand", ["storage:private"]),
  createActionDefinition(id("notes.clear.review"), "query", {
    title: "Read the notes to clear",
    description: "Reads the notes a clear would remove, for the person to confirm.",
    scheduling: "concurrent",
    audiences: ["user"],
    permissions: ["storage:private"],
    subject_kinds: [NOTE_KIND],
    input_schema: objectSchema({ request_id: { ...nonEmptyText, maxLength: 240 } }),
    output_schema: nullableSchema({ type: "object" }),
  }),
  createActionDefinition(id("notes.clear"), "destructive", {
    title: "Clear sample notes",
    description: "Removes every sample note and its attachments; the person confirms it in the platform's decision.",
    scheduling: "concurrent",
    audiences: ["user"],
    permissions: ["storage:private", "notifications:write"],
    subject_kinds: [NOTE_KIND],
    requires_trusted_decision: true,
    trusted_decision_request: { capability_id: id("notes.clear.review") },
    input_schema: emptyInput,
    output_schema: objectSchema({ cleared: { type: "integer", minimum: 0 } }),
  }),
  createActionDefinition(id("helper.run"), "local_write", {
    title: "Ask the note helper",
    description: "Have the sample's helper write a note from what you ask for.",
    scheduling: "concurrent",
    audiences: ["user"],
    permissions: ["storage:private", "agent:run"],
    subject_kinds: [NOTE_KIND],
    input_schema: objectSchema({ request: nonEmptyText }),
    output_schema: objectSchema({ session: { type: "object" }, phase: text }),
  }),
  createActionDefinition(id("helper.write"), "local_write", {
    title: "Write a note",
    description: "Write one sample note with the given title.",
    // It tells the person, which waits for the platform: concurrent, with the permission of its own.
    scheduling: "concurrent",
    invalidates: ["view:workbench", "view:checklist"],
    audiences: ["agent"],
    permissions: ["storage:private", "notifications:write"],
    subject_kinds: [NOTE_KIND],
    input_schema: objectSchema({ title: nonEmptyText }),
    output_schema: objectSchema({ note: noteRowSchema }),
  }),
  defineGoalCheckAction(id("helper.check"), ["storage:private"]),
  settingsActions.read,
  settingsActions.write,
], {
  [id("health")]: ["notes.action.health.title", "notes.action.health.description"],
  [id("results.read")]: ["notes.action.results-read.title", "notes.action.results-read.description"],
  [id("results.publish")]: ["notes.action.results-publish.title", "notes.action.results-publish.description"],
  [id("results.preview")]: ["notes.action.results-preview.title", "notes.action.results-preview.description"],
  [id("notes.list")]: ["notes.action.list.title", "notes.action.list.description"],
  [id("notes.read")]: ["notes.action.read-note.title", "notes.action.read-note.description"],
  [id("notes.create")]: ["notes.start.title", "notes.start.hint"],
  [id("notes.from-file")]: ["notes.action.notes-from-file.title", "notes.action.notes-from-file.description"],
  [id("attach.bind")]: ["notes.action.attach-bind.title", "notes.action.attach-bind.description"],
  [id("attach.list")]: ["notes.action.attach-list.title", "notes.action.attach-list.description"],
  [id("attach.release")]: ["notes.action.attach-release.title", "notes.action.attach-release.description"],
  [id("attach.candidates")]: ["notes.action.attach-candidates.title", "notes.action.attach-candidates.description"],
  [id("attach.create")]: ["notes.action.attach-create.title", "notes.action.attach-create.description"],
  [id("resume.summary")]: ["notes.action.resume-summary.title", "notes.action.resume-summary.description"],
  [id("notes.clear.review")]: ["notes.action.notes-clear-review.title", "notes.action.notes-clear-review.description"],
  [id("notes.clear")]: ["notes.action.notes-clear.title", "notes.action.notes-clear.description"],
  [id("helper.run")]: ["notes.action.helper-run.title", "notes.action.helper-run.description"],
  [id("helper.write")]: ["notes.action.helper-write.title", "notes.action.helper-write.description"],
  [id("settings.read")]: ["notes.action.settings-read.title", "notes.action.settings-read.description"],
  [id("settings.write")]: ["notes.action.settings-write.title", "notes.action.settings-write.description"],
});

const manifest = parsePluginManifest({
  plugin_uuid: PLUGIN_UUID,
  name: "Local Plugin Sample",
  name_text: { key: "notes.main.title" },
  market: { category: "write" },
  publisher: { publisher_id: "local-developer" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  connection_services: [{
    service_id: "sample-notes",
    title: "Notes",
    group_id: "work",
    summary: "Local notes",
    auth_kind: "none",
    auth: { methods: [] },
    capabilities: [{ label: "Read saved notes", fulfillment: "live" }],
  }],
  integrations: [{ integration_id: "sample-results", kind: "source", service_id: "sample-notes" }],
  permissions: localizeManifestPermissions([
    { permission: "storage:private", reason: "Save private counter data for this sample plugin" },
    { permission: "artifact:write", reason: "Save sample results into the artifact library" },
    { permission: "artifact:read", reason: "Read previously saved versions of sample results" },
    { permission: "agent:run", reason: "Let the sample's helper write a note for you" },
    { permission: "materials:read", reason: "Read the text of a file you turn into a note" },
    { permission: "notifications:write", reason: "Tell you when the sample's helper has written a note" },
  ], {
    "storage:private": { reason: "Save private counter data for this sample plugin", key: "notes.permission.storage-private.reason" },
    "artifact:write": { reason: "Save sample results into the artifact library", key: "notes.permission.artifact-write.reason" },
    "artifact:read": { reason: "Read previously saved versions of sample results", key: "notes.permission.artifact-read.reason" },
    "agent:run": { reason: "Let the sample's helper write a note for you", key: "notes.permission.agent-run.reason" },
    "materials:read": { reason: "Read the text of a file you turn into a note", key: "notes.permission.materials-read.reason" },
    "notifications:write": { reason: "Tell you when the sample's helper has written a note", key: "notes.permission.notifications-write.reason" },
  }),
  // The kinds of notification this plugin has. The person chooses how each one reaches them; `recommended` holds until they do.
  notifications: {
    channels: [{
      channel_id: "helper-done",
      name: "Written by the helper",
      name_text: { key: "notes.notification.helper-done" },
      description: "The helper has written a note you asked for",
      description_text: { key: "notes.notification.helper-done-about" },
      recommended: "gentle",
    }, {
      channel_id: "time-came",
      name: "A time came",
      name_text: { key: "notes.notification.time-came" },
      description: "A time the sample set has come",
      description_text: { key: "notes.notification.time-came-about" },
      recommended: "strong",
    }],
  },
  prompts: [{
    prompt_id: "notes-helper",
    kind: "agent",
    class: "editable",
    reply_language: "follow",
    title: { key: "notes.helper.title" },
  }],
  agent: {
    roles: [{ role_id: "helper", name: "Note helper", prompts: ["notes-helper"], execution: "read-only", host_tools: [] }],
    conversation_board: { goal_verifier_action: id("helper.check") },
  },
  state_machines: [{
    machine_id: `${PLUGIN_UUID}.result`,
    version: 1,
    states: { empty: "idle", saved: "done" },
    initial: "empty",
    terminal: [],
  }],
  artifacts: {
    produces: [{
      artifact_type_id: RESULT_TYPE,
      schema_version: 1,
      title: "Sample result",
      preview: { capability_id: id("results.preview") },
    }],
    consumes: [{ artifact_type_id: RESULT_TYPE, schema_version: 1 }],
  },
  ui: {
    contributions: [CONTRIBUTION_ID],
    record_row: { selector: "input[data-note-id]", id_dataset: "noteId" },
    views: [
      {
        view_id: "workbench",
        slot: "navigator",
        icon: "note",
        stage_data: { action: id("notes.list"), read_input: ["cursor"] },
        title: "Local Plugin Sample",
        title_text: { key: "notes.main.title" },
      },
      {
        view_id: "checklist",
        slot: "side",
        icon: "list",
        order: 70,
        contribution_id: CONTRIBUTION_ID,
        title: "Note checklist",
        title_text: { key: "notes.checklist.title" },
      },
      {
        view_id: "detail",
        slot: "side",
        icon: "note",
        order: 71,
        contribution_id: CONTRIBUTION_ID,
        title: "Current note",
        title_text: { key: "notes.detail.title" },
        context_binding: "focused-object",
        objects: [NOTE_KIND],
      },
    ],
    locales: { default: "en", text_prefix: "notes", available: ["en", "zh", "ja"] },
  },
  actions,
  databases: {
    partition: {
      version: 1,
      schema: "CREATE TABLE sample_notes_state (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL DEFAULT 0, notes_json TEXT NOT NULL DEFAULT '[]');",
      read_permission: "storage:private",
      write_permission: "storage:private",
    },
  },
  settings_entries: {
    entries: [{
      key: "greeting",
      title: { key: "notes.settings.greeting" },
      summary: { key: "notes.settings.greeting-summary" },
      layers: ["project", "personal"],
      schema: { type: "string", maxLength: 80 },
    }],
    read: { capability_id: id("settings.read") },
    write: { capability_id: id("settings.write") },
  },
});

writeFileSync(new URL("./manifest.json", import.meta.url), JSON.stringify(manifest, null, 2) + "\n");

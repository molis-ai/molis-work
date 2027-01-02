import { writeFileSync } from "node:fs";
import {
  CONVERSATION_HOST_TOOLS,
  SUBAGENT_HOST_TOOLS,
  arraySchema,
  createActionDefinition,
  defineArtifactPreviewAction,
  defineDirectoryListAction,
  defineGoalCheckAction,
  definePlacementRelationAction,
  definePresentationBlockAction,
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

const daily = definePresentationBlockAction(id("presentation.daily"), "series", "Notes made each day", ["storage:private"]);
const noteViews = ["view:workbench", "view:checklist", "view:glance"];
const actions = localizeManifestActions([
  createActionDefinition(id("health"), "query", {
    title: "Sample health",
    description: "Read the sample connection’s health without accessing private results.",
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
  { ...daily, action: { ...daily.action, audiences: ["user", "plugin"] } },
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
    invalidates: noteViews,
    audiences: ["user"],
    permissions: ["storage:private"],
    subject_kinds: [NOTE_KIND],
    result_subject: { id: "note.id" },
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
    invalidates: noteViews,
    scheduling: "concurrent",
    audiences: ["user"],
    permissions: ["storage:private", "materials:read"],
    subject_kinds: [NOTE_KIND],
    result_subject: { id: "note.id" },
    input_schema: objectSchema({ file_name: nonEmptyText, data_base64: { ...nonEmptyText, contentEncoding: "base64" } }),
    output_schema: objectSchema({ note: noteRowSchema, partial: { type: "boolean" } }),
  }),
  // The assistant can set it too: a person asks "remind me about this note at five" in their own words.
  createActionDefinition(id("notes.remind"), "local_write", {
    title: "Remind me about a note",
    description: "Set the time to remind the person about one sample note. Setting it again moves the time.",
    audiences: ["user", "agent"],
    permissions: ["storage:private"],
    subject_kinds: [NOTE_KIND],
    input_subject: { id: "subject_id" },
    input_schema: objectSchema({ subject_id: nonEmptyText, at: { type: "string", format: "date-time", description: "When, as an ISO 8601 time with its offset." } }),
    output_schema: objectSchema({ due_at: text }),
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
    permissions: ["storage:private"],
    subject_kinds: [NOTE_KIND],
    result_subject: false,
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
    // Whoever calls it has the plugin's own role work for them, so it lists `agent:run`; and it runs beside other calls.
    permissions: ["agent:run"],
    subject_kinds: [NOTE_KIND],
    result_subject: false, // The id is the work to follow. The helper has not written a note yet.
    input_schema: objectSchema({ request_id: { ...nonEmptyText, maxLength: 200 }, request: nonEmptyText }),
    output_schema: objectSchema({ id: text }),
  }),
  createActionDefinition(id("helper.read"), "query", {
    title: "Read how the note helper is doing",
    description: "Read how a piece of the helper's work stands and what it said.",
    audiences: ["user"],
    permissions: [],
    subject_kinds: [],
    input_schema: objectSchema({ id: nonEmptyText }),
    output_schema: { type: "object", required: ["state", "reply", "open"], properties: {
      state: { enum: ["running", "waiting", "succeeded", "failed", "gone"] }, reply: nullableSchema(text), open: nullableSchema(objectSchema({ surface: text, id: text })),
    } },
  }),
  createActionDefinition(id("helper.stop"), "local_write", {
    title: "Stop the note helper",
    description: "Stop a piece of the helper's work, with everything it left running.",
    audiences: ["user"],
    permissions: [],
    subject_kinds: [],
    input_schema: objectSchema({ id: nonEmptyText }),
    output_schema: emptyInput,
  }),
  // The person says something in one of the helper's conversations, the first words of a new one too. Their words are not in the input: the page sends them
  // as `original_input`, and the platform hands them to the action, so they stay theirs. Hence it is called through a route (`routes`).
  createActionDefinition(id("helper.say"), "local_write", {
    title: "Say something to the note helper",
    description: "Start the next turn of one of the helper's conversations in the person's own words.",
    scheduling: "concurrent",
    audiences: ["user"],
    permissions: ["agent:run"],
    subject_kinds: [],
    input_schema: objectSchema({ session_id: nonEmptyText }),
    output_schema: emptyInput,
  }),
  // The platform's words and controls for what a conversation asks the person, so the page draws the same card as everywhere else.
  createActionDefinition(id("helper.questions"), "query", {
    title: "Show the note helper's questions",
    description: "Prepare the questions one of the helper's conversations asks for the page.",
    audiences: ["user"],
    permissions: [],
    subject_kinds: [],
    input_schema: objectSchema({ questions: arraySchema({ type: "object" }) }),
    output_schema: objectSchema({ questions: arraySchema({ type: "object" }) }),
  }),
  // Open to AIs (`audiences`), so every one of them finds it: the sample's own helper, the Assistant, another plugin's, one outside.
  createActionDefinition(id("notes.write"), "local_write", {
    title: "Write a note",
    description: "Write one sample note: a short title, and its text when there is more to say than the title.",
    invalidates: noteViews,
    audiences: ["user", "agent", "mcp"],
    permissions: ["storage:private"],
    subject_kinds: [NOTE_KIND],
    result_subject: { id: "note.id" },
    input_schema: objectSchema({ title: nonEmptyText, text }, ["title"]),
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
  [id("presentation.daily")]: ["notes.action.presentation-daily.title", "notes.action.presentation-daily.description"],
  [id("notes.read")]: ["notes.action.read-note.title", "notes.action.read-note.description"],
  [id("notes.create")]: ["notes.start.title", "notes.start.hint"],
  [id("notes.from-file")]: ["notes.action.notes-from-file.title", "notes.action.notes-from-file.description"],
  [id("notes.remind")]: ["notes.action.notes-remind.title", "notes.action.notes-remind.description"],
  [id("attach.bind")]: ["notes.action.attach-bind.title", "notes.action.attach-bind.description"],
  [id("attach.list")]: ["notes.action.attach-list.title", "notes.action.attach-list.description"],
  [id("attach.release")]: ["notes.action.attach-release.title", "notes.action.attach-release.description"],
  [id("attach.candidates")]: ["notes.action.attach-candidates.title", "notes.action.attach-candidates.description"],
  [id("attach.create")]: ["notes.action.attach-create.title", "notes.action.attach-create.description"],
  [id("resume.summary")]: ["notes.action.resume-summary.title", "notes.action.resume-summary.description"],
  [id("notes.clear.review")]: ["notes.action.notes-clear-review.title", "notes.action.notes-clear-review.description"],
  [id("notes.clear")]: ["notes.action.notes-clear.title", "notes.action.notes-clear.description"],
  [id("helper.run")]: ["notes.action.helper-run.title", "notes.action.helper-run.description"],
  [id("helper.read")]: ["notes.action.helper-read.title", "notes.action.helper-read.description"],
  [id("helper.stop")]: ["notes.action.helper-stop.title", "notes.action.helper-stop.description"],
  [id("helper.say")]: ["notes.action.helper-say.title", "notes.action.helper-say.description"],
  [id("helper.questions")]: ["notes.action.helper-questions.title", "notes.action.helper-questions.description"],
  [id("notes.write")]: ["notes.action.notes-write.title", "notes.action.notes-write.description"],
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
    title: { key: "notes.source.title" },
    group_id: "work",
    summary: { key: "notes.source.summary" },
    auth_kind: "none",
    auth: { methods: [] },
    capabilities: [{ label: { key: "notes.source.read" }, fulfillment: "live" }],
  }],
  integrations: [{ integration_id: "sample-results", kind: "source", service_id: "sample-notes" }],
  permissions: localizeManifestPermissions([
    { permission: "storage:private", reason: "Save private counter data for this sample plugin" },
    { permission: "artifact:write", reason: "Save sample results into the artifact library" },
    { permission: "artifact:read", reason: "Read previously saved versions of sample results" },
    { permission: "agent:run", reason: "Let the sample's helper work on what you ask for" },
    { permission: "materials:read", reason: "Read the text of a file you turn into a note" },
    { permission: "notifications:write", reason: "Notify you when a scheduled sample reminder is due" },
  ], {
    "storage:private": { reason: "Save private counter data for this sample plugin", key: "notes.permission.storage-private.reason" },
    "artifact:write": { reason: "Save sample results into the artifact library", key: "notes.permission.artifact-write.reason" },
    "artifact:read": { reason: "Read previously saved versions of sample results", key: "notes.permission.artifact-read.reason" },
    "agent:run": { reason: "Let the sample's helper work on what you ask for", key: "notes.permission.agent-run.reason" },
    "materials:read": { reason: "Read the text of a file you turn into a note", key: "notes.permission.materials-read.reason" },
    "notifications:write": { reason: "Notify you when a scheduled sample reminder is due", key: "notes.permission.notifications-write.reason" },
  }),
  // The kinds of notification this plugin has. The person chooses how each one reaches them; `recommended` holds until they do.
  notifications: {
    channels: [{
      channel_id: "time-came",
      name: "Scheduled reminder",
      name_text: { key: "notes.notification.time-came" },
      description: "A scheduled reminder set by the sample is due",
      description_text: { key: "notes.notification.time-came-about" },
      recommended: "strong",
    }],
  },
  // A Skill of the plugin's: every AI of the person's sees when it helps and reads it then. Its text is `skills/short-note/SKILL.md`.
  methods: [{
    skill_id: "short-note",
    name: "Short notes",
    summary: "How to keep a note short enough to be read at a glance",
    description: "Writing or tidying a note the person will read later.",
    applies_to: "both",
    tools: [],
    body: "skills/short-note/SKILL.md",
  }],
  prompts: [{
    prompt_id: "notes-helper",
    kind: "agent",
    class: "editable",
    reply_language: "follow",
    title: { key: "notes.helper.title" },
  }],
  agent: {
    // Named by the dictionary (`notes.agent-role.helper.*`). It is in the role list, so the person and every AI can have it work. Its tools are those
    // of a conversation, which it has when none are named (it asks the person, keeps its tasks, waits, uses what the project has), and handing parts out.
    roles: [{ role_id: "helper", name: "Note helper", prompts: ["notes-helper"], execution: "operate", host_tools: [...CONVERSATION_HOST_TOOLS, ...SUBAGENT_HOST_TOOLS] }],
    // A goal is reached when a note was written since it was set, whatever the reply says; and work can be handed to the helper, which works in this plugin then.
    conversation: { done: { done_action: id("helper.check") }, takes_work: {} },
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
      title: "Sample result", title_text: { key: "notes.result.title" },
      preview: { capability_id: id("results.preview") },
    }],
    consumes: [{ artifact_type_id: RESULT_TYPE, schema_version: 1 }],
  },
  ui: {
    contributions: [CONTRIBUTION_ID],
    // The styles of the platform's conversation, its input and its question card.
    style_features: ["subtask-conversation", "composer", "interaction"],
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
        view_id: "glance",
        slot: "home",
        icon: "note",
        contribution_id: CONTRIBUTION_ID,
        title: "Notes at a glance",
        title_text: { key: "notes.glance.title" },
        home_height: "short",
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
  presentation: {
    objects: [],
    blocks: [{ id: "daily", title: { key: "notes.presentation.daily" }, gives: "series", capability_id: id("presentation.daily"), look: "columns" }],
  },
  actions,
  routes: [{ route_id: id("helper.say"), method: "POST", path: "/helper/say" }],
  databases: {
    partition: {
      version: 1,
      schema: "CREATE TABLE sample_notes_state (id INTEGER PRIMARY KEY CHECK (id = 1), state_json TEXT NOT NULL);",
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

import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginPermissionDeclaration, StateMachineDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { defineArtifactPreviewAction } from "@molis-ai/molis-work-plugin-sdk";

/** The 成果 type the sample pins, and the name and preview action every pinned type must declare (specs/artifact-positioning A1/A7). */
export function sampleArtifactType(pluginId: string): { artifact_type_id: string; schema_version: number; title: string; preview: { capability_id: string } } {
  return { artifact_type_id: `${pluginId}.result`, schema_version: 1, title: "Sample result", preview: { capability_id: `${pluginId}.results.preview` } };
}

/** The generated Manifest reads the same keys as its language files. */
export function sampleManifestWords() {
  const permissions: PluginPermissionDeclaration[] = [
    { permission: "storage:private", reason: "Save private counter data for this sample plugin", reason_text: { key: "notes.permission.storage-private.reason" } },
    { permission: "artifact:write", reason: "Save sample results into the artifact library", reason_text: { key: "notes.permission.artifact-write.reason" } },
    { permission: "artifact:read", reason: "Read previously saved versions of sample results", reason_text: { key: "notes.permission.artifact-read.reason" } },
  ];
  return { name: { key: "notes.main.title" }, helper: { key: "notes.agent-prompt.helper.title" }, permissions };
}

/** Serialized once into the generated manifest; handlers read these same definitions. */
export function samplePluginActions(pluginId: string): ActionDefinition[] {
  const result = { type: "object", properties: { ...ARTIFACT_REFERENCE_SCHEMA.properties, version: { type: "integer", minimum: 1 },
    payload: { type: "object", properties: { title: { type: "string" }, sequence: { type: "integer", minimum: 1 } }, required: ["title", "sequence"] } },
    required: ["version_uuid", "version", "payload"] };
  const define = (name: string, title: string, description: string, permissions: string[], output_schema: Record<string, unknown>, command = false, external = false, result_view?: ActionDefinition["action"]["result_view"]): ActionDefinition => ({
    capability_id: `${pluginId}.${name}`, operation: command ? "command" : "query", action: {
      ...(name === "results.read" || name === "results.publish" ? { owner_only: true } : {}),
      // A fix waits for its bytes to be kept: the action that fixes is one that may wait (\`services.fixedVersions\`).
      ...(name === "results.publish" ? { scheduling: "concurrent" as const } : {}),
      title, description, kind: command ? "operation" : "query", effect: command ? "local_write" : "read", scope: "project", audiences: external ? ["user", "workflow", "mcp"] : ["user"],
      permissions, subject_kinds: [], input_schema: { type: "object", properties: {} }, output_schema, ...(result_view ? { result_view } : {}),
    },
  });
  const selfCalled = (definition: ActionDefinition): ActionDefinition => ({ ...definition, action: { ...definition.action, audiences: [...definition.action.audiences, "plugin"] } });
  const preview = defineArtifactPreviewAction(`${pluginId}.results.preview`, "sample result", ["artifact:read"]);
  return [
    define("health", "Sample health", "Read the sample connector's health without accessing private results.", [], {
      type: "object", properties: { ok: { type: "boolean" }, status: { enum: ["connected"] }, message: { type: "string" } }, required: ["ok", "status", "message"],
    }, false, true),
    define("results.read", "Read my sample results", "Read the startup owner's private count and latest personal Artifact.", ["storage:private", "artifact:read"], {
      type: "object", properties: { count: { type: "integer", minimum: 0 }, latest: { anyOf: [result, { type: "null" }] } }, required: ["count", "latest"],
    }),
    // The plugin saves a result from its own polling, outside any caller, so it is open to the plugin's own calls too (the `plugin` audience).
    selfCalled(define("results.publish", "Save my sample result", "Publish the next personal Artifact version and update the original private counter.",
      ["storage:private", "artifact:read", "artifact:write"], result, true, false, { summary: "Sample result saved", title_pointer: "/payload/title" })),
    { ...preview, action: { ...preview.action, title: "Preview a sample result", description: "Show one saved version of a sample result as readable text; changes nothing." } },
  ];
}

/** The first saved result moves the counter from empty to saved. */
export function sampleStateMachine(pluginId: string): StateMachineDeclaration<"empty" | "saved"> {
  return { machine_id: pluginId + ".result", version: 1, states: { empty: "idle", saved: "done" }, initial: "empty", terminal: [] };
}

/** The package ships this module to the page frame. Only the frame sees host.root. */
export const samplePageSource = `import { format, listArg, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import manifest from "./manifest.json" with { type: "json" };

export default function mount(host) {
  const { count } = host.view.initial.data;
  const names = listArg(["Tom's R&D notes", "Team digest"]);
  host.root.innerHTML = "<section><h2>" + t("notes.main.title") + "</h2><p>" + t("notes.main.saved", { count })
    + "</p><p>" + t("notes.main.saved-count", { count }) + "</p><p>" + t("notes.main.source", { names })
    + "</p><p>" + format.list(manifest.ui.locales.available) + "</p></section>";
}
`;

/** Uses only the packed public SDK, never repository implementation paths. */
export const samplePluginSource = `import { definePlugin, defineAction, defineErrorCodes, pollingSource, bindActionHandler, bindOwnerPluginAction, bindArtifactPreview } from "@molis-ai/molis-work-plugin-sdk";
import { defineStateMachine } from "@molis-ai/molis-work-plugin-sdk/state-machine";
import manifest from "./manifest.json" with { type: "json" };

/** The sample's own error codes. A refusal a person may see names its words (\`key\`); the message is English, for developers to debug. */
const sampleErrors = defineErrorCodes("sample", { result_missing: "not_found" });
const resultType = manifest.artifacts.produces[0];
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
    // A result is one fixed version of the sample's counter: the plugin keeps it itself (\`services.fixedVersions\`), and the 成果库 lists it.
    const counter = { object_kind: "counter", object_id: "sample" };
    function fixedVersions() {
      if (!services.fixedVersions) throw new Error("Saving a result requires a Molis Work Home partition");
      return services.fixedVersions;
    }
    const definition = name => manifest.actions.find(action => action.capability_id === manifest.plugin_uuid + "." + name);
    const healthAction = definition("health"), readAction = definition("results.read"), publishAction = definition("results.publish"), previewAction = definition("results.preview");
    function savedResult() {
      const value = storage.get("saved-result");
      if (value === null) return null;
      const saved = JSON.parse(value);
      if (!Number.isSafeInteger(saved?.count) || saved.count < 1 || typeof saved.version_uuid !== "string") throw new Error("Invalid saved result");
      return saved;
    }
    async function resultAt(version_uuid) {
      const fixed = fixedVersions(), result = fixed.get(version_uuid);
      if (!result) throw sampleErrors.result_missing("Published result could not be read", { key: "notes.error.result-missing" });
      return { version_uuid, version: result.ordinal, payload: await fixed.readJson(version_uuid, resultType.artifact_type_id) };
    }
    async function publishResult() {
      const count = savedResult()?.count ?? 0;
      resultMachine.assert(count === 0 ? "empty" : "saved", "save");
      const sequence = count + 1, payload = { title: "Local sample result", sequence };
      // The platform keeps the bytes first and the record second; the same content fixed again answers the version it already has.
      const { version } = await fixedVersions().fix({ ...counter, artifact_type_id: resultType.artifact_type_id, schema_version: resultType.schema_version,
        title: payload.title, content: { json: payload }, source_revision: String(sequence) });
      // Fix first: if interrupted before this write, fixing the same content again answers the same version.
      storage.set("saved-result", JSON.stringify({ count: sequence, version_uuid: version.version_uuid }));
      return { version_uuid: version.version_uuid, version: version.ordinal, payload };
    }
    const provider = {
      type: "local-sample",
      async health() { return { ok: true, status: "connected", message: "Local sample is ready" }; },
      async sync() {
        const result = await services.actions.invoke(publishAction, {});
        return { ok: true, mode: "live", cursor: { version_uuid: result.version_uuid }, items: [{
          externalId: result.version_uuid, title: "Local sample result", kind: "update",
          summary: "Saved personal Artifact version " + result.version,
        }] };
      },
    };
    const source = manifest.integrations?.find(entry => entry.kind === "source");
    const statusAction = definition("status");
    const scheduleAction = definition("reminders.schedule");
    const readStatus = () => {
      const count = Number(storage.get("delivered-count") ?? "0");
      return {
        delivered_count: Number.isSafeInteger(count) && count >= 0 ? count : 0,
        last_entry_key: storage.get("last-entry-key"),
      };
    };
    return {
      ...(source ? { sources: { [source.integration_id]: pollingSource({ manifest, createProvider: () => provider }) } } : {}),
      state_machines: [resultMachine.describe()],
      views: [{ descriptor: {
        contribution_id: manifest.ui.contributions[0], kind: "primary-page", label: manifest.name, slots: [],
        surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }],
      } }],
      async onDue(delivery, dueContext) {
        dueContext.beforeEffect();
        const current = readStatus();
        storage.set("delivered-count", String(current.delivered_count + 1));
        storage.set("last-entry-key", delivery.entry_key);
        const title = storage.get("reminder-title:" + delivery.entry_key) ?? delivery.entry_key;
        return { reminder: { title } };
      },
      actions: [
        bindActionHandler(statusAction, () => readStatus()),
        bindActionHandler(scheduleAction, input => {
          const entry = services.due.register({ entry_key: input.entry_key, due_at: input.due_at });
          if (input.title?.trim()) {
            storage.set("reminder-title:" + entry.entry_key, input.title.trim());
          }
          return entry;
        }),
        defineAction(healthAction, () => provider.health()).handler,
        bindOwnerPluginAction(context, readAction, async () => { const saved = savedResult(); return { count: saved?.count ?? 0, latest: saved ? await resultAt(saved.version_uuid) : null }; }),
        bindOwnerPluginAction(context, publishAction, () => publishResult()),
        // The owner's half of the preview the 成果库 and the side panel show: this plugin's own type, as text, read from the version it keeps.
        bindArtifactPreview(previewAction, resultType.artifact_type_id, (_artifact, result) => ({
          media_type: "text/markdown", text: "# " + result.title + "\\n\\nResult " + result.sequence + "\\n",
        }), version_uuid => fixedVersions().readJson(version_uuid, resultType.artifact_type_id)),
      ],
    };
  },
});
`;

export function reminderActions(pluginId: string): ActionDefinition[] {
  return [
    {
      capability_id: `${pluginId}.status`,
      operation: "query",
      action: {
        title: "Read reminder status",
        description: "Read the last delivered reminder and total count recorded by this plugin.",
        kind: "query",
        effect: "read",
        scope: "project",
        audiences: ["user", "agent", "workflow", "mcp"],
        permissions: ["storage:private"],
        subject_kinds: [],
        input_schema: { type: "object", properties: {} },
        output_schema: {
          type: "object",
          properties: {
            delivered_count: { type: "integer", minimum: 0 },
            last_entry_key: { anyOf: [{ type: "string" }, { type: "null" }] },
          },
          required: ["delivered_count", "last_entry_key"],
        },
      },
    },
    {
      capability_id: `${pluginId}.reminders.schedule`,
      operation: "command",
      action: {
        title: "Schedule a reminder",
        description: "Remind the person at a time: the plugin is woken then and tells them.",
        kind: "operation",
        effect: "local_write",
        scope: "project",
        // The helper and every other AI may schedule one too.
        audiences: ["user", "agent"],
        permissions: ["storage:private"],
        subject_kinds: [],
        input_schema: {
          type: "object",
          properties: {
            entry_key: { type: "string", minLength: 1, maxLength: 120, description: "A name of your own for this reminder. The same one again replaces it." },
            due_at: { type: "string", minLength: 1, maxLength: 64, description: "When it is due, in ISO 8601 with the time zone." },
            title: { type: "string", minLength: 1, description: "The words to show then." },
          },
          required: ["entry_key", "due_at"],
        },
        output_schema: {
          type: "object",
          properties: {
            entry_key: { type: "string" },
            due_at: { type: "string" },
          },
          required: ["entry_key", "due_at"],
        },
      },
    },
  ];
}

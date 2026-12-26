// A test plugin, not an example to copy (examples/plugin-sample is): each poll of its source saves the next version of a counter as a result, and
// the declarations around it (a source, an Artifact type with a preview, a state machine, owner-only actions, one action open to MCP) are what
// the tests of `plugin dev`, packing and installing look at. `services.fixedVersions` keeps a version in the plugin's own library, so it declares one.
import { definePlugin, defineAction, defineErrorCodes, pollingSource, bindOwnerPluginAction, bindArtifactPreview } from "@molis-ai/molis-work-plugin-sdk";
import { defineStateMachine } from "@molis-ai/molis-work-plugin-sdk/state-machine";
import manifest from "./manifest.json" with { type: "json" };

const resultErrors = defineErrorCodes("results", { result_missing: "not_found" });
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
    // A result is one fixed version of the sample's counter: the plugin keeps it itself (`services.fixedVersions`), and the 成果库 lists it.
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
      if (!result) throw resultErrors.result_missing("Published result could not be read", { key: "b7d0c5a2-3f41-4c86-9a5e-2f6d1c8e7b40.error.result-missing" });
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
    return {
      sources: { "local-results": pollingSource({ manifest, createProvider: () => provider }) },
      state_machines: [resultMachine.describe()],
      views: [{ descriptor: {
        contribution_id: manifest.ui.contributions[0], kind: "primary-page", label: manifest.name, slots: [],
        surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }],
      } }],
      actions: [
        defineAction(healthAction, () => provider.health()).handler,
        bindOwnerPluginAction(context, readAction, async () => { const saved = savedResult(); return { count: saved?.count ?? 0, latest: saved ? await resultAt(saved.version_uuid) : null }; }),
        bindOwnerPluginAction(context, publishAction, () => publishResult()),
        // The owner's half of the preview the 成果库 and the side panel show: this plugin's own type, as text, read from the version it keeps.
        bindArtifactPreview(previewAction, resultType.artifact_type_id, (_artifact, result) => ({
          media_type: "text/markdown", text: "# " + result.title + "\n\nResult " + result.sequence + "\n",
        }), version_uuid => fixedVersions().readJson(version_uuid, resultType.artifact_type_id)),
      ],
    };
  },
});

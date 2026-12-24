import { blobFromBytes, createPartitionStores, createPluginRouteBinder, decodeMaterialUpload, modelAvailabilityOf } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { lingguangAggregates, lingguangManifest } from "./manifest.js";
import { createLingguangActionHandlers, createLingguangContentHandlers, lingguangActions, type LingguangActionPorts } from "./actions.js";
import { LingguangStore, type LingguangStores } from "./store.js";
import { lingguangUiContribution } from "./ui.js";
import { promptBodies } from "./native-markdown.js";

/** One instance per partition, each with that partition's own library and the Runtime's model, material and action services. */
export function createLingguangPlugin(): PluginDefinition {
  return { manifest: lingguangManifest,
    syncProjection: () => ({ aggregates: lingguangAggregates }),
    prompt_bodies: promptBodies, async start(context) {
    // No start-time check of every declared permission: each platform service asks the permission service when it is used (batch 113 P3),
    // so a page fetch the person has not allowed (or turned off) is refused on its own and the rest of Lingguang runs.
    const database = context.services?.database, actions = context.services?.actions;
    if (!database) throw new ActionError("actions.unredeemed", "Lingguang needs its plugin database", { text_key: "common.error.unavailable" });
    if (!actions) throw new ActionError("actions.unredeemed", "Lingguang needs the action service", { text_key: "common.error.unavailable" });
    // One instance per partition (the personal space or a project), each with that partition's own library.
    const partition = context.project_id;
    if (!partition) throw new ActionError("actions.project_required", "Lingguang needs a personal or project partition", { text_key: "common.error.invalid" });
    const stores: LingguangStores = createPartitionStores(database, db => new LingguangStore(db, partition), { label: "Lingguang", afterWrite: store => store.changes.tell(context.services?.ui) });
    const model = context.services?.model, materials = context.services?.materials;
    const ports: LingguangActionPorts = { ...stores, fixedVersions: context.services.fixedVersions,
      modelAvailability: (): ActionAvailability => modelAvailabilityOf(model, "A Lingguang conversation needs a text model"),
      ...(model ? { completeText: (prompt, options) => model.complete(prompt, { signal: options.signal, onText: options.onText, text_materials: options.text_materials }) } : {}),
      ...(materials?.extract ? { readFile: async (input, caller) => {
        const source = decodeMaterialUpload(input);
        const material = await materials.extract!({ file_name: source.file_name, blob: blobFromBytes(source.bytes) }, { pdfMode: "ocr", signal: caller.signal });
        return { text: material.text, coverage: material.coverage, file_name: source.file_name };
      } } : {}),
      ...(materials?.readSource ? { readSource: (input, caller) => materials.readSource!(input.url, { signal: caller.signal }) } : {}),
    };
    return { views: [lingguangUiContribution],
      actions: [...createLingguangActionHandlers(ports), ...createLingguangContentHandlers(actions)], routes: lingguangRoutes(context) };
  } };
}

/** Only transport mapping; project identity belongs to the Host's current instance. */
function lingguangRoutes(context: PluginStartContext) {
  const { route, id, identified, page } = createPluginRouteBinder(context, { projectScoped: true });
  const fields = (_: PluginRouteRequest, value: Record<string, unknown>) => value;
  return [
    route(lingguangActions.list, "lingguang.list", request => ({ cursor: null, ...page(request) })),
    route(lingguangActions.create, "lingguang.create", fields),
    route(lingguangActions.get, "lingguang.get", id),
    route(lingguangActions.update, "lingguang.update", identified),
    route(lingguangActions.discard, "lingguang.discard", request => ({ ids: [request.params.id] })),
    route(lingguangActions.discard, "lingguang.discard_many", fields),
    route(lingguangActions.readFile, "lingguang.material_read", fields),
    route(lingguangActions.readSource, "lingguang.source_read", fields),
    route(lingguangActions.getConversation, "lingguang.conversation_get", id),
    route(lingguangActions.openConversation, "lingguang.conversation_open", fields),
    route(lingguangActions.message, "lingguang.conversation_message", identified),
  ];
}

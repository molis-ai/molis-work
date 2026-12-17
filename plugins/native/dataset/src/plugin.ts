import { datasetAggregates } from "./replication.js";
import { bindPluginActionRoute, projectRouteFields } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, type ActionAvailability, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { datasetManifest } from "./manifest.js";
import { createDatasetActionHandlers, createDatasetContentHandlers, datasetActions, type DatasetActionPorts } from "./actions.js";
import { DatasetStore, type DatasetStores } from "./store.js";
import { datasetUiContribution } from "./ui.js";
import { promptBodies } from "./native-markdown.js";

/**
 * Datasets as a Plugin Runtime plugin, one instance per partition. Its library is that
 * partition's own `dataset` library (`databases.partition`); the 成果 it pins, the model and the actions it routes come from the Runtime's services.
 */
export function createDatasetPlugin(): PluginDefinition {
  return { manifest: datasetManifest,
    syncProjection: () => ({ aggregates: datasetAggregates }),
    prompt_bodies: promptBodies, async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const database = context.services?.database, fixed = context.services?.fixedVersions;
    if (!database) throw new ActionError("actions.unredeemed", "Dataset needs its plugin database", { text_key: "common.error.unavailable" });
    if (!fixed) throw new ActionError("actions.unredeemed", "Dataset needs the fixed version service", { text_key: "common.error.unavailable" });
    // One instance per partition (the personal space or a project), each with that partition's own library.
    const partition = context.project_id;
    if (!partition) throw new ActionError("actions.project_required", "Dataset needs a personal or project partition", { text_key: "common.error.invalid" });
    const stores: DatasetStores = {
      read: run => run(new DatasetStore({ get: (sql, parameters) => database.get(sql, parameters), all: (sql, parameters) => database.all(sql, parameters),
        run: () => { throw new ActionError("actions.execution_failed", "Dataset attempted a write during a read", { text_key: "common.error.internal" }); } }, partition)),
      write: (caller, run) => database.transaction(() => caller.beforeEffect(), transaction => run(new DatasetStore(transaction, partition))),
    };
    const model = context.services?.model;
    const ports: DatasetActionPorts = { ...stores, fixed,
      modelAvailability: (): ActionAvailability => model?.availability() ?? { available: false, code: "actions.model_required",
        reason: "AI column naming requires a text model", text_key: "common.error.model-required" },
      ...(model ? { complete: (prompt, { signal, output }) => model.complete(prompt, { signal, output }) } : {}) };
    return { views: [datasetUiContribution],
      actions: [...createDatasetActionHandlers(ports), ...createDatasetContentHandlers(stores)],
      routes: datasetRoutes(context) };
  } };
}

/** The routes only map the request to an action; a `project_id` the page sends must be this project's. */
function datasetRoutes(context: PluginStartContext) {
  const route = (definition: ActionDefinition, routeId: string, input: (request: PluginRouteRequest, fields: Record<string, unknown>) => unknown) =>
    bindPluginActionRoute(context, definition, request => input(request, projectRouteFields(request, context.project_id)), routeId);
  const page = ({ query }: PluginRouteRequest) => ({ cursor: query.cursor ?? null, ...(query.page_size === undefined ? {} : { page_size: Number(query.page_size) }) });
  const fields = (_: PluginRouteRequest, value: Record<string, unknown>) => value;
  const identified = (request: PluginRouteRequest, value: Record<string, unknown>) => ({ ...value, id: request.params.id });
  const id = (request: PluginRouteRequest) => ({ id: request.params.id });
  return [
    route(datasetActions.list, "dataset.list", page),
    route(datasetActions.create, "dataset.create", fields),
    route(datasetActions.get, "dataset.get", id),
    route(datasetActions.update, "dataset.update", identified),
    route(datasetActions.delete, "dataset.delete", identified),
    route(datasetActions.promote, "dataset.promote", identified),
    route(datasetActions.generate, "dataset.generate", identified),
    route(datasetActions.generateAi, "dataset.generate-ai", identified),
    route(datasetActions.import, "dataset.import", identified),
    route(datasetActions.export, "dataset.export", id),
    route(datasetActions.versions, "dataset.versions", request => ({ ...id(request), ...page(request) })),
    route(datasetActions.snapshot, "dataset.snapshot", identified),
    route(datasetActions.rollback, "dataset.rollback", identified),
  ];
}

import { datasetAggregates, datasetManifest } from "./manifest.js";
import { createPartitionStores, createPluginRouteBinder, modelAvailabilityOf } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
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
    syncProjection: () => ({
      aggregates: datasetAggregates,
      workProduct(value) {
        const {record,children} = value as {record:{title:string;columns_json:string};
          children:{dataset_rows:{source_item_key:string|null;cells_json:string}[]}};
        const columns = JSON.parse(record.columns_json) as {name:string;id:string}[];
        // A source row may carry extracted cells. Exclude it and every historical snapshot.
        const rows = children.dataset_rows.filter(row=>row.source_item_key===null).map(row=>{
          const cells=JSON.parse(row.cells_json);
          return columns.map(column=>cells[column.id] ?? "");
        });
        return {kind:"table",title:record.title,content:JSON.stringify([columns.map(c=>c.name),...rows])};
      },
    }),
    prompt_bodies: promptBodies, async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const database = context.services?.database, fixed = context.services?.fixedVersions;
    if (!database) throw new ActionError("actions.unredeemed", "Dataset needs its plugin database", { text_key: "common.error.unavailable" });
    if (!fixed) throw new ActionError("actions.unredeemed", "Dataset needs the fixed version service", { text_key: "common.error.unavailable" });
    // One instance per partition (the personal space or a project), each with that partition's own library.
    const partition = context.project_id;
    if (!partition) throw new ActionError("actions.project_required", "Dataset needs a personal or project partition", { text_key: "common.error.invalid" });
    const stores: DatasetStores = createPartitionStores(database, db => new DatasetStore(db, partition), { label: "Dataset", afterWrite: store => store.changes.tell(context.services?.ui) });
    const model = context.services?.model;
    const ports: DatasetActionPorts = { ...stores, fixed,
      modelAvailability: () => modelAvailabilityOf(model, "AI column naming requires a text model"),
      ...(model ? { complete: (prompt, { signal, output }) => model.complete(prompt, { signal, output }) } : {}) };
    return { views: [datasetUiContribution],
      actions: [...createDatasetActionHandlers(ports), ...createDatasetContentHandlers(stores)],
      routes: datasetRoutes(context) };
  } };
}

/** The routes only map the request to an action; a `project_id` the page sends must be this project's. */
function datasetRoutes(context: PluginStartContext) {
  const { route, id, identified, page } = createPluginRouteBinder(context, { projectScoped: true });
  const fields = (_: PluginRouteRequest, value: Record<string, unknown>) => value;
  const paged = (request: PluginRouteRequest) => ({ cursor: null, ...page(request) });
  const asked = (request: PluginRouteRequest, name: string) => { const value = request.query[name]; return value ? { [name]: value } : {}; };
  return [
    route(datasetActions.list, "dataset.list", paged),
    route(datasetActions.create, "dataset.create", fields),
    route(datasetActions.get, "dataset.get", id),
    route(datasetActions.edit, "dataset.edit", identified),
    route(datasetActions.rows, "dataset.rows", request => ({ ...id(request), ...paged(request), ...asked(request, "query"), ...(request.query.last === "true" ? { last: true } : {}) })),
    route(datasetActions.summary, "dataset.summary", request => ({ ...id(request), ...paged(request), ...asked(request, "group_by") })),
    route(datasetActions.delete, "dataset.delete", identified),
    route(datasetActions.artifactPin, "dataset.pin", request => ({ subject_id: request.params.id })),
    route(datasetActions.generate, "dataset.generate", identified),
    route(datasetActions.generateAi, "dataset.generate-ai", identified),
    route(datasetActions.import, "dataset.import", identified),
    route(datasetActions.export, "dataset.export", id),
    route(datasetActions.versions, "dataset.versions", request => ({ ...id(request), ...paged(request) })),
    route(datasetActions.snapshot, "dataset.snapshot", identified),
    route(datasetActions.rollback, "dataset.rollback", identified),
  ];
}

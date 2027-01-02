import { actionReferenceOf, createPartitionStores, createPluginRouteBinder, isActionError } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, type ActionExecutionContext, type WorkflowContentRole, type WorkflowPayload, type WorkflowPictures } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionDirectory, PluginDefinition, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { OutlineDocument } from "./contract.js";
import { pptManifest, pptMethods } from "./manifest.js";
import { createPptActionHandlers, createPptContentHandlers, pptActions, type PptActionPorts } from "./actions.js";
import { createPptCharts } from "./charts.js";
import { contentStations, stationItems, stationOf } from "./stations.js";
import { pptAggregates, pptErrors, PptStore, type PptStores } from "./store.js";
import { createPptSyncContent } from "./sync-content.js";
import { pptUiContribution } from "./ui.js";
import { promptBodies } from "./native-markdown.js";

/**
 * PPT as a Plugin Runtime plugin, one instance per partition. Its library is that partition's
 * own `ppt` library (`databases.partition`); the 成果 it pins, the model and the document reads come from the Runtime's services.
 */
export function createPptPlugin(): PluginDefinition {
  return { manifest: pptManifest,
    syncProjection: (_id, scope) => ({
      aggregates: pptAggregates, content: createPptSyncContent(scope),
      workProduct(value) {
        const {record} = value as {record:{title:string;slides_json:string}};
        const slides = JSON.parse(record.slides_json) as import("./contract.js").PptSlide[];
        // Keep the saved text, without image sources or referenced datasets.
        return {kind:"slides",title:record.title,content:slides.map(s=>[s.title,...s.bullets,s.notes].join("\n")).join("\n\n")};
      },
    }),
    prompt_bodies: promptBodies, methods: pptMethods, async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const database = context.services?.database, fixed = context.services?.fixedVersions;
    if (!database) throw new ActionError("actions.unredeemed", "PPT needs its plugin database", { text_key: "common.error.unavailable" });
    if (!fixed) throw new ActionError("actions.unredeemed", "PPT needs the fixed version service", { text_key: "common.error.unavailable" });
    // One instance per partition (the personal space or a project), each with that partition's own library.
    const partition = context.project_id;
    if (!partition) throw new ActionError("actions.project_required", "PPT needs a personal or project partition", { text_key: "common.error.invalid" });
    const stores: PptStores = {
      ui: context.services?.ui,
      ...createPartitionStores(database, db => new PptStore(db, partition), { label: "presentation" }),
    };
    const model = context.services?.model, directory = context.services?.actions?.directory;
    const ports: PptActionPorts = { ...stores, fixed,
      ...(model ? {
        modelAvailability: () => model.availability(),
        complete: async (prompt, { beforeDispatch, ...request }) => { await beforeDispatch?.(); return model.complete(prompt, request); },
      } : {}),
      ...(directory ? {
        listPages: caller => documents(directory, "read", caller, "ppt.actions.pages-unavailable"),
        listPictureSources: caller => documents(directory, "pictures", caller, "ppt.image.no-documents"),
        listTables: caller => documents(directory, "summary", caller, "ppt.chart.no-tables"),
        readPage: async (pageId, _caller, source) => {
          const { title, body } = await readChosen<WorkflowPayload>(directory, "read", pageId, source);
          return { title, body };
        },
        readPictures: (pageId, source) => readChosen<WorkflowPictures>(directory, "pictures", pageId, source),
        charts: createPptCharts(directory),
      } : {}),
    };
    return { views: [pptUiContribution],
      actions: [...createPptActionHandlers(ports), ...createPptContentHandlers(stores)],
      routes: pptRoutes(context) };
  } };
}

/** The routes only map the request to an action; a `project_id` the page sends must be this project's. */
function pptRoutes(context: PluginStartContext) {
  const { route, id, identified, page } = createPluginRouteBinder(context, { projectScoped: true });
  const fields = (_: PluginRouteRequest, value: Record<string, unknown>) => value;
  return [
    route(pptActions.list, "ppt.list", page),
    route(pptActions.outlinePages, "ppt.outline_pages", page),
    route(pptActions.create, "ppt.create", fields),
    route(pptActions.get, "ppt.get", id),
    route(pptActions.update, "ppt.update", identified),
    route(pptActions.delete, "ppt.delete", identified),
    route(pptActions.export, "ppt.export", identified),
    route(pptActions.pptx, "ppt.pptx", identified),
    route(pptActions.artifactPin, "ppt.pin", (request, fields) => ({ ...fields, subject_id: request.params.id })),
    route(pptActions.preview, "ppt.preview", identified),
    route(pptActions.previewAi, "ppt.preview_ai", identified),
    route(pptActions.outline, "ppt.outline", identified),
    route(pptActions.outlineAi, "ppt.outline_ai", identified),
    route(pptActions.imageSources, "ppt.images.sources", page),
    route(pptActions.imagesIn, "ppt.images.document", ({ query }) => ({ page_id: query.page_id,
      ...(query.capability_id ? { page_source: { provider_id: query.provider_id, capability_id: query.capability_id } } : {}) })),
    route(pptActions.addImage, "ppt.images.add", identified),
    route(pptActions.readImage, "ppt.images.read", request => ({ id: request.params.id, image_id: request.params.image })),
    route(pptActions.chartTables, "ppt.charts.tables", page),
    route(pptActions.readChart, "ppt.charts.read", ({ query: { provider_id, item_id, group_by, value } }) => ({ provider_id, item_id,
      ...(group_by ? { group_by } : {}), ...(value ? { value } : {}) })),
    route(pptActions.setChart, "ppt.charts.set", identified),
    route(pptActions.checkCharts, "ppt.charts.check", identified),
    route(pptActions.refreshCharts, "ppt.charts.refresh", identified),
  ];
}

/** What every station serving a role lists; with none at all the caller is told why. */
async function documents(directory: PluginActionDirectory, role: WorkflowContentRole, caller: ActionExecutionContext, none: "ppt.actions.pages-unavailable" | "ppt.image.no-documents" | "ppt.chart.no-tables"): Promise<OutlineDocument[]> {
  const stations = await contentStations(directory, role);
  if (!stations.length) throw new ActionError("actions.forbidden", "No content source is readable by the caller", { text_key: none });
  const signal = caller.execution_signal ?? caller.signal!, items: OutlineDocument[] = [];
  for (const station of stations) items.push(...await stationItems(directory, station, signal));
  return items;
}

/** Reads one item through the exact action the list named; without one, only when a single station serves the role. */
async function readChosen<T>(directory: PluginActionDirectory, role: WorkflowContentRole, itemId: string, source?: OutlineDocument["page_source"]): Promise<T> {
  const stations = await contentStations(directory, role);
  if (!source && stations.length > 1) throw pptErrors.invalid("Select the document source.", { key: "ppt.outline.source-required" });
  const station = source ? stationOf(stations, source) : stations[0];
  const unavailable = () => new ActionError("actions.forbidden", "The selected document source is unavailable.", { text_key: "ppt.outline.source-unavailable" });
  if (!station) throw unavailable();
  try { return await directory.invoke<T>(actionReferenceOf(station.asked), { item_id: itemId }); }
  catch (error) {
    if (isActionError(error, "actions.dependency_missing")) throw unavailable();
    throw error;
  }
}

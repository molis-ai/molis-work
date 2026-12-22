import { actionReferenceOf, createPartitionStores, createPluginRouteBinder, isActionError, readPages } from "@molis-ai/molis-work-plugin-sdk";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { ActionError, type ActionView, type WorkflowPayload, type WorkflowStartItem } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginActionDirectory, PluginDefinition, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PPT_PLUGIN_ID, type OutlineDocument } from "./contract.js";
import { pptManifest } from "./manifest.js";
import { createPptActionHandlers, createPptContentHandlers, pptActions, type PptActionPorts } from "./actions.js";
import { pptAggregates, pptErrors, PptStore, type PptStores } from "./store.js";
import { pptUiContribution } from "./ui.js";
import { promptBodies } from "./native-markdown.js";

/**
 * PPT as a Plugin Runtime plugin, one instance per partition. Its library is that partition's
 * own `ppt` library (`databases.partition`); the 成果 it pins, the model and the document reads come from the Runtime's services.
 */
export function createPptPlugin(): PluginDefinition {
  return { manifest: pptManifest,
    syncProjection: () => ({ aggregates: pptAggregates }),
    prompt_bodies: promptBodies, async start(context) {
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
        listPages: async caller => {
          const stations = await discoverContentStations(directory);
          if (!stations.length) throw new ActionError("actions.forbidden", "No document source is readable by the caller", { text_key: "ppt.actions.pages-unavailable" });
          const documents: OutlineDocument[] = [];
          for (const station of stations) {
            const pages = readPages(request => directory.invoke<Page<WorkflowStartItem>>(actionReferenceOf(station.list), request), caller.execution_signal ?? caller.signal!);
            for await (const page of pages) {
              for (const item of page.items) documents.push({ id: item.item_id, title: item.title, updated_at: item.at,
                page_source: actionReferenceOf(station.read), provider_title: station.read.provider.title });
            }
          }
          return documents;
        },
        readPage: async (pageId, _caller, source) => {
          const stations = await discoverContentStations(directory);
          if (!source && stations.length > 1) throw pptErrors.invalid("Select the document source.",
            { key: "ppt.outline.source-required" });
          const station = source ? stations.find(({ read }) => read.provider.provider_id === source.provider_id
            && read.capability_id === source.capability_id) : stations[0];
          const unavailable = () => new ActionError("actions.forbidden", "The selected document source is unavailable.",
            { text_key: "ppt.outline.source-unavailable" });
          if (!station) throw unavailable();
          try {
            const page = await directory.invoke<WorkflowPayload>(actionReferenceOf(station.read), { item_id: pageId });
            return { title: page.title, body: page.body };
          } catch (error) {
            if (isActionError(error, "actions.dependency_missing")) throw unavailable();
            throw error;
          }
        },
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
    route(pptActions.promote, "ppt.promote", identified),
    route(pptActions.outline, "ppt.outline", identified),
    route(pptActions.outlineAi, "ppt.outline_ai", identified),
  ];
}

/** Discover readable project content stations implementing the workflow-content `list` + `read` roles (Audit #10). */
async function discoverContentStations(directory: PluginActionDirectory): Promise<Array<{ id: string; list: ActionView; read: ActionView }>> {
  const views = await directory.discover();
  const byStation = new Map<string, { id: string; list?: ActionView; read?: ActionView }>();
  for (const view of views) {
    const station = view.action.workflow_content;
    if (!station || !view.availability.available || view.provider.plugin_id === PPT_PLUGIN_ID) continue;
    if (station.role !== "list" && station.role !== "read") continue;
    const key = JSON.stringify([view.provider.provider_id, station.id]);
    const entry = byStation.get(key) ?? { id: station.id };
    entry[station.role] = view;
    byStation.set(key, entry);
  }
  return [...byStation.values()]
    .filter((entry): entry is { id: string; list: ActionView; read: ActionView } => Boolean(entry.list && entry.read))
    .sort((left, right) => left.id.localeCompare(right.id));
}

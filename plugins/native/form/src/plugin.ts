import { formAggregates } from "./replication.js";
import { bindPluginActionRoute, projectRouteFields } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, type ActionAvailability, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { formManifest } from "./manifest.js";
import { createFormActionHandlers, formActions, type FormActionPorts } from "./actions.js";
import { createFormContentHandlers } from "./content-actions.js";
import { FormStore, type FormStores } from "./store.js";
import { formUiContribution } from "./ui.js";
import { promoteForm } from "./promote.js";
import { promptBodies } from "./native-markdown.js";

/**
 * Forms as a Plugin Runtime plugin, one instance per partition. Its library is that
 * partition's own `form` library (`databases.partition`); the 成果 it pins, the model and the actions it routes come from the Runtime's services.
 */
export function createFormPlugin(): PluginDefinition {
  return { manifest: formManifest,
    syncProjection: () => ({ aggregates: formAggregates }),
    prompt_bodies: promptBodies, async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const database = context.services?.database, artifacts = context.services?.artifacts;
    if (!database) throw new ActionError("actions.unredeemed", "宿主未提供问卷库");
    if (!artifacts) throw new ActionError("actions.unredeemed", "宿主未提供成果服务");
    // One instance per partition (the personal space or a project), each with that partition's own library.
    const partition = context.project_id;
    if (!partition) throw new ActionError("actions.project_required", "问卷需要在个人空间或项目里打开");
    const stores: FormStores = {
      ui: context.services?.ui,
      read: run => run(new FormStore({ get: (sql, parameters) => database.get(sql, parameters), all: (sql, parameters) => database.all(sql, parameters),
        run: () => { throw new ActionError("actions.execution_failed", "问卷的读取不写入"); } }, partition)),
      write: (caller, run) => database.transaction(() => caller.beforeEffect(), transaction => run(new FormStore(transaction, partition))),
    };
    const model = context.services?.model;
    const ports: FormActionPorts = { ...stores,
      promote: (id, caller) => promoteForm(database, artifacts, partition, id, caller),
      modelAvailability: (): ActionAvailability => model?.availability() ?? { available: false, code: "actions.connection_required", reason: "请先配置可用的文字模型" },
      ...(model ? { complete: (prompt, request) => model.complete(prompt, { output: request.output, ...(request.signal ? { signal: request.signal } : {}) }) } : {}) };
    return { views: [formUiContribution],
      actions: [...createFormActionHandlers(ports), ...createFormContentHandlers(stores, model)],
      routes: formRoutes(context) };
  } };
}

/** The routes only map the request to an action; a `project_id` the page sends must be this project's. */
function formRoutes(context: PluginStartContext) {
  const route = (definition: ActionDefinition, routeId: string, input: (request: PluginRouteRequest, fields: Record<string, unknown>) => unknown) =>
    bindPluginActionRoute(context, definition, request => input(request, projectRouteFields(request, context.project_id, "问卷项目与当前项目不一致")), routeId);
  const page = ({ query }: PluginRouteRequest) => ({ ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
    ...(query.page_size !== undefined ? { page_size: Number(query.page_size) } : {}) });
  const fields = (_: PluginRouteRequest, value: Record<string, unknown>) => value;
  const identified = (request: PluginRouteRequest, value: Record<string, unknown>) => ({ ...value, id: request.params.id });
  const id = (request: PluginRouteRequest) => ({ id: request.params.id });
  return [
    route(formActions.list, "form.list", page),
    route(formActions.create, "form.create", fields),
    route(formActions.get, "form.get", id),
    route(formActions.update, "form.update", identified),
    route(formActions.publish, "form.publish", identified),
    route(formActions.promote, "form.promote", identified),
    route(formActions.delete, "form.delete", identified),
    route(formActions.generate, "form.generate", identified),
    route(formActions.draft, "form.draft", identified),
    route(formActions.submit, "form.submit", identified),
    route(formActions.results, "form.results", request => ({ ...page(request), ...id(request) })),
    route(formActions.close, "form.close", identified),
    route(formActions.importAnswers, "form.answers.import", identified),
    route(formActions.csv, "form.csv", request => ({ ...id(request), dataset: request.query.dataset === "true" })),
    route(formActions.fillPage, "form.fillpage", id),
  ];
}

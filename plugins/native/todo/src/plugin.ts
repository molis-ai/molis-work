import { notifyingWrites } from "./refresh.js";
import { publishedTodo, todoPublication } from "./publication.js";
import { todoCollection } from "./replication.js";
import { bindPluginActionRoute } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, type ActionAvailability, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createTodoActionHandlers, todoAccess, todoActions } from "./actions.js";
import { todoManifest } from "./manifest.js";
import { todoOrganizeActions } from "./organize-actions.js";
import { todoDateActions } from "./date-actions.js";
import { todoSkills, todoPrompts } from "./roles.js";
import { TODO_INSTRUCTIONS } from "./prompts.js";
import { TodoStore, type TodoStores } from "./store.js";
import { todoDue } from "./overview.js";
import { todoUiContribution } from "./ui.js";

/**
 * Todo as a per-partition plugin (specs/unified-partition-plugins §4.2, batch 108): one instance and one library for each partition it is
 * enabled in, the personal space or a project. The model and the actions it routes come from the Runtime's services. A reminder that falls
 * due wakes only this partition's instance, which says what it reminds of (`onDue`).
 */
export function createTodoPlugin(): PluginDefinition {
  return { manifest: todoManifest,
    syncProjection: (_id, scope) => ({ records: todoCollection(scope.projectId) }),
    agent_prompts: todoPrompts, instructions: TODO_INSTRUCTIONS, methods: todoSkills, async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const database = context.services?.database;
    if (!database) throw new ActionError("actions.unredeemed", "宿主未提供待办库");
    const stores: TodoStores = {
      read: run => run(new TodoStore({ get: (sql, parameters) => database.get(sql, parameters), all: (sql, parameters) => database.all(sql, parameters),
        run: () => { throw new ActionError("actions.execution_failed", "待办的读取不写入"); } })),
      write: (caller, run) => database.transaction(() => caller.beforeEffect(), transaction => run(new TodoStore(transaction))),
    };
    const model = context.services?.model;
    const writeCopy = notifyingWrites(stores, context.services.ui, ["self", "search"]);
    const publication = todoPublication.bind(context.services.fixedVersions!, {
      snapshot: id => stores.read(store => publishedTodo(store.get(id, { actor: "other", actorId: "" }))),
      preview: todo => ({ media_type: "text/plain", text: [todo.title, todo.notes, todo.status, todo.important ? "★" : "", todo.due_date, todo.due_time,
        todo.planned_date, todo.waiting?.who, todo.waiting?.what, todo.waiting?.follow_up_on].filter(Boolean).join("\n") }),
      save: (snapshot, caller, copyId) => writeCopy(caller, store => {
        const { item } = store.create({ ...publishedTodo(snapshot), request_id: "publish:" + copyId }, todoAccess(caller));
        return { surface: "todo", id: item.id, title: item.title };
      }),
    });
    return { kind: "app", views: [todoUiContribution], routes: todoRoutes(context),
      onDue: entry => stores.read(store => todoDue(entry.entry_key, entry.due_at, id => store.find(id))),
      actions: [...publication, ...createTodoActionHandlers({ ...stores, ui: context.services?.ui,
        modelAvailability: (): ActionAvailability => model?.availability() ?? { available: false, code: "actions.connection_required", reason: "请先配置可用的文字模型" },
        ...(model ? { complete: (prompt, options) => model.complete(prompt, options) } : {}) })] };
  } };
}

/** The routes only map the request to an action; a `project_id` the page sends is dropped, the project is the path's. */
function todoRoutes(context: PluginStartContext) {
  const body = (request: PluginRouteRequest): Record<string, unknown> => {
    const value = request.body && typeof request.body === "object" ? { ...request.body as Record<string, unknown> } : {};
    delete value.project_id;
    return value;
  };
  const route = (definition: ActionDefinition, routeId: string, input: (request: PluginRouteRequest, fields: Record<string, unknown>) => unknown) =>
    bindPluginActionRoute(context, definition, request => input(request, body(request)), routeId);
  const fields = (_: PluginRouteRequest, value: Record<string, unknown>) => value;
  const identified = (request: PluginRouteRequest, value: Record<string, unknown>) => ({ ...value, id: request.params.id });
  const id = (request: PluginRouteRequest) => ({ id: request.params.id });
  const page = (query: PluginRouteRequest["query"]) => ({
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
    ...(query.page_size !== undefined ? { page_size: Number(query.page_size) } : {}),
  });
  const flag = (value: string | undefined) => value === "1" || value === "true";
  return [
    route(todoActions.list, "todo.list", ({ query }) => ({ ...page(query),
      ...(query.view ? { view: query.view } : {}), ...(query.q ? { query: query.q } : {}),
      ...(flag(query.archived) ? { archived: true } : {}), ...(query.today ? { today: query.today } : {}),
    })),
    route(todoActions.create, "todo.create", fields),
    route(todoActions.batch, "todo.batch", fields),
    route(todoActions.revert, "todo.revert", fields),
    route(todoActions.dueReminders, "todo.reminders", ({ query }) => page(query)),
    route(todoDateActions.read, "todo.dates.read", fields),
    route(todoOrganizeActions.list, "todo.organize.list", ({ query }) => ({ ...page(query), ...(query.status === "all" ? { status: "all" } : {}) })),
    route(todoOrganizeActions.get, "todo.organize.get", id),
    route(todoOrganizeActions.apply, "todo.organize.apply", identified),
    route(todoOrganizeActions.close, "todo.organize.close", id),
    route(todoActions.get, "todo.get", request => ({ ...id(request), ...page(request.query) })),
    route(todoActions.update, "todo.update", identified),
    route(todoActions.status, "todo.status", identified),
    route(todoActions.archive, "todo.archive", identified),
    route(todoActions.remove, "todo.delete", identified),
    route(todoActions.link, "todo.link", identified),
    route(todoActions.acknowledgeReminder, "todo.acknowledge", identified),
  ];
}

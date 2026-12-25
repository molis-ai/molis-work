import { todoCollection } from "./replication.js";
import { createPartitionStores, createPluginRouteBinder, modelAvailabilityOf } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, type ActionAvailability } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createTodoActionHandlers, todoActions } from "./actions.js";
import { todoManifest, todoSkills } from "./manifest.js";
import { todoOrganizeActions } from "./organize.js";
import { todoDateActions } from "./date-reading.js";
import { todoNudgeActions } from "./nudge.js";
import { promptBodies } from "./native-markdown.js";
import { keepFollowUps, sweepFollowUps, todoDue, type FollowUpChanges } from "./reminders.js";
import { TodoStore, type TodoStores } from "./store.js";
import { todoUiContribution } from "./ui.js";

/**
 * Todo as a per-partition plugin (specs/unified-partition-plugins §4.2, batch 108): one instance and one library for each partition it is
 * enabled in, the personal space or a project. The model and the actions it routes come from the Runtime's services. A reminder that falls
 * due wakes only this partition's instance, which says what it reminds of (`onDue`).
 */
export function createTodoPlugin(): PluginDefinition {
  return { manifest: todoManifest,
    syncProjection(_id, { projectId, database, due }) {
      const received: FollowUpChanges = new Map();
      const refresh = () => { if (database && due) keepFollowUps(due, database, received, new Date()); };
      return { records: todoCollection(projectId, received), afterApply: refresh, afterRetry: refresh };
    },
    prompt_bodies: promptBodies, methods: todoSkills, async start(context) {
    // Permissions are checked lazily by each platform service on use (P1-34 / Decision 70 & 87).
    const database = context.services?.database;
    if (!database) throw new ActionError("actions.unredeemed", "Todo needs its plugin database", { text_key: "common.error.unavailable" });
    const { due, model } = context.services;
    const stores: TodoStores = createPartitionStores(database, db => new TodoStore(db), { label: "Todo", afterWrite({ followUps }) {
      // A caller whose access ended after the commit is refused here; what was written stands, and the next start puts the entries right.
      if (due) try { keepFollowUps(due, database, followUps, new Date()); } catch { /* The write is not reported as failed. */ }
    } });
    if (due) sweepFollowUps(due, database, new Date());
    return { views: [todoUiContribution], routes: todoRoutes(context),
      onDue: entry => {
        const answer = stores.read(store => todoDue(entry.entry_key, entry.due_at, store));
        // An open list says which reminders have come, and nothing else tells it that one just did.
        if (answer.reminder) context.services!.ui?.invalidate({ topics: ["self"] });
        return answer;
      },
      actions: createTodoActionHandlers({ ...stores, fixedVersions: context.services.fixedVersions, ui: context.services.ui,
        modelAvailability: (): ActionAvailability => modelAvailabilityOf(model, "Todo needs a configured text model"),
        ...(model ? { complete: (prompt, options) => model.complete(prompt, options) } : {}) }) };
  } };
}

/** The routes only map the request to an action; a `project_id` the page sends is dropped, the project is the path's. */
function todoRoutes(context: PluginStartContext) {
  const { route, id, identified, page } = createPluginRouteBinder(context, { stripProjectId: true });
  const fields = (_: PluginRouteRequest, value: Record<string, unknown>) => value;
  const flag = (value: string | undefined) => value === "1" || value === "true";
  return [
    route(todoActions.list, "todo.list", request => ({ ...page(request),
      ...(request.query.view ? { view: request.query.view } : {}), ...(request.query.q ? { query: request.query.q } : {}),
      ...(flag(request.query.archived) ? { archived: true } : {}), ...(request.query.person !== undefined ? { person: request.query.person } : {}), ...(request.query.today ? { today: request.query.today } : {}),
    })),
    route(todoActions.create, "todo.create", fields),
    route(todoActions.batch, "todo.batch", fields),
    route(todoActions.revert, "todo.revert", fields),
    route(todoActions.dueReminders, "todo.reminders", page),
    route(todoDateActions.read, "todo.dates.read", fields),
    route(todoNudgeActions.draft, "todo.nudge.draft", fields),
    route(todoNudgeActions.record, "todo.nudge.record", fields),
    route(todoOrganizeActions.list, "todo.organize.list", request => ({ ...page(request), ...(request.query.status === "all" ? { status: "all" } : {}) })),
    route(todoOrganizeActions.get, "todo.organize.get", id),
    route(todoOrganizeActions.apply, "todo.organize.apply", identified),
    route(todoOrganizeActions.close, "todo.organize.close", id),
    route(todoActions.get, "todo.get", request => ({ ...id(request), ...page(request) })),
    route(todoActions.update, "todo.update", identified),
    route(todoActions.status, "todo.status", identified),
    route(todoActions.archive, "todo.archive", identified),
    route(todoActions.remove, "todo.delete", identified),
    route(todoActions.link, "todo.link", identified),
    route(todoActions.acknowledgeReminder, "todo.acknowledge", identified),
  ];
}

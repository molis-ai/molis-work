import { textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { FORM_PLUGIN_ID } from "./contract.js";
import { FORM_TELL_JOB, formAggregates, formManifest, TABLE_STOPPED_CHANNEL } from "./manifest.js";
import type { FormTableNotices } from "./tables.js";
import { createPartitionStores, createPluginRouteBinder, modelAvailabilityOf } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginDefinition, PluginRouteRequest, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createFormActionHandlers, formActions, type FormActionPorts } from "./actions.js";
import { createFormContentHandlers } from "./content-actions.js";
import { FormStore, formTitle, type FormStores } from "./store.js";
import { formUiContribution } from "./ui.js";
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
    const database = context.services?.database, fixed = context.services?.fixedVersions;
    if (!database) throw new ActionError("actions.unredeemed", "Form needs its plugin database", { text_key: "common.error.unavailable" });
    if (!fixed) throw new ActionError("actions.unredeemed", "Form needs the fixed version service", { text_key: "common.error.unavailable" });
    // One instance per partition (the personal space or a project), each with that partition's own library.
    const partition = context.project_id;
    if (!partition) throw new ActionError("actions.project_required", "Form needs a partition", { text_key: "common.error.invalid" });
    const stores: FormStores = {
      ui: context.services?.ui,
      ...createPartitionStores(database, db => new FormStore(db, partition), { label: "form" }),
    };
    const model = context.services?.model;
    const directory = context.services?.actions?.directory;
    const notices = tableNotices(context);
    const ports: FormActionPorts = { ...stores, fixed, ...(directory ? { directory } : {}), ...(notices ? { notices } : {}),
      modelAvailability: () => modelAvailabilityOf(model, "No text model for drafting questions"),
      ...(model ? { complete: async (prompt, { beforeDispatch, ...request }) => {
        await beforeDispatch();
        return model.complete(prompt, request);
      } } : {}) };
    return { views: [formUiContribution],
      actions: [...createFormActionHandlers(ports), ...createFormContentHandlers(stores, model)],
      routes: formRoutes(context) };
  } };
}

/** One notice for a form while its table takes no answers. What could not be told or taken down never holds up the answer that came in. */
function tableNotices({ services }: PluginStartContext): FormTableNotices | undefined {
  const notifications = services?.notifications, background = services?.background;
  if (!notifications || !background) return undefined;
  const quietly = async (work: () => Promise<unknown>) => { try { await work(); } catch { /* The results page says the same. */ } };
  return {
    stopped: ({ id, title }, table, first) => quietly(() => background.keep(FORM_TELL_JOB, async () => {
      await notifications.send({ channel_id: TABLE_STOPPED_CHANNEL, key: `table-stopped:${id}:${first}`,
        title: { key: "form.notification.table-stopped" }, body: { key: "form.notification.table-stopped-body", args: textArgs({ form: formTitle({ title }), table: table.title }) },
        open: { surface: FORM_PLUGIN_ID, id, title: formTitle({ title }) } });
    }).done),
    over: id => quietly(() => notifications.settle({ id })),
  };
}

/** The routes only map the request to an action; a `project_id` the page sends must be this project's. */
function formRoutes(context: PluginStartContext) {
  const { route, id, identified, page } = createPluginRouteBinder(context, { projectScoped: true });
  const fields = (_: PluginRouteRequest, value: Record<string, unknown>) => value;
  return [
    route(formActions.list, "form.list", page),
    route(formActions.create, "form.create", fields),
    route(formActions.get, "form.get", id),
    route(formActions.update, "form.update", identified),
    route(formActions.publish, "form.publish", identified),
    route(formActions.artifactPin, "form.pin", request => ({ subject_id: request.params.id })),
    route(formActions.delete, "form.delete", identified),
    route(formActions.generate, "form.generate", identified),
    route(formActions.draft, "form.draft", identified),
    route(formActions.submit, "form.submit", identified),
    route(formActions.results, "form.results", request => ({ ...page(request), ...id(request) })),
    route(formActions.close, "form.close", identified),
    route(formActions.importAnswers, "form.answers.import", identified),
    route(formActions.csv, "form.csv", request => ({ ...id(request), dataset: request.query.dataset === "true" })),
    route(formActions.table, "form.table", id),
    route(formActions.linkTable, "form.table.link", identified),
    route(formActions.makeTable, "form.table.new", identified),
    route(formActions.fillTable, "form.table.fill", identified),
    route(formActions.fillPage, "form.fillpage", id),
  ];
}

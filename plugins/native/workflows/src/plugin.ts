import { workflowsCollection } from "./replication.js";
import { createPartitionStores, createPluginRouteBinder, modelAvailabilityOf } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, type ActionReference, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_REFRESH_ENTRY_KEY, type PluginActionDirectory, type PluginAgentClient, type PluginDefinition, type PluginExecutionControl, type PluginRouteRequest, type PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { observationActions } from "@molis-ai/molis-work-contracts/services/observation";
import { createWorkflowsActionHandlers } from "./action-handlers.js";
import { workflowsActions, type WorkflowsActionPorts } from "./actions.js";
import { stepTitle } from "./uses.js";
import { WORKFLOWS_PLUGIN_ID } from "./errors.js";
import type { ActionReach } from "./execute.js";
import { WORKFLOWS_RECHECK_JOB, workflowsManifest } from "./manifest.js";
import { promptBodies } from "./native-markdown.js";
import type { WorkflowRun } from "./run.js";
import { definitionAt } from "./tree.js";
import { WorkflowsStore, type WorkflowsStores } from "./store.js";
import { workflowsUiContribution } from "./ui.js";

/**
 * Workflows as a Plugin Runtime plugin, one instance per project. Everything a step does goes through the action directory
 * (`actions:delegate`) as the person or client that started the run, so the authority of each step is theirs, never the plugin's own.
 */
export function createWorkflowsPlugin(): PluginDefinition {
  return { manifest: workflowsManifest, syncProjection: (_id, scope) => ({ records: workflowsCollection(scope.projectId, scope.due) }), prompt_bodies: promptBodies, async start(context) {
    const projectId = context.project_id, services = context.services;
    if (!projectId) throw new ActionError("actions.scope_mismatch", "Workflows runs only inside a project", { text_key: "common.error.forbidden" });
    const database = services?.database, directory = services?.actions?.directory, background = services?.background, fixedVersions = services?.fixedVersions, agents = services?.agents;
    if (!services || !database || !directory || !background || !fixedVersions || !agents) throw new ActionError("actions.unredeemed", "Workflows lacks a platform service it declares", { text_key: "common.error.unavailable" });
    const stores: WorkflowsStores = createPartitionStores(database, db => new WorkflowsStore(db), { label: "A workflow" });
    const { model, ui } = services;
    const ports: WorkflowsActionPorts = { ...stores, fixedVersions, background, agents,
      reach: control => reachThrough(directory, agents, control),
      textModel: () => modelAvailabilityOf(model, "No text model service for a workflow step"),
      // A run goes on though its workflow was deleted meanwhile: the pages read it again, and the workflow stays gone.
      moved: run => ui.invalidate({ topics: ["self"], ...(stores.read(store => store.has(run.workflow_id)) ? { subjects: [{ kind: "workflow", id: run.workflow_id }] } : {}) }),
      report: stepReport(services.actions!),
      ...(services.unattended ? { unattended: services.unattended } : {}), ...(services.due ? { due: services.due } : {}),
      ...(services.notifications ? { notifications: services.notifications } : {}),
      ...(model ? { complete: async (prompt, options) => { await options.beforeDispatch(); return model.complete(prompt, options); } } : {}) };
    // Its times leave the registry while the plugin is turned off, a run may have been cut off, and another computer may have changed a workflow
    // with nobody here to act on it: each start looks after what was ever turned on.
    services.background.keep(WORKFLOWS_RECHECK_JOB, async control => { if (stores.read(store => store.autos().length)) await services.actions!.invoke(workflowsActions.autoWake, { entry_key: OVERVIEW_REFRESH_ENTRY_KEY, due_at: new Date().toISOString() }, control); });
    return {
      // The time is taken inside an action of this plugin's own, so that it is recorded and may reach the platform's services.
      onDue: async (entry, delivery) => {
        if (entry.source === "plugin") await services.actions!.invoke(workflowsActions.autoWake, { entry_key: entry.entry_key, due_at: entry.due_at, ...(entry.change ? { change: { ...entry.change, works: [...entry.change.works] } } : {}) },
          { signal: delivery.signal, beforeEffect: async () => { delivery.beforeEffect(); }, assert_authority_current: delivery.beforeEffect });
        return {};
      },
      views: [workflowsUiContribution], actions: createWorkflowsActionHandlers(projectId, ports), routes: workflowsRoutes(context) };
  } };
}

/** The directory for one running call: read once, and every call through it carries that call's own stop and checks. */
function reachThrough(directory: PluginActionDirectory, agents: PluginAgentClient, control: PluginExecutionControl): ActionReach {
  let views: ReturnType<PluginActionDirectory["discover"]> | undefined;
  return {
    discover: () => views ??= directory.discover(),
    // Asked afresh each time: a run can go on long after its directory was first read, and a plugin may have been turned off since.
    find: (reference: ActionReference) => directory.discoverOne(reference),
    invoke: (reference: ActionReference, input) => directory.invoke(reference, input, control),
    check: (reference, input) => directory.check(reference, input),
    hand: work => agents.start(work, control),
    workers: () => agents.roles(),
  };
}

/** Reports a step as this installation (`observation.report@1`); it never decides the step: a refused or failed report leaves it as it was. */
function stepReport(actions: BoundActionClient): WorkflowsActionPorts["report"] {
  return async (run: WorkflowRun, index, outcome) => {
    const step = definitionAt(run, index), stands = run.steps[index]!;
    const fact = { fact: "738c293f-f4f6-4752-9526-2580d65c2ae4.step", outcome, stage: step.type, work: { work_ref: run.run_id },
      subjects: [{ kind: "workflow_run", id: run.run_id }, { kind: "workflow", id: run.workflow_id }],
      detail: { step: index + 1, kind: step.type, title: stepTitle(step), ...(step.type === "ability" ? { action: step.action.capability_id, action_provider: step.action.provider_id } : {}),
        ...(stands.verdict ? { verdict_passed: stands.verdict.passed, ...(stands.verdict.choice ? { verdict_choice: stands.verdict.choice } : {}) } : {}) },
      conditions: { plugin: { id: WORKFLOWS_PLUGIN_ID } } };
    try { await actions.invoke(observationActions.report, { facts: [fact] }); }
    catch { /* the work record is only lost here; the step it describes has already been saved */ }
  };
}

/** The routes only turn the request into an action's input. */
function workflowsRoutes(context: PluginStartContext) {
  const { route, page } = createPluginRouteBinder(context);
  const id = (request: PluginRouteRequest) => request.params.id ?? "";
  const own = (names: readonly string[], body: Record<string, unknown>) => Object.fromEntries(names.filter(name => body[name] !== undefined).map(name => [name, body[name]]));
  // The body is checked by the action's own schema, which is where its shape is written.
  const from = <T>(value: unknown) => value as T;
  return [
    route(workflowsActions.list, "workflows.list", request => page(request)),
    route(workflowsActions.create, "workflows.create", (_request, body) => from(own(["title", "steps", "start"], body))),
    route(workflowsActions.abilities, "workflows.abilities", request => page(request)),
    route(workflowsActions.objects, "workflows.objects", (_request, body) => from(own(["source", "cursor"], body))),
    route(workflowsActions.judgments, "workflows.judgments", request => page(request)),
    route(workflowsActions.run, "workflows.run_get", request => ({ id: id(request), ...(request.query.have ? { have: request.query.have.split(",") } : {}) })),
    route(workflowsActions.answer, "workflows.run_answer", (request, body) => from({ id: id(request), ...own(["step", "item", "answer", "text"], body) })),
    route(workflowsActions.item, "workflows.run_item", (request, body) => from({ id: id(request), ...own(["step", "item"], body) })),
    route(workflowsActions.stop, "workflows.run_stop", request => ({ id: id(request) })),
    route(workflowsActions.undoStep, "workflows.run_undo_step", (request, body) => from({ id: id(request), ...own(["step", "item", "again"], body) })),
    route(workflowsActions.get, "workflows.get", request => ({ id: id(request) })),
    route(workflowsActions.runs, "workflows.runs", request => ({ id: id(request), ...page(request) })),
    route(workflowsActions.update, "workflows.update", (request, body) => from({ id: id(request), ...own(["revision", "title", "steps", "start"], body) })),
    route(workflowsActions.delete, "workflows.delete", request => ({ id: id(request) })),
    route(workflowsActions.autoLook, "workflows.auto_look", request => ({ id: id(request) })),
    route(workflowsActions.autoClose, "workflows.auto_close", request => ({ id: id(request) })),
    route(workflowsActions.start, "workflows.run_start", request => ({ id: id(request) })),
  ];
}

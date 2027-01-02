import { ActionError, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindPresentationValuesHandler, definePresentationValuesAction, type PresentationDeclaration, type PresentationObject, type PresentationStatusMapping } from "@molis-ai/molis-work-contracts/platform/presentation";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { RunState, WorkflowRun } from "./run.js";
import type { WorkflowsStore, WorkflowsStores } from "./store.js";

export const workflowsPresentationValues = definePresentationValuesAction("workflows.presentation.values", ["workflow", "workflow_run"], "工作流运行摘要", ["workflows:read"]);

const status = { field: "state", map: {
  running: { ring: "running", label: { key: "workflows.run.running" } },
  waiting: { ring: "answer", attention: "needs_decision", label: { key: "workflows.run.waiting" } },
  checking: { ring: "verify", attention: "needs_decision", label: { key: "workflows.run.checking" } },
  held: { ring: "paused", attention: "needs_decision", label: { key: "workflows.run.held" } },
  done: { ring: "done", label: { key: "workflows.run.done" } },
  ended: { ring: "done", label: { key: "workflows.run.ended" } },
  stopped: { ring: "stopped", label: { key: "workflows.run.stopped" } },
} } as const satisfies { readonly field: string; readonly map: Readonly<Record<RunState, PresentationStatusMapping>> };

/** One summary for both: a run, and a workflow by its latest run. Its steps, and what each handed on, stay on the page. */
const summary = <const K extends string>(kind: K) => ({
  kind, status,
  fields: [{ key: "title", role: "title" }, { key: "state", role: "status" }, { key: "through", role: "progress", label: { key: "workflows.presentation.through" } }, { key: "updated_at", role: "updated_at" }],
  forms: { chip: { fields: ["title"] }, row: { fields: ["title", "state", "updated_at"] }, card: { fields: ["title", "state", "through", "updated_at"] } },
  text: { lines: ["title", "state", "through", "updated_at"] },
}) as const satisfies PresentationObject;

export const workflowsPresentation = { objects: [summary("workflow_run"), summary("workflow")] } as const satisfies PresentationDeclaration;

/** An outside caller has no page language: it gets the name in the words of the base language. */
export const workflowTitle = (title: string) => title.trim() || (tryUiText("workflows.flow.untitled") ?? "Untitled workflow");
/** How far a run got, in steps behind it: a step passed over is behind it too. */
const through = ({ steps }: Pick<WorkflowRun, "steps">) => steps.length ? { through: Math.round(steps.filter(step => step.state === "done" || step.state === "skipped").length / steps.length * 100) } : {};
const runShown = (run: WorkflowRun) => ({ state: run.state, ...through(run), updated_at: run.updated_at });

/** `standing`: the run as it really stands now, as the page shows it. */
export function bindWorkflowsPresentation(read: WorkflowsStores["read"], standing: (store: WorkflowsStore, runId: string) => WorkflowRun): ActionHandlerBinding {
  return bindPresentationValuesHandler(workflowsPresentationValues, input => read(store => ({ items: input.subjects.map(subject => {
    try {
      if (subject.kind === "workflow_run") {
        const run = standing(store, subject.id);
        return { subject, revision: run.updated_at, state: "ok" as const, values: { title: workflowTitle(run.title), ...runShown(run) } };
      }
      const flow = store.get(subject.id), last = store.runsPage(subject.id, { page_size: 1 }).items[0], run = last && standing(store, last.run_id);
      return { subject, revision: run ? `${flow.revision}:${run.updated_at}` : String(flow.revision), state: "ok" as const, values: { title: workflowTitle(flow.title), ...(run ? runShown(run) : {}), updated_at: run && run.updated_at > flow.updated_at ? run.updated_at : flow.updated_at } };
    } catch (error) {
      if (!(error instanceof ActionError && error.kind === "not_found")) throw error;
      return { subject, revision: "0", state: "deleted" as const };
    }
  }) })));
}

import { defineDirectoryListAction } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { bindTitleDirectoryHandler, bindSearchEntriesHandler, collectPagesSync, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, defineSearchEntriesAction, bindActionHandler, defineSubjectContextAction, type ActionCallContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { workflowTitle } from "./presentation.js";
import { WORKFLOWS_PLUGIN_ID } from "./errors.js";
import type { Workflow, WorkflowRun } from "./run.js";
import { flatSteps, type WorkflowStep } from "./steps.js";
import type { WorkflowsStore, WorkflowsStores } from "./store.js";

const subjectReader = defineSubjectContextAction("workflows.subject.read", "workflow", "workflow", ["workflows:read"]);

/** Workflows' part in the system search: a workflow's title and what each step does. Runs are not indexed. */
export const workflowsSearchActions = {
  directoryList: defineDirectoryListAction("workflows.directory.list", ["workflows:read"]),
  entries: defineSearchEntriesAction("workflows.search.entries", [{ kind: "workflow", title: "Workflow", title_text: { key: "workflows.definition.artifact" }, surface: WORKFLOWS_PLUGIN_ID, glyph: "workflow" }], "workflows", ["workflows:read"]),
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
};

/** What a step says in words of its own, in no reader's language: the ability by the name it was saved with, and what the person wrote. */
const written = (step: WorkflowStep): string[] => step.type === "ai" ? [step.instructions] : step.type !== "ability" ? []
  : [step.group ? `${step.group} · ${step.title}` : step.title, ...Object.values(step.input).flatMap(source => "text" in source ? [source.text.filter(part => typeof part === "string").join("")] : "value" in source && typeof source.value === "string" ? [source.value] : [])];

/** What a workflow's latest run asks of the directory's mark: the person, or only that it goes on. */
const markOf = (state: WorkflowRun["state"]) => state === "running" ? "running" as const : state === "waiting" || state === "checking" || state === "held" ? "waiting" as const : undefined;

export function createWorkflowsSearchHandlers(projectId: string, read: WorkflowsStores["read"],
  standing: (store: WorkflowsStore, runId: string) => WorkflowRun): ActionHandlerBinding[] {
  const scoped = (caller: ActionCallContext) => { if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Workflow search requested for another project", { text_key: "common.error.forbidden" }); };
  const content = (workflow: Workflow) => flatSteps(workflow.steps).map(step => written(step).filter(Boolean).join("\n")).filter(Boolean).join("\n\n");
  return [
    bindTitleDirectoryHandler(workflowsSearchActions.directoryList, caller => {
      scoped(caller);
      return read(store => [{ rows: collectPagesSync(cursor => store.listPage({ cursor })).map(flow => {
        const state = flow.last_run ? markOf(standing(store, flow.last_run.run_id).state) : undefined;
        return { id: flow.workflow_id, title: workflowTitle(flow.title), kind: "workflow", ...(state ? { state } : {}) };
      }) }]);
    }, { states: ["waiting", "running"] }),
    bindSearchEntriesHandler(workflowsSearchActions.entries, caller => {
      scoped(caller);
      return read(store => store.list()).map(workflow => ({ subject: { kind: "workflow", id: workflow.workflow_id }, revision: String(workflow.revision), title: workflowTitle(workflow.title), summary: "",
        updated_at: workflow.updated_at, content: "context" as const, open: { surface: WORKFLOWS_PLUGIN_ID, id: workflow.workflow_id } }));
    }),
    bindActionHandler(workflowsSearchActions.subject, async (input, caller) => {
      scoped(caller);
      const workflow = read(store => store.get(input.subject_id));
      return subjectContextPage({ subject: { kind: "workflow", id: workflow.workflow_id }, revision: String(workflow.revision), title: workflowTitle(workflow.title),
        content: content(workflow), open: { surface: WORKFLOWS_PLUGIN_ID, id: workflow.workflow_id } }, input, caller);
    }),
  ];
}

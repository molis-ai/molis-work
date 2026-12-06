import { ActionError, bindSearchEntriesHandler, defineSearchEntriesAction, defineSubjectContextAction, subjectContext, type ActionCallContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { WORKFLOWS_PROJECT_PLUGIN_ID, type Workflow } from "./model.js";
import type { WorkflowsStores } from "./store.js";
import { workflowsErrors } from "./error.js";

export const workflowsSearchSource = { list_action: "workflows.search.entries", kinds: [{ kind: "workflow", title: "工作流程", surface: WORKFLOWS_PROJECT_PLUGIN_ID, glyph: "workflow" }], refresh: {} };

const subjectReader = defineSubjectContextAction("workflows.subject.read", 1, "workflow", "工作流程", ["workflows:read"]);

/** Workflows' part in the system search: a flow's title, its steps and the rules written on each handoff. Runs are not indexed. */
export const workflowsSearchActions = {
  entries: defineSearchEntriesAction(workflowsSearchSource.list_action, 1, workflowsSearchSource.kinds, "工作流程", ["workflows:read"]),
  subject: { ...subjectReader, action: { ...subjectReader.action, execution: { cost: "none" as const } } },
};

function workflowSearchContent(workflow: Workflow): string {
  const steps = workflow.stations.map((station, index) => {
    const link = workflow.links[index];
    const name = station.action ? `动作步骤` : station.plugin;
    return [name, link?.instructions, link?.title_template, link?.body_template, link?.judgment?.title].filter(Boolean).join("\n");
  });
  return steps.filter(Boolean).join("\n\n");
}

export function createWorkflowsSearchHandlers(projectId: string, read: WorkflowsStores["read"]): ActionHandlerBinding[] {
  const scoped = (caller: ActionCallContext) => { if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "请求项目与流程所在项目不一致"); };
  return [
    bindSearchEntriesHandler(workflowsSearchActions.entries, caller => {
      scoped(caller);
      return read(store => store.list()).map(workflow => ({
        subject: { kind: "workflow", id: workflow.workflow_id }, revision: String(workflow.revision), title: workflow.title, summary: "",
        updated_at: workflow.updated_at, content: "context" as const, open: { surface: WORKFLOWS_PROJECT_PLUGIN_ID, id: workflow.workflow_id } }));
    }),
    { ...workflowsSearchActions.subject, handle: async (caller, input) => {
      const id = (input as { subject_id: string }).subject_id;
      let workflow: Workflow;
      try {
        scoped(caller);
        workflow = read(store => store.get(id));
      } catch (error) {
        if ((error as { code?: string })?.code === "workflows.not_found") throw workflowsErrors.not_found("流程已删除");
        throw error;
      }
      return subjectContext({ subject: { kind: "workflow", id: workflow.workflow_id }, revision: String(workflow.revision), title: workflow.title,
        content: workflowSearchContent(workflow), open: { surface: WORKFLOWS_PROJECT_PLUGIN_ID, id: workflow.workflow_id } });
    } },
  ];
}

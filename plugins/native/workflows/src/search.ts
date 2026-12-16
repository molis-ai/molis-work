import { bindSearchEntriesHandler, subjectContextPage } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, defineSearchEntriesAction, bindActionHandler, defineSubjectContextAction, type ActionCallContext, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { WORKFLOWS_PLUGIN_ID, type Workflow } from "./model.js";
import type { WorkflowsStores } from "./store.js";
import { workflowsErrors } from "./error.js";

const subjectReader = defineSubjectContextAction("workflows.subject.read", "workflow", "workflow", ["workflows:read"]);

/** Workflows' part in the system search: a flow's title, its steps and the rules written on each handoff. Runs are not indexed. */
export const workflowsSearchActions = {
  entries: defineSearchEntriesAction("workflows.search.entries", [{ kind: "workflow", title: "工作流程", surface: WORKFLOWS_PLUGIN_ID, glyph: "workflow" }], "workflows", ["workflows:read"]),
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
  const scoped = (caller: ActionCallContext) => { if (caller.project_id !== projectId) throw new ActionError("actions.scope_mismatch", "Workflow search requested for another project", { text_key: "common.error.forbidden" }); };
  return [
    bindSearchEntriesHandler(workflowsSearchActions.entries, caller => {
      scoped(caller);
      return read(store => store.list()).map(workflow => ({
        subject: { kind: "workflow", id: workflow.workflow_id }, revision: String(workflow.revision), title: workflow.title, summary: "",
        updated_at: workflow.updated_at, content: "context" as const, open: { surface: WORKFLOWS_PLUGIN_ID, id: workflow.workflow_id } }));
    }),
    bindActionHandler(workflowsSearchActions.subject, async (input, caller) => {
      const id = input.subject_id;
      let workflow: Workflow;
      try {
        scoped(caller);
        workflow = read(store => store.get(id));
      } catch (error) {
        if ((error as { code?: string })?.code === "workflows.not_found") throw workflowsErrors.not_found("Workflow no longer exists", { key: "workflows.error.not-found" });
        throw error;
      }
      return subjectContextPage({ subject: { kind: "workflow", id: workflow.workflow_id }, revision: String(workflow.revision), title: workflow.title,
        content: workflowSearchContent(workflow), open: { surface: WORKFLOWS_PLUGIN_ID, id: workflow.workflow_id } }, input, caller);
    }),
  ];
}

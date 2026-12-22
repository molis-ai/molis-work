import { emptyFixedVersions } from "./published-object.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { ActionService, assertActionInput } from "@molis-ai/molis-work-kernel";
import { ActionError, bindActionClient, type ActionAvailability, type ActionClient, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { createWorkflowContentPorts, createWorkflowsActionHandlers, workflowsManifest, type WorkflowsActionPorts, type WorkflowsStore } from "@molis-ai/molis-work-plugin-workflows";

export const noWorkflowModel = { available: false, code: "actions.model_required", reason: "No text model configured", text_key: "common.error.model-required" } as const;

/** What the Runtime plugin gives the handlers that a test replaces: the text model and its answer. */
export interface WorkflowsPortOptions {
  readonly textModel?: ActionAvailability;
  readonly complete?: WorkflowsActionPorts["complete"];
  /** Receives what the handlers announce to open pages (`services.ui.invalidate`). */
  readonly invalidate?: WorkflowsActionPorts["invalidate"];
}

const asWorkflow = (caller: ActionExecutionContext): ActionExecutionContext => ({ ...caller, audience: "workflow" });

/**
 * The ports the Workflows plugin builds from the Runtime's services, over a store a test opened and an action service it registered the
 * other plugins on: every nested call is the original caller's, under the workflow audience, which is what the delegation service does.
 */
export function workflowsTestPorts(store: WorkflowsStore, service: ActionClient, options: WorkflowsPortOptions = {}): WorkflowsActionPorts {
  return { ...ownPartitionStores(run => run(store)), fixedVersions: emptyFixedVersions,
    content: caller => createWorkflowContentPorts(bindActionClient(service, () => asWorkflow(caller))),
    actions: caller => ({ discover: async () => service.discover(asWorkflow(caller)), invoke: (reference, input) => service.invoke(asWorkflow(caller), reference, input),
      check: async (reference, input) => {
        const view = (await service.discover(asWorkflow(caller))).find(row => row.capability_id === reference.capability_id);
        if (!view) throw new ActionError("actions.dependency_missing", "这项动作不可用", { text_key: "" });
        assertActionInput(view.action.input_schema, input);
      } }),
    textModel: () => options.textModel ?? noWorkflowModel,
    ...(options.complete ? { complete: options.complete } : {}), ...(options.invalidate ? { invalidate: options.invalidate } : {}) };
}

/** A fresh action service with the Workflows actions registered over `store`, for a project. */
export function workflowsTestService(store: WorkflowsStore, projectId: string, options: WorkflowsPortOptions = {}) {
  const service = new ActionService();
  service.registerProvider({ provider: { provider_id: workflowsManifest.plugin_uuid, title: workflowsManifest.name, kind: "plugin", project_id: projectId },
    definitions: workflowsManifest.actions!, handlers: createWorkflowsActionHandlers(projectId, workflowsTestPorts(store, service, options)) });
  return service;
}

/** Read through the same cursors used by the workflow step picker before checking which choices a caller can see. */
export async function workflowChoices<T>(get: (cursor: string | null) => Promise<Page<T>>): Promise<T[]> {
  const rows: T[] = [];
  let cursor: string | null = null;
  do {
    const page: Page<T> = await get(cursor);
    for (const row of page.items) rows.push(row);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return rows;
}

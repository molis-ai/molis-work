import { createActionDefinition, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { ActionError, bindActionHandler, type ActionDefinition, type ActionHandlerBinding, type ActionSchema, type InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantThreads } from "./assistant-threads.js";
import { startThreadInput, threadId as id, threadTarget as target } from "./assistant-action-schema.js";

const define = <const S extends ActionSchema>(name: string, title: string, input: S, model = false, query = false) => ({ ...createActionDefinition<InferActionInput<S>>(`assistant.threads.${name}`, query ? "query" : "local_write", { title, description: title, kind: query ? "query" : "operation", scope: "project", audiences: ["user"],
    scheduling: "concurrent", permissions: model ? ["model:invoke"] : [], subject_kinds: [], input_schema: input, output_schema: { type: ["object", "null"] },
    execution: { cost: model ? "metered" : "none", timeout_ms: 120000 } }), provider_id: "system.assistant.rules" });
export const assistantThreadActions = {
  start: define("start", "请助理回复原评论", startThreadInput, true),
  status: define("status", "查看原评论的助理状态", object({ target }), false, true),
  retry: define("retry", "重试原评论的助理回复", object({ work_id: id, revision: { type: "integer", minimum: 1 } }), true),
  stop: define("stop", "停止原评论的助理回复", object({ work_id: id })),
};
export function assistantThreadRegistration(threads: AssistantThreads): { definitions: ActionDefinition[]; handlers: ActionHandlerBinding[] } {
  return { definitions: Object.values(assistantThreadActions), handlers: [
    bindActionHandler(assistantThreadActions.start, (input, caller) => threads.start(input, caller)),
    bindActionHandler(assistantThreadActions.status, (input, caller) => {
      if (!caller.project_id) throw new ActionError("actions.project_required", "Project required for comment reply", { text_key: "workbench.assistant.error.project-required" });
      return threads.list(input.target, caller.project_id);
    }),
    bindActionHandler(assistantThreadActions.retry, (input, caller) => threads.retry(input.work_id, input.revision, caller)),
    bindActionHandler(assistantThreadActions.stop, (input, caller) => threads.stop(input.work_id, caller)),
  ] };
}

import { ActionError, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { WorkflowsStores } from "./store.js";

/** Transient controls for calls on this provider. Durable instance status fences commits after restart as well. */
export function createWorkflowRunControls(read: WorkflowsStores["read"]) {
  const running = new Map<string, Set<AbortController>>();
  return {
    acquire(id: string, original: ActionExecutionContext) {
      const controller = new AbortController();
      const calls = running.get(id) ?? new Set<AbortController>();
      calls.add(controller); running.set(id, calls);
      const signal = original.signal ? AbortSignal.any([original.signal, controller.signal]) : controller.signal;
      const caller: ActionExecutionContext = { ...original, signal, assert_authority_current: (reference, requiredPermissions) => {
        original.assert_authority_current?.(reference, requiredPermissions); signal.throwIfAborted();
      }, beforeEffect: async () => {
        await original.beforeEffect(); signal.throwIfAborted();
        const status = read(store => store.instance(id).status);
        if (status === "stopped") throw new ActionError("actions.cancelled", "Workflow run stopped before commit", { text_key: "workflows.error.run-cancelled" });
        original.assert_authority_current?.(); signal.throwIfAborted();
      } };
      return { caller, release() { calls.delete(controller); if (!calls.size) running.delete(id); } };
    },
    stop(id: string) {
      for (const controller of running.get(id) ?? []) controller.abort(new ActionError("actions.cancelled", "Workflow run stopped before commit", { text_key: "workflows.error.run-cancelled" }));
    },
  };
}

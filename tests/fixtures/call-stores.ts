import { AsyncLocalStorage } from "node:async_hooks";
import type { ActionExecutionContext, ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { ownPartitionStores, type PartitionStores } from "@molis-ai/molis-work-plugin-sdk";

/**
 * A plugin's store opened by the test itself, whose writes wait for the running call's `beforeEffect` as `services.database` does.
 * `within` wraps the handlers whose calls count as running.
 */
export function callStores<S>(withStore: <T>(run: (store: S) => T) => T): { stores: PartitionStores<S>; within<H extends ActionHandlerBinding>(handler: H): H } {
  const running = new AsyncLocalStorage<ActionExecutionContext>(), own = ownPartitionStores<S>(withStore);
  return {
    stores: { read: own.read, write: (run, options) => own.write(run, { before: async () => { await running.getStore()?.beforeEffect(); await options?.before?.(); } }) },
    within: handler => ({ ...handler, handle: (caller, input) => running.run(caller, () => handler.handle(caller, input)) }),
  };
}

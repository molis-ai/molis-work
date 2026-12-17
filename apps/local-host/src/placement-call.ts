import { ActionError, requireSynchronous, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PlacementPorts } from "@molis-ai/molis-work-service-placement";

/** Each invocation keeps its originating lifetime while opening the owner's authority over other partitions. */
export function placementCallPorts(ports: PlacementPorts, origin: ActionExecutionContext, alive: () => boolean): PlacementPorts {
  const assertAlive = () => { if (!alive()) throw new ActionError("actions.expired", "Placement service closed", { text_key: "common.error.conflict" }); };
  const assertCurrent = () => {
    assertAlive();
    origin.signal?.throwIfAborted();
    requireSynchronous(origin.assert_authority_current?.(), "Final authority check must be synchronous");
  };
  return { ...ports,
    beforeEffect: async () => { await origin.beforeEffect(); assertCurrent(); },
    ledger: { ...ports.ledger, commands: new Proxy(ports.ledger.commands, { get(target, key) {
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? (...args: unknown[]) => { assertCurrent(); return Reflect.apply(value, target, args); } : value;
    } }) },
    titles: { get: (kind, id) => ports.titles.get(kind, id), set: (kind, id, title) => { assertCurrent(); ports.titles.set(kind, id, title); } },
    scope: async projectId => {
      const { client, caller } = await ports.scope(projectId);
      assertCurrent();
      return { client, caller: { ...caller,
        signal: caller.signal && origin.signal ? AbortSignal.any([caller.signal, origin.signal]) : origin.signal ?? caller.signal,
        validate_authority: async reference => { await origin.beforeEffect(); await caller.validate_authority?.(reference); },
        assert_authority_current: (reference, permissions) => {
          assertCurrent();
          requireSynchronous(caller.assert_authority_current?.(reference, permissions), "Final authority check must be synchronous");
        },
      } };
    },
    // The plugin has already moved the object. Putting it back does not ask the call that is being refused; the location edge still does.
    // The service may close while the move-back waits (the partition opening, the mover's authority, the mover's own work), so
    // whether it is still open is asked again at the final synchronous check: nothing is awaited after it before the mover commits.
    revert: async projectId => {
      assertAlive();
      const { client, caller } = await ports.scope(projectId);
      return { client, caller: { ...caller,
        validate_authority: async reference => { await caller.validate_authority?.(reference); },
        assert_authority_current: (reference, permissions) => {
          assertAlive();
          requireSynchronous(caller.assert_authority_current?.(reference, permissions), "Final authority check must be synchronous");
        },
      } };
    },
  };
}

import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { createPrologueError } from "@prologue/sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { DispatchGuards, NodeHost } from "./prologue-node-kit.js";

// L5-12: Node timers use a signed 32-bit delay. Longer preferences wait in slices.

// The Node adapter can also be used headless, with no active interface language.
export function modelIdleReason(): string {
  return tryUiText("workbench.assistant-stop.model-idle") ?? "MODEL_STREAM_IDLE";
}

/** The SDK reports both a dropped socket and a mid-stream timeout as "aborted". Own the idle cancellation
 * at the raw frame boundary, before protocol parsers discard keep-alives or collect partial tool arguments. */
export function withModelIdleWatchdog(host: NodeHost, guards: DispatchGuards): NodeHost {
  type Handle = Awaited<ReturnType<NodeHost["prepareModelNetwork"]>>;
  const models = new WeakMap<Handle, number | undefined>();
  return {
    ...host,
    async prepareModelNetwork(request) {
      const handle = await host.prepareModelNetwork(request);
      // A call with no deadline of its own carries MAX_TIMER_MS (a finite stand-in for "none", so the run can be written down) or Infinity.
      if (request.channel === "model") models.set(handle, request.timeoutMs < MAX_TIMER_MS ? undefined : guards.getStore()?.modelIdleMs);
      return handle;
    },
    async executeModelNetwork(request) {
      // MCP, hooks and web requests share the network fence but never send a model prompt.
      const control = guards.getStore();
      if (control?.onModelDispatch && !models.has(request.handle)) {
        return guards.run({ ...control, onModelDispatch: undefined }, () => host.executeModelNetwork(request));
      }
      const idleMs = models.get(request.handle);
      if (idleMs === undefined) return host.executeModelNetwork(request);
      let timer: ReturnType<typeof setTimeout> | undefined;
      let expired = false;
      const arm = (remaining: number) => {
        const slice = Math.min(remaining, MAX_TIMER_MS);
        timer = setTimeout(() => {
          if (remaining > slice) arm(remaining - slice);
          else {
            expired = true;
            void host.cancelModelNetwork(request.handle);
          }
        }, slice);
        timer.unref?.();
      };
      const activity = () => {
        clearTimeout(timer);
        if (!expired) arm(idleMs);
      };
      try {
        const outcome = await host.executeModelNetwork({
          ...request,
          beforeDispatch: async () => {
            if (!request.beforeDispatch) return activity;
            const fence = await request.beforeDispatch();
            if (typeof fence !== "function") return fence; // Preserve the SDK's invalid-fence refusal.
            return () => {
              const checked = fence();
              activity();
              return checked;
            };
          },
          ...(request.onResponse && { onResponse: info => { activity(); request.onResponse!(info); } }),
          onFrame: chunk => { activity(); request.onFrame(chunk); },
          ...(request.onBytes && { onBytes: bytes => { activity(); request.onBytes!(bytes); } }),
        });
        if (!expired) return outcome;
        throw Object.assign(createPrologueError("MODEL_NETWORK_FAILED", modelIdleReason()), { stop_category: "model-idle" });
      } finally { clearTimeout(timer); }
    },
  };
}

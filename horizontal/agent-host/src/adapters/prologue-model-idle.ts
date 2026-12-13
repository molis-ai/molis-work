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
      const idleMs = models.get(request.handle);
      let notify = models.has(request.handle) ? guards.getStore()?.onModelDispatch : undefined;
      if (!notify && idleMs === undefined) return host.executeModelNetwork(request);
      const sent = () => { const record = notify; notify = undefined; record?.(); };
      // A synchronous authorization fence can run again in the transport and refuse even though it passed
      // during preparation. Check the SDK's handle after that stack unwinds, without relying on a check count.
      // A response is independent proof, including when the provider returns an error.
      let checking: Promise<void> | undefined;
      const inspect = async () => {
        const state = await host.inspectModelNetwork(request.handle).catch(() => undefined);
        if (state?.dispatched) sent();
      };
      const observe = () => {
        if (notify && !checking) checking = Promise.resolve().then(inspect).finally(() => { checking = undefined; });
      };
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
        if (!expired && idleMs !== undefined) arm(idleMs);
      };
      try {
        const outcome = await host.executeModelNetwork({
          ...request,
          beforeDispatch: async () => {
            if (!request.beforeDispatch) return () => { activity(); observe(); };
            const fence = await request.beforeDispatch();
            if (typeof fence !== "function") return fence; // Preserve the SDK's invalid-fence refusal.
            return () => {
              const checked = fence();
              activity(); observe();
              return checked;
            };
          },
          // Supplying an onResponse callback opts the SDK into raw HTTP errors. Preserve the caller's mode.
          ...(request.onResponse && { onResponse: info => { sent(); activity(); request.onResponse!(info); } }),
          onFrame: chunk => { sent(); activity(); request.onFrame(chunk); },
          ...(request.onBytes && { onBytes: bytes => { activity(); request.onBytes!(bytes); } }),
        });
        if (!expired) return outcome;
        throw Object.assign(createPrologueError("MODEL_NETWORK_FAILED", modelIdleReason()), { stop_category: "model-idle" });
      } finally {
        clearTimeout(timer);
        await checking;
        // No response (cancellation or transport failure): only the SDK can attest that an attempt went out.
        if (notify) await inspect();
      }
    },
  };
}

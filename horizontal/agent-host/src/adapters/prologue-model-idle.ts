import { createPrologueError } from "@prologue/sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { NodeHost } from "./prologue-node-kit.js";
import { TIMER_MAX_MS } from "./prologue-inference.js";

// L5-12: Node timers use a signed 32-bit delay. Longer preferences wait in slices.
const MAX_TIMER_MS = 2 ** 31 - 1;

// The Node adapter can also be used headless, with no active interface language.
export function modelIdleReason(): string {
  return tryUiText("workbench.assistant-stop.model-idle") ?? "MODEL_STREAM_IDLE";
}

/** The SDK reports both a dropped socket and a mid-stream timeout as "aborted". Own the idle cancellation
 * at the raw frame boundary, before protocol parsers discard keep-alives or collect partial tool arguments. */
export function withModelIdleWatchdog(host: NodeHost, roundIdleMs: () => number | undefined): NodeHost {
  type Handle = Awaited<ReturnType<NodeHost["prepareModelNetwork"]>>;
  const durations = new WeakMap<Handle, number>();
  return {
    ...host,
    async prepareModelNetwork(request) {
      const idleMs = roundIdleMs();
      // A call with no deadline of its own carries TIMER_MAX_MS (a finite stand-in for "none", so the run can be written down) or Infinity.
      if (request.channel !== "model" || idleMs === undefined || request.timeoutMs < TIMER_MAX_MS) return host.prepareModelNetwork(request);
      const handle = await host.prepareModelNetwork(request);
      durations.set(handle, idleMs);
      return handle;
    },
    async executeModelNetwork(request) {
      const idleMs = durations.get(request.handle);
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

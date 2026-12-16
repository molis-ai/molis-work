import { AsyncLocalStorage } from "node:async_hooks";
import { channel } from "node:diagnostics_channel";
import type { ClientRequest } from "node:http";
import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { createPrologueError } from "@prologue/sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { DispatchGuards, NodeHost } from "./prologue-node-kit.js";

// The SDK sets dispatched during connect, and rolls it back on a refused connection. The Node write
// event lets us account before a slow reply, without observing headers, bodies or a different call.
// On other transports, the first response or the SDK's settled receipt provides the same proof.
interface ModelWrite { afterFence?: () => void; attempted?: boolean }
const writing = new AsyncLocalStorage<ModelWrite>();
const httpRequests = channel("http.client.request.created");
let active = 0;
function observeWrite(data: unknown) {
  const writer = writing.getStore();
  if (!writer?.afterFence) return;
  const { request } = data as { request: ClientRequest };
  writer.attempted = true;
  // A proxy CONNECT or an unfinished TLS handshake can leave the SDK's dispatched bit set.
  // Only a model POST can deliver text. An early HTTP error can arrive before the write finishes.
  if (request.method !== "POST") return;
  request.once("finish", writer.afterFence);
  request.once("response", writer.afterFence);
}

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
      if (request.channel === "model" && !request.imageDownloadOf) models.set(handle, request.timeoutMs < MAX_TIMER_MS ? undefined : guards.getStore()?.modelIdleMs);
      return handle;
    },
    async executeModelNetwork(request) {
      // MCP, hooks and web requests share the network fence but never send a model prompt.
      const idleMs = models.get(request.handle);
      let expired = false;
      let notify = models.has(request.handle) ? guards.getStore()?.bindModelDispatch?.(request.handle.id, () => expired) : undefined;
      if (!notify && idleMs === undefined) return host.executeModelNetwork(request);
      const sent = () => { const record = notify; notify = undefined; record?.(); };
      let checking: Promise<void> | undefined;
      const inspect = async () => {
        const state = await host.inspectModelNetwork(request.handle).catch(() => undefined);
        if (state?.dispatched) sent();
      };
      const writer: ModelWrite = {};
      const written = () => {
        if (!notify || checking) return;
        checking = inspect();
        // Rejoin failures in finally even when the stream takes a long time to finish.
        void checking.catch(() => {});
      };
      let timer: ReturnType<typeof setTimeout> | undefined;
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
      const ready = () => {
        activity();
        if (notify) writer.afterFence = written;
      };
      const tracking = Boolean(notify);
      if (tracking && ++active === 1) httpRequests.subscribe(observeWrite);
      try {
        const execute = () => host.executeModelNetwork({
          ...request,
          beforeDispatch: async () => {
            writer.afterFence = undefined;
            if (!request.beforeDispatch) return ready;
            const fence = await request.beforeDispatch();
            if (typeof fence !== "function") return fence; // Preserve the SDK's invalid-fence refusal.
            return () => {
              const checked = fence();
              ready();
              return checked;
            };
          },
          // Supplying an onResponse callback opts the SDK into raw HTTP errors. Preserve the caller's mode.
          ...(request.onResponse && { onResponse: info => { sent(); activity(); request.onResponse!(info); } }),
          onFrame: chunk => { sent(); activity(); request.onFrame(chunk); },
          ...(request.onBytes && { onBytes: bytes => { sent(); activity(); request.onBytes!(bytes); } }),
        });
        const outcome = await writing.run(writer, execute);
        if (!expired) return outcome;
        throw Object.assign(createPrologueError("MODEL_NETWORK_FAILED", "Model stream went idle"), { stop_category: "model-idle", text_key: "workbench.assistant-stop.model-idle" });
      } finally {
        if (tracking && --active === 0) httpRequests.unsubscribe(observeWrite);
        writer.afterFence = undefined;
        clearTimeout(timer);
        await checking;
        // A transport with no Node HTTP event can only supply the SDK receipt.
        if (notify && !writer.attempted) await inspect();
      }
    },
  };
}

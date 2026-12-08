import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { mergeInvalidateTargets } from "@molis-ai/molis-work-contracts/platform/shell-events";
import type { PluginRefreshInput } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PageActionRequest } from "./plugin-page-actions.js";
import { invalidationTarget } from "./shell-events.js";

type Call = { request: PageActionRequest; input: PluginRefreshInput; invoke(request: PageActionRequest): Promise<unknown>;
  resolve(value: unknown): void; reject(error: unknown): void };
const running = new WeakMap<AbortSignal, Map<string, Call[]>>();

/** At most one active invocation and one merged follow-up per installation, partition and topic set. */
export async function runRefreshAction(lifetime: AbortSignal, request: PageActionRequest, invoke: Call["invoke"]): Promise<unknown> {
  const input = request.input as PluginRefreshInput | undefined;
  if (!input || !["manual", "event", "interval", "focus", "visible"].includes(input.trigger) || !Array.isArray(input.topics))
    throw new ActionError("actions.input_invalid", "刷新请求无效");
  invalidationTarget(input);
  const signal = AbortSignal.any([lifetime, request.signal]);
  signal.throwIfAborted();
  const key = JSON.stringify([...new Set(input.topics)].sort());
  const slots = running.get(lifetime) ?? new Map<string, Call[]>();
  running.set(lifetime, slots);
  const value = await new Promise<unknown>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    const doneResolve = (result: unknown) => { signal.removeEventListener("abort", onAbort); resolve(result); };
    const doneReject = (error: unknown) => { signal.removeEventListener("abort", onAbort); reject(error); };
    signal.addEventListener("abort", onAbort, { once: true });
    const call: Call = { input, request: { ...request, signal }, invoke, resolve: doneResolve, reject: doneReject };
    const pending = slots.get(key);
    if (pending) { pending.push(call); return; }
    const queue: Call[] = []; slots.set(key, queue);
    void (async () => {
      let group = [call];
      try {
        while (group.length) {
          // Verify every caller's signal and `beforeEffect()` before merging its subjects so a revoked or cancelled caller
          // never widens or aborts another caller's refresh (C-09).
          const verified: Call[] = [];
          for (const entry of group) {
            if (entry.request.signal.aborted) {
              entry.reject(entry.request.signal.reason);
              continue;
            }
            try {
              await entry.request.beforeEffect();
              entry.request.signal.throwIfAborted();
              verified.push(entry);
            } catch (error) {
              entry.reject(error);
            }
          }
          const next = verified.at(-1);
          if (next) {
            // Ref-counted cancellation: abort the shared refresh only when every remaining caller in the batch aborts.
            const shared = new AbortController();
            const unbind: Array<() => void> = [];
            let remaining = verified.length;
            const onCallerAbort = (entry: Call) => () => {
              remaining -= 1;
              if (remaining <= 0 && !shared.signal.aborted) shared.abort(entry.request.signal.reason);
            };
            for (const entry of verified) {
              const handler = onCallerAbort(entry);
              if (entry.request.signal.aborted) handler();
              else {
                entry.request.signal.addEventListener("abort", handler, { once: true });
                unbind.push(() => entry.request.signal.removeEventListener("abort", handler));
              }
            }
            try {
              const merged = verified.map(entry => entry.input).reduce((a, b) => {
                const { subjects } = mergeInvalidateTargets(a, b);
                return { trigger: b.trigger, topics: b.topics, ...(subjects ? { subjects } : {}) };
              });
              const sharedBeforeEffect = async () => {
                let anyOk = false;
                let lastError: unknown;
                for (const entry of verified) {
                  if (entry.request.signal.aborted) continue;
                  try { await entry.request.beforeEffect(); anyOk = true; }
                  catch (error) { lastError = error; }
                }
                if (!anyOk) throw lastError ?? shared.signal.reason ?? new ActionError("actions.cancelled", "刷新已取消");
              };
              const output = await next.invoke({ ...next.request, signal: shared.signal, beforeEffect: sharedBeforeEffect, input: merged });
              for (const entry of verified) {
                if (entry.request.signal.aborted) entry.reject(entry.request.signal.reason);
                else entry.resolve(output);
              }
            } catch (error) {
              for (const entry of verified) {
                entry.reject(entry.request.signal.aborted ? entry.request.signal.reason : error);
              }
            } finally {
              for (const off of unbind) off();
            }
          }
          group = queue.splice(0);
        }
      } finally { slots.delete(key); }
    })();
  });
  signal.throwIfAborted();
  await request.beforeEffect();
  return value;
}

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
    const call: Call = { input, request: { ...request, signal }, invoke, resolve, reject };
    const pending = slots.get(key);
    if (pending) { pending.push(call); return; }
    const queue: Call[] = []; slots.set(key, queue);
    void (async () => {
      let group = [call];
      try {
        while (group.length) {
          const live = group.filter(entry => !entry.request.signal.aborted);
          for (const entry of group) if (entry.request.signal.aborted) entry.reject(entry.request.signal.reason);
          const next = live.at(-1);
          if (next) {
            try {
              const merged = live.map(entry => entry.input).reduce((a, b) => {
                const { subjects } = mergeInvalidateTargets(a, b);
                return { trigger: b.trigger, topics: b.topics, ...(subjects ? { subjects } : {}) };
              });
              await next.request.beforeEffect(); next.request.signal.throwIfAborted();
              const output = await next.invoke({ ...next.request, input: merged });
              next.request.signal.throwIfAborted();
              for (const entry of live) { if (entry.request.signal.aborted) entry.reject(entry.request.signal.reason); else entry.resolve(output); }
            } catch (error) { for (const entry of live) entry.reject(error); }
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

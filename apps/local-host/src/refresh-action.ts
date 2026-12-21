import { isDeepStrictEqual } from "node:util";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { mergeInvalidateTargets } from "@molis-ai/molis-work-contracts/platform/shell-events";
import type { PluginRefreshInput } from "@molis-ai/molis-work-contracts/platform/refresh";
import type { PageActionRequest } from "./plugin-actions-client.js";
import { invalidationTarget } from "./shell-events.js";

type Call = { request: PageActionRequest; input: PluginRefreshInput; invoke(request: PageActionRequest): Promise<unknown>;
  resolve(value: unknown): void; reject(error: unknown): void };
const running = new WeakMap<AbortSignal, Map<string, Call[]>>();

/** At most one active invocation and one merged follow-up per installation, partition and topic set. */
export async function runRefreshAction(lifetime: AbortSignal, request: PageActionRequest, invoke: Call["invoke"]): Promise<unknown> {
  const input = request.input as PluginRefreshInput | undefined;
  if (!input || !["manual", "event", "interval", "focus", "visible"].includes(input.trigger) || !Array.isArray(input.topics))
    throw new ActionError("actions.input_invalid", "Invalid refresh request", { text_key: "common.error.invalid" });
  invalidationTarget(input);
  const signal = AbortSignal.any([lifetime, request.signal]);
  signal.throwIfAborted();
  const key = JSON.stringify([request.reference.capability_id, request.reference.provider_id, request.project_id, Boolean(request.origin_page), Boolean(request.person), [...new Set(input.topics)].sort()]);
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
          await dispatchGroup(group);
          group = queue.splice(0);
        }
      } finally { slots.delete(key); }
    })();
  });
  signal.throwIfAborted();
  await request.beforeEffect();
  signal.throwIfAborted();
  request.assertCurrent();
  return value;
}

/** Merge authorized callers just before dispatch, and check their contribution again before each effect and result. */
async function dispatchGroup(group: Call[]): Promise<void> {
  // Ref-counted cancellation: abort the shared refresh only when every remaining caller in the batch aborts.
  const shared = new AbortController();
  const unbind: Array<() => void> = [];
  const live = new Set(group);
  const exclude = (entry: Call, error: unknown) => {
    live.delete(entry);
    entry.reject(error);
    if (!live.size) shared.abort(error);
  };
  for (const entry of group) {
    const onAbort = () => exclude(entry, entry.request.signal.reason);
    if (entry.request.signal.aborted) onAbort();
    else {
      entry.request.signal.addEventListener("abort", onAbort, { once: true });
      unbind.push(() => entry.request.signal.removeEventListener("abort", onAbort));
    }
  }
  try {
    let dispatched: PluginRefreshInput | undefined;
    let contributors: Call[] | undefined;
    let personOwner: Call | undefined;
    const currentInput = () => {
      for (const entry of live) {
        try { entry.request.signal.throwIfAborted(); entry.request.assertCurrent(); }
        catch (error) { exclude(entry, error); }
      }
      if (personOwner && !live.has(personOwner)) throw new ActionError("actions.forbidden", "Refresh caller grant revoked", { text_key: "common.error.forbidden" });
      if (!live.size) throw shared.signal.reason ?? new ActionError("actions.forbidden", "Refresh caller grant revoked", { text_key: "common.error.forbidden" });
      const merged = [...live].map(entry => entry.input).reduce((a, b) => {
        const { subjects } = mergeInvalidateTargets(a, b);
        return { trigger: b.trigger, topics: b.topics, ...(subjects ? { subjects } : {}) };
      });
      // Once the action has taken its input, a guard cannot narrow that copy. Refuse a stale effect.
      if (dispatched && !isDeepStrictEqual(dispatched, merged))
        throw new ActionError("actions.forbidden", "Refresh scope changed", { text_key: "common.error.forbidden" });
      return merged;
    };
    const sharedBeforeEffect = async () => {
      for (const entry of live) {
        try { await entry.request.beforeEffect(); }
        catch (error) { exclude(entry, error); }
      }
      currentInput();
    };
    await sharedBeforeEffect();
    const next = [...live].at(-1)!;
    const output = await next.invoke({ ...next.request, signal: shared.signal, beforeEffect: sharedBeforeEffect,
      assertCurrent: () => { currentInput(); },
      beforeBackgroundEffect: async () => {
        for (const entry of contributors ?? live) await entry.request.beforeBackgroundEffect();
      },
      ...(next.request.person ? { person: async () => {
        currentInput();
        personOwner = [...live].at(-1)!;
        if (!personOwner.request.person) throw new ActionError("actions.forbidden", "Refresh caller identity expired", { text_key: "common.error.forbidden" });
        return personOwner.request.person();
      } } : {}),
      get origin_page() { currentInput(); return (personOwner ?? [...live].at(-1)!).request.origin_page; },
      get input() {
        const merged = currentInput();
        contributors ??= [...live];
        return dispatched ??= merged;
      },
    });
    await sharedBeforeEffect();
    for (const entry of live) entry.resolve(output);
  } catch (error) {
    for (const entry of live) entry.reject(error);
  } finally {
    for (const off of unbind) off();
  }
}

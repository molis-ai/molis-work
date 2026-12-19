import { isDeepStrictEqual } from "node:util";
import type { AgentActionClient } from "@molis-ai/molis-work-contracts/services/agent-host";
import { MATERIALS_NOTICE, type OwnedPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { agentErrors } from "../errors.js";
import { hostSupplement, supplementContext, supplementIdentity, type SupplementContext } from "../supplement-context.js";
import type { MaterialDispatch, SelectPrompt } from "../model-dispatch.js";
import type { SessionIndexStore } from "./prologue-session-index.js";

/** A key can reach this run now, or a later run after a restart. Keep its Host facts before the SDK takes it.
 * Nothing here activates them: the SDK's own applied receipt does. Failed sends, queue entries and withdrawals do not. */
export async function stageSupplement(store: SessionIndexStore, session: string, identity: string, facts: SupplementContext, check?: () => void) {
  await store.update(session, current => {
    check?.();
    const prior = current.supplements?.[identity];
    if (prior && !isDeepStrictEqual(facts, prior)) throw agentErrors.control_failed("Supplement materials changed", { key: "workbench.prologue.error.supplement-changed" });
    (current.supplements ??= {})[identity] = facts;
  });
}

type NoticeControl = { steer(input: { source: "app"; text: string; key: string }): Promise<{ steerId: string }> };

/**
 * An internal notification is an app input, subject to the same acceptance and dispatch rules as a supplement. A platform reminder
 * keeps which one it is and its facts with the Host's record of the input, for the run view. Answers the id the round took it under.
 */
export function steerNotice(store: SessionIndexStore, session: string, control: NoticeControl, check: () => void) {
  return async (text: string, prompt: OwnedPrompt, reminder?: SupplementContext["reminder"]) => {
    const input = hostSupplement({ text }, [prompt, MATERIALS_NOTICE]);
    const key = input.key!;
    await stageSupplement(store, session, supplementIdentity(key, text), { ...supplementContext(input)!, ...(reminder ? { reminder: structuredClone(reminder) } : {}) }, check);
    check();
    return (await control.steer({ source: "app", text, key })).steerId;
  };
}

type SupplementEvent = { type: string; role?: string; source?: string; key?: string; steerId?: string; text?: string };

/** The SDK replays a carried input with its original key and steer id. Bind by those facts and the exact content digest.
 * A prompt event alone means accepted, not included. A withdrawn input can therefore never alter the receiving round. */
export function appliedSupplements(store: SessionIndexStore, session: string, select: SelectPrompt | undefined, reject: () => void,
  clients: readonly (AgentActionClient | undefined)[] = [], replay?: MaterialDispatch["replay"]) {
  const pending = new Map<string, SupplementContext>();
  return (event: SupplementEvent) => {
    if (!event.steerId) return;
    if (event.type === "prompt" && event.role === "user" && event.source === "app" && event.key && event.text !== undefined) {
      const facts = store.supplement(session, supplementIdentity(event.key, event.text));
      if (facts) pending.set(event.steerId, facts);
      return;
    }
    if (event.type === "steer-withdrawn") { pending.delete(event.steerId); return; }
    if (event.type !== "steer-applied") return;
    const facts = pending.get(event.steerId);
    if (!facts) return;
    pending.delete(event.steerId);
    try {
      if ((!select && facts.clauses.length) || (!replay && facts.roles?.length)) return reject();
      for (const use of facts.roles ?? []) replay!(use);
      for (const clause of facts.clauses) select!(clause);
      if (facts.named.length || facts.categories.length) {
        const targets = new Set(clients.filter(client => client?.includeSkills));
        if (!targets.size) return reject();
        for (const client of targets) client!.includeSkills!(facts.named, facts.categories);
      }
    } catch {
      // A subscriber exception cannot stop a request. Explicitly stop before the runtime uses a stale declaration.
      reject();
    }
  };
}

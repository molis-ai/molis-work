import { createHash } from "node:crypto";
import type { ExactRef, Runtime } from "@prologue/sdk";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { AgentStartExecution } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { markDispatchRefusal } from "../inference.js";
import type { ToldOpening } from "../rounds/openings.js";
import { addMaterialBytes } from "./prologue-frozen.js";
import { stageTextResource } from "./prologue-node-kit.js";
import type { SessionIndex } from "./prologue-session-index.js";

/** A text the round opens with: its name in the conversation (`rounds/openings.ts`), none for one lent to this round alone, and what the runtime's own records call it. */
export interface OpeningText { readonly text: string; readonly name?: string; readonly once?: true; readonly label: string; readonly quotes?: readonly MaterialRef[] }

export interface MountedOpening { ref: ExactRef<"resource">; as: "original"; stays?: string }

/** Every text the conversation was opened with so far, those of the rounds a branch took over included. */
export const toldBefore = (index: Pick<SessionIndex, "attempts" | "forked_from">, runs?: readonly string[]): ToldOpening[] => [...index.forked_from?.told ?? [],
  ...index.attempts.flatMap(attempt => !runs || attempt.run_id && runs.includes(attempt.run_id) ? attempt.told ?? [] : [])];

const digestOf = (text: string) => createHash("sha256").update(text).digest("hex");

/** A source whichever revision of it was read; a fixed version or a snapshot is its own. */
const sourceKey = ({ subject, pin }: MaterialRef) => JSON.stringify([subject.kind, subject.id, pin.mode === "current" ? null : pin]);

/**
 * What a round opens with, kept as resources its run mounts by name: they reach the model beside its task, never in the system part, and
 * stay in the conversation. A text the conversation was given before is mounted again as it is, so nothing is stored twice.
 */
export function roundOpenings(runtime: Runtime, index: SessionIndex) {
  const before = toldBefore(index), mounted = new Set<string>(), last = new Map(before.flatMap(one => one.name === undefined ? [] : [[one.name, one] as const])), told: ToldOpening[] = [];
  let bytes = 0;
  return {
    /** The ones stored for this round: recorded with it, and taken back when it does not start. */
    told: told as readonly ToldOpening[],
    /** Texts over the byte limits, or a runtime with no room left, refuse the round before it starts. */
    async stage(texts: readonly OpeningText[]): Promise<MountedOpening[]> {
      const mounts: MountedOpening[] = [];
      try {
        for (const { text } of texts) bytes = addMaterialBytes(bytes, text);
        for (const { text, name, once, label, quotes } of texts) {
          const digest = digestOf(text), same = name === undefined ? undefined : last.get(name);
          let ref = same?.digest === digest && runtime.resources.inspect(same.ref) ? same.ref : undefined;
          if (!ref) {
            ref = await stageTextResource(runtime, text, label);
            told.push({ ...(name === undefined ? {} : { name }), ...(once ? { once } : {}), digest, ref, ...(quotes?.length ? { quotes: structuredClone(quotes) } : {}) });
          }
          if (name !== undefined) mounted.add(name);
          mounts.push({ ref, as: "original", ...(name === undefined ? {} : { stays: name }) });
        }
      } catch (error) {
        const code = (error as { code?: string })?.code;
        if (code === "RESOURCE_CAPACITY_FULL") throw markDispatchRefusal(agentErrors.material_capacity_full("Active materials exhausted runtime capacity", { key: "common.error.runtime-room-full" }));
        if (error instanceof Error && (code === "agent.material_too_large" || code === "agent.material_batch_too_large")) throw markDispatchRefusal(error);
        throw error;
      }
      return mounts;
    },
    /**
     * Before the round says anything. What was lent to an earlier one alone is taken back. A source an earlier text repeats is read again,
     * and one that was deleted, archived or is kept from this conversation now takes that text with it. The summaries made from either and
     * what the model thought with it in sight go too (the runtime's part). A source that a text of the same name quotes this round was read
     * for it just now, the same way.
     */
    async withdraw(texts: readonly OpeningText[], goneSources: AgentStartExecution["goneSources"]): Promise<void> {
      const fresh = new Map(texts.flatMap(one => one.name === undefined ? [] : [[one.name, new Set(one.quotes?.map(sourceKey))] as const]));
      for (const { name, ref } of before) if (name === undefined && runtime.resources.inspect(ref)) await runtime.resources.revoke(ref);
      const held = before.flatMap(({ name, ref, quotes = [] }) => {
        if (name === undefined) return [];
        const old = quotes.filter(quote => !fresh.get(name)?.has(sourceKey(quote)));
        return old.length && runtime.resources.inspect(ref) ? [{ ref, old }] : [];
      });
      const asked = [...new Map(held.flatMap(({ old }) => old).map(quote => [sourceKey(quote), quote])).values()];
      if (!asked.length) return;
      const gone = new Set((goneSources ? await goneSources(asked) : asked).map(sourceKey));
      for (const { ref, old } of held) if (old.some(quote => gone.has(sourceKey(quote)))) await runtime.resources.revoke(ref);
    },
    /** What was how things are and is not given this round, once everything else is staged: each name is told `none`, unless that is its last word already. */
    ended: (none: string): OpeningText[] => [...last.values()].flatMap(({ name, once, digest }) => once || mounted.has(name!) || digest === digestOf(none) ? [] : [{ text: none, name: name!, label: "agent-opening-none" }]),
    /** The round did not start: nothing of it was said. */
    async discard(): Promise<void> { await Promise.allSettled(told.splice(0).map(one => runtime.resources.revoke(one.ref))); },
  };
}

export type RoundOpenings = ReturnType<typeof roundOpenings>;

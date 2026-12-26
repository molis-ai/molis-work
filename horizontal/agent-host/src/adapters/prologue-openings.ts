import { createHash } from "node:crypto";
import type { ExactRef, Runtime } from "@prologue/sdk";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { AgentStartExecution } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "../errors.js";
import { markDispatchRefusal } from "../inference.js";
import { goesUnder, type ToldOpening } from "../rounds/openings.js";
import { addMaterialBytes } from "./prologue-frozen.js";
import { readResourceText, stageTextResource } from "./prologue-node-kit.js";
import type { SessionIndex } from "./prologue-session-index.js";

/**
 * A text the round opens with: its name in the conversation (`rounds/openings.ts`), none for one lent to this round alone, and what the
 * runtime's own records call it. `unread`: `AgentTextMaterial.unread`.
 */
export interface OpeningText { readonly text: string; readonly name?: string; readonly once?: true; readonly label: string; readonly quotes?: readonly MaterialRef[]; readonly unread?: string }

export interface MountedOpening { ref: ExactRef<"resource">; as: "original"; stays?: string }

type Rounds = Pick<SessionIndex, "attempts" | "forked_from">;

/** What the conversation was told as its rounds opened, those of the rounds a branch took over included. A start that was refused, or came to no run, said nothing. */
export const toldBefore = ({ attempts, forked_from }: Rounds, runs?: readonly string[]): ToldOpening[] => [...forked_from?.told ?? [],
  ...attempts.flatMap(({ run_id, refused, told = [] }) => run_id && !refused && (!runs || runs.includes(run_id)) ? told : [])];

const digestOf = (text: string) => createHash("sha256").update(text).digest("hex");

/** A source whichever revision of it was read; a fixed version or a snapshot is its own. */
const sourceKey = ({ subject, pin }: MaterialRef) => JSON.stringify([subject.kind, subject.id, pin.mode === "current" ? null : pin]);

/**
 * Before anything of the conversation is sent again, by a round that starts or a compaction between two (`texts`: what the round gives). What
 * was lent to an earlier round alone is taken back, and so is what a refused start had brought. A source an earlier text repeats is read again,
 * and one that was deleted, archived or is kept from this conversation now takes that text with it; the summaries made from either and what the
 * model thought with it in sight go too (the runtime's part). A source that a text of the same name quotes this round was read for it just now.
 */
export async function withdrawTold(runtime: Runtime, index: Rounds, goneSources: AgentStartExecution["goneSources"], texts: readonly OpeningText[] = []): Promise<void> {
  const revoke = async ({ ref }: ToldOpening) => { if (runtime.resources.inspect(ref)) await runtime.resources.revoke(ref); };
  for (const { refused, told = [] } of [...index.attempts, { refused: undefined, told: index.forked_from?.told }]) for (const one of told) if (refused || one.name === undefined) await revoke(one);
  const fresh = new Map(texts.flatMap(one => one.name === undefined ? [] : [[one.name, new Set(one.quotes?.map(sourceKey))] as const]));
  const held = toldBefore(index).flatMap(one => {
    const old = (one.quotes ?? []).filter(quote => !fresh.get(one.name!)?.has(sourceKey(quote)));
    return old.length && runtime.resources.inspect(one.ref) ? [{ one, old }] : [];
  });
  const asked = [...new Map(held.flatMap(({ old }) => old).map(quote => [sourceKey(quote), quote])).values()];
  if (!asked.length) return;
  const gone = new Set((goneSources ? await goneSources(asked) : asked).map(sourceKey));
  for (const { one, old } of held) if (old.some(quote => gone.has(sourceKey(quote)))) await revoke(one);
}

/**
 * What a round opens with, kept as resources its run mounts by name: they reach the model beside its task, never in the system part, and
 * stay in the conversation. A text the conversation was given before is mounted again as it is, so nothing is stored twice. This is the one
 * place that decides what a round tells (`stage`), what it takes back (`withdraw`), what stands (`needed`) and what holds no more (`end`).
 */
export function roundOpenings(runtime: Runtime, index: Rounds) {
  /** The newest text of each name that still stands, to that round where one is named: what it was not given had ended by then. */
  const newest = (run?: string) => new Map(toldBefore(run === undefined ? index : { ...index, attempts: index.attempts.slice(0, index.attempts.findIndex(one => one.run_id === run) + 1) }).flatMap(one => one.name !== undefined && runtime.resources.inspect(one.ref) ? [[one.name, one] as const] : []));
  const given: ToldOpening[] = [], endings: ToldOpening[] = [], mounted = new Set<string>(), unread: string[] = [];
  let last = newest(), bytes = 0;
  const takeBack = (texts: ToldOpening[]) => Promise.allSettled(texts.splice(0).map(one => runtime.resources.revoke(one.ref)));
  const put = async (texts: readonly OpeningText[], into: ToldOpening[]): Promise<MountedOpening[]> => {
    const mounts: MountedOpening[] = [];
    try {
      for (const { text } of texts) bytes = addMaterialBytes(bytes, text);
      for (const { text, name, once, label, quotes } of texts) {
        const digest = digestOf(text), same = name === undefined ? undefined : last.get(name);
        const ref = same?.digest === digest ? same.ref : await stageTextResource(runtime, text, label);
        if (ref !== same?.ref) into.push({ ...(name === undefined ? {} : { name }), ...(once ? { once } : {}), digest, ref, ...(quotes?.length ? { quotes: structuredClone(quotes) } : {}) });
        mounts.push({ ref, as: "original", ...(name === undefined ? {} : { stays: name }) });
      }
    } catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === "RESOURCE_CAPACITY_FULL") throw markDispatchRefusal(agentErrors.material_capacity_full("Active materials exhausted runtime capacity", { key: "common.error.runtime-room-full" }));
      if (error instanceof Error && (code === "agent.material_too_large" || code === "agent.material_batch_too_large")) throw markDispatchRefusal(error);
      throw error;
    }
    return mounts;
  };
  /** Texts over the byte limits, or a runtime with no room left, refuse the round before it starts. */
  const stage = async (texts: readonly OpeningText[]): Promise<MountedOpening[]> => {
    for (const { name, unread: id } of texts) { if (name !== undefined) mounted.add(name); if (id !== undefined) unread.push(id); }
    return put(texts, given);
  };
  return {
    stage,
    /** The ones stored for this round: recorded with it, and taken back when it does not start. */
    get told(): readonly ToldOpening[] { return [...given, ...endings]; },
    async withdraw(texts: readonly OpeningText[], goneSources: AgentStartExecution["goneSources"]): Promise<void> {
      await withdrawTold(runtime, index, goneSources, texts);
      last = newest();
    },
    /**
     * The texts of such a source that those rounds went by, given as they were given them: a round that goes on with their work goes by them
     * still, whatever the conversation was told in between. One taken back since is gone here too.
     */
    async again(rounds: readonly string[], of: (source: MaterialRef) => boolean): Promise<MountedOpening[]> {
      const then = new Map(rounds.flatMap(run => [...newest(run)].flatMap(([name, { ref, quotes }]) => mounted.has(name) || !quotes?.some(of) ? [] : [[name, { ref, quotes }] as const])));
      return stage(await Promise.all([...then].map(async ([name, { ref, quotes }]) => ({ name, text: await readResourceText(runtime, ref), quotes, label: "agent-material" }))));
    },
    /**
     * What was how things are and is not given this round, once everything else is staged: each name is told `none`, unless that is its last
     * word already, or it only could not be read (`unread`). Asked again after more was staged, the later answer is the only one.
     */
    async end(none: string): Promise<MountedOpening[]> {
      await takeBack(endings);
      const over = [...last.values()].filter(({ name, once, digest }) => !once && !mounted.has(name!) && digest !== digestOf(none) && !unread.some(id => goesUnder(id, name!)));
      return put(over.map(({ name }) => ({ text: none, name: name!, label: "agent-opening-none" })), endings);
    },
    /**
     * Whether an earlier round's record of a text is still asked for. How things were is, by a branch from that round: it was told no later
     * word. So is what goes with its source, after a compaction too: the summary was made from it. What was told once and has none is not.
     */
    needed: (one: ToldOpening): boolean => runtime.resources.inspect(one.ref) !== undefined && (!one.once || Boolean(one.quotes?.length)),
    /** The round did not start: nothing of it was said. */
    async discard(): Promise<void> { await takeBack(given); await takeBack(endings); },
  };
}

export type RoundOpenings = ReturnType<typeof roundOpenings>;

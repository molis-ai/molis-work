import { sha256Hex } from "@molis-ai/molis-work-plugin-sdk/digest";
import type { ExactRef, Runtime } from "@prologue/sdk";
import { ARTIFACT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { MaterialRef } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { AgentStartExecution, AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { KNOWLEDGE_STANDING_WAIT_MS } from "@molis-ai/molis-work-contracts/services/knowledge";
import { agentErrors } from "../errors.js";
import { markDispatchRefusal } from "../inference.js";
import { goesUnder, type ToldOpening } from "../rounds/going-on.js";
import { addMaterialBytes } from "./prologue-frozen.js";
import { readResourceBytes, readResourceText, stageTextResource } from "./prologue-node-kit.js";
import type { SessionIndex } from "./prologue-session-index.js";

/**
 * A text the round opens with: its name in the conversation (`rounds/going-on.ts`), none for one lent to this round alone, and what the
 * runtime's own records call it. `unread`, `stands`, `during_round`: as `AgentTextMaterial` has them. `whole`: the text it only points to.
 */
export interface OpeningText { readonly text: string; readonly name?: string; readonly once?: true; readonly stands?: true; readonly during_round?: "archived" | "never"; readonly whole?: WholeText; readonly label: string; readonly quotes?: readonly MaterialRef[]; readonly unread?: string }

/** A text read by range: the id it is read by, its title before it, and how long that is. */
export interface WholeText { readonly id: string; readonly text: string; readonly header: number }
export const wholeOf = ({ material_id, title, text }: Pick<AgentTextMaterial, "material_id" | "title" | "text">): WholeText => ({ id: material_id, text: title + "\n\n" + text, header: title.length + 2 });

export interface MountedOpening { ref: ExactRef<"resource">; as: "original"; stays?: string }

/** The told texts an answer's words were read from, as the runtime takes them: once one is taken back, the answer is no longer sent. */
export type ReadFrom = readonly Omit<MountedOpening, "stays">[];

type Rounds = Pick<SessionIndex, "attempts" | "forked_from">;

/** How old an answer that a source stands may be, once all have answered, before it is asked again. With what an answer about several was held for, a second at most. */
const FRESH_MS = 1_000 - KNOWLEDGE_STANDING_WAIT_MS;

/** What the conversation was told as its rounds opened, those of the rounds a branch took over included. A start that was refused, or came to no run, said nothing. */
export const toldBefore = ({ attempts, forked_from }: Rounds, runs?: readonly string[]): ToldOpening[] => [...forked_from?.told ?? [],
  ...attempts.flatMap(({ run_id, refused, told = [] }) => run_id && !refused && (!runs || runs.includes(run_id)) ? told : [])];

/** Where the runtime keeps what a round was told: the text, and the whole it points to. */
const keptIn = ({ ref, whole }: ToldOpening): ExactRef<"resource">[] => whole ? [ref, whole.ref] : [ref];

/** A source whichever revision of it was read; a fixed version or a snapshot is its own. */
const sourceKey = ({ subject, pin }: MaterialRef) => JSON.stringify([subject.kind, subject.id, pin.mode === "current" ? null : pin]);

/** Whether the person keeps this quote — or its pinned artifact version — from AI now. */
function quoteKeptFromAi(quote: MaterialRef, keptFromAi: AgentStartExecution["keptFromAi"]): boolean {
  if (!keptFromAi) return false;
  if (keptFromAi(quote.subject)) return true;
  if (quote.pin.mode !== "fixed" && quote.pin.mode !== "snapshot") return false;
  const version = quote.pin.version.version_uuid;
  return !(quote.subject.kind === ARTIFACT_SUBJECT_KIND && quote.subject.id === version)
    && keptFromAi({ kind: ARTIFACT_SUBJECT_KIND, id: version });
}

/** Takes a told text out of the conversation, with the whole it points to; the runtime takes what was made of either. */
async function takeOut(runtime: Runtime, told: ToldOpening): Promise<void> {
  for (const ref of keptIn(told)) if (runtime.resources.inspect(ref)) await runtime.resources.revoke(ref);
}

/** Of these texts, each with the sources it is asked about, those with one that can no longer be read. */
async function goneOf(texts: readonly { one: ToldOpening; old: readonly MaterialRef[] }[], goneSources: AgentStartExecution["goneSources"]): Promise<ToldOpening[]> {
  const asked = [...new Map(texts.flatMap(({ old }) => old).map(quote => [sourceKey(quote), quote])).values()];
  const gone = new Set((asked.length && goneSources ? await goneSources(asked) : asked).map(sourceKey));
  return texts.flatMap(({ one, old }) => old.some(quote => gone.has(sourceKey(quote))) ? [one] : []);
}

/**
 * Which of these sources no longer stand. Once all have answered, those that did so longer ago than `FRESH_MS` are asked once more together: they
 * can have been taken back while another was waited for.
 */
async function noLonger(asked: ReadonlyMap<string, () => Promise<readonly MaterialRef[]>>, stopped: () => boolean): Promise<Set<string>> {
  const gone = new Set<string>(), said = new Map<string, number>();
  const ask = (keys: readonly string[]) => Promise.all(keys.map(async key => { if ((await asked.get(key)!()).length) gone.add(key); said.set(key, Date.now()); }));
  await ask([...asked.keys()]);
  const all = Date.now();
  if (!stopped()) await ask([...said].flatMap(([key, at]) => !gone.has(key) && all - at > FRESH_MS ? [key] : []));
  return gone;
}

/**
 * Before anything of the conversation is sent again, by a round that starts or a compaction between two (`texts`: what the round gives). What
 * was lent to an earlier round alone is taken back, and so is what a refused start had brought. A source an earlier text repeats is read again,
 * and one that was deleted, archived or is kept from this conversation now takes that text with it; the summaries made from either and what the
 * model thought with it in sight go too (the runtime's part). A source that a text of the same name quotes this round was read for it just now.
 * `before`: hears first what goes, and may refuse the round: then all of it stands.
 */
export async function withdrawTold(
  runtime: Runtime,
  index: Rounds,
  goneSources: AgentStartExecution["goneSources"],
  texts: readonly OpeningText[] = [],
  before?: (going: readonly ToldOpening[]) => void,
  keptFromAi?: AgentStartExecution["keptFromAi"],
): Promise<void> {
  for (const { refused, told = [] } of [...index.attempts, { refused: undefined, told: index.forked_from?.told }]) for (const one of told) if (refused || one.name === undefined) await takeOut(runtime, one);
  const fresh = new Map(texts.flatMap(one => one.name === undefined ? [] : [[one.name, new Set(one.quotes?.map(sourceKey))] as const]));
  const live = toldBefore(index).filter(one => Boolean(one.quotes?.length) && runtime.resources.inspect(one.ref) !== undefined);
  const isKeptNow = (one: ToldOpening) => Boolean(one.quotes?.some(quote => quoteKeptFromAi(quote, keptFromAi)));
  const alreadyKept = new Set(live.filter(isKeptNow));
  const quoted = live.flatMap(one => {
    if (alreadyKept.has(one)) return [];
    const old = (one.quotes ?? []).filter(quote => !fresh.get(one.name!)?.has(sourceKey(quote)));
    return old.length ? [{ one, old }] : [];
  });
  const gone = await goneOf(quoted, goneSources);
  const going = [...new Set([...alreadyKept, ...gone, ...live.filter(isKeptNow)])];
  before?.(going);
  for (const one of going) await takeOut(runtime, one);
}

/**
 * What a round opens with, kept as resources its run mounts by name: they reach the model beside its task, never in the system part, and
 * stay in the conversation. A text the conversation was given before is mounted again as it is, so nothing is stored twice. This is the one
 * place that decides what a round tells (`stage`), what it takes back (`withdraw`), what stands (`needed`) and what holds no more (`end`).
 */
export function roundOpenings(runtime: Runtime, index: Rounds) {
  const held = (one: ToldOpening | undefined) => one !== undefined && keptIn(one).every(ref => runtime.resources.inspect(ref) !== undefined);
  const byName = (told: readonly ToldOpening[]) => new Map(told.flatMap(one => one.name === undefined ? [] : [[one.name, one] as const]));
  /** The newest text of each name that still stands. */
  const newest = () => byName(toldBefore(index).filter(held));
  /** What that round went by, whether it still stands or not: what it was not given had ended by then. */
  const wentBy = (run: string) => byName(toldBefore({ ...index, attempts: index.attempts.slice(0, index.attempts.findIndex(one => one.run_id === run) + 1) }));
  /** All that is in sight of this round's requests: what the conversation was told, and this round. */
  const inSight = () => [...new Map([...toldBefore(index), ...given].map(one => [one.ref.id, one])).values()].filter(held);
  /** How this round gave a text (`during_round`); one only an earlier round gave stood as this one began. */
  const now = new Map<string, ToldOpening["during_round"]>(), during = (one: ToldOpening) => now.has(one.ref.id) ? now.get(one.ref.id) : one.during_round === "never" ? one.during_round : undefined;
  /** The texts in sight that hold a source's words, with those sources. */
  const holding = () => inSight().flatMap(one => one.quotes?.length && during(one) !== "never" ? [{ one, old: one.quotes }] : []);
  const given: ToldOpening[] = [], endings: ToldOpening[] = [], mounted = new Set<string>(), unread: string[] = [];
  let last = newest(), bytes = 0;
  const takeBack = (texts: ToldOpening[]) => Promise.allSettled(texts.splice(0).flatMap(keptIn).map(ref => runtime.resources.revoke(ref)));
  const put = async (texts: readonly OpeningText[], into: ToldOpening[]): Promise<MountedOpening[]> => {
    const mounts: MountedOpening[] = [];
    try {
      for (const { text } of texts) bytes = addMaterialBytes(bytes, text);
      for (const { text, name, once, stands, during_round, whole, label, quotes } of texts) {
        const digest = sha256Hex(whole ? text + "\n" + whole.text : text), before = name === undefined ? undefined : last.get(name);
        let told = before?.digest === digest && (!whole || before.whole) ? before : undefined;
        if (!told) {
          into.push(told = { ...(name === undefined ? {} : { name }), ...(once ? { once } : {}), ...(stands ? { stands } : {}), ...(during_round ? { during_round } : {}), digest, ref: await stageTextResource(runtime, text, label), ...(quotes?.length ? { quotes: structuredClone(quotes) } : {}) });
          if (whole) told.whole = { id: whole.id, header: whole.header, ref: await stageTextResource(runtime, whole.text, label) };
        }
        now.set(told.ref.id, during_round);
        mounts.push({ ref: told.ref, as: "original", ...(name === undefined ? {} : { stays: name }) });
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
    /** `must`: what that round was given and this one cannot go on without, by name; `lost` is what one that is gone refuses it with. */
    async withdraw(
      texts: readonly OpeningText[],
      goneSources: AgentStartExecution["goneSources"],
      must?: { readonly run: string; readonly names: readonly string[]; lost(name: string): Error },
      keptFromAi?: AgentStartExecution["keptFromAi"],
    ): Promise<void> {
      const by = must && wentBy(must.run);
      await withdrawTold(runtime, index, goneSources, texts, going => {
        for (const name of must?.names ?? []) { const one = by!.get(name); if (!held(one) || going.includes(one!)) throw must!.lost(name); }
      }, keptFromAi);
      last = newest();
    },
    /**
     * Before each request of the round under way: a source that was deleted, archived or is kept from AI meanwhile takes what was told of it out,
     * and the round goes on without. Answers the texts taken out. An owner that takes long is waited for, and what the person keeps from AI is
     * looked up once more at the very end. `assertCurrent`: a request that may not go any more takes nothing out.
     */
    async recheck({ goneSources, keptFromAi, stopped, assertCurrent }: Required<Pick<AgentStartExecution, "goneSources" | "keptFromAi">> & { stopped(): boolean; assertCurrent(): void }): Promise<ToldOpening[]> {
      const out: ToldOpening[] = [];
      const take = async (going: readonly ToldOpening[]) => { for (const one of going) { await takeOut(runtime, one); out.push(one); } };
      const kept = () => take(inSight().filter(({ quotes }) => quotes?.some(quote => quoteKeptFromAi(quote, keptFromAi))));
      await kept();
      const texts = holding().map(({ one, old }) => { const as = during(one) ?? "any"; return { one, asked: new Map(old.map(quote => [as + sourceKey(quote), () => goneSources([quote], as === "archived" ? as : "any")])) }; });
      const gone = await noLonger(new Map(texts.flatMap(({ asked }) => [...asked])), stopped);
      if (stopped()) return out;
      assertCurrent();
      await take(texts.flatMap(({ one, asked }) => [...asked.keys()].some(key => gone.has(key)) ? [one] : []));
      await kept();
      return out;
    },
    /** Where the pages of a text read by range come from. */
    whole: (id: string): ReadFrom => inSight().flatMap(({ whole }) => whole?.id === id ? [{ ref: whole.ref, as: "original" as const }] : []).slice(-1),
    /** What was told of a source an answer repeats: the text itself, its beginning, or the list it was picked in. */
    of: (repeats: (subject: MaterialRef["subject"]) => boolean): ReadFrom => holding().flatMap(({ one: { ref }, old }) => old.some(({ subject }) => repeats(subject)) ? [{ ref, as: "original" as const }] : []),
    /** Whether all of these are still told. */
    stand: (from: ReadFrom): boolean => from.every(({ ref }) => runtime.resources.inspect(ref) !== undefined),
    /**
     * Such texts that those rounds went by, given as they were given them: a round that goes on with their work goes by them still, whatever
     * the conversation was told in between. One taken back since is gone here too. `wholes`: those a round reads by range.
     */
    async again(rounds: readonly string[], of: (told: ToldOpening) => boolean | undefined): Promise<{ mounts: MountedOpening[]; wholes: WholeText[] }> {
      const then = new Map(rounds.flatMap(run => [...wentBy(run)].filter(([name, told]) => !mounted.has(name) && held(told) && of(told))));
      const texts = await Promise.all([...then].map(async ([name, told]): Promise<OpeningText> => { const { ref, quotes, stands, whole } = told; return { name, text: await readResourceText(runtime, ref), quotes, stands, during_round: during(told), label: "agent-material",
        ...(whole ? { whole: { id: whole.id, header: whole.header, text: new TextDecoder().decode(await readResourceBytes(runtime, runtime.resources.inspect(whole.ref)!)) } } : {}) }; }));
      return { mounts: await stage(texts), wholes: texts.flatMap(({ whole }) => whole ? [whole] : []) };
    },
    /**
     * What was how things are and is not given this round, once everything else is staged: each name is told `none`, unless that is its last
     * word already, or it only could not be read (`unread`). Asked again after more was staged, the later answer is the only one.
     */
    async end(none: string): Promise<MountedOpening[]> {
      await takeBack(endings);
      const over = [...last.values()].filter(({ name, once, digest }) => !once && !mounted.has(name!) && digest !== sha256Hex(none) && !unread.some(id => goesUnder(id, name!)));
      return put(over.map(({ name }) => ({ text: none, name: name!, label: "agent-opening-none" })), endings);
    },
    /**
     * Whether an earlier round's record of a text is still asked for. How things were is, by a branch from that round: it was told no later
     * word. So is what goes with its source, after a compaction too: the summary was made from it, and so is a whole text. What was told once and has neither is not. That a round
     * was given one of how things are is, though that is gone: no older one is taken for it.
     */
    needed: (one: ToldOpening): boolean => (Boolean(one.stands) || runtime.resources.inspect(one.ref) !== undefined) && (!one.once || Boolean(one.quotes?.length || one.whole)),
    /** The round did not start: nothing of it was said. */
    async discard(): Promise<void> { await takeBack(given); await takeBack(endings); },
  };
}

export type RoundOpenings = ReturnType<typeof roundOpenings>;

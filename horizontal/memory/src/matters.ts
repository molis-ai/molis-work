import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";
import type { AgentMemoryDraftNote, AgentMemoryExtractionDraft, AgentMemoryExtractionRequest, AgentMemorySourceSnapshot } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { MemoryCandidateRecord, MemoryLedgerPort } from "@molis-ai/molis-work-contracts/services/memory";
import { formationSlots, personOriginals, saidOn, type FormationSlot, type FormationSnapshot, type LocatedMemory } from "./formation.js";
import { isMatter, MEMORY_LAYER } from "./policy.js";
import { readMemoryInputSource } from "./sources.js";
import { DO_NOT_REMEMBER, quotedFrom } from "./spoken.js";
import { readTask, saveTask } from "./tasks.js";
import type { MemoryBackendEntry, MemoryCaller } from "./support.js";

/*
 * What took several rounds to get done, kept as one account (按事情记, specs/memory-redesign/step-116-4.md §6.2). A round is learned from as it
 * ends, one sentence at a time; at night the person's own words in the whole conversation are read once more, for what belongs together. Which
 * words are of one matter is the model's to say. That each paragraph rests on their words, that they said how it ended, that it took more than
 * one round and that a message stands behind one account only is checked here and once more before it is kept.
 */

/** `unfinished`: stopped, failed or still going. Nothing of it is told, but a wish not to be remembered said there holds. */
export interface MatterRound { run_id: string; sources: readonly AgentMemorySourceSnapshot[]; unfinished?: true }
export type MatterMessage = AgentMemorySourceSnapshot & { run_id: string };
/** An account kept already, with the messages it alone rests on. */
export interface MatterAccount { memory: LocatedMemory; messages: readonly MatterMessage[] }
export interface MatterMaterial { fresh: readonly MatterMessage[]; accounts: readonly MatterAccount[] }

/**
 * What the person said in the conversation that may be drawn on again: not what they said in 无痕 nor what made a memory they forgot, and with
 * something they asked not to remember goes all they had said until then.
 */
export function matterMessages(caller: MemoryCaller, rounds: readonly MatterRound[], allowed: (one: MatterMessage) => boolean): MatterMessage[] {
  const said = rounds.flatMap(({ run_id, sources, unfinished }) => personOriginals(caller.actor_id, sources).map(source => ({ one: { ...source, run_id }, unfinished })))
    .sort((a, b) => a.one.occurred_at_ms - b.one.occurred_at_ms);
  const taken = said.reduce((last, { one }, index) => DO_NOT_REMEMBER.test(one.text) ? index : last, -1);
  return said.slice(taken + 1).flatMap(({ one, unfinished }) => unfinished || !allowed(one) ? [] : [one]);
}

const UNDONE = "matter-undone";
/** The person took back what a night made of this memory: it is left as they have it, and its messages make no other account. */
export const noteAccountUndone = (ledger: Pick<MemoryLedgerPort, "savePrefsNote">, actorId: string, memoryId: string): void => ledger.savePrefsNote(actorId, UNDONE, memoryId, { undone: true });

/**
 * The accounts kept of this conversation, and the messages in none of them yet. `located`: switched off ones too. A message stands behind one account
 * only, one that waits for the person or that they turned down among them, and none is told that a memory rests on which they put away.
 */
export function matterMaterial(caller: MemoryCaller, messages: readonly MatterMessage[], located: readonly LocatedMemory[], ledger: Pick<MemoryLedgerPort, "sources" | "candidates" | "prefsNotes">): MatterMaterial {
  const undone = new Set(ledger.prefsNotes(caller.actor_id, UNDONE).map(one => one.name)), accounts: MatterAccount[] = [];
  const taken = new Set(ledger.candidates(caller.actor_id).flatMap(note => note.matter && (note.state === "pending" || note.state === "discarded") ? note.source_refs?.map(one => one.event_id) ?? [] : []));
  for (const memory of located) {
    const { entry, meta } = memory, off = meta.state !== "active" && meta.state_reason !== "expired";
    if (!isMatter(entry.meta) && !off && !undone.has(entry.memory_id)) continue;
    const ids = ledger.sources(caller.actor_id, entry.memory_id).map(one => one.event_id);
    if (!ids.some(id => readMemoryInputSource({ event_id: id, version: "1" })?.session_id === caller.session_id)) continue;
    for (const id of ids) taken.add(id);
    const own = messages.filter(one => ids.includes(one.event_id));
    // One whose messages cannot all be read again is left as it is: it is written anew from them, never from its own words.
    if (isMatter(entry.meta) && meta.state === "active" && !undone.has(entry.memory_id) && own.length === ids.length) accounts.push({ memory, messages: own });
  }
  return { fresh: messages.filter(one => !taken.has(one.event_id)), accounts };
}

/** Whether another account, still kept, already tells one of these messages. */
export const toldElsewhere = (notes: readonly MemoryCandidateRecord[], ledger: Pick<MemoryLedgerPort, "removed">, refs: readonly { event_id: string }[], itself: string | undefined): boolean =>
  notes.some(one => one.matter && one.memory_id && one.memory_id !== itself && !ledger.removed(one.memory_id) && one.source_refs?.some(ref => refs.some(source => source.event_id === ref.event_id)));

/** The person put words of their own in it: written by them, or an account they accepted and changed since. */
const changedByPerson = (ledger: Pick<MemoryLedgerPort, "revisions">, { memory_id, meta }: Pick<MemoryBackendEntry, "memory_id" | "meta">): boolean =>
  meta.source !== "auto" && (meta.source !== "accepted" || ledger.revisions(memory_id).some(one => one.by === "person" && one.change === "edited"));

interface EditedAccount { memory_id: string; event_ids: string[]; spaces: readonly string[] }
/**
 * The accounts that tell what one of these memories came from, by their entries. Forgotten, it takes them along, since they say it too (`accounts`). One
 * the person wrote or changed stays as they have it, and only loses those messages (`edited`, see `careForEditedAccounts`).
 */
export function accountsOf(ledger: Pick<MemoryLedgerPort, "sources" | "revisions">, actorId: string, memoryIds: readonly string[], entries: readonly Pick<MemoryBackendEntry, "memory_id" | "meta">[]): { accounts: string[]; edited: EditedAccount[] } {
  const sourcesOf = (id: string) => ledger.sources(actorId, id);
  // No two accounts tell the same message, but for one and the copy that is taking its place.
  const itself = new Set(entries.flatMap(one => isMatter(one.meta) ? [one.memory_id] : []));
  const said = new Set(memoryIds.flatMap(id => itself.has(id) ? [] : sourcesOf(id)).map(one => one.event_id)), found = { accounts: [] as string[], edited: [] as EditedAccount[] };
  if (said.size) for (const { memory_id, meta } of entries) {
    if (!isMatter(meta) || memoryIds.includes(memory_id)) continue;
    const event_ids = sourcesOf(memory_id).flatMap(one => said.has(one.event_id) ? [one.event_id] : []);
    if (!event_ids.length) continue;
    if (changedByPerson(ledger, { memory_id, meta })) found.edited.push({ memory_id, event_ids, spaces: meta.applies_when?.spaces ?? [] }); else found.accounts.push(memory_id);
  }
  return found;
}

/** Its rows are beside what tidying last saw and go with the space they name: the ids say where, as those do. */
const careId = (one: Pick<EditedAccount, "memory_id" | "spaces">) => JSON.stringify({ spaces: [...one.spaces], edited_account: one.memory_id });
/** What was last looked at in one conversation. */
export const lookedId = (space: string, sessionId: string): string => JSON.stringify({ spaces: [space], conversation: sessionId });
/** Told as a memory is being forgotten: these messages leave this account's evidence and earlier versions. */
export function noteEditedAccounts(ledger: MemoryLedgerPort, actorId: string, edited: readonly EditedAccount[], at: string): void {
  for (const one of edited) {
    const id = careId(one), before = readTask(ledger, "tidy", actorId, id);
    saveTask(ledger, "tidy", actorId, id, { fingerprint: JSON.stringify([...new Set([...before ? JSON.parse(before.fingerprint) as string[] : [], ...one.event_ids])]) }, at);
  }
}
/** The accounts still to be cared for, each on its own. `erase` writes the copy without what those messages said and removes the original with its versions. */
export async function careForEditedAccounts(ledger: MemoryLedgerPort, actorId: string, erase: (memoryId: string, without: ReadonlySet<string>) => Promise<unknown>): Promise<unknown[]> {
  const failures: unknown[] = [], forgotten = new Set(ledger.forgetting.read().decisions.flatMap(one => one.actor_id === actorId ? one.source_event_ids : []));
  for (const { id, body } of ledger.tasks("tidy", actorId)) {
    const { edited_account: memory_id } = JSON.parse(id) as { edited_account?: string };
    if (!memory_id) continue;
    try {
      const messages = (JSON.parse((body as { fingerprint: string }).fingerprint) as string[]).filter(one => forgotten.has(one));
      if (!ledger.removed(memory_id)) { if (!messages.length) continue; await erase(memory_id, new Set(messages)); }
      ledger.dropTask("tidy", actorId, id);
    } catch (error) { failures.push(error); }
  }
  return failures;
}

/** As much as one request takes, the latest first: whole messages, and an account with all of its own or not at all. */
export function withinOneRequest({ fresh, accounts }: MatterMaterial, most: number): MatterMaterial {
  let left = most;
  const fits = (all: readonly MatterMessage[]) => { const length = all.reduce((sum, one) => sum + one.text.length, 0), ok = length <= left; if (ok) left -= length; return ok; };
  const newest = (one: MatterAccount) => Math.max(...one.messages.map(message => message.occurred_at_ms));
  const kept = [...fresh].reverse().filter(one => fits([one])).reverse();
  return { fresh: kept, accounts: [...accounts].sort((a, b) => newest(b) - newest(a)).filter(one => fits(one.messages)) };
}

/** Whether there may be anything to tell: something not looked at before, and more than one round of it with what is told already. */
export const worthAccounting = ({ fresh, accounts }: MatterMaterial, looked: string | undefined): boolean =>
  fresh.some(one => looked === undefined || one.occurred_at_ms > Number(looked))
  && new Set([...fresh, ...accounts.flatMap(one => one.messages)].map(one => one.run_id)).size > 1;

/** Where accounts go: a few new ones, the ones there are, and what was noted from one round and turns out to be of the same matter. */
export function matterSlots(caller: MemoryCaller, snapshot: FormationSnapshot, { accounts }: MatterMaterial, noted: readonly LocatedMemory[], at: string): FormationSlot[] {
  const place = snapshot.place;
  if (!place?.kinds.includes("experience")) return [];
  const existing = [...accounts.map(one => one.memory), ...noted];
  return formationSlots(caller, { place: { ...place, kinds: ["experience"] }, existing }, at, true).map(slot => !slot.meta.classification ? slot : { ...slot,
    meta: { ...slot.meta, classification: { ...slot.meta.classification, extra: { ...slot.meta.classification.extra, [MEMORY_LAYER.id]: [MEMORY_LAYER.values[0]!.id] } } } });
}

/** What an account rests on, checked by its own note before anything is written: see `MemoryCandidateRecord.matter`. */
export function matterStands(note: Pick<MemoryCandidateRecord, "matter" | "source_refs">): boolean {
  const refs = note.source_refs ?? [], matter = note.matter, there = (at: number) => Number.isInteger(at) && at >= 0 && at < refs.length;
  return !!matter && matter.rounds.length === refs.length && new Set(matter.rounds).size > 1 && there(matter.ended)
    && matter.paragraphs.length > 0 && matter.paragraphs.every(rests => rests.length > 0 && rests.every(there));
}

/* ---- What the model sees and says ---- */

export interface MatterModelAccount {
  /** An account or a note it takes the place of, by its short ID. */
  of?: string;
  paragraphs: Array<{ text: string; quotes: Array<{ message_id: string; quote: string }> }>;
  /** The message in which the person said how it ended. */
  ended: string;
  card?: string;
  check_first?: boolean;
}

interface MatterPayload {
  messages: Array<{ id: string; round: number; said_on: string; text: string }>;
  accounts?: Array<{ id: string; messages: Array<{ id: string; round: number; said_on: string; text: string }> }>;
  noted?: Array<{ id: string; text: string }>;
  cards?: Array<Record<string, unknown> & { id: string }>;
}

type MatterRequest = Pick<AgentMemoryExtractionRequest, "slots" | "sources" | "context">;
const aliases = (input: MatterRequest) => {
  const { rounds = {}, accounts = [] } = input.context?.matters ?? {}, order = [...new Set(input.sources.map(source => rounds[source.event_id]))];
  const message = new Map(input.sources.map((source, index) => [source.event_id, `s${index}`]));
  const targets = [...new Set(input.slots.flatMap(slot => slot.replacement?.memory_id ?? []))];
  return { rounds, accounts, message, round: (event_id: string) => order.indexOf(rounds[event_id]) + 1, target: new Map(targets.map((id, index) => [id, `m${index}`])) };
};

/** The person's messages with the round each is of, those of an account under it; an account's own words are left out, since it is written anew from theirs. */
export function prepareMatterAccounts(input: MatterRequest): MatterPayload {
  const { accounts, message, round, target } = aliases(input), taken = new Set(accounts.flatMap(one => one.event_ids));
  const shown = (source: AgentMemoryExtractionRequest["sources"][number]) => ({ id: message.get(source.event_id)!, round: round(source.event_id), said_on: saidOn(source.occurred_at_ms), text: source.text });
  const told = new Set(accounts.map(one => one.memory_id)), noted = (input.context?.existing ?? []).filter(one => !told.has(one.memory_id) && target.has(one.memory_id));
  return {
    messages: input.sources.filter(source => !taken.has(source.event_id)).map(shown),
    ...(accounts.length ? { accounts: accounts.map(one => ({ id: target.get(one.memory_id)!, messages: input.sources.filter(source => one.event_ids.includes(source.event_id)).map(shown) })) } : {}),
    ...(noted.length ? { noted: noted.map(one => ({ id: target.get(one.memory_id)!, text: one.text })) } : {}),
    ...(input.context?.cards?.length ? { cards: input.context.cards.map(({ card_id: _id, ...card }, index) => ({ id: `c${index}`, ...card })) } : {}),
  };
}

/**
 * The accounts that hold: each paragraph quotes the person, they said how it ended, it took more than one round, and none of its messages is
 * another account's. One that does not is left out whole; nothing of it is mended here.
 */
export function projectMatterAccounts(input: MatterRequest, told: readonly MatterModelAccount[]): AgentMemoryExtractionDraft[] {
  const { rounds, accounts, message, target } = aliases(input), source = new Map(input.sources.map(one => [message.get(one.event_id)!, one]));
  const owner = new Map(accounts.flatMap(one => one.event_ids.map(id => [id, one.memory_id] as const)));
  const memory = new Map([...target].map(([id, alias]) => [alias, id])), used = new Set<string>(), taken = new Set<string>();
  return told.flatMap((account): AgentMemoryExtractionDraft[] => {
    const replaces = account.of === undefined ? undefined : memory.get(account.of);
    if (account.of !== undefined && !replaces) return [];
    const slot = input.slots.find(one => !used.has(one.id) && one.replacement?.memory_id === replaces);
    const evidence: { source: { event_id: string; version: string }; quote: string }[] = [], paragraphs: number[][] = [];
    for (const { text, quotes } of account.paragraphs) {
      const rests = quotes.flatMap(({ message_id, quote }) => {
        const found = source.get(message_id);
        if (!found || !quotedFrom(quote, [found.text])) return [];
        const at = evidence.findIndex(one => one.source.event_id === found.event_id && one.quote === quote);
        return [at < 0 ? evidence.push({ source: { event_id: found.event_id, version: found.version }, quote }) - 1 : at];
      });
      if (!text.trim() || !rests.length || rests.length !== quotes.length) return [];
      paragraphs.push(rests);
    }
    const ids = [...new Set(evidence.map(one => one.source.event_id))], ended = evidence.findIndex(one => one.source.event_id === source.get(account.ended)?.event_id);
    if (!slot || !paragraphs.length || ended < 0 || new Set(ids.map(id => rounds[id])).size < 2
      || ids.some(id => taken.has(id) || owner.has(id) && owner.get(id) !== replaces)) return [];
    used.add(slot.id);
    for (const id of ids) taken.add(id);
    const card = input.context?.cards?.find((_, index) => `c${index}` === account.card), matter: NonNullable<AgentMemoryDraftNote["matter"]> = { paragraphs, ended };
    return [{ slot_id: slot.id, text: account.paragraphs.map(one => one.text.trim()).join("\n\n"), suggested_basis: "explicit", evidence, matter,
      ...(card ? { card_id: card.card_id } : {}), ...(account.check_first ? { check_first: true as const } : {}) }];
  });
}

/* ---- Tonight ---- */

/** At night, once for each conversation: the key names it and the day, so that however many rounds it had, it is looked at once. */
export function tonight(sessionId: string, now: Date): { key: string; due_at: string } {
  const due = new Date(now);
  due.setHours(4, 0, 0, 0);
  if (due.getTime() <= now.getTime()) due.setDate(due.getDate() + 1);
  return { key: `memory-matter:${sessionId}:${formatLocalDate(due)}`, due_at: due.toISOString() };
}

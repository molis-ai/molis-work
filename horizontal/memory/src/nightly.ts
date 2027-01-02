import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";
import type { MemoryChangeRecord, MemoryKept, MemoryLedgerPort, MemoryNightCalls } from "@molis-ai/molis-work-contracts/services/memory";

/*
 * How often the model is asked in one night, by tidying, summing up and the accounts of matters together (specs/memory-redesign/step-116-4.md §7.5).
 * The work itself is the usual limit: with nothing new, nothing is asked. The person may set the most there can be; half of it is kept for summing
 * up, which comes after the others. What is not reached stays as it is and is asked about the next night.
 */

export type NightlyAsk = "tidy" | "sum-up" | "account";
/** `accounts`: accounts of matters are among what was put off, which waits in a queue of its own. */
interface Row extends MemoryNightCalls { summing: number; accounts?: true }
/** Kept beside the switches: the person's limit, and the last night alone. */
const PROFILE = "nightly", MOST = "most", LAST = "last";

type Notes = Pick<MemoryLedgerPort, "prefsNote" | "savePrefsNote">;
/** Null: as often as there is something new. */
export const nightlyMost = (ledger: Pick<Notes, "prefsNote">, actorId: string): number | null => (ledger.prefsNote(actorId, PROFILE, MOST) as { calls: number | null } | null)?.calls ?? null;
export const saveNightlyMost = (ledger: Pick<Notes, "savePrefsNote">, actorId: string, calls: number | null): void => ledger.savePrefsNote(actorId, PROFILE, MOST, { calls });

export function createNightlyCalls(ledger: Notes & Pick<MemoryLedgerPort, "transaction">, now: () => Date, timeZone?: string) {
  const last = (actorId: string) => ledger.prefsNote(actorId, PROFILE, LAST) as Row | null;
  const tonight = (actorId: string): Row => { const night = formatLocalDate(now(), timeZone), row = last(actorId); return row?.night === night ? row : { night, calls: 0, summing: 0 }; };
  const save = (actorId: string, row: Row) => ledger.savePrefsNote(actorId, PROFILE, LAST, row);
  const hasRoom = (actorId: string, what: NightlyAsk): boolean => {
    const row = tonight(actorId), most = nightlyMost(ledger, actorId), others = row.calls - row.summing;
    return most === null || (row.calls < most && (what === "sum-up" || others < most - Math.floor(most / 2)));
  };
  return {
    last: (actorId: string): MemoryNightCalls | null => { const row = last(actorId); if (!row) return null; const { summing: _summing, accounts: _accounts, ...said } = row; return said; },
    /** Checks nightly room atomically without consuming a call; when full, records `put_off` in the same transaction and returns false. */
    checkRoom: (actorId: string, what: NightlyAsk): boolean => ledger.transaction(() => {
      if (hasRoom(actorId, what)) return true;
      save(actorId, { ...tonight(actorId), put_off: true, ...(what === "account" ? { accounts: true as const } : {}) });
      return false;
    }),
    /** Takes one more question for tonight. False: the person allows no more of them. What they press for themselves is none of these. */
    take: (actorId: string, what: NightlyAsk): boolean => ledger.transaction(() => {
      if (!hasRoom(actorId, what)) { save(actorId, { ...tonight(actorId), put_off: true, ...(what === "account" ? { accounts: true as const } : {}) }); return false; }
      const { failed: _failed, ...row } = tonight(actorId);
      save(actorId, { ...row, calls: row.calls + 1, summing: row.summing + (what === "sum-up" ? 1 : 0) });
      return true;
    }),
    /** The person had the rest done: none of it waits for the next night. */
    reached: (actorId: string): void => { const row = last(actorId); if (row?.put_off && !row.accounts) { const { put_off: _put_off, ...rest } = row; save(actorId, rest); } },
    /** The question just taken was not answered. */
    failed: (actorId: string, error: { code?: unknown; text_key?: unknown }): void => save(actorId, { ...tonight(actorId), failed: { code: String(error.code ?? "unknown"), ...(typeof error.text_key === "string" ? { text_key: error.text_key } : {}) } }),
  };
}
export type MemoryNightlyApi = ReturnType<typeof createNightlyCalls>;

/** Drawn from what the person wrote for a plugin's AI in one call (`calls.ts`): that has no conversation to say so in. */
const fromCall = ({ by, account, session_id }: MemoryChangeRecord): boolean => by === "policy" && !account && !session_id;
/** Something new nobody was told of as it was kept: the night's (a pattern, an account of a matter, a way of naming), or from a call. Not what was only tidied, or put on a card. */
const added = (one: MemoryChangeRecord): boolean => (one.kind === "auto_kept" || one.kind === "auto_replaced") && (one.by === "maintenance" || !!one.account || fromCall(one));
const TOLD = "night-told", TELLS_FOR = 14 * 86_400_000;
/**
 * What the night added, or a call did, and the person was not told of yet, for the first answer they get after it (decision 149). It stays under that answer for as long as
 * nothing newer is said there (`under`), and is told nowhere else.
 */
export function tellOfNight(ledger: Pick<MemoryLedgerPort, "changes" | "prefsNotes" | "savePrefsNote" | "dropPrefsNote" | "transaction">, actorId: string, here: (spaces: readonly string[]) => boolean,
  under: { conversation: string; since: string }, now: Date): { since: string; /** Each by its id, with where it came about. */ changes: ReadonlyMap<string, NonNullable<MemoryKept["away"]>>; /** It has been told here; what another answer told meanwhile, and this one does not. */ done(): ReadonlySet<string> } {
  const since = new Date(now.getTime() - TELLS_FOR).toISOString(), at = `${under.conversation} ${under.since}`, told = new Map(ledger.prefsNotes(actorId, TOLD).map(({ name, body }) => [name, (body as { at: string }).at]));
  const all = ledger.changes(actorId, 200, { since, include: added }), mine = all.filter(one => told.has(one.change_id) ? told.get(one.change_id) === at : one.state === "active" && one.at <= under.since && here(one.spaces));
  const fresh = mine.filter(one => !told.has(one.change_id)), over = [...told.keys()].filter(id => !all.some(one => one.change_id === id));
  return { since, changes: new Map(mine.map(one => [one.change_id, fromCall(one) ? "plugin" : "night"])),
    done: () => ledger.transaction(() => {
      const elsewhere = new Set(ledger.prefsNotes(actorId, TOLD).filter(one => (one.body as { at: string }).at !== at).map(one => one.name));
      for (const one of fresh) if (!elsewhere.has(one.change_id)) ledger.savePrefsNote(actorId, TOLD, one.change_id, { at });
      for (const id of over) ledger.dropPrefsNote(actorId, TOLD, id);
      return elsewhere;
    }) };
}

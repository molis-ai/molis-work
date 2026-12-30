import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";
import type { MemoryLedgerPort, MemoryNightCalls } from "@molis-ai/molis-work-contracts/services/memory";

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
  return {
    last: (actorId: string): MemoryNightCalls | null => { const row = last(actorId); if (!row) return null; const { summing: _summing, accounts: _accounts, ...said } = row; return said; },
    /** Takes one more question for tonight. False: the person allows no more of them. What they press for themselves is none of these. */
    take: (actorId: string, what: NightlyAsk): boolean => ledger.transaction(() => {
      const { failed: _failed, ...row } = tonight(actorId), most = nightlyMost(ledger, actorId), others = row.calls - row.summing;
      if (most !== null && (row.calls >= most || what !== "sum-up" && others >= most - Math.floor(most / 2))) { save(actorId, { ...tonight(actorId), put_off: true, ...(what === "account" ? { accounts: true as const } : {}) }); return false; }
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

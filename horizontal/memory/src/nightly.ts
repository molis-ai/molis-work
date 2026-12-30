import { formatLocalDate } from "@molis-ai/molis-work-contracts/platform/local-date";
import type { MemoryLedgerPort, MemoryNightCalls } from "@molis-ai/molis-work-contracts/services/memory";

/*
 * How often the model is asked in one night, by tidying, summing up and the accounts of matters together (specs/memory-redesign/step-116-4.md §7.5).
 * The work itself is the usual limit: with nothing new, nothing is asked. The person may set the most there can be; half of it is kept for summing
 * up, which comes after the others. What is not reached stays as it is and is asked about the next night.
 */

export type NightlyAsk = "tidy" | "sum-up" | "account";
interface Row extends MemoryNightCalls { summing: number }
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
    last: (actorId: string): MemoryNightCalls | null => { const row = last(actorId); if (!row) return null; const { summing: _summing, ...said } = row; return said; },
    /** Takes one more question for tonight. False: the person allows no more of them. `asked`: the person pressed for it, which no limit holds back. */
    take: (actorId: string, what: NightlyAsk, asked = false): boolean => ledger.transaction(() => {
      const { failed: _failed, ...row } = tonight(actorId), most = asked ? null : nightlyMost(ledger, actorId), others = row.calls - row.summing;
      if (most !== null && (row.calls >= most || what !== "sum-up" && others >= most - Math.floor(most / 2))) { save(actorId, { ...tonight(actorId), put_off: true }); return false; }
      save(actorId, { ...row, calls: row.calls + 1, summing: row.summing + (what === "sum-up" ? 1 : 0) });
      return true;
    }),
    /** The question just taken was not answered. */
    failed: (actorId: string, { code, text_key }: { code?: unknown; text_key?: unknown }): void => save(actorId, { ...tonight(actorId), failed: { code: String(code ?? "unknown"), text_key: typeof text_key === "string" ? text_key : "common.error.unavailable" } }),
  };
}
export type MemoryNightlyApi = ReturnType<typeof createNightlyCalls>;

import { zonedParts } from "@molis-ai/molis-work-plugin-sdk";
import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";

type DatabaseSync = ReturnType<typeof openHomeSqliteDatabase>;
type UsageTotals = { input: number; output: number; cached_input: number; rounds: number; unreported_rounds: number };
/** One finished round's usage: `null` where the provider reported nothing; `complete` only when input and output were both reported in full. */
export type RoundUsage = { work_id: string; run_id: string; ended_at: string; input: number | null; output: number | null; cached: number | null; complete: boolean };

const TOTALS = "COALESCE(SUM(input),0) AS input, COALESCE(SUM(output),0) AS output, COALESCE(SUM(cached),0) AS cached, COUNT(*) AS rounds, COALESCE(SUM(1-complete),0) AS unreported";
type TotalsRow = { input: number; output: number; cached: number; rounds: number; unreported: number };
const totals = (row: TotalsRow): UsageTotals =>
  ({ input: Number(row.input), output: Number(row.output), cached_input: Number(row.cached), rounds: Number(row.rounds), unreported_rounds: Number(row.unreported) });

/**
 * Each finished round's reported usage, kept once in the Assistant's own table, and what it adds up to. A count the
 * provider did not report is kept as unknown, never as 0: the sums are the reported part, and `unreported_rounds` says
 * how many rounds they leave out.
 */
export class AssistantUsageLedger {
  constructor(private readonly db: DatabaseSync) {}

  /** One finished round's reported usage, kept once. */
  record(actorId: string, usage: RoundUsage): void {
    this.db.prepare("INSERT OR IGNORE INTO assistant_usage(run_id,actor_id,work_id,ended_at,input,output,cached,complete) VALUES (?,?,?,?,?,?,?,?)")
      .run(usage.run_id, actorId, usage.work_id, usage.ended_at, usage.input, usage.output, usage.cached, usage.complete ? 1 : 0);
  }

  /** The work and every part on its graph, including archived work. */
  workIds(actorId: string, work: { work_id: string; taskboard_id?: string }): string[] {
    if (!work.taskboard_id) return [work.work_id];
    const children = this.db.prepare("SELECT work_id FROM assistant_works WHERE actor_id=? AND json_extract(body,'$.delegated_by.taskboard_id')=?")
      .all(actorId, work.taskboard_id);
    return [work.work_id, ...children.map(row => String(row.work_id))];
  }

  /** A round can finish today even if it started yesterday. Only its runtime receipt knows the end time. */
  unrecorded(actorId: string, workIds?: readonly string[]): Array<{ work_id: string; run_id: string; session_id: string }> {
    const scope = workIds ? "AND w.work_id IN (SELECT value FROM json_each(?))" : "";
    return this.db.prepare(`SELECT r.work_id, r.run_id, json_extract(w.body,'$.session_id') AS session_id
      FROM assistant_works w JOIN assistant_rounds r ON r.work_id=w.work_id
      WHERE w.actor_id=? ${scope} AND session_id IS NOT NULL AND json_extract(r.body,'$.executor') IS NOT 'plugin'
      AND NOT EXISTS (SELECT 1 FROM assistant_usage u WHERE u.run_id=r.run_id)`)
      .all(actorId, ...(workIds ? [JSON.stringify(workIds)] : [])) as Array<{ work_id: string; run_id: string; session_id: string }>;
  }

  /** Kept usage of these works' rounds. */
  of(actorId: string, workIds: readonly string[]): UsageTotals {
    return totals(this.db.prepare(`SELECT ${TOTALS} FROM assistant_usage WHERE actor_id=? AND work_id IN (SELECT value FROM json_each(?))`)
      .get(actorId, JSON.stringify(workIds)) as TotalsRow);
  }

  since(actorId: string, since: string): UsageTotals {
    return totals(this.db.prepare(`SELECT ${TOTALS} FROM assistant_usage WHERE actor_id=? AND ended_at>=?`).get(actorId, since) as TotalsRow);
  }
}

/** Midnight of `now`'s day in `zone`, as an instant: where today's usage starts. */
export function startOfToday(now: Date, zone: string): string {
  const parts = zonedParts(zone, { seconds: true })(now);
  const midnight = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!);
  // The offset at the midnight itself, not at `now`: the two sides of a DST change have different offsets, and subtracting
  // today's offset from the wall date would count an extra or missing hour (BL-assistant-usage-dst-midnight).
  const offsetAt = (instant: number) => {
    const at = zonedParts(zone, { seconds: true })(new Date(instant));
    return Date.UTC(+at.year!, +at.month! - 1, +at.day!, +at.hour!, +at.minute!, +at.second!) - instant;
  };
  let instant = midnight - offsetAt(midnight);
  instant = midnight - offsetAt(instant);
  // A zone that changes offset at midnight needs the second correction; one more pass settles the ordinary cases.
  instant = midnight - offsetAt(instant);
  return new Date(instant).toISOString();
}

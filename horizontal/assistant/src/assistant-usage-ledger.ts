import type { AssistantTokenUsage, AssistantUsageTotals as UsageTotals, AssistantUsage, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import { type AgentRunUsage, type AgentUsageCoverage, agentRoundOver, agentUsageFieldCoverage, combineAgentUsageCoverage } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { PrologueUsageReceipt } from "@molis-ai/molis-work-service-agent-host";
import { zonedParts } from "@molis-ai/molis-work-plugin-sdk";
import type { openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import type { AssistantDelegations } from "./assistant-delegation.js";
import type { AssistantStore, StoredWork } from "./assistant-store.js";
import { RUNTIME, type AssistantServicePorts } from "./assistant-service-shared.js";

type DatabaseSync = ReturnType<typeof openHomeSqliteDatabase>;

/** The provider's totals and provenance for the three token fields shown by the Assistant. */
export function assistantTokenUsage(usage?: AgentRunUsage): AssistantTokenUsage {
  const coverage = {
    input: agentUsageFieldCoverage(usage, "input"),
    output: agentUsageFieldCoverage(usage, "output"),
    cached_input: agentUsageFieldCoverage(usage, "cached_input"),
  };
  const value = (field: keyof AssistantTokenUsage["coverage"]) => coverage[field] === "unknown" ? 0 : usage!.tokens[field]!;
  return { input: value("input"), output: value("output"), cached_input: value("cached_input"), coverage };
}

/** `fresh`: what was read at full price, when the provider's own count tells it apart from what came out of its cache. */
export type RoundUsage = AssistantTokenUsage & { work_id: string; run_id: string; ended_at: string; fresh?: number };

/** A round can count towards a limit, so every field used to price its input must be complete.
 * Calls outside rounds contribute the reported subtotal with its original coverage to the conversation. */
export function freshInput(usage: AssistantTokenUsage, includesCache: boolean | undefined, kind: "round" | "call"): number | undefined {
  const usable = (source: AgentUsageCoverage) => kind === "call" ? source !== "unknown" : source === "reported" || source === "estimated";
  if (includesCache === undefined || !usable(usage.coverage.input)) return undefined;
  if (!includesCache) return usage.input;
  return usable(usage.coverage.cached_input) ? Math.max(0, usage.input - usage.cached_input) : undefined;
}

/** What a model call outside any round used, kept beside the rounds of the conversation it was made for and not counted as one. */
export const CALL_USE = "call:";
/** Such a call that asks whether what changed is worth a look: it is the Assistant's own doing, and counts against what the person lets it use by itself (`ProactiveGate.used`). */
export const GLANCE_USE = `${CALL_USE}glance:`;
/** One such call, over every request it took. */
export function callUsage(receipts: readonly Pick<PrologueUsageReceipt, "input" | "output" | "cacheRead" | "promptIncludesCache">[]): AssistantTokenUsage & { fresh?: number } {
  const told = (field: "input" | "output" | "cacheRead") => receipts.map(receipt => receipt[field]), sum = (field: "input" | "output" | "cacheRead") => told(field).reduce((all, { tokens = 0 }) => all + tokens, 0);
  const coverage = (field: "input" | "output" | "cacheRead") => combineAgentUsageCoverage(told(field).map(({ source, tokens }) => tokens === undefined ? "unknown" : source));
  const usage: AssistantTokenUsage = { input: sum("input"), output: sum("output"), cached_input: sum("cacheRead"), coverage: { input: coverage("input"), output: coverage("output"), cached_input: coverage("cacheRead") } };
  const fresh = freshInput(usage, receipts.length ? receipts.every(receipt => receipt.promptIncludesCache === true) : undefined, "call");
  return { ...usage, ...(fresh === undefined ? {} : { fresh }) };
}

const totalsOf = (field: "input" | "output" | "cached") => `COALESCE(SUM(${field}), 0) AS ${field},
  CASE WHEN COUNT(${field})=0 THEN 'unknown'
    WHEN COUNT(${field}) < COUNT(*) OR MAX(${field}_source IN ('partial','partial-estimated'))
      THEN CASE WHEN MAX(${field}_source IN ('estimated','partial-estimated')) THEN 'partial-estimated' ELSE 'partial' END
    WHEN MAX(${field}_source='estimated') THEN 'estimated'
    ELSE 'reported' END AS ${field}_source`;

const TOTALS = `${totalsOf("input")}, ${totalsOf("output")}, ${totalsOf("cached")}, COUNT(*) FILTER (WHERE run_id NOT LIKE '${CALL_USE}%') AS rounds,
  COUNT(*) FILTER (WHERE run_id NOT LIKE '${CALL_USE}%' AND (input_source IN ('unknown','partial','partial-estimated')
    OR output_source IN ('unknown','partial','partial-estimated'))) AS unreported`;

type TotalsRow = { input: number; output: number; cached: number; rounds: number; unreported: number;
  input_source: AgentUsageCoverage; output_source: AgentUsageCoverage; cached_source: AgentUsageCoverage };

const totals = (row: TotalsRow): UsageTotals =>
  ({ input: Number(row.input), output: Number(row.output), cached_input: Number(row.cached), rounds: Number(row.rounds), unreported_rounds: Number(row.unreported),
    coverage: { input: row.input_source, output: row.output_source, cached_input: row.cached_source } });

/**
 * Each finished round's reported usage, kept once in the Assistant's own table, and what it adds up to. A count the
 * provider did not report is kept as unknown, never as 0: the sums are the reported part, and `unreported_rounds` says
 * how many rounds they leave out.
 */
export class AssistantUsageLedger {
  constructor(private readonly db: DatabaseSync) {}

  /** One finished round's reported usage, kept once. */
  record(actorId: string, usage: RoundUsage): void {
    const value = (field: keyof AssistantTokenUsage["coverage"]) => usage.coverage[field] === "unknown" ? null : usage[field];
    this.db.prepare(`INSERT OR IGNORE INTO assistant_usage(run_id,actor_id,work_id,ended_at,input,output,cached,input_source,output_source,cached_source,fresh)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(usage.run_id, actorId, usage.work_id, usage.ended_at, value("input"), value("output"), value("cached_input"),
        usage.coverage.input, usage.coverage.output, usage.coverage.cached_input, usage.fresh ?? null);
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
  const parts = zonedParts(zone);
  const day = (at: number) => {
    const { year, month, day } = parts(at);
    return Date.UTC(Number(year), Number(month) - 1, Number(day));
  };
  // Search for the date's first instant. Midnight itself can be skipped or repeated.
  const today = day(now.getTime());
  let left = today - 86_400_000, right = now.getTime();
  while (left + 1 < right) {
    const mid = Math.floor((left + right) / 2);
    if (day(mid) < today) left = mid;
    else right = mid;
  }
  return new Date(right).toISOString();
}

export interface UsageStats {
  today(): Promise<AssistantUsage["today"]>;
  forWork(work: StoredWork): Promise<NonNullable<AssistantWorkView["usage"]>>;
}

/** Usage of the Assistant's finished rounds, from the runtime's receipts. */
export function createUsageStats(
  store: Pick<AssistantStore, "usage">,
  ports: AssistantServicePorts,
  actorId: string,
  now: () => Date,
  delegations: Pick<AssistantDelegations, "parentOf">,
): UsageStats {
  const collect = async (workIds?: readonly string[]): Promise<void> => {
    const pending = store.usage.unrecorded(actorId, workIds);
    if (!pending.length) return;
    const host = await ports.host().catch(() => null);
    if (!host) return;
    const adapter = host.adapter(RUNTIME);
    for (const { work_id, session_id, run_id } of pending) {
      const view = await adapter.read({ session_id, run_id }).catch(() => null);
      if (!view || !agentRoundOver(view)) continue;
      const usage = assistantTokenUsage(view.usage), fresh = freshInput(usage, view.frozen.model_context?.prompt_includes_cache, "round");
      store.usage.record(actorId, { work_id, run_id, ended_at: view.ended_at ?? now().toISOString(), ...usage, ...(fresh === undefined ? {} : { fresh }) });
    }
  };

  return {
    async today(): Promise<AssistantUsage["today"]> {
      const since = startOfToday(now(), ports.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone);
      await collect();
      return store.usage.since(actorId, since);
    },

    /** A sub-task shares the total of the work that delegated it, including its other sub-tasks. */
    async forWork(work: StoredWork): Promise<NonNullable<AssistantWorkView["usage"]>> {
      const owner = delegations.parentOf(work) ?? work;
      const ids = store.usage.workIds(actorId, owner);
      await collect(ids);
      const used = store.usage.of(actorId, ids);
      return { ...used, tokens: used.input + used.output };
    },
  };
}

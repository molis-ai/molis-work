import { localDate } from "@molis-ai/molis-work-plugin-sdk";
import type { DatabaseSync } from "node:sqlite";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  OBSERVATION_BUSINESS_SERVICES, OBSERVATION_INTERACTION_STAGES, OBSERVATION_SUMMARY_MAX_GROUPS, OBSERVATION_WORK_STAGES,
  type ObservationCoverageState, type ObservationKnownSum, type ObservationModelSummary, type ObservationOutcome, type ObservationSkillStage,
  type ObservationSummary, type ObservationSummaryGroup, type ObservationSummaryGroupBy, type ObservationSummaryInput, type ObservationSummaryTotals,
  type ObservationWorkStage,
} from "@molis-ai/molis-work-contracts/services/observation";
import { authorizeObservationScope, authorizeObservationUse, coverageProjectFilter, recordsProjectFilter } from "./access.js";
import { observationErrors } from "./errors.js";
import { readStoredSettings, recordingStateOf } from "./management-state.js";
import { rowsAs } from "./queries.js";
import { recordFilters, type ReadActionDeps } from "./read-actions.js";

type Param = string | number;
interface Sql { readonly sql: string; readonly params: readonly Param[] }

const AGENT = "owner_kind = 'service' AND owner_id = 'agent'", GATEWAY = "owner_kind = 'service' AND owner_id = 'gateway'";
/** Only the platform's own writers link: a plugin's record under the same detail name was never stored (`OBSERVATION_LINK_KEYS`). */
const TOOL_CALL = "json_extract(detail, '$.tool_call_id')";
const FACTS = "COALESCE(coalesced_count, 1)";
/** One request handle: the Host's own sight of it and its receipt carry the same number; one with no number is only itself. */
const REQUEST = `COALESCE(run_id, '') || char(31) || COALESCE(json_extract(detail, '$.model_call_id'), json_extract(detail, '$.call_id'), 'record:' || record_id)`;
const MODEL = "json_extract(conditions, '$.model.provider') || '/' || json_extract(conditions, '$.model.model_id')";
const MODEL_FACTS = `${AGENT} AND fact IN ('agent.usage', 'agent.model_request')`;

const STAGES = JSON.stringify(OBSERVATION_WORK_STAGES);
/** `service:stage` for each result a platform service may prove (`OBSERVATION_BUSINESS_SERVICES`). */
const PROVEN = JSON.stringify(Object.entries(OBSERVATION_BUSINESS_SERVICES).flatMap(([service, stages]) => stages.map(stage => `${service}:${stage}`)));
const INTERACTIONS = OBSERVATION_INTERACTION_STAGES.map(stage => `'${stage}'`).join(", ");
const SKILL_STAGES = ["offered", "selected", "rejected_over_limit", "effective"] as const satisfies readonly ObservationSkillStage[];

/** Which group each record of the scope is in; a record can be in several (a round has several prompts) or in none. */
function dimension(by: ObservationSummaryGroupBy, input: ObservationSummaryInput): Sql {
  const of = (expression: string, where = "true"): Sql => ({ sql: `SELECT seq, ${expression} AS grp FROM scoped WHERE ${where}`, params: [] });
  // What the round ran as is on its opening record, which a window may have left outside.
  const round = (expression: string, from = "") => ({ sql: `SELECT DISTINCT s.seq AS seq, ${expression} AS grp FROM scoped s JOIN readable r ON r.run_id = s.run_id
    AND r.owner_kind = 'service' AND r.owner_id = 'agent' AND r.fact = 'agent.run' AND r.stage = 'started'${from}`, params: [] });
  switch (by) {
    case "project": return of("COALESCE(project_id, '')");
    case "day": return of("observation_day(occurred_at)");
    case "entry": return of("entry");
    case "run": return of("run_id", "run_id IS NOT NULL");
    case "provider": return of("provider_id", "provider_id IS NOT NULL");
    case "action": return of("json_array(provider_id, json_extract(detail, '$.action'))", `${GATEWAY} AND fact = 'action.call'`);
    case "role": return round("json_extract(r.detail, '$.role_id')");
    case "prompt": return round("json_extract(p.value, '$.key')", ", json_each(r.conditions, '$.prompts') p");
    case "skill": return { sql: `SELECT DISTINCT s.seq AS seq, json_extract(k.value, '$.id') AS grp FROM scoped s, json_each(s.subjects) k
      WHERE s.owner_kind = 'service' AND s.owner_id = 'agent' AND s.fact = 'agent.skill' AND json_extract(k.value, '$.kind') = 'skill'`, params: [] };
    // A request is under the model its receipt names; without a receipt, the one the Host saw it sent to; without either, under none.
    case "model": return { sql: `SELECT c.seq AS seq, m.model AS grp FROM (SELECT seq, ${REQUEST} AS request FROM scoped WHERE ${MODEL_FACTS}) c
      JOIN (SELECT ${REQUEST} AS request, COALESCE(MAX(CASE WHEN fact = 'agent.usage' THEN ${MODEL} END), MAX(${MODEL})) AS model
        FROM scoped WHERE ${MODEL_FACTS} GROUP BY request) m ON m.request = c.request WHERE m.model IS NOT NULL`, params: [] };
    case "record_set": return { sql: `SELECT DISTINCT s.seq AS seq, json_extract(g.value, '$.id') AS grp FROM json_each(?) g, json_each(g.value, '$.record_ids') r
      JOIN scoped s ON s.record_id = r.value`, params: [JSON.stringify(input.record_sets ?? [])] };
  }
}

type Tally<Key extends string> = Partial<Record<Key, number>>;
const add = <Key extends string>(tally: Tally<Key>, key: Key, n: number) => { tally[key] = (tally[key] ?? 0) + n; };

/** One group's counts while its sections are read. */
class Counts {
  rows = 0; facts = 0;
  readonly tools = { attempts: 0, outcomes: {} as Tally<ObservationOutcome>, linked: 0, no_action: 0, runtime: 0, unlinked: 0, ambiguous: 0 };
  readonly actions = { calls: 0, commands: 0, queries: 0, outcomes: {} as Tally<ObservationOutcome>, commands_succeeded: 0, from_tools: 0 };
  readonly model = { requests: 0, outcomes: {} as Tally<ObservationOutcome>, kinds: { first: 0, retry: 0, fallback: 0, unknown: 0 }, not_sent: 0, model_unknown: 0,
    sums: {} as Tally<SumColumn>, reported: {} as Tally<SumColumn>, cost: [] as { currency: string; amount: number; requests: number }[] };
  readonly skills: Record<ObservationSkillStage, number> = { offered: 0, selected: 0, rejected_over_limit: 0, effective: 0 };
  readonly work: Tally<ObservationWorkStage | "undone_or_reworked" | "completed_then_undone" | "referenced" | "referenced_unconfirmed"> = {};

  totals(): ObservationSummaryTotals {
    const { model, work } = this, n = (key: keyof Counts["work"]) => work[key] ?? 0;
    const sum = (column: SumColumn): ObservationKnownSum => ({ known: model.sums[column] ?? 0, reported: model.reported[column] ?? 0, unknown: model.requests - (model.reported[column] ?? 0) });
    const costed = model.cost.reduce((all, row) => all + row.requests, 0);
    const summary: ObservationModelSummary = {
      requests: model.requests, outcomes: model.outcomes, kinds: model.kinds, not_sent: model.not_sent, model_unknown: model.model_unknown,
      tokens: { input: sum("input"), prompt: sum("prompt"), output: sum("output"), cache_read: sum("cache_read"), cache_write: sum("cache_write") },
      cost: { by_currency: model.cost, unknown: model.requests - costed },
      duration_ms: sum("duration_ms"), ttft_ms: sum("ttft_ms"),
    };
    return {
      records: { rows: this.rows, facts: this.facts }, tools: this.tools, actions: this.actions, model: summary, skills: this.skills,
      work: {
        presented: n("presented"), viewed: n("viewed"), selected: n("selected"), executed: n("executed"), completed: n("completed"), adopted: n("adopted"),
        modified_after_adoption: n("modified_after_adoption"), undone: n("undone"), reworked: n("reworked"), undone_or_reworked: n("undone_or_reworked"),
        completed_then_undone: n("completed_then_undone"), referenced: n("referenced"), referenced_unconfirmed: n("referenced_unconfirmed"),
      },
    };
  }
}

const SUM_COLUMNS = ["input", "prompt", "output", "cache_read", "cache_write", "duration_ms", "ttft_ms"] as const;
type SumColumn = (typeof SUM_COLUMNS)[number];

/** Read every section of the summary for one way of grouping, each in one statement over the same records. */
function countBy(db: DatabaseSync, readable: Sql, scoped: Sql, grouping: Sql, by?: ObservationSummaryGroupBy): Map<string, Counts> {
  const head = `WITH readable AS NOT MATERIALIZED (SELECT * FROM records ${readable.sql ? `WHERE ${readable.sql}` : ""}),
    scoped AS (SELECT * FROM records ${scoped.sql ? `WHERE ${scoped.sql}` : ""}), dim AS (${grouping.sql}),
    counted AS (SELECT scoped.*, dim.grp AS grp FROM scoped JOIN dim ON dim.seq = scoped.seq)`;
  const read = <Row>(sql: string, ...params: Param[]) => rowsAs<Row & { grp: string }>(db.prepare(`${head}${sql}`).all(...readable.params, ...scoped.params, ...grouping.params, ...params));
  const groups = new Map<string, Counts>();
  const of = (grp: string) => { let held = groups.get(grp); if (!held) groups.set(grp, held = new Counts()); return held; };

  for (const row of read<{ n: number; facts: number }>(` SELECT grp, COUNT(*) AS n, SUM(${FACTS}) AS facts FROM counted GROUP BY grp`)) {
    const group = of(row.grp); group.rows = row.n; group.facts = row.facts;
  }

  for (const row of read<{ outcome: ObservationOutcome; operation: string | null; n: number; from_tools: number }>(` SELECT grp, outcome, json_extract(detail, '$.operation') AS operation,
    SUM(${FACTS}) AS n, SUM(CASE WHEN ${TOOL_CALL} IS NULL THEN 0 ELSE ${FACTS} END) AS from_tools
    FROM counted WHERE ${GATEWAY} AND fact = 'action.call' GROUP BY grp, outcome, operation`)) {
    const { actions } = of(row.grp);
    actions.calls += row.n; actions.from_tools += row.from_tools; add(actions.outcomes, row.outcome, row.n);
    if (row.operation === "command") { actions.commands += row.n; if (row.outcome === "succeeded") actions.commands_succeeded += row.n; }
    if (row.operation === "query") actions.queries += row.n;
  }

  // An attempt is joined to what it called by the round and the number of the call, both of which the Host stamped. A number the round used
  // twice names no single attempt, and an attempt that succeeded with no action call in reach is a gap in the evidence: neither is settled by time or name.
  for (const row of read<{ outcome: ObservationOutcome; link: "linked" | "no_action" | "runtime" | "unlinked" | "ambiguous"; n: number }>(`, tool AS (
      SELECT grp, outcome, json_extract(detail, '$.capability_id') IS NOT NULL AS names_action,
        (SELECT COUNT(*) FROM readable r WHERE r.run_id = counted.run_id AND r.owner_kind = 'service' AND r.owner_id = 'agent' AND r.fact = 'agent.tool'
          AND json_extract(r.detail, '$.tool_call_id') = json_extract(counted.detail, '$.tool_call_id')) AS attempts,
        EXISTS (SELECT 1 FROM readable r WHERE r.run_id = counted.run_id AND r.owner_kind = 'service' AND r.owner_id = 'gateway' AND r.fact = 'action.call'
          AND json_extract(r.detail, '$.tool_call_id') = json_extract(counted.detail, '$.tool_call_id')) AS acted
      FROM counted WHERE ${AGENT} AND fact = 'agent.tool')
    SELECT grp, outcome, CASE WHEN attempts > 1 AND (acted OR names_action) THEN 'ambiguous' WHEN acted THEN 'linked' WHEN NOT names_action THEN 'runtime'
      WHEN outcome = 'succeeded' THEN 'unlinked' ELSE 'no_action' END AS link, COUNT(*) AS n FROM tool GROUP BY grp, outcome, link`)) {
    const { tools } = of(row.grp);
    tools.attempts += row.n; tools[row.link] += row.n; add(tools.outcomes, row.outcome, row.n);
  }

  // A request once, whether the Host saw it sent, its receipt came, or both, and however often the receipt was reported. `prompt` adds the cache
  // a provider counts apart; where it does not say how it counts, or what it cached, the whole prompt is unknown.
  const request = `, seen AS (
      SELECT grp, ${REQUEST} AS request, fact = 'agent.usage' AS receipt, outcome, ${MODEL} AS model, json_extract(detail, '$.attempt_kind') AS kind,
        json_extract(detail, '$.input_tokens') AS input, json_extract(detail, '$.output_tokens') AS output, json_extract(detail, '$.cache_read_tokens') AS cache_read,
        json_extract(detail, '$.cache_write_tokens') AS cache_write, json_extract(detail, '$.prompt_includes_cache') AS includes_cache,
        json_extract(detail, '$.cost') AS cost, json_extract(detail, '$.currency') AS currency,
        json_extract(detail, '$.duration_ms') AS duration_ms, json_extract(detail, '$.ttft_ms') AS ttft_ms
      FROM counted WHERE ${MODEL_FACTS}),
    request AS (
      SELECT grp, request, COALESCE(MAX(CASE WHEN receipt THEN outcome END), MAX(outcome)) AS outcome, COALESCE(MAX(CASE WHEN receipt THEN model END), MAX(model)) AS model,
        MAX(kind) AS kind, MAX(input) AS input, MAX(output) AS output, MAX(cache_read) AS cache_read, MAX(cache_write) AS cache_write,
        CASE MAX(includes_cache) WHEN 1 THEN MAX(input) WHEN 0 THEN MAX(input) + MAX(cache_read) + MAX(cache_write) END AS prompt,
        MAX(cost) AS cost, MAX(currency) AS currency, MAX(duration_ms) AS duration_ms, MAX(ttft_ms) AS ttft_ms
      FROM seen GROUP BY grp, request)`;
  type Sums = { [Column in SumColumn as `${Column}_sum` | `${Column}_n`]: number };
  for (const row of read<{ outcome: ObservationOutcome; kind: string | null; no_model: number; n: number } & Sums>(`${request} SELECT grp, outcome, kind, model IS NULL AS no_model, COUNT(*) AS n,
    ${SUM_COLUMNS.map(column => `COALESCE(SUM(${column}), 0) AS ${column}_sum, COUNT(${column}) AS ${column}_n`).join(", ")} FROM request GROUP BY grp, outcome, kind, no_model`)) {
    const { model } = of(row.grp);
    if (row.outcome === "no_action") { model.not_sent += row.n; continue; }
    model.requests += row.n; add(model.outcomes, row.outcome, row.n);
    model.kinds[row.kind === "first" || row.kind === "retry" || row.kind === "fallback" ? row.kind : "unknown"] += row.n;
    if (row.no_model) model.model_unknown += row.n;
    for (const column of SUM_COLUMNS) { add(model.sums, column, row[`${column}_sum`]); add(model.reported, column, row[`${column}_n`]); }
  }
  for (const row of read<{ currency: string; amount: number; n: number }>(`${request} SELECT grp, currency, SUM(cost) AS amount, COUNT(*) AS n FROM request
    WHERE cost IS NOT NULL AND currency IS NOT NULL AND outcome <> 'no_action' GROUP BY grp, currency ORDER BY currency`)) {
    of(row.grp).model.cost.push({ currency: row.currency, amount: row.amount, requests: row.n });
  }

  for (const row of read<{ stage: ObservationSkillStage; n: number }>(` SELECT grp, stage, COUNT(DISTINCT COALESCE(run_id, call_id, record_id) || char(31) || json_extract(k.value, '$.id')) AS n
    FROM counted, json_each(counted.subjects) k WHERE ${AGENT} AND fact = 'agent.skill' AND json_extract(k.value, '$.kind') = 'skill'
      AND stage IN (${SKILL_STAGES.map(stage => `'${stage}'`).join(", ")}) ${by === "skill" ? " AND json_extract(k.value, '$.id') = grp" : ""} GROUP BY grp, stage`)) {
    of(row.grp).skills[row.stage] = row.n;
  }

  // Interactions are whoever saw them; a result is its owner's, so a service that proves nothing of the kind counts nowhere. An attempt that
  // failed is still work that ran. A completion that names another owner's receipt is a reference to that delivery, not one more.
  const proven = (kind: string, id: string, stage: string) => `(${kind} = 'plugin' OR ${kind} = 'service' AND EXISTS (SELECT 1 FROM json_each(?) p WHERE p.value = ${id} || ':' || ${stage}))`;
  const staged = `, staged AS (
      SELECT grp, m.value AS counts_as, record_id, owner_kind, owner_id, project_id, install_id, work_ref, subjects, json_extract(detail, '$.receipt_id') AS receipt,
        json_extract(detail, '$.confirmed_by_owner') AS by_owner, json_extract(detail, '$.confirmed_by_work_ref') AS by_work,
        json_array(owner_kind, owner_id, project_id, install_id, work_ref) AS work
      FROM counted JOIN json_each(?) m ON m.key = counted.stage
      WHERE (outcome = 'succeeded' OR m.value IN ('presented', 'viewed') AND outcome = 'waiting' OR m.value = 'executed' AND outcome = 'failed')
        AND (m.value IN (${INTERACTIONS}) OR ${proven("owner_kind", "owner_id", "m.value")})),
    delivered AS (SELECT * FROM staged WHERE counts_as IN ('executed', 'completed') AND work_ref IS NOT NULL)`;
  for (const row of read<{ executed: number; completed: number; completed_then_undone: number; referenced: number; referenced_unconfirmed: number }>(`${staged}
    SELECT grp, COUNT(DISTINCT CASE WHEN by_owner IS NULL THEN work END) AS executed,
      COUNT(DISTINCT CASE WHEN by_owner IS NULL AND counts_as = 'completed' THEN work END) AS completed,
      COUNT(DISTINCT CASE WHEN by_owner IS NULL AND counts_as = 'completed' AND EXISTS (SELECT 1 FROM readable r WHERE r.work_ref = delivered.work_ref AND r.owner_kind = delivered.owner_kind
        AND r.owner_id = delivered.owner_id AND r.project_id IS delivered.project_id AND r.install_id IS delivered.install_id AND r.stage IN ('undone', 'reworked') AND r.outcome = 'succeeded') THEN work END) AS completed_then_undone,
      COUNT(DISTINCT CASE WHEN by_owner IS NOT NULL AND counts_as = 'completed' THEN work END) AS referenced,
      COUNT(DISTINCT CASE WHEN by_owner IS NOT NULL AND counts_as = 'completed' AND NOT EXISTS (SELECT 1 FROM readable r WHERE r.work_ref = by_work AND r.owner_id = by_owner AND r.stage = 'completed'
        AND r.outcome = 'succeeded' AND json_extract(r.detail, '$.confirmed_by_owner') IS NULL AND ${proven("r.owner_kind", "r.owner_id", "r.stage")}) THEN work END) AS referenced_unconfirmed
    FROM delivered GROUP BY grp`, STAGES, PROVEN, PROVEN)) {
    const { grp, ...counts } = row;
    Object.assign(of(grp).work, counts);
  }
  const item = `CASE WHEN work_ref IS NULL AND receipt IS NULL THEN record_id
    ELSE json_array(work, receipt, json_extract(s.value, '$.kind'), json_extract(s.value, '$.id'), json_extract(s.value, '$.version')) END`;
  for (const row of read<{ counts_as: ObservationWorkStage | "undone_or_reworked"; n: number }>(`${staged}, item AS (
      SELECT grp, counts_as, ${item} AS item FROM staged LEFT JOIN json_each(staged.subjects) s WHERE counts_as NOT IN ('executed', 'completed'))
    SELECT grp, counts_as, COUNT(DISTINCT item) AS n FROM item GROUP BY grp, counts_as
    UNION ALL SELECT grp, 'undone_or_reworked', COUNT(DISTINCT item) FROM item WHERE counts_as IN ('undone', 'reworked') GROUP BY grp`, STAGES, PROVEN)) {
    of(row.grp).work[row.counts_as] = row.n;
  }
  return groups;
}

/** A day in the person's time zone, for SQLite to group by. Quarter hours are remembered: no zone's day begins inside one. */
function dayOf(timeZone: string | undefined): (at: unknown) => string {
  const held = new Map<string, string>();
  return at => {
    const iso = String(at), quarter = `${iso.slice(0, 14)}${Math.floor(Number(iso.slice(14, 16)) / 15)}`;
    let day = held.get(quarter);
    if (day === undefined) held.set(quarter, day = localDate(new Date(iso), timeZone));
    return day;
  };
}

function checkedTimeZone(timeZone: string | undefined): string | undefined {
  if (timeZone === undefined) return undefined;
  try { new Intl.DateTimeFormat("en", { timeZone }); return timeZone; }
  catch { throw observationErrors.invalid_query("Unknown time zone", { key: "workbench.observation.error.time-invalid", args: { value: timeZone } }); }
}

/**
 * `observation.records.summarize` (63-1): the one place work records are counted. The records are exactly those `records.query` would return for
 * the same filters and caller; what a count cannot be sure of is its own number, never zero and never added to the nearest match.
 */
export async function handleRecordsSummarize(deps: ReadActionDeps, caller: ActionCallContext, input: ObservationSummaryInput): Promise<ObservationSummary> {
  const stored = deps.writer.withDatabaseForAction(db => {
    const settings = readStoredSettings(db);
    authorizeObservationUse(caller, input.use, settings);
    return settings;
  });
  const timeZone = checkedTimeZone(input.time_zone);
  const scope = await authorizeObservationScope(deps.env, caller, input), projects = recordsProjectFilter(scope), coverage = coverageProjectFilter(scope);
  const sets = input.group_by === "record_set" ? { record_ids: [...new Set((input.record_sets ?? []).flatMap(set => set.record_ids))] } : {};
  const filters = recordFilters({ ...input, ...sets }, projects, input.include_simulated === true);
  return deps.writer.withDatabaseForAction(db => {
    const scoped: Sql = { sql: filters.where.join(" AND "), params: filters.params };
    const totals = countBy(db, projects, scoped, { sql: "SELECT seq, '' AS grp FROM scoped", params: [] }).get("") ?? new Counts();
    let groups: ObservationSummaryGroup[] = [];
    if (input.group_by) {
      if (input.group_by === "day") db.function("observation_day", { deterministic: true }, dayOf(timeZone));
      const found = [...countBy(db, projects, scoped, dimension(input.group_by, input), input.group_by)].filter(([key]) => typeof key === "string");
      groups = found.sort(([a, one], [b, other]) => input.group_by === "day" ? (a < b ? 1 : -1) : other.facts - one.facts || (a < b ? -1 : 1)).map(([key, counts]) => {
        if (input.group_by !== "action") return { key, ...counts.totals() };
        const [provider_id, action] = JSON.parse(key) as [string | null, string | null];
        return { key: action ?? "", ...(provider_id === null ? {} : { provider_id }), ...counts.totals() };
      });
    }
    const where = [...(coverage.sql ? [coverage.sql] : []), ...(filters.since === undefined ? [] : ["ended_at >= ?"]), ...(filters.until === undefined ? [] : ["started_at <= ?"])];
    const gaps = rowsAs<{ state: ObservationCoverageState; reason: string; count: number; stretches: number }>(db.prepare(`SELECT state, reason, SUM(count) AS count, COUNT(*) AS stretches FROM coverage_gaps
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""} GROUP BY state, reason ORDER BY state, reason`)
      .all(...coverage.params, ...(filters.since === undefined ? [] : [filters.since]), ...(filters.until === undefined ? [] : [filters.until])));
    const shown = input.group_by === "record_set" ? groups : groups.slice(0, OBSERVATION_SUMMARY_MAX_GROUPS);
    return {
      totals: totals.totals(), groups: shown, groups_omitted: groups.length - shown.length,
      gaps: gaps.map(gap => ({ ...gap })), recording: recordingStateOf(db, stored, projects),
    };
  });
}

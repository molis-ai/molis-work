import { localDate } from "@molis-ai/molis-work-plugin-sdk";
import { CONNECTOR_MCP_PROVIDER_PREFIX } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { DatabaseSync } from "node:sqlite";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  OBSERVATION_BUSINESS_SERVICES, OBSERVATION_INTERACTION_STAGES, OBSERVATION_SUMMARY_MAX_GROUPS, OBSERVATION_WORK_STAGES,
  type ObservationCoverageState, type ObservationKnownSum, type ObservationModelBilling, type ObservationModelSummary, type ObservationOutcome, type ObservationSkillStage,
  type ObservationSummary, type ObservationSummaryGroup, type ObservationSummaryGroupBy, type ObservationSummaryInput, type ObservationSummaryTotals,
  type ObservationWorkStage,
} from "@molis-ai/molis-work-contracts/services/observation";
import { authorizeObservationScope, authorizeObservationUse, coverageScopeFilter, expiryScopeFilter, recordsScopeFilter } from "./access.js";
import { readStoredSettings, recordingStateOf } from "./management-state.js";
import { observationErrors, rowsAs } from "./queries.js";
import { recordFilters, SIMULATED_SOURCE_CLASSES, type ReadActionDeps } from "./read-actions.js";
import { UNRECORDED_PROVIDERS } from "./records.js";

type Param = string | number;
interface Sql { readonly sql: string; readonly params: readonly Param[] }

const AGENT = "owner_kind = 'service' AND owner_id = 'agent'", GATEWAY = "owner_kind = 'service' AND owner_id = 'gateway'";
/** Only the platform's own writers link: a plugin's record under the same detail name was never stored (`OBSERVATION_LINK_KEYS`). */
const TOOL_CALL = "json_extract(detail, '$.tool_call_id')";
const FACTS = "COALESCE(coalesced_count, 1)";
/** One request handle: the Host's own sight of it and its receipt carry the same number; one with no number is only itself. */
const REQUEST = `json_array(project_id, source_class, run_id, COALESCE(json_extract(detail, '$.model_call_id'), json_extract(detail, '$.call_id'), 'record:' || record_id))`;
const MODEL = "json_extract(conditions, '$.model.provider') || '/' || json_extract(conditions, '$.model.model_id')";
/**
 * Where a record's work happened: real work, one replay, or trials, demonstrations and self-checks as a kind each. What is taken back or confirmed
 * in one says nothing about a delivery in another (63.md, OCL-13).
 */
const REALM = `CASE WHEN source_class IN (${SIMULATED_SOURCE_CLASSES.map(source => `'${source}'`).join(", ")}) THEN source_class || ':' || COALESCE(json_extract(detail, '$.evaluation_replay_id'), '') ELSE '' END`;
/** A piece of work: one owner's number for it, in one installation and one project. The same number anywhere else is other work; doing it over, a replay included, is not. */
const WORK = "json_array(owner_kind, owner_id, project_id, install_id, work_ref)";
const MODEL_FACTS = `${AGENT} AND fact IN ('agent.usage', 'agent.model_request')`;

// Model calls have the calling installation on the trusted envelope. Unattributed requests stay in a separate row.
const PLUGIN = `CASE WHEN ${MODEL_FACTS} THEN COALESCE(install_id, '') WHEN owner_kind = 'plugin' THEN owner_id ELSE json_extract(conditions, '$.plugin.id') END`;

const STAGES = JSON.stringify(OBSERVATION_WORK_STAGES);
/** `service:stage` for each result a platform service may prove (`OBSERVATION_BUSINESS_SERVICES`). */
const PROVEN = JSON.stringify(Object.entries(OBSERVATION_BUSINESS_SERVICES).flatMap(([service, stages]) => stages.map(stage => `${service}:${stage}`)));
const INTERACTIONS = OBSERVATION_INTERACTION_STAGES.map(stage => `'${stage}'`).join(", ");
const SKILL_STAGES = ["offered", "selected", "rejected_over_limit", "effective"] as const satisfies readonly ObservationSkillStage[];

/** Which group each record of the scope is in; a record can be in several (a round has several prompts) or in none. */
function dimension(by: ObservationSummaryGroupBy, input: ObservationSummaryInput): Sql {
  const of = (expression: string, where = "true"): Sql => ({ sql: `SELECT seq, ${expression} AS grp FROM scoped WHERE ${where}`, params: [] });
  // What the round ran as is on its opening record, which a window may have left outside.
  const round = (expression: string, from = "") => ({ sql: `SELECT DISTINCT s.seq AS seq, ${expression} AS grp FROM scoped s JOIN readable r ON r.run_id = s.run_id AND r.project_id IS s.project_id AND r.source_class = s.source_class
    AND r.owner_kind = 'service' AND r.owner_id = 'agent' AND r.fact = 'agent.run' AND r.stage = 'started'${from}`, params: [] });
  switch (by) {
    case "project": return of("COALESCE(project_id, '')");
    case "day": return { sql: `SELECT seq, observation_day(occurred_at) AS grp FROM scoped WHERE NOT (${MODEL_FACTS})
      UNION ALL SELECT seq, observation_day(MIN(occurred_at) OVER (PARTITION BY ${REQUEST})) AS grp FROM scoped WHERE ${MODEL_FACTS}`, params: [] };
    case "entry": return of("entry");
    case "run": return of("run_id", "run_id IS NOT NULL");
    case "plugin": return of(PLUGIN, `${PLUGIN} IS NOT NULL`);
    case "mcp": return { sql: `SELECT seq, CASE WHEN instr(provider_id, ?) = 1 THEN provider_id ELSE actor_id END AS grp
      FROM scoped WHERE ${GATEWAY} AND fact = 'action.call' AND (entry = 'mcp' OR instr(provider_id, ?) = 1)`,
      params: [CONNECTOR_MCP_PROVIDER_PREFIX, CONNECTOR_MCP_PROVIDER_PREFIX] };
    case "provider": return of("provider_id", "provider_id IS NOT NULL");
    case "action": return of("json_array(provider_id, json_extract(detail, '$.action'))", `${GATEWAY} AND fact = 'action.call'`);
    case "role": return round("json_extract(r.detail, '$.role_id')");
    case "prompt": return { sql: `${round("json_extract(p.value, '$.key')", ", json_each(r.conditions, '$.prompts') p").sql}
      UNION SELECT seq, json_extract(detail, '$.prompt_id') AS grp FROM scoped WHERE ${AGENT} AND fact = 'agent.usage' AND stage = 'inference'`, params: [] };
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

/** One group's accumulated counts while its sections are read. */
interface Counts {
  rows: number;
  facts: number;
  starts: number;
  readonly tools: { attempts: number; outcomes: Tally<ObservationOutcome>; linked: number; no_action: number; runtime: number; unlinked: number; ambiguous: number };
  readonly actions: { calls: number; commands: number; queries: number; outcomes: Tally<ObservationOutcome>; commands_succeeded: number; from_tools: number };
  readonly model: {
    requests: number; outcomes: Tally<ObservationOutcome>; kinds: { first: number; retry: number; fallback: number; unknown: number };
    not_sent: number; inference: number; model_unknown: number; requests_without_usage: number;
    sums: Tally<SumColumn>; given: Tally<SumColumn>; estimated: Tally<SumColumn>;
    cost: { currency: string; amount: number; requests: number; estimated: number; estimated_amount: number }[];
    local: number; saving: { currency: string; amount: number; requests: number }[]; saving_unpriced: number;
  };
  readonly skills: Record<ObservationSkillStage, number>;
  readonly work: Tally<ObservationWorkStage | "undone_or_reworked" | "completed_then_undone" | "referenced" | "referenced_unconfirmed">;
}

const createCounts = (): Counts => ({
  rows: 0, facts: 0, starts: 0,
  tools: { attempts: 0, outcomes: {}, linked: 0, no_action: 0, runtime: 0, unlinked: 0, ambiguous: 0 },
  actions: { calls: 0, commands: 0, queries: 0, outcomes: {}, commands_succeeded: 0, from_tools: 0 },
  model: {
    requests: 0, outcomes: {}, kinds: { first: 0, retry: 0, fallback: 0, unknown: 0 }, not_sent: 0, inference: 0, model_unknown: 0, requests_without_usage: 0,
    sums: {}, given: {}, estimated: {}, cost: [], local: 0, saving: [], saving_unpriced: 0,
  },
  skills: { offered: 0, selected: 0, rejected_over_limit: 0, effective: 0 },
  work: {},
});

function countsToTotals(counts: Counts): ObservationSummaryTotals {
  const { model, work } = counts, n = (key: keyof Counts["work"]) => work[key] ?? 0;
  const sum = (column: SumColumn): ObservationKnownSum => {
    const given = model.given[column] ?? 0, estimated = model.estimated[column] ?? 0;
    return { known: model.sums[column] ?? 0, reported: given - estimated, estimated, unknown: model.requests - given };
  };
  const costed = model.cost.reduce((all, row) => all + row.requests, 0);
  const summary: ObservationModelSummary = {
    requests: model.requests, requests_without_usage: model.requests_without_usage, outcomes: model.outcomes, kinds: model.kinds, not_sent: model.not_sent, inference: model.inference, model_unknown: model.model_unknown,
    tokens: { input: sum("input"), prompt: sum("prompt"), ordinary: sum("ordinary"),
      matched_prompt: sum("matched_prompt"), matched_read: sum("matched_read"), output: sum("output"), cache_read: sum("cache_read"), cache_write: sum("cache_write") },
    cost: { by_currency: model.cost, unknown: model.requests - costed - model.local, local: model.local },
    cache_saving: { by_currency: model.saving, unpriced: model.saving_unpriced },
    duration_ms: sum("duration_ms"), ttft_ms: sum("ttft_ms"),
  };
  return {
    records: { rows: counts.rows, facts: counts.facts }, tools: counts.tools, actions: counts.actions, model: summary, skills: counts.skills,
    work: {
      presented: n("presented"), viewed: n("viewed"), selected: n("selected"), executed: n("executed"), completed: n("completed"), adopted: n("adopted"),
      modified_after_adoption: n("modified_after_adoption"), undone: n("undone"), reworked: n("reworked"), undone_or_reworked: n("undone_or_reworked"),
      completed_then_undone: n("completed_then_undone"), referenced: n("referenced"), referenced_unconfirmed: n("referenced_unconfirmed"),
    },
  };
}

const TOKENS = ["input", "output", "cache_read", "cache_write"] as const;
const COLUMNS = [...TOKENS, "ordinary", "prompt", "matched_prompt", "matched_read", "duration_ms", "ttft_ms"] as const;
type SumColumn = typeof COLUMNS[number];

/** Only an estimate used to compute this column makes it estimated. A provider may report its total yet estimate the hit count. */
function estimated(column: SumColumn): string {
  switch (column) {
    case "prompt": case "matched_prompt": return "input_estimated OR (includes_cache = 0 AND (cache_read_estimated OR cache_write_estimated))";
    case "ordinary": return "input_estimated OR (includes_cache = 1 AND cache_read_estimated)";
    case "matched_read": return "cache_read_estimated";
    case "duration_ms": case "ttft_ms": return "0";
    default: return `${column}_estimated`;
  }
}

/** Read every section of the summary for one way of grouping, each in one statement over the same records. */
function countBy(db: DatabaseSync, readable: Sql, scoped: Sql, grouping: Sql, by?: ObservationSummaryGroupBy): Map<string, Counts> {
  const head = `WITH readable AS NOT MATERIALIZED (SELECT * FROM records ${readable.sql ? `WHERE ${readable.sql}` : ""}),
    scoped AS (SELECT * FROM records ${scoped.sql ? `WHERE ${scoped.sql}` : ""}), dim AS (${grouping.sql}),
    counted AS (SELECT scoped.*, dim.grp AS grp FROM scoped JOIN dim ON dim.seq = scoped.seq)`;
  const read = <Row>(sql: string, ...params: Param[]) => rowsAs<Row & { grp: string }>(db.prepare(`${head}${sql}`).all(...readable.params, ...scoped.params, ...grouping.params, ...params));
  const groups = new Map<string, Counts>();
  const of = (grp: string) => { let held = groups.get(grp); if (!held) groups.set(grp, held = createCounts()); return held; };

  for (const row of read<{ n: number; facts: number }>(` SELECT grp, COUNT(*) AS n, SUM(${FACTS}) AS facts FROM counted GROUP BY grp`)) {
    const group = of(row.grp); group.rows = row.n; group.facts = row.facts;
  }

  if (by === "role" || by === "prompt") {
    for (const row of read<{ n: number }>(` SELECT grp, COUNT(DISTINCT json_array(project_id, source_class, run_id)) AS n FROM counted
      WHERE ${AGENT} AND run_id IS NOT NULL AND ((fact = 'agent.run' AND stage = 'started') OR (fact = 'agent.usage' AND stage = 'inference')) GROUP BY grp`)) {
      of(row.grp).starts = row.n;
    }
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
  // twice names no single attempt, and an attempt that succeeded, or was sent and left unknown, with no action call in reach is a gap in the evidence: neither is
  // settled by time or name. A call the exit keeps no record of by rule is not looked for.
  // Both sides are gathered once and joined, so a store of any size is read through, not searched again for every attempt.
  for (const row of read<{ outcome: ObservationOutcome; link: "linked" | "no_action" | "runtime" | "unlinked" | "ambiguous"; n: number }>(`, tool AS (
      SELECT grp, outcome, run_id, ${TOOL_CALL} AS tool_call, (json_extract(detail, '$.capability_id') IS NOT NULL OR json_extract(detail, '$.calls_action') IS 1)
        AND COALESCE(json_extract(detail, '$.provider_id'), '') NOT IN (${UNRECORDED_PROVIDERS.map(id => `'${id}'`).join(", ")}) AS names_action,
        COALESCE(json_extract(detail, '$.failure_class'), '') = 'outcome_unknown' AS sent FROM counted WHERE ${AGENT} AND fact = 'agent.tool'),
    link AS MATERIALIZED (
      SELECT run_id, ${TOOL_CALL} AS tool_call, SUM(${AGENT} AND fact = 'agent.tool') AS attempts, SUM(${GATEWAY} AND fact = 'action.call') AS acted
      FROM readable WHERE owner_kind = 'service' AND fact IN ('agent.tool', 'action.call') AND run_id IS NOT NULL AND ${TOOL_CALL} IS NOT NULL GROUP BY run_id, tool_call)
    SELECT grp, outcome, CASE WHEN link.attempts > 1 AND (link.acted > 0 OR names_action) THEN 'ambiguous' WHEN link.acted > 0 THEN 'linked' WHEN NOT names_action THEN 'runtime'
      WHEN outcome = 'succeeded' OR sent THEN 'unlinked' ELSE 'no_action' END AS link, COUNT(*) AS n
    FROM tool LEFT JOIN link ON link.run_id = tool.run_id AND link.tool_call = tool.tool_call GROUP BY grp, outcome, 3`)) {
    const { tools } = of(row.grp);
    tools.attempts += row.n; tools[row.link] += row.n; add(tools.outcomes, row.outcome, row.n);
  }

  // A request once, whether the Host saw it sent, its receipt came, or both, and however often the receipt was reported. `prompt` adds the cache
  // a provider counts apart; where it does not say how it counts, or what it cached, the whole prompt is unknown.
  const request = `, seen AS (
      SELECT grp, ${REQUEST} AS request, fact = 'agent.usage' AS receipt, stage = 'inference' AS inference, outcome, ${MODEL} AS model, json_extract(detail, '$.attempt_kind') AS kind,
        ${TOKENS.map(token => `json_extract(detail, '$.${token}_tokens') AS ${token}, COALESCE(json_extract(detail, '$.${token}_tokens_source') = 'estimated', 0) AS ${token}_estimated`).join(", ")},
        json_extract(detail, '$.prompt_includes_cache') AS includes_cache, json_extract(detail, '$.cost') AS cost, json_extract(detail, '$.currency') AS currency,
        COALESCE(json_extract(detail, '$.cost_source') = 'estimated', 0) AS cost_estimated,
        json_extract(detail, '$.duration_ms') AS duration_ms, json_extract(detail, '$.ttft_ms') AS ttft_ms
      FROM counted WHERE ${MODEL_FACTS}),
    merged AS (
      SELECT grp, request, MAX(inference) AS inference, COALESCE(MAX(CASE WHEN receipt THEN outcome END), MAX(outcome)) AS outcome, COALESCE(MAX(CASE WHEN receipt THEN model END), MAX(model)) AS model,
        MAX(kind) AS kind, ${TOKENS.map(token => `MAX(${token}) AS ${token}, MAX(${token}_estimated) AS ${token}_estimated`).join(", ")}, MAX(cost_estimated) AS cost_estimated,
        MAX(includes_cache) AS includes_cache,
        CASE MAX(includes_cache) WHEN 0 THEN MAX(input) WHEN 1 THEN CASE WHEN MAX(input) >= MAX(cache_read) THEN MAX(input) - MAX(cache_read) END END AS ordinary,
        CASE MAX(includes_cache) WHEN 1 THEN MAX(input) WHEN 0 THEN MAX(input) + MAX(cache_read) + MAX(cache_write) END AS prompt,
        MAX(cost) AS cost, MAX(currency) AS currency, MAX(duration_ms) AS duration_ms, MAX(ttft_ms) AS ttft_ms
      FROM seen GROUP BY grp, request),
    request AS (SELECT *, CASE WHEN cache_read BETWEEN 0 AND prompt THEN prompt END AS matched_prompt,
      CASE WHEN cache_read BETWEEN 0 AND prompt THEN cache_read END AS matched_read FROM merged)`;
  type Sums = { [Column in SumColumn as `${Column}_sum` | `${Column}_n` | `${Column}_e`]: number };
  for (const row of read<{ outcome: ObservationOutcome; kind: string | null; no_model: number; n: number; local: number; inference: number; incomplete: number } & Sums>(`${request} SELECT grp, outcome, kind, model IS NULL AS no_model, COUNT(*) AS n, COALESCE(SUM(inference), 0) AS inference,
    COUNT(*) FILTER (WHERE prompt IS NULL OR output IS NULL) AS incomplete,
    SUM(CASE WHEN cost IS NULL AND observation_billing(model) = 'local' THEN 1 ELSE 0 END) AS local,
    ${COLUMNS.map(column => `COALESCE(SUM(${column}), 0) AS ${column}_sum, COUNT(${column}) AS ${column}_n, SUM(CASE WHEN ${column} IS NOT NULL AND (${estimated(column)}) THEN 1 ELSE 0 END) AS ${column}_e`).join(", ")} FROM request GROUP BY grp, outcome, kind, no_model`)) {
    const { model } = of(row.grp);
    if (row.outcome === "no_action") { model.not_sent += row.n; continue; }
    model.requests_without_usage += row.incomplete;
    model.requests += row.n; add(model.outcomes, row.outcome, row.n);
    model.kinds[row.kind === "first" || row.kind === "retry" || row.kind === "fallback" ? row.kind : "unknown"] += row.n;
    if (row.no_model) model.model_unknown += row.n;
    model.local += row.local; model.inference += row.inference;
    for (const column of COLUMNS) { add(model.sums, column, row[`${column}_sum`]); add(model.given, column, row[`${column}_n`]); add(model.estimated, column, row[`${column}_e`]); }
  }
  for (const row of read<{ currency: string; amount: number; n: number; estimated: number; estimated_amount: number }>(`${request} SELECT grp, currency, SUM(cost) AS amount, COUNT(*) AS n, SUM(cost_estimated) AS estimated, SUM(CASE WHEN cost_estimated THEN cost ELSE 0 END) AS estimated_amount FROM request
    WHERE cost IS NOT NULL AND currency IS NOT NULL AND outcome <> 'no_action' GROUP BY grp, currency ORDER BY currency`)) {
    of(row.grp).model.cost.push({ currency: row.currency, amount: row.amount, requests: row.n, estimated: row.estimated, estimated_amount: row.estimated_amount });
  }
  // What the cache saved is read at each model's price in the settings now (75-A); a model with no single price saves an unknown amount.
  for (const row of read<{ billing: ObservationModelBilling["kind"]; currency: string | null; amount: number | null; n: number }>(`${request}, billed AS (
      SELECT grp, observation_billing(model) AS billing, observation_saving_currency(model) AS currency, observation_saving(model, cache_read, cache_write) AS amount
      FROM request WHERE outcome <> 'no_action' AND (COALESCE(cache_read, 0) > 0 OR COALESCE(cache_write, 0) > 0))
    SELECT grp, billing, currency, SUM(amount) AS amount, COUNT(*) AS n FROM billed GROUP BY grp, billing, currency, billed.amount IS NULL ORDER BY currency`)) {
    const { model } = of(row.grp);
    if (row.billing === "priced" && row.currency !== null && row.amount !== null) model.saving.push({ currency: row.currency, amount: row.amount, requests: row.n });
    else if (row.billing !== "local") model.saving_unpriced += row.n;
  }

  for (const row of read<{ stage: ObservationSkillStage; n: number }>(` SELECT grp, stage, COUNT(DISTINCT json_array(project_id, source_class, COALESCE(run_id, call_id, record_id), json_extract(k.value, '$.id'))) AS n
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
        ${WORK} AS work, ${REALM} AS realm
      FROM counted JOIN json_each(?) m ON m.key = counted.stage
      WHERE (outcome = 'succeeded' OR m.value IN ('presented', 'viewed') AND outcome = 'waiting' OR m.value = 'executed' AND outcome = 'failed')
        AND (m.value IN (${INTERACTIONS}) OR ${proven("owner_kind", "owner_id", "m.value")}))`;
  // Whether a delivery was taken back, or a reference's delivery confirmed, is asked of everything in reach: it may have happened outside the window,
  // though only in the same project and never in a replay of the work.
  for (const row of read<{ executed: number; completed: number; completed_then_undone: number; referenced: number; referenced_unconfirmed: number }>(`${staged},
    delivered AS (SELECT * FROM staged WHERE counts_as IN ('executed', 'completed') AND work_ref IS NOT NULL),
    undone AS MATERIALIZED (SELECT DISTINCT ${WORK} AS work, ${REALM} AS realm FROM readable WHERE stage IN ('undone', 'reworked') AND outcome = 'succeeded' AND work_ref IS NOT NULL),
    receipt AS MATERIALIZED (SELECT DISTINCT json_array(project_id, ${REALM}, owner_id, work_ref) AS delivery FROM readable WHERE stage = 'completed' AND outcome = 'succeeded' AND work_ref IS NOT NULL
      AND json_extract(detail, '$.confirmed_by_owner') IS NULL AND ${proven("owner_kind", "owner_id", "stage")})
    SELECT grp, COUNT(DISTINCT CASE WHEN by_owner IS NULL THEN work END) AS executed,
      COUNT(DISTINCT CASE WHEN by_owner IS NULL AND counts_as = 'completed' THEN work END) AS completed,
      COUNT(DISTINCT CASE WHEN by_owner IS NULL AND counts_as = 'completed' AND (work, realm) IN (SELECT work, realm FROM undone) THEN work END) AS completed_then_undone,
      COUNT(DISTINCT CASE WHEN by_owner IS NOT NULL AND counts_as = 'completed' THEN work END) AS referenced,
      COUNT(DISTINCT CASE WHEN by_owner IS NOT NULL AND counts_as = 'completed' AND json_array(project_id, realm, by_owner, by_work) NOT IN (SELECT delivery FROM receipt) THEN work END) AS referenced_unconfirmed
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

/**
 * How each model is billed, for SQLite to read per request (75-A): one answer per model name from the Host's one price table, asked once per
 * summary. A request's model is `protocol/model_id` (`MODEL`); without the Host's table every model is `unknown`, never free and never priced.
 */
function registerBilling(db: DatabaseSync, lookup: ((target: { protocol: string; model: string }) => ObservationModelBilling) | undefined): void {
  const held = new Map<string, ObservationModelBilling>();
  const billingOf = (model: unknown): ObservationModelBilling => {
    if (typeof model !== "string" || !lookup) return { kind: "unknown" };
    let answer = held.get(model);
    if (answer === undefined) {
      const slash = model.indexOf("/");
      try { answer = slash < 0 ? { kind: "unknown" } : lookup({ protocol: model.slice(0, slash), model: model.slice(slash + 1) }); }
      catch { answer = { kind: "unknown" }; }
      held.set(model, answer);
    }
    return answer;
  };
  db.function("observation_billing", { deterministic: true }, model => billingOf(model).kind);
  db.function("observation_saving_currency", { deterministic: true }, model => { const billing = billingOf(model); return billing.kind === "priced" ? billing.price.currency : null; });
  db.function("observation_saving", { deterministic: true }, (model, read, write) => {
    const billing = billingOf(model);
    if (billing.kind !== "priced") return null;
    const { input, cache_read = input, cache_write = input } = billing.price;
    if ((read === null && cache_read !== input) || (write === null && cache_write !== input)) return null;
    return ((Number(read ?? 0) * (input - cache_read)) + (Number(write ?? 0) * (input - cache_write))) / 1_000_000;
  });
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
  try { new Intl.DateTimeFormat(undefined, { timeZone }); return timeZone; }
  catch { throw observationErrors.invalid_query("Unknown time zone", { key: "workbench.observation.error.time-invalid", args: { value: timeZone } }); }
}

/**
 * `observation.records.summarize` (63-1): the one place work records are counted. The records are exactly those `records.query` would return for
 * the same filters and caller; what a count cannot be sure of is its own number, never zero and never added to the nearest match.
 */
export async function handleRecordsSummarize(deps: ReadActionDeps, caller: ActionCallContext, input: ObservationSummaryInput): Promise<ObservationSummary> {
  deps.writer.withDatabaseForAction(db => authorizeObservationUse(caller, input.use, readStoredSettings(db)));
  if ((input.record_sets !== undefined) !== (input.group_by === "record_set") || (input.record_sets !== undefined && input.record_ids !== undefined)) {
    throw observationErrors.invalid_query("record_sets goes with group_by: \"record_set\" and replaces record_ids", { key: "common.error.invalid" });
  }
  const timeZone = checkedTimeZone(input.time_zone);
  const scope = await authorizeObservationScope(deps.env, caller, input), projects = recordsScopeFilter(scope), coverage = coverageScopeFilter(scope);
  const sets = input.group_by === "record_set" ? { record_ids: [...new Set((input.record_sets ?? []).flatMap(set => set.record_ids))] } : {};
  const filters = recordFilters({ ...input, ...sets }, projects, input.include_simulated === true);
  // The person's prices as they stand now, read once and outside the borrow: the price table is the Host's, not this store's.
  let billing: ReturnType<NonNullable<ReadActionDeps["env"]["modelBilling"]>>;
  try { billing = deps.env.modelBilling?.(); } catch { billing = undefined; }
  return deps.writer.withDatabaseForAction(db => {
    // Consent can be withdrawn while the catalog resolves which projects are still readable.
    const stored = readStoredSettings(db);
    authorizeObservationUse(caller, input.use, stored);
    registerBilling(db, billing);
    const scoped: Sql = { sql: filters.where.join(" AND "), params: filters.params };
    const totals = countBy(db, projects, scoped, { sql: "SELECT seq, '' AS grp FROM scoped", params: [] }).get("") ?? createCounts();
    let groups: ObservationSummaryGroup[] = [];
    if (input.group_by) {
      if (input.group_by === "day") db.function("observation_day", { deterministic: true }, dayOf(timeZone));
      const found = [...countBy(db, projects, scoped, dimension(input.group_by, input), input.group_by)].filter(([key]) => typeof key === "string");
      groups = found.sort(([a, one], [b, other]) => input.group_by === "day" ? (a < b ? 1 : -1) : other.facts - one.facts || (a < b ? -1 : 1)).map(([key, counts]) => {
        if (input.group_by === "prompt" || input.group_by === "role") return { key, starts: counts.starts, ...countsToTotals(counts) };
        if (input.group_by !== "action") return { key, ...countsToTotals(counts) };
        const [provider_id, action] = JSON.parse(key) as [string | null, string | null];
        return { key: action ?? "", ...(provider_id === null ? {} : { provider_id }), ...countsToTotals(counts) };
      });
    }
    const where = [...(coverage.sql ? [coverage.sql] : []), ...(filters.since === undefined ? [] : ["ended_at >= ?"]), ...(filters.until === undefined ? [] : ["started_at <= ?"])];
    const gaps = rowsAs<{ state: ObservationCoverageState; reason: string; count: number; stretches: number }>(db.prepare(`SELECT state, reason, SUM(count) AS count, COUNT(*) AS stretches FROM coverage_gaps
      ${where.length ? `WHERE ${where.join(" AND ")}` : ""} GROUP BY state, reason ORDER BY state, reason`)
      .all(...coverage.params, ...(filters.since === undefined ? [] : [filters.since]), ...(filters.until === undefined ? [] : [filters.until])));
    const shown = input.group_by === "record_set" ? groups : groups.slice(0, OBSERVATION_SUMMARY_MAX_GROUPS);
    return {
      totals: countsToTotals(totals), groups: shown, groups_omitted: groups.length - shown.length,
      gaps: gaps.map(gap => ({ ...gap })), recording: recordingStateOf(db, stored, projects, expiryScopeFilter(scope)),
    };
  });
}

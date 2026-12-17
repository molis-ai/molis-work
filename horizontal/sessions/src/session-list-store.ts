import type { DatabaseSync } from "node:sqlite";
import type { ExternalSessionListInput } from "@molis-ai/molis-work-contracts/services/sessions";
import type { SessionProjectSnapshot } from "./ports.js";
import { parseSessionRow } from "./store.js";

/** Runtime bindings are advisory. A native id seen at two local locations cannot identify either session. */
const attribution = `
  catalog_project_ids(id) AS (SELECT value FROM json_each($projects)),
  bindings AS MATERIALIZED (
    SELECT value->>'stable_work_context_id' AS native_id, value->>'runtime_id' AS runtime_id,
      value->>'project_id' AS project_id, value->>'updated_at' AS updated_at, key AS ordinal
    FROM json_each($bindings) WHERE value->>'project_id' IN catalog_project_ids
  ),
  attributed AS (
    SELECT s.*, CASE WHEN a.decision = 'project' THEN (SELECT id FROM catalog_project_ids WHERE id = a.project_id)
      WHEN a.decision = 'leave_unfiled' THEN NULL
      WHEN d.derived_state = 'automatic' THEN (SELECT id FROM catalog_project_ids WHERE id = d.derived_project_id) END AS filed,
      CASE WHEN COALESCE(a.decision, 'clear') = 'clear' AND COALESCE(d.derived_state, '') <> 'ambiguous'
        AND s.location_key GLOB 'local:*' THEN (
        SELECT b.project_id FROM bindings b WHERE b.native_id = s.native_id
          AND (b.runtime_id = s.entry_id OR b.runtime_id IN (SELECT value FROM json_each(s.seen_via)))
          AND NOT EXISTS (SELECT 1 FROM external_sessions other WHERE other.entry_id = s.entry_id
            AND other.native_id = s.native_id AND other.gone_at IS NULL AND other.location_key GLOB 'local:*'
            AND other.location_key <> s.location_key)
        ORDER BY b.updated_at DESC, b.ordinal LIMIT 1
      ) END AS binding_project
    FROM external_sessions s LEFT JOIN session_attributions a USING (session_key)
      LEFT JOIN session_directories d USING (directory_key)
    WHERE s.gone_at IS NULL
  )`;

function attributionParams(snapshot: SessionProjectSnapshot) {
  return { $projects: JSON.stringify(snapshot.projects.map(project => project.project_id)),
    $bindings: JSON.stringify(snapshot.bindings.map(({ stable_work_context_id, runtime_id, project_id, updated_at }) =>
      ({ stable_work_context_id, runtime_id, project_id, updated_at }))) };
}

/** Refresh the scope summary's cached reported ids after a catalog change, without loading session bodies. */
export function refreshReportedProjects(db: DatabaseSync, snapshot: SessionProjectSnapshot): void {
  db.prepare(`WITH ${attribution}, reported AS MATERIALIZED (
      SELECT session_key, CASE WHEN filed IS NULL THEN binding_project END AS id FROM attributed)
    UPDATE external_sessions SET reported_project_id = r.id FROM reported r
    WHERE external_sessions.session_key = r.session_key AND reported_project_id IS NOT r.id`).run(attributionParams(snapshot));
}

export interface AllowedListSource {
  entry: string;
  location: string;
  allDirectories: boolean;
  matchesTool: boolean;
}

export function readSessionPage(db: DatabaseSync, snapshot: SessionProjectSnapshot, options: {
  sources: AllowedListSource[]; linkedDirectories: string[]; project: string | null; person: boolean;
  view: ExternalSessionListInput["view"]; entries: readonly string[]; needle: string;
  position: readonly [string, string] | null; limit: number;
}) {
  const visible = `WITH ${attribution},
    allowed AS MATERIALIZED (SELECT value->>'entry' AS entry, value->>'location' AS location,
      value->>'allDirectories' AS all_dirs, value->>'matchesTool' AS matches_tool FROM json_each($sources)),
    visible AS (SELECT a.*, allowed.matches_tool FROM attributed a CROSS JOIN allowed
      WHERE allowed.entry = a.entry_id AND allowed.location = a.location_key AND a.subagent = 0 AND (allowed.all_dirs OR a.directory_key IN (SELECT value FROM json_each($directories))))`;
  const params = { ...attributionParams(snapshot), $sources: JSON.stringify(options.sources), $directories: JSON.stringify(options.linkedDirectories) };
  const counts = db.prepare(`${visible} SELECT entry_id, location_key, count(*) AS total,
    count(*) FILTER (WHERE filed IS NULL AND binding_project IS NULL) AS unfiled,
    count(*) FILTER (WHERE filed = $project) AS own FROM visible GROUP BY entry_id, location_key`)
    .all({ ...params, $project: options.project }) as { entry_id: string; location_key: string; total: number; unfiled: number; own: number }[];
  const where: string[] = [];
  const filters: Record<string, string | number | null> = {};
  if (options.view === "project") {
    where.push(options.person ? "coalesce(filed, binding_project) = $project" : "filed = $project");
    filters.$project = options.project;
  }
  if (options.view === "unfiled") where.push("filed IS NULL AND binding_project IS NULL");
  if (options.entries.length) {
    where.push("(entry_id IN (SELECT value FROM json_each($entries)) OR EXISTS (SELECT 1 FROM json_each(seen_via) WHERE value IN (SELECT value FROM json_each($entries))))");
    filters.$entries = JSON.stringify(options.entries);
  }
  if (options.needle) {
    where.push("(matches_tool OR instr(session_lower(title), $needle) OR instr(session_lower(directory_path), $needle))");
    filters.$needle = options.needle;
  }
  // How many the view holds with its filters, before the page is cut from it.
  const { total } = db.prepare(`${visible} SELECT count(*) AS total FROM visible ${where.length ? "WHERE " + where.join(" AND ") : ""}`)
    .get({ ...params, ...filters }) as { total: number };
  if (options.position) {
    where.push("last_activity_at <= $at AND (last_activity_at < $at OR session_key > $key)");
    [filters.$at, filters.$key] = options.position;
  }
  const rows = db.prepare(`${visible} SELECT * FROM visible ${where.length ? "WHERE " + where.join(" AND ") : ""}
    ORDER BY last_activity_at DESC, session_key ASC LIMIT $take`).all({ ...params, ...filters, $take: options.limit + 1 });
  return { counts, total, more: rows.length > options.limit, sessions: rows.slice(0, options.limit).map(parseSessionRow) };
}

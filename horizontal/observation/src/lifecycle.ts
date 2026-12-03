import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import type { ObservationEvidence } from "@molis-ai/molis-work-contracts/services/observation";
import { homeSqlitePath, withHomeTransaction, type HomeTables } from "@molis-ai/molis-work-storage";
import { collectUnreferenced } from "./evidence.js";
import { OBSERVATION_SCHEMA_SQL } from "./schema.js";

/**
 * The observation layer's tables in the Home's `observation` block (113-4 ②): registered by the Host's list, opened only through
 * `withHomeDatabase`. A deleted project's records go in one transaction of the block; a running Host's layer takes the step over by its id,
 * to drop what waits in its queue first.
 */
export const OBSERVATION_HOME_TABLES: HomeTables = {
  block: "observation",
  owner: "horizontal/observation",
  schema: OBSERVATION_SCHEMA_SQL,
  forgetProject: { id: "observation", label: { key: "workbench.project-deletion.observation" }, forget: (db, projectId) => {
    clearProjectRows(db, projectId);
    collectUnreferenced(db);
  } },
};

/** Which plugin's data the person cleared, and the ids its calls carry: its installations, and the provider ids its actions answer under. */
export interface PluginPurge {
  readonly plugin_id: string;
  readonly install_ids: readonly string[];
  readonly provider_ids: readonly string[];
  /** A project-level installation: only that project's records. Absent: a Home-level installation, every project. */
  readonly project_id?: string;
}

/**
 * Delete one project's records, holds, their evidence links, its coverage rows and stretches (contract-design §6; OCL-12: project deletion
 * overrides evaluation holds). Bodies are collected after. Inside the caller's transaction (`homeTransaction`).
 */
export function clearProjectRows(db: DatabaseSync, projectId: string): void {
  db.prepare("DELETE FROM evaluation_hold_records WHERE seq IN (SELECT seq FROM records WHERE project_id = ?)").run(projectId);
  db.prepare("DELETE FROM evaluation_hold_records WHERE hold_id IN (SELECT hold_id FROM evaluation_holds WHERE project_id = ?)").run(projectId);
  db.prepare("DELETE FROM evaluation_holds WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM record_evidence WHERE seq IN (SELECT seq FROM records WHERE project_id = ?)").run(projectId);
  db.prepare("DELETE FROM records WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM coverage WHERE project_id = ?").run(projectId);
  db.prepare("DELETE FROM coverage_gaps WHERE project_id = ?").run(projectId);
}

/**
 * Clear a plugin's data (contract-design §6; OCL-12: plugin purge overrides evaluation holds): the records it owns go; the action-call
 * records of calls it answered (`provider_id`) or made (`install_id`) stay as who called what and how it ended, with every piece of evidence
 * turned into `missing: purged`. The stretch is kept in the coverage register under the plugin, so a reader sees the content was cleared, not lost or expired.
 * Inside the caller's transaction (`homeTransaction`).
 */
export function purgePluginRows(db: DatabaseSync, purge: PluginPurge, now: string): void {
  const owner = `plugin:${purge.plugin_id}`;
  const marks = (values: readonly string[]) => values.map(() => "?").join(", ") || "NULL";
  const scope = purge.project_id === undefined ? "" : " AND project_id = ?", scoped = purge.project_id === undefined ? [] : [purge.project_id];
  db.prepare(`UPDATE evaluation_hold_records SET seq = NULL WHERE seq IN (SELECT seq FROM records WHERE owner_kind = 'plugin' AND owner_id = ?${scope})`).run(purge.plugin_id, ...scoped);
  db.prepare(`DELETE FROM record_evidence WHERE seq IN (SELECT seq FROM records WHERE owner_kind = 'plugin' AND owner_id = ?${scope})`).run(purge.plugin_id, ...scoped);
  const owned = db.prepare(`DELETE FROM records WHERE owner_kind = 'plugin' AND owner_id = ?${scope}`).run(purge.plugin_id, ...scoped).changes;
  const calls = db.prepare(`SELECT seq, evidence FROM records WHERE (provider_id IN (${marks(purge.provider_ids)}) OR install_id IN (${marks(purge.install_ids)}))${scope}`)
    .all(...purge.provider_ids, ...purge.install_ids, ...scoped) as { seq: number; evidence: string }[];
  const update = db.prepare("UPDATE records SET evidence = ? WHERE seq = ?"), unlink = db.prepare("DELETE FROM record_evidence WHERE seq = ?");
  for (const call of calls) {
    const evidence = (JSON.parse(call.evidence) as ObservationEvidence[]).map(item => ({ role: item.role, ref: { kind: "missing", reason: "purged" } }));
    update.run(JSON.stringify(evidence), call.seq);
    unlink.run(call.seq);
  }
  db.prepare(`DELETE FROM coverage WHERE owner = ?${scope}`).run(owner, ...scoped);
  db.prepare("INSERT INTO coverage_gaps (owner, fact, entry, project_id, state, started_at, ended_at, count, reason) VALUES (?, '*', 'plugin', ?, 'purged', ?, ?, ?, 'plugin_data_cleared')")
    .run(owner, purge.project_id ?? "", now, now, Number(owned) + calls.length);
}

/** A plugin's clean-up for a process that runs no observation layer (the command line, the uninstaller), when the block is there. */
export function purgeObservationPluginFile(home: string, purge: PluginPurge, now: string): void {
  if (!existsSync(homeSqlitePath(home, OBSERVATION_HOME_TABLES.block))) return;
  withHomeTransaction(home, OBSERVATION_HOME_TABLES, db => {
    purgePluginRows(db, purge, now);
    collectUnreferenced(db);
  });
}

import { randomUUID } from "node:crypto";
import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { isPluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { splitFields } from "@molis-ai/molis-work-plugin-sdk";
import { readReplicaExtras, writeReplicaExtras, type ReplicaDatabase } from "@molis-ai/molis-work-sync-journal";
import type { PartitionEnablementEntry } from "@molis-ai/molis-work-contracts/modules/sync-replication";
import type { ProjectsSqliteDatabase } from "./sqlite.js";

const catalogErrors = defineErrorCodes("catalog", {
  sync_project_invalid: "invalid", sync_project_scope: "forbidden", sync_project_lifecycle: "conflict",
  sync_enablement_invalid: "invalid", sync_enablement_scope: "forbidden", sync_enablement_waiting: "unavailable",
});

export interface PortableProject {
  format: 1;
  spaceId: string;
  project: { id: string; title: string; created_at: string; updated_at: string };
}
interface PortableTeamProject extends PortableProject { plugins: string[] }
export interface ProjectReplicationOptions {
  spaceId: string; authorize(): void; excludedProjectIds: readonly string[];
  authorizeLifecycle?(key: string, recycled: boolean): void; team?: boolean; extrasDb?: ReplicaDatabase;
}
export interface PortablePartitionEnablement { format: 1; spaceId: string; entry: PartitionEnablementEntry }
export interface PartitionEnablementOptions {
  spaceId: string; authorize(): void;
  /** The person this device acts for; recorded as who enabled a plugin a synced record turned on. */
  actorId: string; extrasDb?: ReplicaDatabase;
}
type ExtrasPair<K extends string> = { readonly top?: Record<string, unknown> } & { readonly [P in K]?: Record<string, unknown> };

export const nonEmpty = <T extends Record<string, unknown>>(value: T): T | undefined =>
  Object.keys(value).length > 0 ? value : undefined;

export function splitRequiredFields<F extends string>(
  value: unknown, keys: readonly F[], onInvalid: () => Error,
): { fields: Record<F, unknown>; rest: Record<string, unknown> } {
  const { fields, rest } = splitFields(value, keys, () => { throw onInvalid(); });
  if (keys.some(k => !Object.hasOwn(fields, k))) throw onInvalid();
  return { fields: fields as Record<F, unknown>, rest };
}

function packExtras<K extends string>(topRest: Record<string, unknown>, nestedKey: K, nestedRest: Record<string, unknown>): ExtrasPair<K> | undefined {
  const top = nonEmpty(topRest), nested = nonEmpty(nestedRest);
  if (!top && !nested) return undefined;
  return { ...(top ? { top } : {}), ...(nested ? { [nestedKey]: nested } : {}) } as ExtrasPair<K>;
}

const isIsoDate = (v: unknown): v is string => typeof v === "string" && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const isSyncId = (v: unknown): v is string => typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,199}$/u.test(v);
const projectDataClassOf = (db: ProjectsSqliteDatabase, projectId: string) =>
  db.prepare("SELECT data_class FROM projects WHERE project_id=?").get(projectId) as { data_class: string } | undefined;
const isProjectRecycled = (db: ProjectsSqliteDatabase, projectId: string) =>
  Boolean(db.prepare("SELECT 1 FROM project_recycle WHERE project_id=? AND recycled=1").get(projectId));

function applySyncedProjectRecycle(db: ProjectsSqliteDatabase, key: string, recycled: boolean, authorize: () => void): void {
  authorize();
  const project = projectDataClassOf(db, key);
  if ((project && project.data_class !== "user") || (!project && !recycled)) {
    throw catalogErrors.sync_project_scope("Project state cannot be restored by replication", { key: "common.error.forbidden" });
  }
  db.prepare(`INSERT INTO project_recycle(project_id,recycled,generation,observed_at) VALUES(?,?,1,?)
    ON CONFLICT(project_id) DO UPDATE SET recycled=excluded.recycled,generation=project_recycle.generation+1,observed_at=excluded.observed_at
    WHERE project_recycle.recycled<>excluded.recycled`).run(key, recycled ? 1 : 0, new Date().toISOString());
  authorize();
}

// --- Partition enablement (V4, S-sync-enablement-own-choice) ---

export const partitionEnablementKey = (partitionId: string, pluginId: string) => JSON.stringify([partitionId, pluginId]);

export function parsePartitionEnablementKey(key: string, options: Pick<PartitionEnablementOptions, "authorize">): { partition_id: string; plugin_uuid: string } {
  options.authorize();
  let parsed: unknown;
  try { parsed = JSON.parse(key); } catch {
    throw catalogErrors.sync_enablement_scope("Invalid partition enablement key", { key: "common.error.forbidden" });
  }
  if (!Array.isArray(parsed) || parsed.length !== 2 || !isSyncId(parsed[0]) || !isPluginUuid(parsed[1]) || partitionEnablementKey(parsed[0], parsed[1]) !== key) {
    throw catalogErrors.sync_enablement_scope("Invalid partition enablement key", { key: "common.error.forbidden" });
  }
  return { partition_id: parsed[0], plugin_uuid: parsed[1] };
}

function splitPortablePartitionEnablement(key: string, value: unknown, options: PartitionEnablementOptions) {
  const { partition_id, plugin_uuid } = parsePartitionEnablementKey(key, options);
  const invalid = () => catalogErrors.sync_enablement_invalid("Invalid partition enablement record", { key: "common.error.invalid" });
  const top = splitRequiredFields(value, ["format", "spaceId", "entry"] as const, invalid);
  if (top.fields.format !== 1 || top.fields.spaceId !== options.spaceId) throw invalid();
  const entry = splitRequiredFields(top.fields.entry, ["partition_id", "plugin_uuid", "enabled", "changed_at"] as const, invalid);
  if (entry.fields.partition_id !== partition_id || entry.fields.plugin_uuid !== plugin_uuid
    || typeof entry.fields.enabled !== "boolean" || !isIsoDate(entry.fields.changed_at)) throw invalid();
  return {
    value: { format: 1 as const, spaceId: options.spaceId, entry: { partition_id, plugin_uuid, enabled: entry.fields.enabled, changed_at: entry.fields.changed_at } },
    extras: packExtras(top.rest, "entry", entry.rest),
  };
}

/** Pure: never creates a partition, installs a package or grants anything. */
export function validatePortablePartitionEnablement(key: string, value: unknown, options: PartitionEnablementOptions): PortablePartitionEnablement {
  return splitPortablePartitionEnablement(key, value, options).value;
}

/** Whether the partition a record names is here; a record for one not here yet waits. */
export function assertPartitionEnablementReady(db: ProjectsSqliteDatabase, partitionId: string): void {
  if (!db.prepare("SELECT 1 FROM projects WHERE project_id=?").get(partitionId)) {
    throw catalogErrors.sync_enablement_waiting("Partition enablement is waiting for the project catalog", { key: "workbench.sync-error.enablement-waiting" }, { sync_waiting: true });
  }
}

export function recordPartitionEnablement(db: ProjectsSqliteDatabase, partitionId: string, pluginId: string, enabled: boolean, at: string): void {
  db.prepare(`INSERT INTO partition_enablement (partition_id, plugin_id, enabled, changed_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (partition_id, plugin_id) DO UPDATE SET enabled = excluded.enabled, changed_at = excluded.changed_at WHERE enabled <> excluded.enabled`)
    .run(partitionId, pluginId, enabled ? 1 : 0, at);
}

/** Team catalog wire projection of the existing V4 choices. Local pause flags stay in partition_plugins. */
export function teamPartitionMembers(db: ProjectsSqliteDatabase, partitionId: string): string[] {
  return (db.prepare("SELECT plugin_id FROM partition_enablement WHERE partition_id=? AND enabled=1 ORDER BY plugin_id").all(partitionId) as { plugin_id: string }[])
    .map(row => row.plugin_id);
}

/** Called inside the catalog receive transaction with a previously validated and authorized team DTO. */
export function applyTeamPartitionMembers(db: ProjectsSqliteDatabase, partitionId: string, plugins: readonly string[], at: string, authorize: () => void): void {
  authorize();
  const desired = new Set(plugins);
  const previous = (db.prepare("SELECT plugin_id FROM partition_plugins WHERE partition_id=?").all(partitionId) as { plugin_id: string }[]).map(row => row.plugin_id);
  const remove = db.prepare("DELETE FROM partition_plugins WHERE partition_id=? AND plugin_id=?");
  const add = db.prepare("INSERT INTO partition_plugins (partition_id,plugin_id,enabled_at,enabled_by) VALUES (?,?,?,?) ON CONFLICT DO NOTHING");
  const event = db.prepare("INSERT INTO project_events (event_id,project_id,type,actor_id,payload_json,created_at) VALUES (?,?,?,?,?,?)");
  for (const pluginId of new Set([...previous, ...teamPartitionMembers(db, partitionId), ...desired])) {
    const enabled = desired.has(pluginId);
    recordPartitionEnablement(db, partitionId, pluginId, enabled, at);
    const changed = enabled ? add.run(partitionId, pluginId, at, "team-sync").changes : remove.run(partitionId, pluginId).changes;
    if (Number(changed) > 0) {
      event.run(`project-event-${randomUUID()}`, partitionId, enabled ? "project.plugin_added" : "project.plugin_removed", "team-sync", JSON.stringify({ plugin_id: pluginId }), at);
    }
  }
  authorize();
}

/** Projects owns the enablement projection; Storage supplies only its ordinary journal and transaction. */
export function partitionEnablementOwner(db: ProjectsSqliteDatabase, options: PartitionEnablementOptions) {
  options.authorize();
  db.prepare("SELECT partition_id,plugin_id,enabled,changed_at FROM partition_enablement LIMIT 0").all();
  db.prepare("SELECT partition_id,plugin_id,disabled_at FROM partition_plugins LIMIT 0").all();
  return {
    authorize: options.authorize,
    belongsToProject: (key: string, projectId: string) => parsePartitionEnablementKey(key, options).partition_id === projectId,
    canUpload: (key: string) => {
      const partitionId = parsePartitionEnablementKey(key, options).partition_id;
      return Boolean(db.prepare("SELECT 1 FROM projects p WHERE p.project_id=? AND NOT EXISTS(SELECT 1 FROM project_recycle r WHERE r.project_id=p.project_id AND r.recycled=1)").get(partitionId));
    },
    read(key: string): PortablePartitionEnablement | null {
      const { partition_id, plugin_uuid } = parsePartitionEnablementKey(key, options);
      const row = db.prepare("SELECT enabled,changed_at FROM partition_enablement WHERE partition_id=? AND plugin_id=?").get(partition_id, plugin_uuid) as { enabled: number; changed_at: string } | undefined;
      if (!row) return null;
      const base = validatePortablePartitionEnablement(key, { format: 1, spaceId: options.spaceId, entry: { partition_id, plugin_uuid, enabled: row.enabled === 1, changed_at: row.changed_at } }, options);
      const extras = options.extrasDb ? readReplicaExtras(options.extrasDb, key) as ExtrasPair<"entry"> | undefined : undefined;
      return extras ? { ...extras.top, ...base, entry: { ...extras.entry, ...base.entry } } : base;
    },
    apply(key: string, value: unknown) {
      const { partition_id, plugin_uuid } = parsePartitionEnablementKey(key, options);
      if (value === null) {
        db.prepare("DELETE FROM partition_enablement WHERE partition_id=? AND plugin_id=?").run(partition_id, plugin_uuid);
        if (options.extrasDb) writeReplicaExtras(options.extrasDb, key, undefined);
        return;
      }
      const { value: { entry }, extras } = splitPortablePartitionEnablement(key, value, options);
      assertPartitionEnablementReady(db, partition_id);
      options.authorize();
      db.prepare(`INSERT INTO partition_enablement (partition_id, plugin_id, enabled, changed_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (partition_id, plugin_id) DO UPDATE SET enabled = excluded.enabled, changed_at = excluded.changed_at`).run(partition_id, plugin_uuid, entry.enabled ? 1 : 0, entry.changed_at);
      if (entry.enabled) {
        db.prepare("INSERT INTO partition_plugins (partition_id, plugin_id, enabled_at, enabled_by) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING").run(partition_id, plugin_uuid, entry.changed_at, options.actorId);
        db.prepare("UPDATE partition_plugins SET disabled_at = NULL, disabled_by = NULL WHERE partition_id = ? AND plugin_id = ?").run(partition_id, plugin_uuid);
      } else {
        db.prepare(`INSERT INTO partition_plugins (partition_id, plugin_id, enabled_at, enabled_by, disabled_at, disabled_by)
          VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (partition_id, plugin_id) DO UPDATE SET disabled_at = excluded.disabled_at, disabled_by = excluded.disabled_by
          WHERE partition_plugins.disabled_at IS NULL`).run(partition_id, plugin_uuid, entry.changed_at, options.actorId, entry.changed_at, options.actorId);
      }
      if (options.extrasDb) writeReplicaExtras(options.extrasDb, key, extras as Record<string, unknown> | undefined);
    },
  };
}

/** Trusted SQL only; no payload enters trigger SQL. The mark shares the enable/disable statement's transaction. */
export function installPartitionEnablementJournal(db: ProjectsSqliteDatabase, mark: (key: string) => string): void {
  for (const event of ["INSERT", "UPDATE"]) {
    db.exec(`CREATE TRIGGER partition_enablement_sync_${event.toLowerCase()} AFTER ${event} ON partition_enablement BEGIN ${mark("json_array(NEW.partition_id,NEW.plugin_id)")} END;`);
  }
}

// --- Portable project catalog replication ---

export function validateProjectSyncKey(key: string, options: ProjectReplicationOptions): void {
  options.authorize();
  if (!isSyncId(key) || options.excludedProjectIds.includes(key)) {
    throw catalogErrors.sync_project_scope("Project is outside the replication scope", { key: "common.error.forbidden" });
  }
}

function splitPortableProject(key: string, value: unknown, options: ProjectReplicationOptions): { value: PortableProject | PortableTeamProject; extras: ExtrasPair<"project"> | undefined } {
  validateProjectSyncKey(key, options);
  if (value === null) throw catalogErrors.sync_project_lifecycle("Project deletion requires lifecycle authorization", { key: "common.error.conflict" });
  const invalid = () => catalogErrors.sync_project_invalid("Invalid replicated project record", { key: "common.error.invalid" });
  const topKeys = options.team ? ["format", "spaceId", "project", "plugins"] as const : ["format", "spaceId", "project"] as const;
  const top = splitRequiredFields(value, topKeys, invalid);
  if (top.fields.format !== 1 || top.fields.spaceId !== options.spaceId) throw invalid();
  const nested = splitRequiredFields(top.fields.project, ["id", "title", "created_at", "updated_at"] as const, invalid);
  if (nested.fields.id !== key || typeof nested.fields.title !== "string" || !nested.fields.title.trim()
    || !isIsoDate(nested.fields.created_at) || !isIsoDate(nested.fields.updated_at)) throw invalid();
  const extras = packExtras(top.rest, "project", nested.rest);
  const project: PortableProject = { format: 1, spaceId: options.spaceId, project: { id: key, title: nested.fields.title, created_at: nested.fields.created_at, updated_at: nested.fields.updated_at } };
  if (!options.team) return { value: project, extras };
  const plugins = top.fields.plugins;
  if (!Array.isArray(plugins) || !plugins.every(isPluginUuid) || plugins.some((plugin, i) => i > 0 && plugins[i - 1] >= plugin)) {
    throw catalogErrors.sync_project_invalid("Invalid replicated project plugin list", { key: "common.error.invalid" });
  }
  return { value: { ...project, plugins: [...plugins] }, extras };
}

/** Validation is pure: it never creates a project, reads paths, installs plugins or grants access. */
export function validatePortableProject(key: string, value: unknown, options: ProjectReplicationOptions): PortableProject | PortableTeamProject {
  return splitPortableProject(key, value, options).value;
}

/** Projects owns the portable projection; Storage supplies only its ordinary journal/transaction machinery. */
export function projectReplicationOwner(db: ProjectsSqliteDatabase, options: ProjectReplicationOptions) {
  options.authorize();
  db.prepare("SELECT project_id,display_name,created_at,updated_at,data_class FROM projects LIMIT 0").all();
  return {
    authorize: options.authorize,
    ...(options.team ? { authorizeKey(key: string, value?: unknown) { validateProjectSyncKey(key, options); if (value != null) validatePortableProject(key, value, options); } } : {}),
    readTeamMembership(key: string): readonly string[] { validateProjectSyncKey(key, options); return teamPartitionMembers(db, key); },
    belongsToProject: (key: string, projectId: string) => { options.authorize(); return key === projectId; },
    canUpload: (key: string) => {
      options.authorize();
      const project = projectDataClassOf(db, key);
      return !options.excludedProjectIds.includes(key) && (!project || project.data_class === "user");
    },
    read(key: string): PortableProject | null {
      options.authorize();
      const project = db.prepare("SELECT project_id,display_name,created_at,updated_at,data_class FROM projects WHERE project_id=?")
        .get(key) as { project_id: string; display_name: string; created_at: string; updated_at: string; data_class: string } | undefined;
      if (!project || isProjectRecycled(db, key)) return null;
      if (project.data_class !== "user" || options.excludedProjectIds.includes(key)) {
        throw catalogErrors.sync_project_scope("Project is outside the replication scope", { key: "common.error.forbidden" });
      }
      const base = validatePortableProject(key, {
        format: 1, spaceId: options.spaceId,
        project: { id: project.project_id, title: project.display_name, created_at: project.created_at, updated_at: project.updated_at },
        ...(options.team ? { plugins: teamPartitionMembers(db, key) } : {}),
      }, options);
      const extras = options.extrasDb ? readReplicaExtras(options.extrasDb, key) as ExtrasPair<"project"> | undefined : undefined;
      return extras ? { ...extras.top, ...base, project: { ...extras.project, ...base.project } } : base;
    },
    apply(key: string, value: unknown) {
      if (value === null) {
        validateProjectSyncKey(key, options);
        if (!options.authorizeLifecycle) throw catalogErrors.sync_project_lifecycle("Project deletion requires lifecycle authorization", { key: "common.error.conflict" });
        options.authorizeLifecycle(key, true);
        applySyncedProjectRecycle(db, key, true, options.authorize);
        if (options.extrasDb) writeReplicaExtras(options.extrasDb, key, undefined);
        return;
      }
      const { value: next, extras } = splitPortableProject(key, value, options);
      const project = projectDataClassOf(db, key);
      if (!project || project.data_class !== "user") throw catalogErrors.sync_project_scope("Project was not prepared for replication", { key: "common.error.forbidden" });
      if (isProjectRecycled(db, key)) {
        if (!options.authorizeLifecycle) throw catalogErrors.sync_project_scope("Project restoration requires lifecycle authorization", { key: "common.error.forbidden" });
        options.authorizeLifecycle(key, false);
        applySyncedProjectRecycle(db, key, false, options.authorize);
      }
      options.authorize();
      db.prepare("UPDATE projects SET display_name=?,created_at=?,updated_at=? WHERE project_id=?").run(next.project.title, next.project.created_at, next.project.updated_at, key);
      if ("plugins" in next) applyTeamPartitionMembers(db, key, next.plugins, next.project.updated_at, options.authorize);
      if (options.extrasDb) writeReplicaExtras(options.extrasDb, key, extras as Record<string, unknown> | undefined);
    },
  };
}

/** What the person turned on in a partition (`partition_enablement`) against what runs here. */
export function projectPluginRequirements(db: ProjectsSqliteDatabase, projectId: string, installed: (id: string) => boolean) {
  const active = new Set((db.prepare("SELECT plugin_id FROM partition_plugins WHERE partition_id=? AND disabled_at IS NULL").all(projectId) as { plugin_id: string }[]).map(p => p.plugin_id));
  return (db.prepare("SELECT plugin_id FROM partition_enablement WHERE partition_id=? AND enabled=1 ORDER BY plugin_id").all(projectId) as { plugin_id: string }[])
    .map(p => { const here = installed(p.plugin_id); return { plugin_id: p.plugin_id, installed: here, active: here && active.has(p.plugin_id) }; });
}

/** Trusted SQL expressions only; no payload enters trigger SQL. All marks share the owner's business transaction. */
export function installProjectReplicationJournal(db: ProjectsSqliteDatabase, mark: (key: string, condition: string) => string, team = false): void {
  const membership = team ? ",'project.plugin_added','project.plugin_removed'" : "";
  db.exec(`CREATE TRIGGER projects_sync_events AFTER INSERT ON project_events BEGIN ${mark("NEW.project_id", `NEW.type IN ('project.created','project.renamed','project.recycled','project.restored'${membership}) AND EXISTS(SELECT 1 FROM projects WHERE project_id=NEW.project_id AND data_class='user')`)} END;`);
  db.exec(`CREATE TRIGGER projects_sync_delete AFTER DELETE ON projects BEGIN ${mark("OLD.project_id", "OLD.data_class='user'")} END;`);
}

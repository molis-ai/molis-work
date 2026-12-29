import { randomUUID } from "node:crypto";
import type { AgentDefinitionRegistration } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { parseSkillRefs, skillErrors, type SkillSceneBinding, type SkillSceneSetRequest } from "@molis-ai/molis-work-contracts/services/skills";
import type { SkillCase, SkillCaseFields, SkillLineage, SkillSettingsSetRequest, SkillState } from "@molis-ai/molis-work-contracts/services/skills";
import {
  applySqliteBaseline, openHomeBlockDatabase, homeTransaction, type HomeTables, type openHomeSqliteDatabase, type SqliteBaseline, type
  HomeDatabaseResult,
} from "@molis-ai/molis-work-storage";
import { hostLog } from "@molis-ai/molis-work-host-base";

// The Agent definitions SQLite tables in `home/home.db`:
// - `agent_declarations`: each installation's last registered Agent declaration (PG-051 Q1 b, SLIM-05).
// - `skill_scene_bindings`: ordered references chosen for an active scene, scoped by the person.
// - `skill_settings` & `skill_uses`: a Skill's state in a scope and the record of its accepted uses (specs/skill-packs §7–8).
// - `skill_cases` & `skill_lineage`: known answers of the person's own Skills and sources of their copies (authoring-path-design §3).

type HomeBlockDatabase = ReturnType<typeof openHomeBlockDatabase>;
type DatabaseSync = ReturnType<typeof openHomeSqliteDatabase>;
type Row = Record<string, string | number | null>;

const AGENT_DECLARATIONS_STORE = "home";
const AGENT_DECLARATIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_declarations (
  install_id TEXT NOT NULL, owner_id TEXT NOT NULL, registration TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (install_id, owner_id)
);`;

/** Each installation's last registered Agent declaration (PG-051 Q1 b) in `home/home.db` (`SLIM-05`). */
export const AGENT_DECLARATIONS_BASELINE: SqliteBaseline = { version: 1, schema: AGENT_DECLARATIONS_SCHEMA };

export const AGENT_DECLARATIONS_HOME_TABLES: HomeTables = {
  block: "home",
  owner: "apps/local-host",
  schema: AGENT_DECLARATIONS_SCHEMA,
};

export class AgentDeclarations {
  constructor(private readonly db: HomeBlockDatabase, private readonly now = () => new Date()) {
    applySqliteBaseline(db, AGENT_DECLARATIONS_STORE, AGENT_DECLARATIONS_BASELINE);
  }

  static open(homeDirectory: string): AgentDeclarations {
    return new AgentDeclarations(openHomeBlockDatabase(homeDirectory, AGENT_DECLARATIONS_HOME_TABLES));
  }

  /** The installation's declaration for an owner, whole: a new version replaces the earlier one, nothing of it is kept. */
  remember(installId: string, registration: AgentDefinitionRegistration): void {
    this.db.prepare(`INSERT INTO agent_declarations (install_id, owner_id, registration, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (install_id, owner_id) DO UPDATE SET registration = excluded.registration, updated_at = excluded.updated_at`)
      .run(installId, registration.owner_id, JSON.stringify(registration), this.now().toISOString());
  }

  /** Whether the installation has a declaration remembered for an owner. */
  has(installId: string, ownerId: string): boolean {
    return this.db.prepare("SELECT 1 FROM agent_declarations WHERE install_id = ? AND owner_id = ?").get(installId, ownerId) !== undefined;
  }

  /** Forget the installation's declaration for one owner: its newer version declares nothing. */
  forgetOwner(installId: string, ownerId: string): void {
    this.db.prepare("DELETE FROM agent_declarations WHERE install_id = ? AND owner_id = ?").run(installId, ownerId);
  }

  /** Forget an uninstalled installation; returns the owners it had declared for. */
  forget(installId: string): string[] {
    const owners = this.db.prepare("SELECT owner_id FROM agent_declarations WHERE install_id = ?").all(installId).map(row => String(row.owner_id));
    this.db.prepare("DELETE FROM agent_declarations WHERE install_id = ?").run(installId);
    return owners;
  }

  all(): Array<{ install_id: string; registration: AgentDefinitionRegistration }> {
    return this.db.prepare("SELECT install_id, registration FROM agent_declarations ORDER BY updated_at, install_id").all()
      .map(row => ({ install_id: String(row.install_id), registration: JSON.parse(String(row.registration)) as AgentDefinitionRegistration }));
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }
}

/** A remembered declaration as the register shows it while its installation does not run: visible and editable, never called. */
export function notRunning(registration: AgentDefinitionRegistration): AgentDefinitionRegistration {
  return registration.source.kind === "plugin" ? { ...registration, source: { ...registration.source, state: "disabled" } } : registration;
}

/** The two tables, as the store's baseline creates them and as the 1 → 2 step adds them (the step only creates them, empty). */
export const SKILL_TABLES_SQL = `
CREATE TABLE skill_scene_bindings (
  scope_ref TEXT NOT NULL, scene TEXT NOT NULL, skills TEXT NOT NULL, revision INTEGER PRIMARY KEY AUTOINCREMENT,
  UNIQUE (scope_ref, scene)
);
CREATE TABLE skill_settings (
  scope_ref TEXT NOT NULL, install_id TEXT NOT NULL, skill_id TEXT NOT NULL, state TEXT NOT NULL, enabled_at TEXT NOT NULL, enabled_by TEXT NOT NULL,
  revision INTEGER PRIMARY KEY AUTOINCREMENT, updated_at TEXT NOT NULL, actor_id TEXT NOT NULL,
  UNIQUE (scope_ref, install_id, skill_id)
);
CREATE TABLE skill_uses (
  install_id TEXT NOT NULL, skill_id TEXT NOT NULL, name TEXT NOT NULL, ref TEXT NOT NULL, scope_ref TEXT NOT NULL,
  caller TEXT NOT NULL, run_ref TEXT, at TEXT NOT NULL
);
CREATE INDEX skill_uses_by_skill ON skill_uses(install_id, skill_id, at);`;

/** A choice in one layer. Missing rows inherit; an explicit off can mask a global setting or a pack default. */
export type SkillSetting = {
  scope_ref: string;
  install_id: string;
  skill_id: string;
  state: SkillState;
  enabled_at: string;
  enabled_by: string;
  revision: number;
  updated_at: string;
  actor_id: string;
};

/** Who read a Skill's body for a round, as the catalog shows it: `assistant`, a plugin scene (its Manifest's `memory_scene`), or `agent`. */
export type SkillUseCaller = string;

/** One accepted use, with the reference and name the round used. */
export interface SkillUse {
  ref: SkillSelection;
  name: string;
  scope_ref: string;
  caller: SkillUseCaller;
  run_ref?: string;
  at: string;
}

/** Uses kept per Skill: the AI kit says its counts are of this many recent rows. */
export const USES_KEPT = 200;

export function skillUseKey({ install_id, skill_id }: Pick<SkillSelection, "install_id" | "skill_id">): string {
  return `${install_id}\0${skill_id}`;
}

export class SkillSettingsStore {
  constructor(private readonly db: DatabaseSync, private readonly now: () => Date) {}

  /** A missing row inherits. An empty list is a deliberate selection of no skills. */
  scene(scopeRef: string, scene: string): SkillSceneBinding {
    const row = this.db.prepare(`SELECT scope_ref, skills, revision FROM skill_scene_bindings
      WHERE scene = ? AND scope_ref IN ('home', ?) ORDER BY scope_ref = 'home' LIMIT 1`).get(scene, scopeRef);
    return { scene, scope: !row || row.scope_ref === "home" ? "home" : "project",
      revision: Number(row?.revision ?? 0), skills: row ? parseSkillRefs(JSON.parse(String(row.skills))) : [] };
  }

  setScene(scopeRef: string, input: SkillSceneSetRequest): SkillSceneBinding {
    return homeTransaction(this.db, () => {
      if (this.scene(scopeRef, input.scene).revision !== input.expected_revision)
        throw skillErrors.settings_locked("Scene selection changed", { key: "workbench.kit.scene-conflict" });
      if (input.skills === "inherit") {
        this.db.prepare("DELETE FROM skill_scene_bindings WHERE scope_ref = ? AND scene = ?").run(scopeRef, input.scene);
      } else {
        this.db.prepare("INSERT OR REPLACE INTO skill_scene_bindings(scope_ref, scene, skills) VALUES (?, ?, ?)")
          .run(scopeRef, input.scene, JSON.stringify(input.skills));
      }
      return this.scene(scopeRef, input.scene);
    }, "Skill scene settings");
  }

  setting(scopeRef: string, installId: string, skillId: string): SkillSetting | undefined {
    return this.db.prepare("SELECT * FROM skill_settings WHERE scope_ref = ? AND install_id = ? AND skill_id = ?").get(scopeRef, installId, skillId) as SkillSetting | undefined;
  }

  settings(scopeRef: string): SkillSetting[] {
    return this.db.prepare("SELECT * FROM skill_settings WHERE scope_ref = ?").all(scopeRef) as SkillSetting[];
  }

  /** User ruling 2026-12-11 supersedes R22: each partition (including personal space) overrides the person's settings. */
  effectiveSettings(scopeRef: string): Map<string, SkillSetting> {
    const rows = this.db.prepare(`SELECT * FROM skill_settings WHERE scope_ref IN ('home', ?) ORDER BY scope_ref = 'home' DESC`).all(scopeRef) as SkillSetting[];
    return new Map(rows.map(row => [skillUseKey(row), row]));
  }

  /**
   * Sets one Skill's state in one scope immediately (decision 70: no single-user CAS conflict refusal, latest write wins). `off` is kept as
   * the person's own, never folded into the default: it masks a personal setting under a partition and closes a Skill a role carries; only
   * `inherit` removes the row. Enabling from `off` records when and by whom, and switching between `auto` and `manual` keeps that.
   * SQLite allocates the new revision before the upsert, so a removed setting never reuses an active revision.
   */
  set(scopeRef: string, installId: string, skillId: string, state: SkillSettingsSetRequest["state"], actorId: string): void {
    if (state === "inherit") {
      this.db.prepare("DELETE FROM skill_settings WHERE scope_ref = ? AND install_id = ? AND skill_id = ?").run(scopeRef, installId, skillId);
      return;
    }
    const current = this.setting(scopeRef, installId, skillId);
    const at = this.now().toISOString();
    const enabled = current?.state === "off" ? undefined : current;
    this.db.prepare(`INSERT INTO skill_settings(scope_ref,install_id,skill_id,state,enabled_at,enabled_by,updated_at,actor_id) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(scope_ref,install_id,skill_id) DO UPDATE SET state=excluded.state, enabled_at=excluded.enabled_at, enabled_by=excluded.enabled_by,
        revision=excluded.revision, updated_at=excluded.updated_at, actor_id=excluded.actor_id`)
      .run(scopeRef, installId, skillId, state, enabled?.enabled_at ?? at, enabled?.enabled_by ?? actorId, at, actorId);
  }

  scopes(installId: string): string[] {
    return (this.db.prepare("SELECT DISTINCT scope_ref FROM skill_settings WHERE install_id = ?").all(installId) as Array<{ scope_ref: string }>).map(row => row.scope_ref);
  }

  /** An installation's version declares only these Skills: the settings of any other leave with it (an upgrade that removed it). */
  keep(scopeRef: string, installId: string, skillIds: readonly string[]): void {
    const kept = new Set(skillIds);
    for (const row of this.db.prepare("SELECT skill_id FROM skill_settings WHERE scope_ref = ? AND install_id = ?").all(scopeRef, installId) as Array<{ skill_id: string }>) {
      if (!kept.has(row.skill_id)) this.db.prepare("DELETE FROM skill_settings WHERE scope_ref = ? AND install_id = ? AND skill_id = ?").run(scopeRef, installId, row.skill_id);
    }
  }

  /** An uninstalled installation's settings leave with it: installing again starts from the default. Its uses stay. */
  forget(scopeRef: string, installId: string): void {
    this.db.prepare("DELETE FROM skill_settings WHERE scope_ref = ? AND install_id = ?").run(scopeRef, installId);
  }

  /** Records a use the round accepted. A use that fails to record never stops the round. */
  recordUse(use: SkillUse): void {
    try {
      this.db.prepare("INSERT INTO skill_uses(install_id,skill_id,name,ref,scope_ref,caller,run_ref,at) VALUES (?,?,?,?,?,?,?,?)")
        .run(use.ref.install_id, use.ref.skill_id, use.name, JSON.stringify(use.ref), use.scope_ref, use.caller, use.run_ref ?? null, use.at);
      this.db.prepare("DELETE FROM skill_uses WHERE install_id = ? AND skill_id = ? AND rowid NOT IN (SELECT rowid FROM skill_uses WHERE install_id = ? AND skill_id = ? ORDER BY at DESC LIMIT ?)")
        .run(use.ref.install_id, use.ref.skill_id, use.ref.install_id, use.ref.skill_id, USES_KEPT);
    } catch (error) { hostLog.warn("agents", "skill_use_unrecorded", error, { install_id: use.ref.install_id, skill_id: use.ref.skill_id }); }
  }

  latestUses(scopeRef: string): Map<string, SkillUse> {
    const rows = this.db.prepare("SELECT ref, name, scope_ref, caller, run_ref, at FROM skill_uses WHERE scope_ref = ? ORDER BY at DESC").all(scopeRef) as Array<{ ref: string; name: string; scope_ref: string; caller: SkillUseCaller; run_ref: string | null; at: string }>;
    const result = new Map<string, SkillUse>();
    for (const { ref: encoded, run_ref, ...row } of rows) {
      const ref = JSON.parse(encoded) as SkillSelection, key = skillUseKey(ref);
      if (!result.has(key)) result.set(key, { ...row, ref, ...(run_ref ? { run_ref } : {}) });
    }
    return result;
  }

  /** How many kept uses each entry made of each Skill in this scope: one read for a whole list. */
  usesByCaller(scopeRef: string): Map<string, Record<SkillUseCaller, number>> {
    const rows = this.db.prepare("SELECT install_id, skill_id, caller, COUNT(*) AS count FROM skill_uses WHERE scope_ref = ? GROUP BY install_id, skill_id, caller").all(scopeRef) as Array<{ install_id: string; skill_id: string; caller: SkillUseCaller; count: number }>;
    const result = new Map<string, Record<SkillUseCaller, number>>();
    for (const row of rows) {
      const key = skillUseKey(row);
      result.set(key, { ...result.get(key), [row.caller]: Number(row.count) });
    }
    return result;
  }

  /** How many uses each Skill has on record and the last one, by installation and Skill: one read for a whole list (the AI kit's usage). */
  useCounts(): Map<string, { count: number; last_at: string }> {
    const rows = this.db.prepare("SELECT install_id, skill_id, COUNT(*) AS count, MAX(at) AS last_at FROM skill_uses GROUP BY install_id, skill_id").all() as Array<{ install_id: string; skill_id: string; count: number; last_at: string }>;
    return new Map(rows.map(row => [skillUseKey(row), { count: Number(row.count), last_at: row.last_at }]));
  }

  /** The uses of one Skill of one installation, newest first; read after the installation is gone too. */
  uses(installId: string, skillId: string, limit = 20): SkillUse[] {
    const rows = this.db.prepare("SELECT ref, name, scope_ref, caller, run_ref, at FROM skill_uses WHERE install_id = ? AND skill_id = ? ORDER BY at DESC LIMIT ?")
      .all(installId, skillId, limit) as Array<{ ref: string; name: string; scope_ref: string; caller: SkillUseCaller; run_ref: string | null; at: string }>;
    return rows.map(({ ref, run_ref, ...row }) => ({ ...row, ref: JSON.parse(ref) as SkillSelection, ...(run_ref ? { run_ref } : {}) }));
  }
}

/** The two tables, as the store's baseline creates them. */
export const SKILL_WORK_TABLES_SQL = `
CREATE TABLE skill_cases (
  case_id TEXT PRIMARY KEY, owner_ref TEXT NOT NULL, title TEXT NOT NULL, task TEXT NOT NULL, material TEXT, expected TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX skill_cases_by_owner ON skill_cases(owner_ref, created_at);
CREATE TABLE skill_lineage (
  scope_ref TEXT NOT NULL, skill_id TEXT NOT NULL, source TEXT NOT NULL, replacements TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (scope_ref, skill_id)
);`;

/** A copy's source and the placeholders it replaced. */
export interface StoredSkillLineage extends SkillLineage {
  scope_ref: string;
  skill_id: string;
}

/** The known answers of one of the person's own Skills in one scope. */
export const skillCases = (scopeRef: string, skillId: string) => `skill:${scopeRef}/${skillId}`;

const caseOf = (row: Row): SkillCase => ({ case_id: row.case_id as string, title: row.title as string, task: row.task as string,
  ...(row.material ? { material: row.material as string } : {}), expected: row.expected as string });

export class SkillCaseStore {
  constructor(private readonly db: DatabaseSync, private readonly now: () => Date) {}

  private transaction<Result>(work: () => Result): Result {
    return homeTransaction(this.db, work as () => HomeDatabaseResult<Result>, "Skill cases");
  }

  /** Records where a saved Skill came from and the placeholders it replaced. */
  recordLineage(scopeRef: string, skillId: string, lineage: SkillLineage): void {
    this.db.prepare(`INSERT INTO skill_lineage(scope_ref,skill_id,source,replacements,updated_at) VALUES (?,?,?,?,?)
      ON CONFLICT(scope_ref,skill_id) DO UPDATE SET source=excluded.source, replacements=excluded.replacements, updated_at=excluded.updated_at`)
      .run(scopeRef, skillId, JSON.stringify(lineage.source), JSON.stringify(lineage.replacements), this.now().toISOString());
  }

  /** A Skill of one's own that is taken away leaves no known answers and no source behind. */
  forgetSkill(scopeRef: string, skillId: string): void {
    this.transaction(() => {
      this.db.prepare("DELETE FROM skill_cases WHERE owner_ref = ?").run(skillCases(scopeRef, skillId));
      this.db.prepare("DELETE FROM skill_lineage WHERE scope_ref = ? AND skill_id = ?").run(scopeRef, skillId);
    });
  }

  cases(owner: string): SkillCase[] {
    return (this.db.prepare("SELECT * FROM skill_cases WHERE owner_ref = ? ORDER BY created_at, case_id").all(owner) as Row[]).map(caseOf);
  }

  /**
   * Adds a known answer, or changes one of the owner's own; `missing` when `case_id` is not the owner's.
   * `assertOwner` runs inside the write, so a Skill removed while the caller waited gets no answer.
   */
  putCase(owner: string, fields: SkillCaseFields, caseId: string | undefined, assertOwner: () => void): SkillCase | "missing" {
    return this.transaction(() => {
      assertOwner();
      if (caseId) {
        const changed = this.db.prepare("UPDATE skill_cases SET title = ?, task = ?, material = ?, expected = ? WHERE case_id = ? AND owner_ref = ?")
          .run(fields.title, fields.task, fields.material ?? null, fields.expected, caseId, owner);
        return Number(changed.changes) === 1 ? this.cases(owner).find(item => item.case_id === caseId)! : "missing";
      }
      const id = `case-${randomUUID()}`;
      this.db.prepare("INSERT INTO skill_cases(case_id,owner_ref,title,task,material,expected,created_at) VALUES (?,?,?,?,?,?,?)")
        .run(id, owner, fields.title, fields.task, fields.material ?? null, fields.expected, this.now().toISOString());
      return this.cases(owner).find(item => item.case_id === id)!;
    });
  }

  removeCase(owner: string, caseId: string): boolean {
    return Number(this.db.prepare("DELETE FROM skill_cases WHERE case_id = ? AND owner_ref = ?").run(caseId, owner).changes) === 1;
  }

  lineage(scopeRef: string): StoredSkillLineage[] {
    return (this.db.prepare("SELECT * FROM skill_lineage WHERE scope_ref = ?").all(scopeRef) as Row[]).map(row => ({ scope_ref: row.scope_ref as string, skill_id: row.skill_id as string,
      source: JSON.parse(row.source as string), replacements: JSON.parse(row.replacements as string) }));
  }

  lineageOf(scopeRef: string, skillId: string): StoredSkillLineage | undefined {
    return this.lineage(scopeRef).find(row => row.skill_id === skillId);
  }
}

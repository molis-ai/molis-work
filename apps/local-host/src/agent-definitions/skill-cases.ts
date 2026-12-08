import { randomUUID } from "node:crypto";
import { rollbackPreservingError, type openHomeSqliteDatabase } from "@molis-ai/molis-work-storage";
import { SKILL_CASES_MAX, skillErrors, type SkillCase, type SkillCaseFields, type SkillLineage } from "@molis-ai/molis-work-contracts/services/skills";

// The known answers of the person's own Skills and the sources of their copies (specs/skill-packs/authoring-path-design.md §3): two
// tables of the Agent definitions store, read and written only here. The Skill itself is the scope's package of own Skills, which the
// install service keeps; trying a Skill keeps nothing. `scope_ref` is a scope as `skill_settings` writes it: `home` or a project id.

type DatabaseSync = ReturnType<typeof openHomeSqliteDatabase>;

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

type Row = Record<string, string | number | null>;
const caseOf = (row: Row): SkillCase => ({ case_id: row.case_id as string, title: row.title as string, task: row.task as string,
  ...(row.material ? { material: row.material as string } : {}), expected: row.expected as string });

export class SkillCaseStore {
  constructor(private readonly db: DatabaseSync, private readonly now: () => Date) {}

  private transaction<Result>(work: () => Result): Result {
    this.db.exec("BEGIN IMMEDIATE");
    try { const result = work(); this.db.exec("COMMIT"); return result; } catch (error) { rollbackPreservingError(error, () => this.db.exec("ROLLBACK")); throw error; }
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
   * Adds a known answer, or changes one of the owner's own; `missing` when `case_id` is not the owner's. The count is checked where it is
   * written, and so is the owner: `assertOwner` runs inside the write, so a Skill removed while the caller waited gets no answer.
   */
  putCase(owner: string, fields: SkillCaseFields, caseId: string | undefined, assertOwner: () => void): SkillCase | "missing" {
    return this.transaction(() => {
      assertOwner();
      if (caseId) {
        const changed = this.db.prepare("UPDATE skill_cases SET title = ?, task = ?, material = ?, expected = ? WHERE case_id = ? AND owner_ref = ?")
          .run(fields.title, fields.task, fields.material ?? null, fields.expected, caseId, owner);
        return Number(changed.changes) === 1 ? this.cases(owner).find(item => item.case_id === caseId)! : "missing";
      }
      if (this.cases(owner).length >= SKILL_CASES_MAX) throw skillErrors.case_invalid(`一个技能至多 ${SKILL_CASES_MAX} 个已知答案`, { field: "case_id" });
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

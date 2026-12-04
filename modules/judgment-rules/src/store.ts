import type { ActionSceneBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { openBaselineHomeSqlite, rollbackPreservingError } from "@molis-ai/molis-work-storage";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  FUNCTIONS_DEFAULT_MODEL,
  FUNCTIONS_MAX_SAMPLES,
  type JudgmentRuleDraftPatch,
  type JudgmentRuleRecord,
  type JudgmentRuleSample,
  type JudgmentRuleSceneMap,
  type JudgmentRulePreviewRecord,
  type JudgmentRulePrimitive,
  type JudgmentRecord,
  type JudgmentSubject,
} from "@molis-ai/molis-work-contracts/modules/functions";
import { hashFunctionConfig } from "./hash.js";
import { seedDeclaredRules, type DeclaredRuleSubject, type DeclaredSceneRule } from "./declared-rules.js";
import {
  getActionSceneBinding, latestJudgment, latestSceneJudgments, listJudgments, recordJudgment, setActionSceneBinding,
  type RecordJudgmentInput,
} from "./judgments.js";
import { functionsErrors, assertFunctionKey, suggestFunctionKey } from "./keys.js";
import {
  assertAvailableKey, uniqueKey, assertPrimitive, isReadyToEvaluate, assertSceneReference, defaultCriteria, defaultName, normalizeActionMap,
  normalizeCriteria, normalizeDraftInstructions, normalizeName, normalizeSampleInput, normalizeSampleLabel, normalizeSceneId,
  normalizeSceneMap, normalizeSubjectKinds, pruneSceneMap,
} from "./record-rules.js";
import { buildRecord, fromRow, insert, readRuleDefinition, type FunctionRow } from "./record-rows.js";
import { FUNCTIONS_HOME_STORE, FUNCTIONS_STORE_BASELINE } from "./store-schema.js";

/** Who deletes a rule, and where: taken from the call, never from its input. Only the same caller in the same project may save it back. */
export interface RuleCaller {
  readonly actor_id: string;
  readonly project_id: string | null;
}

/** A deleted rule saved back as it was (undo): its definition and samples; the id, hash and time are the store's. */
export interface RuleRestore {
  readonly definition: unknown;
  readonly samples?: unknown;
}

/** The next `updated_at`: always later, even within one millisecond. It moves only when the definition changes. */
const laterThan = (previous: string) => new Date(Math.max(Date.now(), Date.parse(previous) + 1)).toISOString();

export class FunctionsStore {
  constructor(private readonly db: DatabaseSync) {}

  close(): void {
    this.db.close();
  }

  /** Writes the rules scenes declare for themselves; one already in the library under the same key stays as it is. */
  seedDeclared(rules: readonly DeclaredSceneRule[], sceneMap?: (rule: DeclaredRuleSubject) => JudgmentRuleSceneMap): void {
    seedDeclaredRules(this.db, rules, sceneMap);
  }

  list(): JudgmentRuleRecord[] {
    const rows = this.db.prepare(
      "SELECT * FROM functions ORDER BY datetime(updated_at) DESC, name COLLATE NOCASE",
    ).all() as unknown as FunctionRow[];
    return rows.map(fromRow);
  }

  get(id: string): JudgmentRuleRecord | null {
    const row = this.db.prepare("SELECT * FROM functions WHERE id = ?").get(id) as FunctionRow | undefined;
    return row ? fromRow(row) : null;
  }

  getByKey(functionKey: string): JudgmentRuleRecord | null {
    const row = this.db.prepare("SELECT * FROM functions WHERE function_key = ?").get(functionKey) as FunctionRow | undefined;
    return row ? fromRow(row) : null;
  }

  create(input: { primitive?: JudgmentRulePrimitive; name?: string; function_key?: string } = {}): JudgmentRuleRecord {
    const primitive = assertPrimitive(input.primitive ?? "choice");
    const now = new Date().toISOString();
    const name = normalizeName(input.name ?? defaultName(primitive));
    const function_key = uniqueKey(
      key => this.getByKey(key),
      input.function_key ? assertFunctionKey(input.function_key) : suggestFunctionKey(name, primitive),
    );
    const criteria = defaultCriteria(primitive);
    const record = buildRecord({
      id: crypto.randomUUID(),
      name,
      function_key,
      primitive,
      model: FUNCTIONS_DEFAULT_MODEL,
      instructions: "",
      criteria,
      scene_id: null,
      subject_kinds: [],
      scene_map: {},
      last_preview: null,
      samples: [],
      created_at: now,
      updated_at: now,
    });
    insert(this.db, record);
    return record;
  }

  createChoice(input: { name?: string; function_key?: string } = {}): JudgmentRuleRecord {
    return this.create({ ...input, primitive: "choice" });
  }

  /** Saves a change to a rule; it is live once saved (D-16). The last save wins: a person editing alone is never refused over a version. */
  update(id: string, patch: JudgmentRuleDraftPatch): JudgmentRuleRecord {
    const current = this.require(id);
    const name = patch.name === undefined ? current.name : normalizeName(patch.name);
    const function_key = patch.function_key === undefined
      ? current.function_key
      : assertAvailableKey(key => this.getByKey(key), assertFunctionKey(patch.function_key), current.id);
    const instructions = patch.instructions === undefined ? current.instructions : normalizeDraftInstructions(patch.instructions);
    const criteria = patch.criteria === undefined
      ? current.criteria
      : normalizeCriteria(current.primitive, patch.criteria, false);
    const config_hash = hashFunctionConfig({
      primitive: current.primitive,
      instructions,
      criteria,
      model: current.model,
    });
    const last_preview = current.last_preview?.config_hash === config_hash ? current.last_preview : null;
    const scene_id = patch.scene_id === undefined ? current.scene_id : normalizeSceneId(patch.scene_id, current.primitive);
    const changedScene = scene_id !== current.scene_id;
    const scene_version = patch.scene_version === undefined ? changedScene ? null : current.scene_version ?? null : patch.scene_version;
    const scene_provider_id = patch.scene_provider_id === undefined ? changedScene ? null : current.scene_provider_id ?? null : patch.scene_provider_id;
    assertSceneReference(scene_id, scene_version, scene_provider_id);
    const subject_kinds = patch.subject_kinds === undefined ? current.subject_kinds : normalizeSubjectKinds(patch.subject_kinds);
    const scene_map = patch.scene_map === undefined
      ? pruneSceneMap(current.scene_map, current.primitive, criteria, scene_id)
      : normalizeSceneMap(patch.scene_map, current.primitive, criteria, scene_id);
    const action_map = normalizeActionMap(patch.action_map === undefined ? current.action_map ?? {} : patch.action_map, scene_id, current.primitive, criteria);
    // Saved as it already is: nothing to write, and `updated_at` stays.
    if (isDeepStrictEqual(
      { name, function_key, instructions, criteria, scene_id, scene_version, scene_provider_id, subject_kinds, scene_map, action_map },
      { name: current.name, function_key: current.function_key, instructions: current.instructions, criteria: current.criteria, scene_id: current.scene_id, scene_version: current.scene_version ?? null,
        scene_provider_id: current.scene_provider_id ?? null, subject_kinds: current.subject_kinds, scene_map: current.scene_map, action_map: current.action_map ?? {} },
    )) return current;
    const now = laterThan(current.updated_at);
    this.db.prepare(`
      UPDATE functions
      SET name = ?, function_key = ?, instructions = ?, criteria_json = ?, scene_id = ?, scene_version = ?, scene_provider_id = ?, subject_kinds_json = ?,
          scene_map_json = ?, action_map_json = ?, config_hash = ?, last_preview_json = ?, updated_at = ?
      WHERE id = ?
    `).run(
      name,
      function_key,
      instructions,
      JSON.stringify(criteria),
      scene_id,
      scene_version,
      scene_provider_id,
      JSON.stringify(subject_kinds),
      JSON.stringify(scene_map),
      JSON.stringify(action_map),
      config_hash,
      last_preview ? JSON.stringify(last_preview) : null,
      now,
      id,
    );
    return this.require(id);
  }

  /**
   * Keeps a trial's result on the rule when it was run on the rule as it now is; a trial of a definition changed meanwhile is returned to
   * its caller but not kept (the page shows that the current rule has not been tried).
   */
  savePreview(id: string, preview: JudgmentRulePreviewRecord): JudgmentRuleRecord {
    const current = this.require(id);
    if (preview.config_hash !== current.config_hash) return current;
    this.db.prepare("UPDATE functions SET last_preview_json = ? WHERE id = ? AND config_hash = ?").run(JSON.stringify(preview), id, preview.config_hash);
    return this.require(id);
  }

  addSample(id: string, input: { label?: string; input: string }): JudgmentRuleRecord {
    return this.immediate(() => {
      const current = this.require(id);
      if (current.samples.length >= FUNCTIONS_MAX_SAMPLES) {
        throw functionsErrors.invalid(`每个函数最多 ${FUNCTIONS_MAX_SAMPLES} 条样例`);
      }
      const sample: JudgmentRuleSample = {
        id: crypto.randomUUID(),
        label: normalizeSampleLabel(input.label, current.samples.length),
        input: normalizeSampleInput(input.input),
      };
      return this.writeSamples(current.id, [...current.samples, sample]);
    });
  }

  removeSample(id: string, sampleId: string): JudgmentRuleRecord {
    return this.immediate(() => {
      const current = this.require(id);
      const samples = current.samples.filter((item) => item.id !== sampleId);
      if (samples.length === current.samples.length) {
        throw functionsErrors.sample_not_found("样例不存在");
      }
      return this.writeSamples(current.id, samples);
    });
  }

  /**
   * Deletes a rule and returns it whole, so the page can offer to save it back. The store keeps only who deleted which id where, never the
   * content; that caller's next deletion in the same project replaces it. Scene bindings that named the rule stay and say it was deleted.
   */
  delete(id: string, caller: RuleCaller): JudgmentRuleRecord {
    return this.immediate(() => {
      const current = this.require(id);
      const projectId = caller.project_id ?? "";
      this.db.prepare("DELETE FROM functions WHERE id = ?").run(id);
      this.db.prepare("DELETE FROM function_deletions WHERE (actor_id = ? AND project_id = ?) OR id = ?").run(caller.actor_id, projectId, id);
      this.db.prepare("INSERT INTO function_deletions (id, function_key, actor_id, project_id, deleted_at) VALUES (?, ?, ?, ?, ?)")
        .run(id, current.function_key, caller.actor_id, projectId, new Date().toISOString());
      return current;
    });
  }

  /**
   * Saves a deleted rule back under its own id (undo). Only an id that is not there now and was last deleted by the same caller in the same
   * project; a key taken since is refused as on any save. Nothing else can be written through it.
   */
  restore(id: string, input: RuleRestore, caller: RuleCaller): JudgmentRuleRecord {
    return this.immediate(() => {
      const definition = readRuleDefinition(input.definition);
      const samples = restoredSamples(input.samples);
      if (this.get(id)) throw functionsErrors.invalid("这条规则还在，不能用撤销覆盖它", { id });
      const deletion = this.db.prepare("SELECT actor_id, project_id FROM function_deletions WHERE id = ?").get(id) as
        { actor_id: string; project_id: string } | undefined;
      if (!deletion || deletion.actor_id !== caller.actor_id || deletion.project_id !== (caller.project_id ?? "")) {
        throw functionsErrors.not_found("函数不存在");
      }
      if (this.getByKey(definition.function_key)) throw functionsErrors.key_conflict("函数 key 已被占用");
      const record = buildRecord({ ...definition, id, updated_at: laterThan(definition.created_at), last_preview: null, samples });
      insert(this.db, record);
      this.db.prepare("DELETE FROM function_deletions WHERE id = ?").run(id);
      return record;
    });
  }

  require(id: string): JudgmentRuleRecord {
    const record = this.get(id);
    if (!record) throw functionsErrors.not_found("函数不存在");
    return record;
  }

  /** The rule in effect under a key: one still being written (not `isReadyToEvaluate`) is not offered, so it is not found here either. */
  requireByKey(functionKey: string): JudgmentRuleRecord {
    const record = this.getByKey(functionKey);
    if (!record || !isReadyToEvaluate(record)) throw functionsErrors.not_found("函数不存在");
    return record;
  }

  getActionSceneBinding(sceneId: string, projectId: string): ActionSceneBinding | null {
    return getActionSceneBinding(this.db, sceneId, projectId);
  }

  setActionSceneBinding(projectId: string, binding: ActionSceneBinding, expectedRevision?: string | null): ActionSceneBinding {
    return setActionSceneBinding(this.db, projectId, binding, expectedRevision);
  }

  recordJudgment(input: RecordJudgmentInput): JudgmentRecord {
    return recordJudgment(this.db, input);
  }

  listJudgments(): JudgmentRecord[] {
    return listJudgments(this.db);
  }

  latestSceneJudgments(projectId: string, sceneId: string, installId: string | null): JudgmentRecord[] {
    return latestSceneJudgments(this.db, projectId, sceneId, installId);
  }

  latestJudgment(kind: JudgmentSubject["kind"], id: string, projectId?: string, sceneId?: string | null): JudgmentRecord | null {
    return latestJudgment(this.db, kind, id, projectId, sceneId);
  }

  private savepoints = 0;

  private immediate<T>(operation: () => T): T {
    const nested = this.db.isTransaction;
    const name = `_fn_tx_${this.savepoints + 1}`;
    this.db.exec(nested ? `SAVEPOINT ${name}` : "BEGIN IMMEDIATE");
    this.savepoints += 1;
    try {
      const result = operation();
      this.db.exec(nested ? `RELEASE ${name}` : "COMMIT");
      return result;
    } catch (error) {
      rollbackPreservingError(error, () => {
        if (this.db.isTransaction) this.db.exec(nested ? `ROLLBACK TO ${name}; RELEASE ${name}` : "ROLLBACK");
      });
      throw error;
    } finally {
      this.savepoints -= 1;
    }
  }

  private writeSamples(id: string, samples: readonly JudgmentRuleSample[]): JudgmentRuleRecord {
    // Inside the caller's IMMEDIATE transaction: a sample edit never moves `updated_at`, which tracks the definition only.
    this.db.prepare("UPDATE functions SET samples_json = ? WHERE id = ?").run(JSON.stringify(samples), id);
    return this.require(id);
  }
}

function restoredSamples(value: unknown): JudgmentRuleSample[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > FUNCTIONS_MAX_SAMPLES) throw functionsErrors.invalid("样例无效");
  return value.map((item, index) => {
    const sample = item as Partial<JudgmentRuleSample> | null;
    if (!sample || typeof sample.id !== "string" || !sample.id || typeof sample.input !== "string"
      || (sample.label !== undefined && typeof sample.label !== "string")) throw functionsErrors.invalid("样例无效");
    return { id: sample.id, label: normalizeSampleLabel(sample.label, index), input: normalizeSampleInput(sample.input) };
  });
}

export function openFunctionsStore(homeDirectory: string): FunctionsStore {
  return new FunctionsStore(openBaselineHomeSqlite(homeDirectory, FUNCTIONS_HOME_STORE.path, FUNCTIONS_STORE_BASELINE));
}

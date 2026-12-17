import { internalPrompt } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { DatabaseSync } from "node:sqlite";
import { FUNCTIONS_DEFAULT_MODEL, type JudgmentRuleSceneMap } from "@molis-ai/molis-work-contracts/modules/functions";
import type { ActionSceneBinding, ActionSceneDefaultRule } from "@molis-ai/molis-work-contracts/platform/actions";
import { ruleFunctionKey } from "./actions.js";
import { functionsErrors } from "./errors.js";
import { hashFunctionConfig } from "./hash.js";
import { declaredRuleId, declaredRuleIdPrefix, declarerOf } from "./keys.js";

/** A scene's declared rule with the scene it is for: what the Host passes when a scene is registered. */
export interface DeclaredSceneRule {
  /** Who declared the scene: the plugin's id, or the Host provider's own id for a scene the Host declares. The rule row records it. */
  readonly declarer: string;
  readonly scene_id: string;
  /** Set when the scene's recommendations are the offers other plugins declare, whose targets only the composition root can name. */
  readonly recommendation_source?: "subject-offers";
  /** The owner assembles this rule's options and kinds from the currently effective scene declarations. */
  readonly joined?: boolean;
  readonly rule: ActionSceneDefaultRule;
}

/** What a declared rule is about, for the composition root to resolve its option targets from. */
export interface DeclaredRuleSubject {
  readonly function_key: string;
  readonly scene_id: string;
  readonly recommendation_source?: "subject-offers";
  readonly subject_kinds: readonly string[];
  readonly option_keys: readonly string[];
}

/**
 * Refuses rules whose key another declarer already holds, before anything is written: a key belongs to the first plugin that declared it.
 * A key held by a rule nobody declared (the person's own, or an older built-in row) is not another declarer's, so it is left as it is.
 */
export function admitDeclaredRules(db: DatabaseSync, rules: readonly DeclaredSceneRule[]): void {
  for (const { declarer, rule } of rules) {
    const row = db.prepare("SELECT id FROM functions WHERE function_key = ?").get(rule.function_key) as { id: string } | undefined;
    const holder = row ? declarerOf(row.id, rule.function_key) : null;
    if (holder !== null && holder !== declarer) throw functionsErrors.rule_key_taken("Another plugin already declared this default rule key", { key: "common.error.conflict" });
  }
}

/**
 * Writes the rules scenes declare for themselves, each once: a function key that is already in the library keeps what it has, so
 * the first declaration of a key wins and a user's edit to a rule is never written over. `sceneMap` gives a rule's option targets that
 * only the composition root can name, asked for a rule only when it is first written.
 */
export function seedDeclaredRules(db: DatabaseSync, rules: readonly DeclaredSceneRule[], sceneMap: (rule: DeclaredRuleSubject) => JudgmentRuleSceneMap = () => ({})): void {
  admitDeclaredRules(db, rules);
  for (const { declarer, scene_id, recommendation_source, rule } of rules) {
    if (db.prepare("SELECT id FROM functions WHERE function_key = ?").get(rule.function_key)) continue;
    const criteria = rule.options.map(option => ({ key: option.key, description: option.description }));
    const now = new Date().toISOString();
    const config_hash = hashFunctionConfig({ primitive: "choice", instructions: rule.instructions, criteria, model: FUNCTIONS_DEFAULT_MODEL });
    const subject: DeclaredRuleSubject = { function_key: rule.function_key, scene_id, subject_kinds: rule.subject_kinds, option_keys: criteria.map(criterion => criterion.key),
      ...(recommendation_source ? { recommendation_source } : {}) };
    db.prepare(`
      INSERT INTO functions (
        id, name, function_key, primitive, model, instructions, criteria_json,
        scene_id, subject_kinds_json, scene_map_json, config_hash, last_preview_json, samples_json, created_at, updated_at
      ) VALUES (?, ?, ?, 'choice', ?, ?, ?, ?, ?, ?, ?, NULL, '[]', ?, ?)
    `).run(
      declaredRuleId(declarer, rule.function_key),
      rule.name,
      rule.function_key,
      FUNCTIONS_DEFAULT_MODEL,
      rule.instructions,
      JSON.stringify(criteria),
      scene_id,
      JSON.stringify(rule.subject_kinds),
      JSON.stringify(sceneMap(subject)),
      config_hash,
      now,
      now,
    );
  }
}

/**
 * Fills in the option targets a declared rule still lacks, as the composition root can name them now: a scene whose recommendations
 * are other plugins' offers may be registered before those plugins are. A joined rule also follows its effective declarations:
 * a retained option keeps its target and a withdrawn option loses its mapping. Only the declaring owner's row is eligible.
 */
export function completeDeclaredRuleTargets(db: DatabaseSync, rules: readonly DeclaredSceneRule[], sceneMap: (rule: DeclaredRuleSubject) => JudgmentRuleSceneMap): string[] {
  const changed: string[] = [];
  for (const { declarer, scene_id, recommendation_source, joined, rule } of rules) {
    const id = declaredRuleId(declarer, rule.function_key);
    const row = db.prepare("SELECT criteria_json, subject_kinds_json, scene_map_json, model, instructions FROM functions WHERE id = ? AND function_key = ?").get(id, rule.function_key) as
      { criteria_json: string; subject_kinds_json: string; scene_map_json: string | null; model: string; instructions: string } | undefined;
    if (!row) continue;
    const criteria = joined ? rule.options : JSON.parse(row.criteria_json) as ActionSceneDefaultRule["options"];
    const subject_kinds = joined ? rule.subject_kinds : JSON.parse(row.subject_kinds_json) as string[];
    const option_keys = criteria.map(criterion => criterion.key);
    const current = (row.scene_map_json ? JSON.parse(row.scene_map_json) : {}) as Record<string, string>;
    const subject: DeclaredRuleSubject = { function_key: rule.function_key, scene_id, subject_kinds, option_keys, ...(recommendation_source ? { recommendation_source } : {}) };
    const added = Object.entries(sceneMap(subject)).filter(([key]) => option_keys.includes(key) && !Object.hasOwn(current, key));
    const definitionChanged = joined && (JSON.stringify(criteria) !== row.criteria_json || JSON.stringify(subject_kinds) !== row.subject_kinds_json);
    if (!definitionChanged && !added.length) continue;
    const now = new Date().toISOString();
    if (definitionChanged) {
      const retained = Object.entries(current).filter(([key]) => option_keys.includes(key));
      const hash = hashFunctionConfig({ primitive: "choice", criteria, model: row.model, instructions: row.instructions });
      db.prepare(`UPDATE functions SET criteria_json = ?, subject_kinds_json = ?, scene_map_json = ?,
        last_preview_json = CASE WHEN config_hash = ? THEN last_preview_json END, config_hash = ?, updated_at = ? WHERE id = ?`)
        .run(JSON.stringify(criteria), JSON.stringify(subject_kinds), JSON.stringify(Object.fromEntries([...retained, ...added])), hash, hash, now, id);
    } else {
      db.prepare("UPDATE functions SET scene_map_json = ?, updated_at = ? WHERE id = ?").run(JSON.stringify({ ...current, ...Object.fromEntries(added) }), now, id);
    }
    changed.push(rule.function_key);
  }
  return changed;
}

/** What leaving a declarer behind removed: the rules it declared, those kept because another installation or project's binding still uses them, and the bindings removed. */
export interface ForgottenDeclaredRules {
  readonly removed: readonly string[];
  readonly kept: readonly string[];
  readonly bindings: number;
}

/**
 * A declarer's data is gone from one place: the bindings that name its rules go, and so do the rules unless something else still needs
 * them. Bindings are per project, so a project's uninstall (`projectId`) removes that project's bindings, and the Home-level uninstall
 * (`projectId` null) removes every binding. A rule stays when `keepRules` says another installation of the declarer still holds it (the
 * Host's question, answered from the install records), and when another project's binding still names it. Rules nobody declared are never
 * touched, nor are the judgments already made (they are history, and go with their project).
 */
export function forgetDeclaredRules(db: DatabaseSync, declarer: string, projectId: string | null, keepRules = false): ForgottenDeclaredRules {
  const keys = new Set((db.prepare("SELECT id, function_key FROM functions WHERE substr(id, 1, ?) = ?").all(declaredRuleIdPrefix.length, declaredRuleIdPrefix) as Array<{ id: string; function_key: string }>)
    .filter(row => declarerOf(row.id, row.function_key) === declarer).map(row => row.function_key));
  if (!keys.size) return { removed: [], kept: [], bindings: 0 };
  const bindings = (db.prepare("SELECT scene_id, project_id, action_binding_json FROM function_scene_bindings").all() as Array<{ scene_id: string; project_id: string; action_binding_json: string }>)
    .flatMap(row => { const key = ruleFunctionKey((JSON.parse(row.action_binding_json) as ActionSceneBinding).function); return key && keys.has(key) ? [{ ...row, key }] : []; });
  const mine = bindings.filter(row => projectId === null || row.project_id === projectId);
  for (const row of mine) db.prepare("DELETE FROM function_scene_bindings WHERE scene_id = ? AND project_id = ?").run(row.scene_id, row.project_id);
  const stillUsed = new Set(bindings.filter(row => !mine.includes(row)).map(row => row.key));
  const kept = [...keys].filter(key => keepRules || stillUsed.has(key));
  const removed = [...keys].filter(key => !kept.includes(key));
  for (const key of removed) db.prepare("DELETE FROM functions WHERE function_key = ?").run(key);
  return { removed, kept, bindings: mine.length };
}

export const HOME_DOCK_INSTRUCTIONS = internalPrompt("system:judgment-rules", "home.dock",
  "Use the original event text and currently available actions to recommend completing or dismissing it. Leave execution to the person.");

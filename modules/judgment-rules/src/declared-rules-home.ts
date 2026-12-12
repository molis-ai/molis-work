import { existsSync } from "node:fs";
import { homeSqlitePath, openExistingHomeBlockDatabase, openHomeBlockDatabase, rollbackPreservingError } from "@molis-ai/molis-work-storage";
import type { JudgmentRuleSceneMap } from "@molis-ai/molis-work-contracts/modules/functions";
import { admitDeclaredRules, completeDeclaredRuleTargets, forgetDeclaredRules, type DeclaredRuleSubject, type DeclaredSceneRule, type ForgottenDeclaredRules } from "./declared-rules.js";
import { FUNCTIONS_HOME_TABLES } from "./store-schema.js";

function withExistingFunctions<T>(homeDirectory: string, run: (db: ReturnType<typeof openHomeBlockDatabase>) => T): T | undefined {
  if (!existsSync(homeSqlitePath(homeDirectory, FUNCTIONS_HOME_TABLES.block))) return undefined;
  const db = openHomeBlockDatabase(homeDirectory, FUNCTIONS_HOME_TABLES);
  try {
    db.exec("BEGIN IMMEDIATE");
    try { const result = run(db); db.exec("COMMIT"); return result; }
    catch (error) { rollbackPreservingError(error, () => db.exec("ROLLBACK")); throw error; }
  } finally { db.close(); }
}

/** Throws `functions.rule_key_taken` when another declarer already holds one of the rules' keys; nothing is written. */
export function admitDeclaredRulesIn(homeDirectory: string, rules: readonly DeclaredSceneRule[]): void {
  const db = openExistingHomeBlockDatabase(homeDirectory, FUNCTIONS_HOME_TABLES);
  if (!db) return;
  try {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'functions'").get()) admitDeclaredRules(db, rules);
  } finally { db.close(); }
}

/**
 * A plugin is uninstalled without keeping its data, or reinstalled discarding it: the bindings that name the rules it declared go, and the
 * rules with them unless `keepRules` (another installation still holds the plugin; `forgetDeclaredRules`). Undefined when there is no library.
 */
export function forgetDeclaredRulesIn(homeDirectory: string, declarer: string, projectId: string | null, keepRules = false): ForgottenDeclaredRules | undefined {
  return withExistingFunctions(homeDirectory, db => forgetDeclaredRules(db, declarer, projectId, keepRules));
}

/** Adds the targets the declared rules still lack (`completeDeclaredRuleTargets`); the keys of the rules that changed, none when there is no library. */
export function completeDeclaredRuleTargetsIn(homeDirectory: string, rules: readonly DeclaredSceneRule[], sceneMap: (rule: DeclaredRuleSubject) => JudgmentRuleSceneMap): string[] {
  return withExistingFunctions(homeDirectory, db => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'functions'").get()
    ? completeDeclaredRuleTargets(db, rules, sceneMap) : []) ?? [];
}

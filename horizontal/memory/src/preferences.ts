import type { MemoryCandidate, MemoryLedgerPort, MemoryPrefs, MemoryPrefsChange, MemoryPrefsView, MemoryPreset, MemoryScope } from "@molis-ai/molis-work-contracts/services/memory";
import { isCompletePrefs, completePrefs, formationAllowed, presetPrefs, PERSONAL_PREFS_KEY, PROJECT_DEFAULT_PREFS_KEY, projectPrefsKey } from "./prefs.js";
import { memoryErrors } from "./errors.js";
import { savePreferenceLayer } from "./preference-layers.js";
import { personOnly, placeOf } from "./places.js";
import type { MemoryCaller } from "./service.js";

/** One Home's effective switches, persisted recipes and the existing Assistant settings projection. */
export class MemoryPreferences {
  constructor(private readonly ledger: MemoryLedgerPort) {}

  prefsFor(actorId: string, scope: MemoryScope, projectId: string | null): MemoryPrefs {
    const profiles = scope === "personal" ? [this.ledger.prefs(actorId, PERSONAL_PREFS_KEY)]
      : [this.ledger.prefs(actorId, PROJECT_DEFAULT_PREFS_KEY), projectId ? this.ledger.prefs(actorId, projectPrefsKey(projectId)) : null];
    if (profiles.some(profile => profile !== null && !isCompletePrefs(profile)))
      throw memoryErrors.unavailable("Scope lacks complete memory settings", { key: "common.error.unavailable" });
    return completePrefs(scope, ...profiles);
  }

  prefs(caller: MemoryCaller, scope: MemoryScope = caller.project_id ? "project" : "personal"): MemoryPrefsView {
    const where = placeOf(caller, scope);
    return { scope, project_id: where.project, prefs: this.prefsFor(caller.actor_id, scope, where.project) };
  }

  savePrefs(caller: MemoryCaller, scope: MemoryScope | undefined, input: MemoryPrefsChange | MemoryPreset): MemoryPrefsView {
    personOnly(caller, "Only the person can change memory settings");
    if (typeof input === "string" && !["off", "manual", "reviewed", "assisted"].includes(input)) throw memoryErrors.invalid("Unknown memory preset", { key: "common.error.invalid" });
    const target = scope ?? (caller.project_id ? "project" : "personal");
    const where = placeOf(caller, target);
    const current = this.prefsFor(caller.actor_id, target, where.project);
    const next = typeof input === "string" ? presetPrefs(current, input) : completePrefs(target, current, input);
    // Plugin rules replace one plugin at a time; a plugin not named keeps its rule.
    if (typeof input !== "string" && input.plugins) for (const [pluginId, rule] of Object.entries(input.plugins)) if (rule && typeof rule.allowed === "boolean" && !Array.isArray(rule.kinds))
      next.plugins[pluginId] = { allowed: rule.allowed, kinds: current.plugins[pluginId]?.kinds ?? next.plugins[pluginId]!.kinds };
    savePreferenceLayer(this.ledger, caller.actor_id, target === "personal" ? PERSONAL_PREFS_KEY : projectPrefsKey(where.project!), next, true);
    return { scope: target, project_id: where.project, prefs: next };
  }

  /**
   * The five switches of the Assistant's first settings section, read from and written to the platform switches
   * (personal, and the project default), until that section becomes a summary with a link here.
   */
  assistantPrefs(actorId: string): { form: boolean; use_personal: boolean; use_project: boolean; learn_personal: boolean; learn_project: boolean } {
    const personal = this.prefsFor(actorId, "personal", null), projects = this.prefsFor(actorId, "project", null);
    return { form: personal.form, use_personal: personal.consumers.assistant, use_project: projects.consumers.assistant, learn_personal: personal.learn_from_work, learn_project: projects.learn_from_work };
  }

  saveAssistantPrefs(actorId: string, input: Partial<{ form: boolean; use_personal: boolean; use_project: boolean; learn_personal: boolean; learn_project: boolean }>): ReturnType<MemoryPreferences["assistantPrefs"]> {
    const personal = this.prefsFor(actorId, "personal", null), projects = this.prefsFor(actorId, "project", null);
    if (typeof input.form === "boolean") { personal.form = input.form; projects.form = input.form; }
    if (typeof input.use_personal === "boolean") personal.consumers.assistant = input.use_personal;
    if (typeof input.use_project === "boolean") projects.consumers.assistant = input.use_project;
    if (typeof input.learn_personal === "boolean") personal.learn_from_work = input.learn_personal;
    if (typeof input.learn_project === "boolean") projects.learn_from_work = input.learn_project;
    this.ledger.transaction(() => {
      if (typeof input.form === "boolean" || typeof input.use_personal === "boolean" || typeof input.learn_personal === "boolean")
        savePreferenceLayer(this.ledger, actorId, PERSONAL_PREFS_KEY, personal, true);
      if (typeof input.form === "boolean" || typeof input.use_project === "boolean" || typeof input.learn_project === "boolean")
        savePreferenceLayer(this.ledger, actorId, PROJECT_DEFAULT_PREFS_KEY, projects, true);
    });
    return this.assistantPrefs(actorId);
  }

  /** 允许记住 for one place: the personal switch and the place's own (see `formationAllowed`). */
  formAllowed(actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }): boolean {
    return formationAllowed(this.prefsFor(actorId, "personal", null), this.prefsAt(actorId, where));
  }

  /** One place's switches: a project's own, a Character's are its project's. */
  prefsAt(actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }): MemoryPrefs {
    return where.scope === "personal" ? this.prefsFor(actorId, "personal", null) : this.prefsFor(actorId, "project", where.scope === "project" ? where.owner : where.project ?? null);
  }

  assertFormation(actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }, from: MemoryCandidate["from"], gate: boolean): void {
    this.assertEnabled(actorId, where);
    const prefs = this.prefsAt(actorId, where);
    if (!this.formAllowed(actorId, where)) throw memoryErrors.off("Memory formation is disabled", { key: "workbench.memory.error.formation-off" });
    if (gate) return;
    if ((from === "work" || from === "extraction") && !prefs.learn_from_work)
      throw memoryErrors.forbidden("Learning from work is disabled",
        { key: where.scope === "project" ? "workbench.memory.error.project-learning-off" : "workbench.memory.error.personal-learning-off" });
    if (from === "signal" && !prefs.learn_from_ui) throw memoryErrors.forbidden("Learning from UI activity is disabled", { key: "workbench.memory.error.activity-learning-off" });
  }

  assertEnabled(actorId: string, where: { scope: MemoryScope; owner: string; project?: string | null }): void {
    const project = where.scope === "project" ? where.owner : where.project ?? null;
    if (!this.prefsFor(actorId, where.scope, project).enabled) throw memoryErrors.off("Memory is disabled in this scope", { key: "workbench.memory.error.memory-off" });
  }
}

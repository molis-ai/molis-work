import { defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { resolveHomeDirectory, applySqliteBaseline, onHeldHomeSqliteReleased, openHomeBlockDatabase } from "@molis-ai/molis-work-storage";
import { listArg, textArgs } from "@molis-ai/molis-work-plugin-sdk/ui";
import { changesFiles, WORK_POLICIES } from "@molis-ai/molis-work-service-agent-host";
import { PROMPT_BASELINE, PromptRegister } from "@molis-ai/molis-work-service-prompts";
import { AgentDeclarations, notRunning, SkillCaseStore, SkillSettingsStore } from "./skill-settings.js";
import type { AgentManifest, AgentSkillDeclaration, AgentSkillDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { OwnedPrompt, PromptDefinition, PromptUse } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { activeLocale, dropHomeTablesWhere, existingHomeTable, homeSlot, homeTable, hostLog, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { cloneAgentRegistration, promptWords, agentDisplayModel } from "./display-words.js";
import { promptErrors } from "@molis-ai/molis-work-contracts/services/prompts";
import type {
  AgentDefinitionRegistration, AgentDefinitionSource, AgentRoleRegistration, AgentRoleView, AgentDefinitionsDiagnostics,
  AgentSkillRegistration, AgentSkillView,
} from "@molis-ai/molis-work-contracts/services/agent-definitions";

/** The Home SQLite handle, as the storage package opens it (the App boundary does not import `node:sqlite`). */
type DatabaseSync = ReturnType<typeof openHomeBlockDatabase>;

export const AGENT_DEFINITIONS_STORE = "home";

import { AGENT_DEFINITIONS_BASELINE, AGENT_DEFINITIONS_HOME_TABLES } from "../home-plugin-store.js";

export { AGENT_DEFINITIONS_BASELINE, AGENT_DEFINITIONS_HOME_TABLES };

export const agentDefinitionsErrors = defineErrorCodes("agent_definitions", { not_found: "not_found", invalid: "invalid" });

/**
 * A role one installation of a running Plugin offers, named by the Plugin's id (its `plugin_uuid`) and the role's id. The installation
 * stays inside the Host: it only tells which project or Home install row the role belongs to.
 */
export interface OfferedRoleView {
  install_id: string;
  owner_id: string;
  source: AgentDefinitionSource;
  role_id: string;
  name: string;
  purpose: string;
  /** The tools it declares; absent where it says nothing of them. */
  host_tools?: string[];
  /** False for the remembered declaration of an installation that does not run now (`offeredRoles` with `stopped`). */
  offered: boolean;
}

/** An offered role's material as one read gives it: its own prompt, in the person's version when they edited it. */
export interface RoleMaterial {
  plugin_id: string;
  role_id: string;
  prompt_id: string;
  effective: "default" | "user";
  user_revision: number | null;
  body: string;
  /** What it declares beside its words (`AgentRoleRegistration.brings`). */
  brings: NonNullable<AgentRoleRegistration["brings"]>;
  /** The selected edition, to attribute only when its body is actually dispatched. */
  use: PromptUse;
}

const keyOf = (ownerId: string, id: string) => `${ownerId}/${id}`;

/**
 * The prompt a role's material is: the first that it alone composes, so what every role opens with is no role's own. Where each is shared,
 * the first that no later role of the same owner also composes; a role whose prompts all belong to later roles has none and is not offered.
 */
const ownPrompt = (owner: AgentDefinitionRegistration, role: AgentRoleRegistration): PromptDefinition | undefined => {
  const composing = (prompt: PromptDefinition) => owner.roles.filter(item => item.prompt_ids.includes(prompt.prompt_id));
  const last = owner.prompts.filter(prompt => composing(prompt).at(-1) === role);
  return last.find(prompt => composing(prompt).length === 1) ?? last[0];
};

/**
 * The Host's register of Agent definitions: the roles and methods the system and each Plugin ship, held in memory and renewed every time
 * the Host starts or a Plugin's declaration is read. The prompts those roles are composed from are handed on to the Home's prompt register
 * (`prompts`, horizontal/prompts), which alone resolves them, keeps the person's edits and records their uses.
 */
export class AgentDefinitions {
  private readonly owners = new Map<string, AgentDefinitionRegistration>();
  private readonly scopes = new Map<string, Map<string, AgentDefinitionRegistration>>();
  /** Each Skill's state in each scope and its uses: the catalog's two tables, in this store. */
  readonly skills: SkillSettingsStore;
  /** The known answers of the person's own Skills and the copies' sources: two tables, in this store. */
  readonly skillCases: SkillCaseStore;
  /** The Home's prompts: every owner registered here registers its own there. */
  readonly prompts: PromptRegister;

  constructor(private readonly db: DatabaseSync, now = () => new Date()) {
    applySqliteBaseline(db, AGENT_DEFINITIONS_STORE, AGENT_DEFINITIONS_BASELINE);
    applySqliteBaseline(db, AGENT_DEFINITIONS_STORE, PROMPT_BASELINE);
    this.skills = new SkillSettingsStore(db, now);
    this.skillCases = new SkillCaseStore(db, now);
    this.prompts = new PromptRegister(db, { now, words: (owner, prompt, locale) => promptWords(this.owners.get(owner.owner_id) ?? { ...owner, roles: [] }, prompt, locale),
      useUnrecorded: (key, error) => { const [owner, prompt] = key.split("/"); hostLog.warn("agents", "prompt_use_unrecorded", error, { owner, prompt }); } });
  }

  close(): void {
    if (this.db.isOpen) this.db.close();
  }

  /** Renew one declaration. Installed plugins supply a Host-owned scope so another installation cannot withdraw it. */
  register(registration: AgentDefinitionRegistration, scope = "", concurrent: readonly PromptDefinition[] = []): void {
    const ids = new Set(registration.prompts.map(prompt => prompt.prompt_id));
    for (const role of registration.roles) {
      const missing = role.prompt_ids.filter(id => !ids.has(id));
      if (missing.length) throw agentDefinitionsErrors.invalid("Role references unregistered prompts", { key: "common.error.invalid" });
    }
    const methods = new Set<string>();
    for (const method of registration.methods ?? []) {
      if (methods.has(method.skill_id)) throw agentDefinitionsErrors.invalid("Duplicate skill registration", { key: "common.error.invalid" });
      methods.add(method.skill_id);
      if (!method.body.trim()) throw agentDefinitionsErrors.invalid("Empty registered skill body", { key: "common.error.invalid" });
    }
    const declarations = this.scopes.get(registration.owner_id) ?? new Map();
    const kept = cloneAgentRegistration(registration);
    // The prompts first: a declaration the prompt register refuses leaves this owner as it was.
    this.prompts.register({ owner_id: kept.owner_id, source: kept.source, prompts: kept.prompts }, scope, concurrent);
    declarations.set(scope, kept);
    this.scopes.set(registration.owner_id, declarations);
    this.refreshOwner(registration.owner_id);
  }

  unregister(ownerId: string, scope = "", concurrent: readonly PromptDefinition[] = []): void {
    this.scopes.get(ownerId)?.delete(scope);
    this.prompts.unregister(ownerId, scope, concurrent);
    this.refreshOwner(ownerId);
  }

  /** Settings share one editable key across installations. Execution resolves the calling installation's declaration. */
  private refreshOwner(ownerId: string): void {
    const declarations = [...(this.scopes.get(ownerId)?.values() ?? [])];
    if (!declarations.length) { this.scopes.delete(ownerId); this.owners.delete(ownerId); return; }
    const enabled = declarations.filter(owner => owner.source.kind !== "plugin" || owner.source.state === "enabled");
    const owner = (enabled.length ? enabled : declarations).at(-1)!;
    this.owners.set(ownerId, { ...owner, prompts: this.prompts.registration(ownerId)?.prompts ?? [] });
  }

  registrations(): AgentDefinitionRegistration[] { return [...this.owners.values()].map(cloneAgentRegistration); }

  /** What one installation registered, running or not, never the settings aggregation: the Skill catalog reads its bodies here. */
  installation(ownerId: string, installId: string): AgentDefinitionRegistration | undefined {
    const registration = this.scopes.get(ownerId)?.get(installId);
    return registration && cloneAgentRegistration(registration);
  }

  /** One method an owner registered, as its current declaration has it: the body an instruction that follows it sends (`PromptDeclaration.skills`). */
  method(ownerId: string, skillId: string): AgentSkillRegistration | undefined {
    const method = this.owners.get(ownerId)?.methods?.find(item => item.skill_id === skillId);
    return method && structuredClone(method);
  }

  /**
   * Methods running owners declare for business work, one per declaring installation for an installed package's. Not a reference: who may
   * read one, and its exact `SkillSelection`, are the shared catalog's (`skills.catalog.list@1`), which reads the bodies with `installation`.
   * Since 9-2 the Assistant and Coding read the catalog, so nothing in production calls this: it is the register's own read view,
   * kept for tests and the development pages. A new consumer should read the catalog instead of adding one.
   */
  methods(): AgentSkillView[] {
    const view = (owner: AgentDefinitionRegistration, method: AgentSkillRegistration, install_id?: string): AgentSkillView => ({ key: keyOf(owner.owner_id, method.skill_id),
      owner_id: owner.owner_id, source: structuredClone(owner.source), skill_id: method.skill_id, name: method.name, summary: method.summary,
      tools: [...method.tools], ...(install_id ? { install_id } : {}) });
    const perInstallation = installationScopes(this.scopes);
    const installed = new Set(perInstallation.map(([, owner]) => owner.owner_id));
    const native = [...this.owners.values()].filter(owner => offering(owner) && !installed.has(owner.owner_id)).flatMap(owner => (owner.methods ?? []).map(method => view(owner, method)));
    return [...native, ...perInstallation.flatMap(([install_id, owner]) => (owner.methods ?? []).map(method => view(owner, method, install_id)))];
  }

  /**
   * The roles each installation of a running Plugin offers, by Plugin id and role id: those with an own prompt (`ownPrompt`). Which
   * installations count is the caller's scope (the project's and the Home's running install rows). `stopped` lists the remembered
   * declarations of installations that do not run too, to say why such a role cannot be chosen.
   */
  offeredRoles(locale: string | undefined = activeLocale() ?? undefined, stopped = false): OfferedRoleView[] {
    return installationScopes(this.scopes, stopped).filter(([, owner]) => owner.source.kind === "plugin").flatMap(([install_id, owner]) => {
      const display = agentDisplayModel([owner], locale, "role")[owner.owner_id]?.roles;
      return owner.roles.flatMap(role => {
        const prompt = ownPrompt(owner, role);
        const words = display?.[role.role_id] ?? role;
        return prompt ? [{ install_id, owner_id: owner.owner_id, source: structuredClone(owner.source), role_id: role.role_id,
          name: words.name, purpose: words.purpose, ...(role.brings?.host_tools ? { host_tools: [...role.brings.host_tools] } : {}), offered: offering(owner) }] : [];
      });
    });
  }

  /**
   * One installation's role material, never the settings aggregation's: `effective` is what a round is handed (the person's version
   * when they edited it and the prompt is not internal), `package` what the Plugin ships. No use is recorded here.
   * `asleep` reads the remembered declaration of an installation whose project sleeps; the caller has checked it is still on there.
   */
  roleMaterial(installId: string, pluginId: string, roleId: string, edition: "effective" | "package" = "effective", asleep = false): RoleMaterial {
    const owner = this.scopes.get(pluginId)?.get(installId);
    const role = owner && (asleep || offering(owner)) && owner.source.kind === "plugin" ? owner.roles.find(item => item.role_id === roleId) : undefined;
    const prompt = role && ownPrompt(owner!, role);
    if (!role || !prompt) throw agentDefinitionsErrors.not_found("Role prompt no longer available", { key: "common.error.character-removed" });
    const current = this.prompts.inForce(pluginId, prompt.prompt_id, prompt);
    const { body, use } = edition === "package"
      ? { body: prompt.body, use: { ...current.use, user_revision: null } } : current;
    const { user_revision } = use;
    return { plugin_id: pluginId, role_id: roleId, prompt_id: prompt.prompt_id, effective: user_revision === null ? "default" : "user", user_revision, body, brings: structuredClone(role.brings ?? {}), use };
  }

  roles(): AgentRoleView[] {
    return [...this.owners.values()].flatMap(owner => owner.roles.map(role => {
      // The parts the person can open; an internal one is never shown, so it is not counted either.
      const prompt_keys = role.prompt_ids.map(id => keyOf(owner.owner_id, id)).filter(key => !this.prompts.isInternal(key));
      if (owner.work_policies) for (const { owner_id, prompt_id } of WORK_POLICIES) prompt_keys.push(keyOf(owner_id, prompt_id));
      const edited = prompt_keys.some(key => this.prompts.edit(key) !== null);
      return { key: keyOf(owner.owner_id, `role:${role.role_id}`), owner_id: owner.owner_id, source: structuredClone(owner.source), role_id: role.role_id,
        name: role.name, purpose: role.purpose, execution: role.execution, changes_files: (role.brings?.host_tools ?? []).some(changesFiles), subagent: Boolean(role.subagent),
        prompt_keys, edited };
    }));
  }

  /** What each owner registered and what of it is not in effect, for developers; plus calls known to bypass the register. */
  diagnostics(locale?: string): AgentDefinitionsDiagnostics {
    const resolvedLocale = locale ?? activeLocale() ?? undefined;
    const used = this.prompts.useCounts(), shown = this.prompts.views(resolvedLocale);
    const owners = [...this.owners.values()].map(owner => {
      const views = shown.filter(view => view.owner_id === owner.owner_id);
      const issues: AgentDefinitionsDiagnostics["owners"][number]["issues"] = [];
      if (owner.source.kind === "plugin" && owner.source.state === "disabled") {
        issues.push({ level: "warning", text: readWorkbenchText("workbench.agent-definitions.plugin-disabled", resolvedLocale) });
      }
      for (const note of owner.notes ?? []) issues.push({ level: "warning", text: note });
      const stale = views.filter(view => view.default_updated);
      if (stale.length) {
        issues.push({
          level: "warning",
          text: readWorkbenchText("workbench.agent-definitions.stale-overrides", resolvedLocale, textArgs({
            count: stale.length,
            titles: listArg(stale.map(view => view.title)),
          })),
        });
      }
      const idle = views.filter(view => !used.has(view.key));
      if (idle.length) {
        issues.push({
          level: "info",
          text: readWorkbenchText("workbench.agent-definitions.unused-prompts", resolvedLocale, textArgs({
            count: idle.length,
            titles: listArg(idle.map(view => view.title)),
          })),
        });
      }
      return { owner_id: owner.owner_id, source: structuredClone(owner.source), prompts: views.filter(view => view.kind === "agent").length,
        instructions: views.filter(view => view.kind === "instruction").length, roles: owner.roles.length, ...(owner.methods?.length ? { methods: owner.methods.length } : {}),
        edited: views.filter(view => view.effective === "user").length, issues };
    });
    return { owners };
  }

}


// Only a display fallback for roles without their own localized purpose. The runtime resolves its own registered duty.
const EXECUTION_LABELS: Record<AgentRoleRegistration["execution"], string> = {
  "read-only": "workbench.characters.execution-read-only",
  "text-edit": "workbench.characters.execution-text-edit",
  operate: "workbench.characters.execution-operate",
};

/**
 * One Agent's declaration as registrations: its roles with what they may do (for the person to read; enforced elsewhere), its child roles,
 * and the prompts it declares, which say themselves what they are called.
 */
export function agentRegistration(ownerId: string, source: AgentDefinitionSource, manifest: AgentManifest | undefined, prompts: readonly PromptDefinition[]): AgentDefinitionRegistration {
  if (!manifest) return { owner_id: ownerId, source, prompts, roles: [] };
  const composable = prompts.filter(prompt => prompt.kind === "agent" && prompt.prompt_id !== manifest.conversation?.full?.prompt_id);
  const roles: AgentRoleRegistration[] = manifest.roles.map(role => {
    const prompt_ids = role.prompts ?? composable.map(prompt => prompt.prompt_id);
    const execution = role.execution ?? "read-only";
    return { role_id: role.role_id, name: role.name, purpose: readWorkbenchText(EXECUTION_LABELS[execution], "en"), execution, prompt_ids,
      brings: { ...(role.execution ? { execution: role.execution } : {}), ...(role.host_tools ? { host_tools: role.host_tools } : {}), ...(role.skills ? { skills: role.skills } : {}) } };
  });
  for (const child of manifest.subagents?.roles ?? []) {
    const execution = child.execution ?? "read-only";
    // A role declared both on its own (a delegated Work starts it) and as a child shares one entry and prompt in Settings.
    const sameRole = roles.find(role => role.role_id === child.role_id);
    if (sameRole?.execution === execution && sameRole.prompt_ids.includes(child.role_id)) {
      sameRole.subagent = true;
      continue;
    }
    roles.push({ role_id: child.role_id, name: child.name, purpose: readWorkbenchText(EXECUTION_LABELS[execution], "en"), execution,
      prompt_ids: prompts.some(prompt => prompt.prompt_id === child.role_id) ? [child.role_id] : [], subagent: true });
  }
  return { owner_id: ownerId, source, prompts, roles, ...(manifest.work_policies ? { work_policies: true } : {}) };
}

export interface BuiltinAgent { owner_id: string; source: AgentDefinitionSource; manifest: AgentManifest; prompts: readonly PromptDefinition[]; skills?: readonly AgentSkillDefinition[] }

const closeQuietly = (opened: { close(): void } | undefined) => { try { opened?.close(); } catch { /* already closed */ } };
// Both hold the Home's stores open: they go when the Home's held stores are released (a restore, its Host closing).
const registries = homeSlot("agent-definitions", () => ({ registry: undefined as AgentDefinitions | undefined }), { release: held => closeQuietly(held.registry) });
const declarations = homeSlot("agent-declarations", home => AgentDeclarations.open(resolveHomeDirectory(home)), { release: closeQuietly });

onHeldHomeSqliteReleased(covers => {
  dropHomeTablesWhere(registries, covers);
  dropHomeTablesWhere(declarations, covers);
});

/** A language preview may inspect an already opened register; it must never create its stores. */
export const openedAgentDefinitions = (homeDirectory: string): AgentDefinitions | undefined => existingHomeTable(homeDirectory, registries)?.registry;

/** Whether an owner's methods are offered: not while its plugin does not run (a remembered declaration, PG-051 RAC-196). */
const offering = (owner: AgentDefinitionRegistration) => owner.source.kind !== "plugin" || owner.source.state !== "disabled";
/** Running installations across scopes (every remembered one with `stopped`), each with its install id; the Host's own registrations (scope `""`) are none. */
const installationScopes = (scopes: ReadonlyMap<string, ReadonlyMap<string, AgentDefinitionRegistration>>, stopped = false): Array<[string, AgentDefinitionRegistration]> =>
  [...scopes.values()].flatMap(scope => [...scope].filter(([installId, owner]) => installId !== "" && (stopped || offering(owner))));

/** The Home's remembered installation declarations (PG-051 Q1 b), opened once. */
export const agentDeclarationsFor = (homeDirectory: string): AgentDeclarations => homeTable(homeDirectory, declarations);

/**
 * One register per Home, opened once, with the system's and built-in Plugins' definitions registered, and each installation's
 * remembered declaration as not running until the installation starts again.
 */
export function agentDefinitionsFor(homeDirectory: string, registrations: () => readonly AgentDefinitionRegistration[]): AgentDefinitions {
  // An empty path resolves to the working directory, and a Home would be made there.
  if (!homeDirectory) throw promptErrors.not_found("Missing Home for prompt registration", { key: "common.error.not-found" });
  const home = resolveHomeDirectory(homeDirectory), held = homeTable(home, registries);
  if (!held.registry) {
    const registry = held.registry = new AgentDefinitions(openHomeBlockDatabase(home, AGENT_DEFINITIONS_HOME_TABLES));
    for (const registration of registrations()) registry.register(registration);
    for (const kept of agentDeclarationsFor(home).all()) registry.register(notRunning(kept.registration), kept.install_id);
  }
  return held.registry;
}

/**
 * A Plugin's Manifest methods with the bodies its package ships, exactly as declared: a declared method is registered only with
 * the body of its id, and one without a body is left out with a note for the developer diagnostics.
 */
export function declaredMethods(declared: readonly AgentSkillDeclaration[], bodies: readonly AgentSkillDefinition[] = []): { methods: AgentSkillRegistration[]; notes: string[] } {
  const methods = declared.flatMap(method => {
    const content = bodies.find(item => item.skill_id === method.skill_id);
    return content?.body ? [{ skill_id: method.skill_id, name: method.name, summary: method.summary, tools: [...method.tools], body: content.body }] : [];
  });
  const notes = declared.filter(method => !methods.some(item => item.skill_id === method.skill_id)).map(method => `Method ${method.skill_id} is declared without a body in the package and was not registered`);
  return { methods, notes };
}

/** The platform modules' own prompts, grouped under their owners and added to any Agent registration of the same owner. */
export function withPlatformPrompts(registrations: readonly AgentDefinitionRegistration[], prompts: readonly OwnedPrompt[],
  sourceOf: (ownerId: string) => AgentDefinitionSource): AgentDefinitionRegistration[] {
  const merged = new Map(registrations.map(registration => [registration.owner_id, registration]));
  for (const { owner_id, ...prompt } of prompts) {
    const owner = merged.get(owner_id) ?? { owner_id, source: sourceOf(owner_id), prompts: [], roles: [] };
    merged.set(owner_id, { ...owner, prompts: [...owner.prompts, prompt] });
  }
  return [...merged.values()];
}

/**
 * An instruction's `role_id` must be a role the same owner declares (specs/archive/capability-pack/contract-design.md §4.2): otherwise the owner's
 * whole registration is refused, wherever it registers — a plugin's (`pluginAgentRegistration`) or the Host's own (`builtinRegistrations`).
 */
export function assertInstructionRoles(registration: AgentDefinitionRegistration): void {
  const roles = new Set(registration.roles.map(role => role.role_id));
  const stray = registration.prompts.find(prompt => prompt.role_id !== undefined && !roles.has(prompt.role_id));
  if (stray) throw promptErrors.instruction_role_unknown("Instruction role not declared by its owner", { key: "common.error.invalid" }, { owner_id: registration.owner_id, prompt_id: stray.prompt_id, role_id: stray.role_id! });
}

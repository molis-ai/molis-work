import type { PromptDefinition, PromptUse } from "../platform/model-prompts.js";
import type { AgentRoleDeclaration, AgentRoleExecution } from "../platform/plugin-agent.js";

/** Stable identity shared by every installation of the same Skill. */
export interface SkillRef {
  source: { kind: "plugin"; plugin_id: string };
  skill_id: string;
}

/** A catalog selection: this Skill of this installation, as it is now (decision 70: a Skill keeps only its latest version). */
export interface SkillSelection extends SkillRef {
  install_id: string;
}

/** Who a definition comes from. */
export type AgentDefinitionSource =
  | { kind: "system"; module: string; title: string }
  | { kind: "plugin"; plugin_id: string; title: string;
      /** An installed Plugin the person has stopped: its prompts stay visible and editable, but nothing calls them. */
      state?: "enabled" | "disabled" };

export interface AgentRoleRegistration {
  role_id: string;
  name: string;
  purpose: string;
  execution: AgentRoleExecution;
  /** The prompts it is composed from, in order. */
  prompt_ids: string[];
  /** What the declaration itself says of its reach, tools and Skills, for a round that works as this role somewhere else. A field not written there is not here either; a child role has none. */
  brings?: Pick<AgentRoleDeclaration, "execution" | "host_tools" | "skills">;
  /** A child role another role dispatches. */
  subagent?: boolean;
}

/** One owner's definitions, registered together (the system module, or one plugin installation). */
export interface AgentDefinitionRegistration {
  /** The shared policies a role uses appear under their actual owner in Settings. */
  work_policies?: true;
  /** `system:<module>` or the Plugin id. */
  owner_id: string;
  source: AgentDefinitionSource;
  /** Handed on to the prompt register (`horizontal/prompts`), which alone keeps and resolves them. */
  prompts: readonly PromptDefinition[];
  roles: AgentRoleRegistration[];
  /** Methods this owner offers to other Agents for business work, with their bodies (the Manifest's `methods`). */
  methods?: AgentSkillRegistration[];
  /** What the Host knows is not registered for this owner, and why (shown in developer diagnostics). */
  notes?: string[];
}

export interface AgentSkillRegistration {
  skill_id: string;
  name: string;
  /** When it applies. */
  summary: string;
  tools: string[];
  body: string;
}

/**
 * A registered method as its owner declared it. Who may read it, and its exact reference (`SkillSelection`), are the shared catalog's
 * (`skills.catalog.list@1`): this view names no second reference.
 */
export interface AgentSkillView {
  /** The installation that registered it, for a Plugin's. */
  install_id?: string;
  /** `<owner_id>/<skill_id>`. */
  key: string;
  owner_id: string;
  source: AgentDefinitionSource;
  skill_id: string;
  name: string;
  summary: string;
  tools: string[];
}

export interface AgentRoleView {
  key: string;
  owner_id: string;
  source: AgentDefinitionSource;
  role_id: string;
  name: string;
  purpose: string;
  execution: AgentRoleExecution;
  /** It is given tools that change files of the round's folder. */
  changes_files: boolean;
  subagent: boolean;
  prompt_keys: string[];
  /** Any of its prompts runs in the person's version. */
  edited: boolean;
}

/** Developer diagnostics: what each owner registered, and what of it is not in effect, with why. */
export interface AgentDefinitionsDiagnostics {
  owners: Array<{
    owner_id: string;
    source: AgentDefinitionSource;
    prompts: number;
    instructions: number;
    roles: number;
    methods?: number;
    edited: number;
    issues: Array<{ level: "warning" | "info"; text: string }>;
  }>;
}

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

/**
 * An offered role in one scope: its installation is one of the project's or the Home's running install rows. `assertCurrent` holds
 * while that row still runs the same Plugin.
 */
export interface ScopedRole { role: OfferedRoleView; project_id: string | null; assertCurrent(): void }

/** The title a role's Plugin shows with it. */
export const pluginTitleOf = (role: OfferedRoleView): string => role.source.kind === "plugin" ? role.source.title : role.owner_id;

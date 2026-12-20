import { parseExactActionReferences, type ActionDefinition, type ActionSchema, type ExactActionReference } from "../platform/actions.js";
import type { SkillRef } from "../services/agent-definitions.js";
import { parseSkillRefs, skillRefSchema } from "../services/skill-ref-schema.js";
import { ACTION_REFERENCE_SCHEMA } from "../platform/action-offers.js";
import { inputSchemaFor, type InferActionInput } from "../platform/action-input.js";
import { BLUEPRINT_PART_ORIGIN_SCHEMA, type BlueprintPartOrigin } from "../platform/blueprint-source.js";
import { objectSchema } from "../platform/object-schema.js";
import { TEXT_REF_SCHEMA, type TextRef } from "../platform/ui-text.js";
import { parseCharacterImportSnapshot, type CharacterImportSnapshot } from "./character-import.js";
import { characterErrors } from "./characters-errors.js";
import {
  CHARACTER_ROLE_READ_INPUT_SCHEMA, CHARACTER_ROLE_READ_OUTPUT_SCHEMA, CHARACTER_ROLE_SCHEMAS, CHARACTER_TEMPLATE_ADOPTION_RESULT_SCHEMA,
  personalRef, projectRef, type CharacterDefaultSelection, type CharacterDefaults, type CharacterMemberAddInput, type CharacterMemberResult,
  type CharacterMemberSaveInput, type CharacterMemberSectionInput, type CharacterMemberStateInput,
  type CharacterRoleCatalog, type CharacterRoleListInput, type CharacterRoleReadInput, type CharacterRoleReadOutput, type CharacterRoleResolution,
  type CharacterRoleResolveInput, type CharacterTemplateAdoptionResult, type CharacterContentReadInput,
  type EffectiveCharacterSelection, type PersonalCharacterRef, type ProjectCharacterMemberRef,
} from "./character-role-scope.js";
export * from "./character-import.js";
export {
  BLUEPRINT_PART_ORIGIN_SCHEMA,
  BLUEPRINT_SOURCE_SCHEMA,
  type BlueprintPartOrigin,
  type BlueprintSource,
} from "../platform/blueprint-source.js";
export {
  CHARACTER_ROLE_CATALOG_SCHEMA,
  CHARACTER_ROLE_CONTENT_SCHEMA,
  CHARACTER_ROLE_SCHEMAS,
  CHARACTER_ROLE_SNAPSHOT_SCHEMA,
  type CharacterDefaults,
  type CharacterImportedSkillEntry,
  type CharacterMemberAddInput,
  type CharacterMemberEntry,
  type CharacterMemberResult,
  type CharacterMemberSaveInput,
  type CharacterMemberSectionInput,
  type CharacterMemberStateInput,
  type CharacterOriginalEntry,
  type CharacterRoleAvailability,
  type CharacterRoleCatalog,
  type CharacterRoleContent,
  type CharacterRoleListInput,
  type CharacterRoleResolution,
  type CharacterRoleResolveInput,
  type CharacterRoleSnapshot,
  type CharacterRoleUnavailable,
  type CharacterContentReadInput,
  CHARACTER_DEFAULT_SELECTION_SCHEMA,
  CHARACTER_EFFECTIVE_SELECTION_SCHEMA,
  CHARACTER_ROLE_READ_INPUT_SCHEMA,
  CHARACTER_ROLE_READ_OUTPUT_SCHEMA,
  CHARACTER_ROLE_READ_RESULT_SCHEMA,
  CHARACTER_ROLE_REF_SCHEMA,
  CHARACTER_TASK_SELECTION_SCHEMA,
  characterMatchesSelection,
  CHARACTER_TEMPLATE_ADOPTION_RESULT_SCHEMA,
  type CharacterDefaultSelection,
  type CharacterRole,
  type CharacterRoleReadInput,
  type CharacterRoleReadOutput,
  type CharacterRoleReadQuery,
  type CharacterRoleReadResult,
  type CharacterRoleSection,
  type CharacterRoleRef,
  type CharacterSectionPatch,
  type CharacterSectionStatus,
  type CharacterTaskSelection,
  type CharacterTemplateAdoptionResult,
  type EffectiveCharacterSelection,
  type PersonalCharacterRef,
  type ProjectCharacterMemberRef,
  type ProjectCharacterRef,
} from "./character-role-scope.js";
export { characterErrors } from "./characters-errors.js";

export const CHARACTER_PLUGIN_ID = "system.characters";

export type CharacterState = "active" | "disabled" | "tombstoned";

/** Reusable character content declared by a scene package or draft. */
export interface RoleTemplate {
  title: TextRef;
  instructions: string;
  /** Omitted or null inherits the caller's selection. An empty list removes all Host tools. */
  host_tools?: string[] | null;
  /** Omitted or null inherits the explicit run selection. An empty list removes all actions. */
  action_tools?: ExactActionReference[] | null;
  /** The catalog Skills the role works with, named as a role or Character names them. */
  skills?: SkillRef[];
  materials?: TextRef;
  outputs?: TextRef;
  works_with?: string[];
}

// Action inputs keep objects open so the kernel's `withoutUndeclared` drops forged `owner` / extra fields (`W1-b`, `SPC-C06`),
// while `TEXT_REF_SCHEMA` itself keeps `additionalProperties: false` for direct `assertJsonMatches` declaration checks (`FSS-42`).
const ROLE_TEXT_REF_SCHEMA = (() => {
  const { additionalProperties: _omitRef, properties, ...base } = TEXT_REF_SCHEMA;
  const { additionalProperties: _omitArg, ...openItems } = properties.args.items;
  return { ...base, properties: { ...properties, args: { ...properties.args, items: openItems } } };
})();

/** Wire shape. TextRef combinations, parser semantics and UTF-16 limits belong to SDK validation. */
export const ROLE_TEMPLATE_SCHEMA = {
  type: "object",
  properties: {
    title: ROLE_TEXT_REF_SCHEMA,
    instructions: { type: "string" },
    host_tools: { type: ["array", "null"], items: { type: "string" } },
    action_tools: {
      type: ["array", "null"],
      items: { ...ACTION_REFERENCE_SCHEMA, required: ["capability_id", "provider_id"] },
    },
    skills: { type: "array", items: skillRefSchema },
    materials: ROLE_TEXT_REF_SCHEMA,
    outputs: ROLE_TEXT_REF_SCHEMA,
    works_with: { type: "array", items: { type: "string", minLength: 1 }, uniqueItems: true },
  },
  required: ["title", "instructions"],
} as const satisfies ActionSchema;

type CharacterTemplateSelection<Template> =
  | { layer: "personal" | "project"; selection: { kind: "create" }; template: Template }
  | { layer: "personal"; selection: { kind: "reuse"; role: PersonalCharacterRef } }
  | { layer: "project"; selection: { kind: "reuse"; role: ProjectCharacterMemberRef } };

type CharacterTemplateRequest = { origin: BlueprintPartOrigin; request_id: string };

/** Origin is provenance. The owner resolves the layer and references in the caller's trusted scope. */
export type CharacterTemplateAdoptionInput = CharacterTemplateRequest & CharacterTemplateSelection<RoleTemplate>;

const observation = { type: "string", pattern: "\\S" } as const;
/** A role a Plugin running in this project offers as a template: the Plugin's id (its `plugin_uuid`) and the role's id name it. */
export interface PluginRoleTemplateRef { plugin_id: string; role_id: string }
export interface PluginRoleTemplate extends PluginRoleTemplateRef { name: string; purpose: string; plugin_title: string }
const pluginTemplateRef = { plugin_id: observation, role_id: observation };
const templateRequest = { origin: BLUEPRINT_PART_ORIGIN_SCHEMA, request_id: observation };
// TextRef's combinations are checked by the SDK after the gateway checks the wire envelope.
type CharacterTemplateAdoptionEnvelope = CharacterTemplateRequest & CharacterTemplateSelection<InferActionInput<typeof ROLE_TEMPLATE_SCHEMA>>;
export const CHARACTER_TEMPLATE_ADOPTION_INPUT_SCHEMA = inputSchemaFor<CharacterTemplateAdoptionEnvelope>()({ oneOf: [
  objectSchema({
    ...templateRequest, layer: { enum: ["personal", "project"] }, selection: objectSchema({ kind: { const: "create" } }),
    template: ROLE_TEMPLATE_SCHEMA,
  }),
  objectSchema({
    ...templateRequest, layer: { const: "personal" }, selection: objectSchema({ kind: { const: "reuse" }, role: personalRef }),
  }),
  objectSchema({
    ...templateRequest, layer: { const: "project" }, selection: objectSchema({
      kind: { const: "reuse" }, role: projectRef,
    }),
  }),
] });

const READERS = ["user", "agent", "workflow", "mcp", "plugin"] as const;
const WRITERS = ["user", "agent", "mcp"] as const;
/** The role's current text and the files it imported: the person's own, not offered to plugins (Coding reads roles through `list` and `resolve`). */
const CONTENT_READERS = ["user", "agent", "workflow", "mcp"] as const;
/**
 * A role action. Plugins reach only the ones that name them (`roles.list`, `roles.resolve`): the rest are `plugin: false`, so the
 * rule that lets plugins reach agent actions does not hand them a person's role content or a way to change their roles (S-15).
 */
function roleAction<I, O>(capabilityId: string, operation: "query" | "command", title: string, description: string,
  audiences: readonly ("user" | "agent" | "workflow" | "mcp" | "plugin")[], schemas: { input: ActionSchema; output: ActionSchema },
  commandEffect: "local_write" | "destructive" = "local_write"): ActionDefinition<I, O> {
  return { capability_id: capabilityId, operation, action: { title, description, kind: operation === "query" ? "query" : "operation",
    effect: operation === "query" ? "read" : commandEffect, scope: "project", audiences: [...audiences], ...(audiences.includes("plugin") ? {} : { plugin: false }), permissions: [], subject_kinds: ["character"],
    input_schema: schemas.input, output_schema: schemas.output } };
}

/**
 * The person's roles (specs/onboarding-coverage/role-service-design.md §3), defined once here, where the Assistant, Coding and any
 * plugin that runs a person's role find them; Characters answers them. The person and the project come from the call: in personal
 * work there is no project layer. Choosing a role grants nothing: a role only narrows what a task already opens.
 */
export const characterRoleActions: {
  pluginTemplates: ActionDefinition<Record<string, never>, { templates: PluginRoleTemplate[] }>;
  adoptPluginTemplate: ActionDefinition<PluginRoleTemplateRef & { request_id: string }, CharacterTemplateAdoptionResult>;
  fromTemplate: ActionDefinition<CharacterTemplateAdoptionInput, CharacterTemplateAdoptionResult>;
  read: ActionDefinition<CharacterRoleReadInput, CharacterRoleReadOutput>;
  list: ActionDefinition<CharacterRoleListInput, CharacterRoleCatalog>;
  resolve: ActionDefinition<CharacterRoleResolveInput, CharacterRoleResolution>;
  content: ActionDefinition<CharacterContentReadInput, import("./character-role-scope.js").CharacterRoleContent>;
  memberAdd: ActionDefinition<CharacterMemberAddInput, CharacterMemberResult>;
  memberSave: ActionDefinition<CharacterMemberSaveInput, CharacterMemberResult>;
  memberSection: ActionDefinition<CharacterMemberSectionInput, CharacterMemberResult>;
  memberState: ActionDefinition<CharacterMemberStateInput, { role: CharacterMemberResult["role"] | null }>;
  defaults: ActionDefinition<CharacterDefaultSelection, { defaults: CharacterDefaults; effective: EffectiveCharacterSelection }>;
} = {
  pluginTemplates: roleAction("characters.roles.templates.list", "query", "List bundled roles", "List the roles supplied by plugins running in this project.", ["user"], {
    input: inputSchemaFor<Record<string, never>>()(objectSchema({})), output: objectSchema({ templates: { type: "array", items: objectSchema({ ...pluginTemplateRef, name: observation, purpose: observation, plugin_title: observation }) } }) }),
  adoptPluginTemplate: roleAction("characters.roles.templates.adopt", "command", "Adopt a bundled role", "Find the bundled role by plugin and role ID and create a project role from the plugin's text.", ["user"], {
    input: inputSchemaFor<PluginRoleTemplateRef & { request_id: string }>()(objectSchema({ ...pluginTemplateRef, request_id: observation })), output: CHARACTER_TEMPLATE_ADOPTION_RESULT_SCHEMA }),
  fromTemplate: roleAction("characters.from_template", "command", "Adopt a role template", "Create or reuse a role from the confirmed selection. Repeating the same request returns the original receipt.",
    ["user"], { input: CHARACTER_TEMPLATE_ADOPTION_INPUT_SCHEMA, output: CHARACTER_TEMPLATE_ADOPTION_RESULT_SCHEMA }),
  read: roleAction("characters.roles.read", "query", "Read roles and adoption receipts", "Read roles and receipts by role reference or adoption request.",
    ["user"], { input: CHARACTER_ROLE_READ_INPUT_SCHEMA, output: CHARACTER_ROLE_READ_OUTPUT_SCHEMA }),
  list: roleAction("characters.roles.list", "query", "List roles",
    "List personal roles with project usage counts and project roles with inherited or changed sections. Include both defaults, the effective role for new work and current availability for each role.", READERS, CHARACTER_ROLE_SCHEMAS.list),
  resolve: roleAction("characters.roles.resolve", "query", "Resolve the role for new work",
    "Resolve the role and stable selection for new work in order of explicit selection, project default, personal default and assistant itself. If an explicitly selected role is unavailable, refuse with the reason. Never silently substitute another role.", READERS, CHARACTER_ROLE_SCHEMAS.resolve),
  content: roleAction("characters.content.read", "query", "Read role content", "Read current content from the original role or its project membership.", CONTENT_READERS, CHARACTER_ROLE_SCHEMAS.content),
  memberAdd: roleAction("characters.members.add", "command", "Add a role to this project", "Add a personal role to the current project with both sections following the original.", WRITERS, CHARACTER_ROLE_SCHEMAS.memberAdd),
  memberSave: roleAction("characters.members.save", "command", "Save role changes",
    "Save selected role sections. If updating the original too, make those project sections follow it again.", WRITERS, CHARACTER_ROLE_SCHEMAS.memberSave),
  memberSection: roleAction("characters.members.section", "command", "Choose which role version to use",
    "For the selected role section, resume following the original or keep this project's own version.", WRITERS, CHARACTER_ROLE_SCHEMAS.memberSection),
  memberState: roleAction("characters.members.state", "command", "Manage a project role",
    "Enable, disable or remove this role in this project only. Removal keeps the original. Existing work retains the content captured at start.", WRITERS, CHARACTER_ROLE_SCHEMAS.memberState, "destructive"),
  defaults: roleAction("characters.defaults.set", "command", "Set a default role",
    "Set the personal or project default role. A project can explicitly use the assistant itself. Leaving the project default unset inherits the personal default.", WRITERS, CHARACTER_ROLE_SCHEMAS.defaults),
};

/** The current personal original. */
export interface CharacterRecord {
  character_id: string;
  owner_actor_id: string;
  state: CharacterState;
  title: string;
  instructions: string;
  /** null inherits the caller's set; [] deliberately removes all Host tools. */
  host_tools: string[] | null;
  /** null/absent inherits the explicit run selection; [] excludes every action. */
  action_tools?: ExactActionReference[] | null;
  /** Skills from the shared catalog this Character works with; absent: none. */
  skills?: SkillRef[];
  created_at: string;
  updated_at: string;
  import_snapshot?: CharacterImportSnapshot;
}

/** Immutable Artifact body, without credentials, execution state or approval. */
export type CharacterContent = import("./character-role-scope.js").CharacterRoleContent & { character_id: string };

export interface CharacterPatch {
  title: string;
  instructions: string;
  host_tools: string[] | null;
  /** null/absent inherits the explicit run selection; [] excludes every action. */
  action_tools?: ExactActionReference[] | null;
  /** Absent keeps the Skills the Character has; [] removes them all. */
  skills?: SkillRef[];
}

export interface CharactersQuery {
  list(): CharacterRecord[];
  get(characterId: string): CharacterRecord | null;
}

export interface CharactersCommand {
  create(patch: CharacterPatch): CharacterRecord;
  update(characterId: string, patch: CharacterPatch): CharacterRecord;
  setState(characterId: string, state: CharacterState): CharacterRecord;
}

export function parseCharacterContent(value: unknown): CharacterContent {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw characterErrors.invalid("Expected a character object", { key: "common.error.invalid" });
  const x = value as Record<string, unknown>;
  if (typeof x.character_id !== "string" || !x.character_id.trim() || x.character_id.length > 200
    || typeof x.title !== "string" || !x.title.trim()
    || typeof x.instructions !== "string") throw characterErrors.invalid("Missing character content or source", { key: "common.error.invalid" });
  return { character_id: x.character_id, title: x.title, instructions: x.instructions,
    host_tools: parseCharacterTools(x.host_tools),
    ...(x.action_tools === undefined ? {} : { action_tools: x.action_tools === null ? null : parseExactActionReferences(x.action_tools) }),
    ...(x.skills === undefined ? {} : { skills: parseSkillRefs(x.skills) }),
    ...(x.import_snapshot === undefined ? {} : { import_snapshot: parseCharacterImportSnapshot(x.import_snapshot) }) };
}

export function parseCharacterTools(value: unknown): string[] | null {
  if (value === null) return null;
  if (!Array.isArray(value) || value.some(tool => typeof tool !== "string"
    || !/^[a-z][a-z0-9-]{0,79}$/.test(tool)) || new Set(value).size !== value.length) throw characterErrors.invalid("Invalid or duplicate character tool", { key: "workbench.characters.error.tools-invalid" });
  return [...value] as string[];
}

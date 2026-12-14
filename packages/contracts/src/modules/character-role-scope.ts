import { inputSchemaFor } from "../platform/action-input.js";
import { ACTION_REFERENCE_SCHEMA } from "../platform/action-offers.js";
import type { ActionSchema, ExactActionReference } from "../platform/actions.js";
import { BLUEPRINT_PART_ORIGIN_SCHEMA, type BlueprintPartOrigin } from "../platform/blueprint-source.js";
import { objectSchema } from "../platform/object-schema.js";
import type { CharacterImportSnapshot } from "./character-import.js";
import type { SkillRef } from "../services/agent-definitions.js";
import { skillRefSchema } from "../services/skill-ref-schema.js";

/** Stable references. The owner resolves them in the caller's trusted scope. */
export type PersonalCharacterRef = { kind: "personal"; character_id: string };
export type ProjectCharacterMemberRef = { kind: "project"; member_id: string };
export type ProjectCharacterRef = ProjectCharacterMemberRef & { original: PersonalCharacterRef };
export type CharacterRoleRef = PersonalCharacterRef | ProjectCharacterRef;

export type CharacterRoleSection = "work_style" | "capabilities";
export type CharacterSectionStatus =
  | { mode: "follow" }
  | { mode: "override"; original_changed: boolean };

export type CharacterRole =
  | {
      layer: "personal";
      state: "active" | "disabled";
      current: PersonalCharacterRef;
      origin: BlueprintPartOrigin | null;
    }
  | {
      layer: "project";
      state: "active" | "disabled";
      current: ProjectCharacterRef;
      origin: BlueprintPartOrigin | null;
      sections: Record<CharacterRoleSection, CharacterSectionStatus>;
    };

export type CharacterDefaultSelection =
  | { layer: "personal"; selection: PersonalCharacterRef | null }
  | { layer: "project"; selection: ProjectCharacterMemberRef | { kind: "assistant" } | null };

export type CharacterTaskSelection = PersonalCharacterRef | ProjectCharacterMemberRef | { kind: "assistant" };

/** Whether a fixed version belongs to the selected original or project member. */
export function characterMatchesSelection(ref: CharacterRoleRef, selection: CharacterTaskSelection): boolean {
  if (ref.kind === "personal") return selection.kind === "personal" && selection.character_id === ref.character_id;
  return ref.kind === "project" && selection.kind === "project" && selection.member_id === ref.member_id;
}

export type EffectiveCharacterSelection =
  | { kind: "role"; source: "task"; role: CharacterRoleRef }
  | { kind: "role"; source: "project"; role: ProjectCharacterRef }
  | { kind: "role"; source: "personal"; role: PersonalCharacterRef }
  | { kind: "assistant"; source: "task" | "project" }
  | { kind: "assistant"; source: "assistant"; stopped_project_default?: ProjectCharacterMemberRef };

export type CharacterTemplateAdoptionResult = {
  outcome: "created" | "reused";
  origin: BlueprintPartOrigin;
  role: CharacterRole;
};

export type CharacterRoleReadQuery =
  | { by: "role"; role: PersonalCharacterRef | ProjectCharacterMemberRef }
  | { by: "request"; layer: "personal" | "project"; request_id: string };

export type CharacterRoleReadInput = { queries: CharacterRoleReadQuery[] };

export type CharacterRoleReadResult =
  | { kind: "missing" }
  | { kind: "role"; role: CharacterRole }
  | { kind: "receipt"; receipt: CharacterTemplateAdoptionResult; current: CharacterRole | null };

export type CharacterRoleReadOutput = { results: CharacterRoleReadResult[] };

const nonEmptyString = { type: "string", minLength: 1 } as const;
const nullValue = { type: "null" } as const;
export const personalRef = objectSchema({ kind: { const: "personal" }, character_id: nonEmptyString });
export const projectRef = objectSchema({ kind: { const: "project" }, member_id: nonEmptyString });
const assistant = objectSchema({ kind: { const: "assistant" } });
const projectRoleRef = objectSchema({ ...projectRef.properties, original: personalRef });
export const CHARACTER_ROLE_REF_SCHEMA: ActionSchema = { oneOf: [personalRef, projectRoleRef] };
/** A task's stable choice as a caller names it (never a version: the Host pins that): an original, a member, or the Assistant itself. */
export const CHARACTER_TASK_SELECTION_SCHEMA = { oneOf: [personalRef, projectRef, assistant] } as const;

const sectionStatus = { oneOf: [
  objectSchema({ mode: { const: "follow" } }),
  objectSchema({
    mode: { const: "override" },
    original_changed: { type: "boolean" },
  }),
] };
const state = { enum: ["active", "disabled"] };
const origin = { anyOf: [BLUEPRINT_PART_ORIGIN_SCHEMA, nullValue] };
const roleSchema: ActionSchema = { oneOf: [
  objectSchema({ layer: { const: "personal" }, state, current: personalRef, origin }),
  objectSchema({
    layer: { const: "project" },
    state,
    current: projectRoleRef,
    origin,
    sections: objectSchema({ work_style: sectionStatus, capabilities: sectionStatus }),
  }),
] };

export const CHARACTER_DEFAULT_SELECTION_SCHEMA = inputSchemaFor<CharacterDefaultSelection>()({ oneOf: [
  objectSchema({ layer: { const: "personal" }, selection: { oneOf: [personalRef, nullValue] } }),
  objectSchema({ layer: { const: "project" }, selection: { oneOf: [projectRef, assistant, nullValue] } }),
] });

export const CHARACTER_EFFECTIVE_SELECTION_SCHEMA: ActionSchema = { oneOf: [
  objectSchema({ kind: { const: "role" }, source: { const: "task" }, role: CHARACTER_ROLE_REF_SCHEMA }),
  objectSchema({ kind: { const: "role" }, source: { const: "project" }, role: projectRoleRef }),
  objectSchema({ kind: { const: "role" }, source: { const: "personal" }, role: personalRef }),
  objectSchema({ kind: { const: "assistant" }, source: { enum: ["task", "project"] } }),
  objectSchema({
    kind: { const: "assistant" },
    source: { const: "assistant" },
    stopped_project_default: projectRef,
  }, ["kind", "source"]),
] };

export const CHARACTER_TEMPLATE_ADOPTION_RESULT_SCHEMA: ActionSchema = objectSchema({
  outcome: { enum: ["created", "reused"] },
  origin: BLUEPRINT_PART_ORIGIN_SCHEMA,
  role: roleSchema,
});

const readBatchLimit = 128;
const readQuerySchema = { oneOf: [
  objectSchema({ by: { const: "role" }, role: { oneOf: [personalRef, projectRef] } }),
  objectSchema({ by: { const: "request" }, layer: { enum: ["personal", "project"] }, request_id: nonEmptyString }),
] } as const;

export const CHARACTER_ROLE_READ_INPUT_SCHEMA = inputSchemaFor<CharacterRoleReadInput>()(objectSchema({
  queries: { type: "array", minItems: 1, maxItems: readBatchLimit, items: readQuerySchema },
}));

export const CHARACTER_ROLE_READ_RESULT_SCHEMA: ActionSchema = { oneOf: [
  objectSchema({ kind: { const: "missing" } }),
  objectSchema({ kind: { const: "role" }, role: roleSchema }),
  objectSchema({
    kind: { const: "receipt" },
    receipt: CHARACTER_TEMPLATE_ADOPTION_RESULT_SCHEMA,
    current: { anyOf: [roleSchema, nullValue] },
  }),
] };

export const CHARACTER_ROLE_READ_OUTPUT_SCHEMA: ActionSchema = objectSchema({
  results: { type: "array", minItems: 1, maxItems: readBatchLimit, items: CHARACTER_ROLE_READ_RESULT_SCHEMA },
});

// ---- What a role says, the catalog and the fixed snapshot (specs/onboarding-coverage/role-service-design.md §2–§5) ---------------

/**
 * What a fixed version says. The same fields as a draft's content: `host_tools` null inherits the caller's set and [] removes every
 * Host tool; `action_tools` absent or null inherits the run's selection and [] excludes every action. A member's sections replace
 * `instructions` (work_style) or both tool fields (capabilities); the title always comes from the original.
 */
export interface CharacterRoleContent {
  title: string;
  instructions: string;
  host_tools: string[] | null;
  action_tools?: ExactActionReference[] | null;
  /** Skills from the shared catalog this role works with, as a declared role's `skills`. Absent: none. */
  skills?: SkillRef[];
  import_snapshot?: CharacterImportSnapshot;
}

/** The role a task runs with, fixed when it starts: the version it is, what that version says, and whose and where it is. */
export type CharacterRoleSnapshot = CharacterRoleContent & {
  ref: CharacterRoleRef;
  character_id: string;
  /** The project the member belongs to, or null for a personal original. */
  project_id: string | null;
  owner_actor_id: string;
  saved_at: string;
};

/** Why a role cannot be chosen now. The page words it; nothing stores the words. */
export type CharacterRoleUnavailable = "disabled" | "original_disabled";
export type CharacterRoleAvailability = { available: true } | { available: false; reason: CharacterRoleUnavailable };
/** What a role asks of a run: its tools, and the names of the Skills it imported (a run may pick some). */
type CharacterRoleTools = Pick<CharacterRoleContent, "host_tools" | "action_tools"> & { imported_skills?: CharacterImportedSkillEntry[] };
export type CharacterImportedSkillEntry = { id: string; name: string; compatibility: "portable" | "native-only"; reason?: string };

/** One of the person's originals: where it is used and whether it can be chosen. */
export type CharacterOriginalEntry = CharacterRoleTools & {
  ref: PersonalCharacterRef;
  title: string;
  state: "active" | "disabled";
  origin: BlueprintPartOrigin | null;
  /** Live members in projects, and how many of them changed a section. */
  use: { projects: number; changed: number };
  availability: CharacterRoleAvailability;
};

/** A member of this project as a role, with its original's title and the tools it asks for. */
export type CharacterMemberEntry = CharacterRoleTools & {
  role: Extract<CharacterRole, { layer: "project" }>;
  title: string;
  availability: CharacterRoleAvailability;
};

/**
 * Everything the picker and the two settings pages show, read once: the person's originals, this project's members (none in personal
 * work), the two default layers and the role a new task gets now. The capability-pack catalog reads scope, source and use from it too.
 */
export interface CharacterRoleCatalog {
  /** False in personal work: there is no project layer and no member. */
  in_project: boolean;
  originals: CharacterOriginalEntry[];
  members: CharacterMemberEntry[];
  defaults: CharacterDefaults;
  effective: EffectiveCharacterSelection;
}

export type CharacterDefaults = {
  personal: PersonalCharacterRef | null;
  project: ProjectCharacterMemberRef | { kind: "assistant" } | null;
};

/** What a task keeps when it starts: the effective value, the stable choice (never a version: the Host pins that) and its title. */
export type CharacterRoleResolution = { effective: EffectiveCharacterSelection; selection: CharacterTaskSelection; title?: string };

const roleTitle = { type: "string", minLength: 1 } as const;
const hostTools = { anyOf: [{ type: "array", items: { type: "string", pattern: "^[a-z][a-z0-9-]{0,79}$" } }, nullValue] } as const;
const actionTools = { anyOf: [{ type: "array", items: { ...ACTION_REFERENCE_SCHEMA, required: ["capability_id", "provider_id"] } }, nullValue] } as const;
const importedSkills = { type: "array", maxItems: 200, items: objectSchema({ id: nonEmptyString, name: { type: "string" }, compatibility: { enum: ["portable", "native-only"] }, reason: { type: "string" } },
  ["id", "name", "compatibility"]) } as const;
const availability = { oneOf: [
  objectSchema({ available: { const: true } }),
  objectSchema({ available: { const: false }, reason: { enum: ["disabled", "original_disabled"] } }),
] } as const;
const memberRoleSchema = (roleSchema.oneOf as readonly ActionSchema[])[1]!;
const roleSkills = { type: "array", items: skillRefSchema } as const;
const defaultsSchema = objectSchema({
  personal: { oneOf: [personalRef, nullValue] },
  project: { oneOf: [projectRef, assistant, nullValue] },
});
/** The content of a version. The import snapshot is checked by its own parser where it is read, not by the wire schema. */
export const CHARACTER_ROLE_CONTENT_SCHEMA = objectSchema({
  title: roleTitle, instructions: { type: "string" }, host_tools: hostTools, action_tools: actionTools, skills: roleSkills,
  import_snapshot: { type: "object" },
}, ["title", "instructions", "host_tools"]);

export const CHARACTER_ROLE_CATALOG_SCHEMA: ActionSchema = objectSchema({
  in_project: { type: "boolean" },
  originals: { type: "array", items: objectSchema({
    ref: personalRef, title: roleTitle, state, origin,
    use: objectSchema({ projects: { type: "integer", minimum: 0 }, changed: { type: "integer", minimum: 0 } }), availability,
    host_tools: hostTools, action_tools: actionTools, imported_skills: importedSkills,
  }, ["ref", "title", "state", "origin", "use", "availability", "host_tools"]) },
  members: { type: "array", items: objectSchema({ role: memberRoleSchema, title: roleTitle, availability, host_tools: hostTools, action_tools: actionTools, imported_skills: importedSkills },
    ["role", "title", "availability", "host_tools"]) },
  defaults: defaultsSchema,
  effective: CHARACTER_EFFECTIVE_SELECTION_SCHEMA,
});

export const CHARACTER_ROLE_SNAPSHOT_SCHEMA: ActionSchema = objectSchema({
  ...CHARACTER_ROLE_CONTENT_SCHEMA.properties, ref: CHARACTER_ROLE_REF_SCHEMA, character_id: nonEmptyString,
  project_id: { anyOf: [nonEmptyString, nullValue] }, owner_actor_id: nonEmptyString, saved_at: nonEmptyString,
}, ["title", "instructions", "host_tools", "ref", "character_id", "project_id", "owner_actor_id", "saved_at"]);

const roleRef = { oneOf: [personalRef, projectRef] } as const;
const taskSelection = { oneOf: [personalRef, projectRef, assistant] } as const;
const sectionName = { enum: ["work_style", "capabilities"] } as const;
const memberResult = objectSchema({ role: memberRoleSchema });

export type CharacterRoleListInput = Record<string, never>;
export type CharacterContentReadInput = { role: PersonalCharacterRef | ProjectCharacterMemberRef };
export type CharacterMemberAddInput = { character_id: string };
export type CharacterSectionPatch = { work_style?: { instructions: string }; capabilities?: Pick<CharacterRoleContent, "host_tools" | "action_tools" | "skills"> };
export type CharacterMemberSaveInput = CharacterSectionPatch & { member_id: string; original?: CharacterSectionPatch;
  follow?: CharacterRoleSection[] };
export type CharacterMemberSectionInput = { member_id: string; section: CharacterRoleSection; to: "follow" | "keep" };
export type CharacterMemberStateInput = { member_id: string; state: "active" | "disabled" | "removed"; restore?: boolean };
export type CharacterRoleResolveInput = { selection?: CharacterTaskSelection };
type ProjectRole = Extract<CharacterRole, { layer: "project" }>;

const sectionPatch = {
  work_style: objectSchema({ instructions: { type: "string" } }),
  capabilities: objectSchema({ host_tools: hostTools, action_tools: actionTools, skills: roleSkills }, ["host_tools"]),
};

export const CHARACTER_ROLE_SCHEMAS = {
  list: { input: inputSchemaFor<CharacterRoleListInput>()(objectSchema({})), output: CHARACTER_ROLE_CATALOG_SCHEMA },
  content: { input: inputSchemaFor<CharacterContentReadInput>()(objectSchema({ role: roleRef })), output: CHARACTER_ROLE_CONTENT_SCHEMA },
  memberAdd: { input: inputSchemaFor<CharacterMemberAddInput>()(objectSchema({ character_id: nonEmptyString })), output: memberResult as ActionSchema },
  memberSave: {
    input: inputSchemaFor<CharacterMemberSaveInput>()(objectSchema({
      member_id: nonEmptyString, original: objectSchema(sectionPatch, []), follow: { type: "array", items: sectionName },
      ...sectionPatch,
    }, ["member_id"])),
    output: memberResult as ActionSchema,
  },
  memberSection: {
    input: inputSchemaFor<CharacterMemberSectionInput>()(objectSchema({
      member_id: nonEmptyString, section: sectionName, to: { enum: ["follow", "keep"] },
    })),
    output: memberResult as ActionSchema,
  },
  memberState: {
    input: inputSchemaFor<CharacterMemberStateInput>()(objectSchema({
      member_id: nonEmptyString, state: { enum: ["active", "disabled", "removed"] }, restore: { type: "boolean" },
    }, ["member_id", "state"])),
    output: objectSchema({ role: { anyOf: [memberRoleSchema, nullValue] } }) as ActionSchema,
  },
  defaults: {
    input: CHARACTER_DEFAULT_SELECTION_SCHEMA,
    output: objectSchema({ defaults: defaultsSchema, effective: CHARACTER_EFFECTIVE_SELECTION_SCHEMA }) as ActionSchema,
  },
  resolve: {
    input: inputSchemaFor<CharacterRoleResolveInput>()(objectSchema({ selection: taskSelection }, [])),
    output: objectSchema({ effective: CHARACTER_EFFECTIVE_SELECTION_SCHEMA, selection: taskSelection, title: roleTitle }, ["effective", "selection"]) as ActionSchema,
  },
} as const;

export type CharacterMemberResult = { role: ProjectRole };

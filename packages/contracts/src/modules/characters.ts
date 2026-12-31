import { nonEmptyString, objectSchema, skillRefSchema, parseSkillRefs } from "../platform/shared-helpers.js";
import { defineErrorCodes } from "../platform/action-errors-and-client.js";
import { externalToolIdsWith } from "../platform/external-tools.js";
import { inputSchemaFor, ACTION_REFERENCE_SCHEMA, referencesAction, type ActionUsagePart, type ActionUsagesInput, type InferActionInput } from "../platform/action-types-meta.js";
import { type ActionSchema, type ExactActionReference, parseExactActionReferences, type ActionDefinition } from "../platform/actions.js";
import { BLUEPRINT_PART_ORIGIN_SCHEMA, type BlueprintPartOrigin } from "../platform/blueprints.js";
import type { SkillRef } from "../services/agent-definitions.js";
import type { AgentRoleExecution } from "../platform/plugin-agent.js";
import { TEXT_REF_SCHEMA, type TextRef } from "../platform/ui-surface-types.js";
import { characterRefKey, type CharacterChoiceRef, type CharacterRoleRef, type PersonalCharacterRef, type PluginCharacterRef,
  type ProjectCharacterMemberRef, type ProjectCharacterRef } from "./character-refs.js";

export * from "./character-refs.js";

export {
  BLUEPRINT_PART_ORIGIN_SCHEMA,
  BLUEPRINT_SOURCE_SCHEMA,
  type BlueprintPartOrigin,
  type BlueprintSource,
} from "../platform/blueprints.js";

// ── characters-errors.ts ──

/**
 * The Characters module's refusals, declared once. A character that is not there is not found (404); duplicate membership or reusing an adoption request
 * for different content is a conflict (409); other refusals are 400. The Host's door answers what the action answers (CHR-1).
 */
export const characterErrors = /* @__PURE__ */ defineErrorCodes("characters", {
  not_found: "not_found",
  conflict: "conflict",
  deleted: "invalid",
  disabled: "invalid",
  invalid: "invalid",
});

// ── character-import.ts ──

/** Portable, immutable copy of selected local Agent instructions and Skill resources. */
export const CHARACTER_IMPORT_RUNTIMES = externalToolIdsWith("character_import");
export type CharacterImportRuntimeId = typeof CHARACTER_IMPORT_RUNTIMES[number];
export interface CharacterImportRule { path: string; scope: "global" | "project"; content: string; condition?: string }
export interface CharacterImportFile { path: string; encoding: "utf8" | "base64"; content: string }
export interface CharacterImportSkill {
  id: string; name: string; description: string; path: string; files: CharacterImportFile[];
  compatibility: "portable" | "native-only"; reason?: string;
  /** Set by the scan when some of the package's resources were not read (its warnings say which): a native run refuses the package. */
  incomplete?: true;
}
export interface CharacterImportSnapshot {
  runtime_id: CharacterImportRuntimeId; config_root: string; project_root?: string; captured_at: string;
  rules: CharacterImportRule[]; skills: CharacterImportSkill[];
}
export interface CharacterImportSelection { rule_paths: string[]; skill_ids: string[] }
export interface CharacterImportCandidate {
  candidate_id: string; label: string; executable: string | null;
  snapshot: CharacterImportSnapshot; warnings: string[];
}
/** L5-16: the host buffers each source file and the snapshot's complete file contents. */
export const CHARACTER_IMPORT_LIMITS = { fileBytes: 8 * 1024 * 1024, totalBytes: 64 * 1024 * 1024 } as const;

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw characterErrors.invalid("Expected a character import object", { key: "common.error.invalid" });
  return value as Record<string, unknown>;
};
function string(value: unknown, label: string, { maxLength, empty = false }: { maxLength?: number; empty?: boolean } = {}): string {
  if (typeof value !== "string" || (!empty && !value.trim()) || value.includes("\0")) throw characterErrors.invalid(`Invalid ${label}`, { key: "common.error.invalid" });
  if (maxLength !== undefined && value.length > maxLength) throw characterErrors.invalid(`${label} exceeds its length limit`, { key: "common.error.invalid" });
  return value;
}
function absolute(value: unknown): string {
  const result = string(value, "source path", { maxLength: 4096 });
  if (!/^(?:\/|[A-Za-z]:[\\/])/.test(result) || /[\r\n]/.test(result) || result.split(/[\\/]/).some(part => part === "." || part === "..")) throw characterErrors.invalid("Expected an absolute source path without traversal", { key: "common.error.invalid" });
  return result;
}
function relative(value: unknown): string {
  const result = string(value, "skill resource path", { maxLength: 1024 });
  if (result.startsWith("/") || /[\\:\r\n]/.test(result) || result.split("/").some(part => !part || part === "." || part === "..")) throw characterErrors.invalid("Expected a safe relative skill resource path", { key: "workbench.characters.error.resource-path" });
  return result;
}
export function parseCharacterImportSnapshot(value: unknown): CharacterImportSnapshot {
  const x = object(value), limits = CHARACTER_IMPORT_LIMITS;
  if (!CHARACTER_IMPORT_RUNTIMES.includes(x.runtime_id as CharacterImportRuntimeId)) throw characterErrors.invalid("Unsupported character import runtime", { key: "workbench.characters.error.tool-unsupported" });
  const config_root = absolute(x.config_root), project_root = x.project_root === undefined ? undefined : absolute(x.project_root);
  const captured_at = string(x.captured_at, "capture timestamp", { maxLength: 40 });
  if (!/^\d{4}-\d\d-\d\dT/.test(captured_at) || !Number.isFinite(Date.parse(captured_at))) throw characterErrors.invalid("Invalid capture timestamp", { key: "common.error.invalid" });
  if (!Array.isArray(x.rules) || !Array.isArray(x.skills)) throw characterErrors.invalid("Expected rule and skill arrays", { key: "common.error.invalid" });
  const fileTooLarge = () => characterErrors.invalid("Imported file exceeds the byte limit", { key: "workbench.characters.error.file-limit", args: { limit: limits.fileBytes } });
  let bytes = 0;
  const size = (content: string, encoding: "utf8" | "base64") => {
    const maxUnits = encoding === "utf8" ? limits.fileBytes : Math.ceil(limits.fileBytes / 3) * 4;
    if (content.length > maxUnits) throw fileTooLarge();
    let amount: number;
    if (encoding === "base64") {
      const padding = content.endsWith("==") ? 2 : content.endsWith("=") ? 1 : 0;
      amount = content.length / 4 * 3 - padding;
      // A repeated regex group can overflow V8's regexp stack on multi-megabyte attachments.
      if (content.length % 4 !== 0 || /[^A-Za-z0-9+/]/.test(padding ? content.slice(0, -padding) : content)) throw characterErrors.invalid("Invalid base64 skill resource", { key: "common.error.invalid" });
    } else amount = new TextEncoder().encode(content).length;
    if (amount > limits.fileBytes) throw fileTooLarge();
    bytes += amount;
    if (bytes > limits.totalBytes) throw characterErrors.invalid("Character import exceeds the total byte limit", { key: "workbench.characters.error.import-limit", args: { limit: limits.totalBytes } });
  };
  const paths = new Set<string>();
  const rules = x.rules.map(value => {
    const rule = object(value), path = absolute(rule.path);
    if (paths.has(path) || !["global", "project"].includes(String(rule.scope))) throw characterErrors.invalid("Duplicate rule path or invalid scope", { key: "common.error.invalid" });
    if (rule.scope === "project" && !project_root) throw characterErrors.invalid("Project rule has no project root", { key: "common.error.invalid" });
    paths.add(path);
    const content = string(rule.content, "rule content", { empty: true }); size(content, "utf8");
    return { path, scope: rule.scope as "global" | "project", content,
      ...(rule.condition === undefined ? {} : { condition: string(rule.condition, "rule condition") }) };
  });
  const ids = new Set<string>();
  const skills = x.skills.map(value => {
    const skill = object(value), id = string(skill.id, "skill ID", { maxLength: 8192 }), path = absolute(skill.path);
    if (ids.has(id) || !["portable", "native-only"].includes(String(skill.compatibility))) throw characterErrors.invalid("Duplicate skill ID or invalid compatibility", { key: "common.error.invalid" });
    ids.add(id);
    if (!Array.isArray(skill.files) || !skill.files.length) throw characterErrors.invalid("Expected a nonempty skill resource list", { key: "common.error.invalid" });
    const filePaths = new Set<string>();
    const files = skill.files.map(value => {
      const file = object(value), path = relative(file.path);
      if (filePaths.has(path) || !["utf8", "base64"].includes(String(file.encoding))) throw characterErrors.invalid("Duplicate resource path or invalid encoding", { key: "common.error.invalid" });
      filePaths.add(path);
      const encoding = file.encoding as "utf8" | "base64", content = string(file.content, "skill resource", { empty: true });
      size(content, encoding); return { path, encoding, content };
    });
    if (!files.some(file => file.path === "SKILL.md" && file.encoding === "utf8")) throw characterErrors.invalid("Skill has no UTF-8 SKILL.md", { key: "workbench.characters.error.skill-incomplete" });
    if (skill.incomplete !== undefined && skill.incomplete !== true) throw characterErrors.invalid("Invalid incomplete flag on skill", { key: "common.error.invalid" });
    return { id, name: string(skill.name, "skill name"), description: string(skill.description, "skill description", { empty: true }), path, files,
      compatibility: skill.compatibility as "portable" | "native-only", ...(skill.reason === undefined ? {} : { reason: string(skill.reason, "compatibility reason") }),
      ...(skill.incomplete ? { incomplete: true as const } : {}) };
  });
  return { runtime_id: x.runtime_id as CharacterImportRuntimeId, config_root, ...(project_root ? { project_root } : {}), captured_at, rules, skills };
}

export function selectCharacterImportSnapshot(value: unknown, selection: CharacterImportSelection): CharacterImportSnapshot {
  const snapshot = parseCharacterImportSnapshot(value);
  const mismatch = () => characterErrors.invalid("Selection does not match the previewed import", { key: "workbench.characters.error.import-selection-invalid" });
  if (!selection || !Array.isArray(selection.rule_paths) || !Array.isArray(selection.skill_ids)) throw mismatch();
  const rulePaths = new Set(selection.rule_paths), skillIds = new Set(selection.skill_ids);
  const rules = snapshot.rules.filter(rule => rulePaths.has(rule.path)), skills = snapshot.skills.filter(skill => skillIds.has(skill.id));
  if (rules.length !== selection.rule_paths.length || skills.length !== selection.skill_ids.length) throw mismatch();
  if (!rules.length && !skills.length) throw characterErrors.invalid("No rules or skills selected", { key: "workbench.characters.error.import-selection-invalid" });
  return { ...snapshot, rules, skills };
}

// ── character-role-scope.ts ──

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
  | { layer: "project"; selection: ProjectCharacterMemberRef | PluginCharacterRef | { kind: "assistant" } | null };

export type CharacterTaskSelection = CharacterChoiceRef | { kind: "assistant" };

/** Whether a fixed version belongs to the selected original or project member. */
export function characterMatchesSelection(ref: CharacterRoleRef, selection: CharacterTaskSelection): boolean {
  return selection.kind !== "assistant" && characterRefKey(ref) === characterRefKey(selection);
}

export type EffectiveCharacterSelection =
  | { kind: "role"; source: "task"; role: CharacterRoleRef }
  | { kind: "role"; source: "project"; role: ProjectCharacterRef | PluginCharacterRef }
  | { kind: "role"; source: "personal"; role: PersonalCharacterRef }
  | { kind: "assistant"; source: "task" | "project" }
  | { kind: "assistant"; source: "assistant"; stopped_project_default?: ProjectCharacterMemberRef | PluginCharacterRef };

export type CharacterTemplateAdoptionResult = {
  outcome: "created" | "reused";
  origin: BlueprintPartOrigin;
  role: CharacterRole;
};

/**
 * Takes back what one adoption created. The adoption is named by its own request, never by the role, so nothing else can be removed. A local
 * write, like withdrawing one's own proposal: a role the person has made theirs stays, and the scene can make an untouched one again.
 */
export type CharacterTemplateRevertInput = { adopt_request_id: string; layer: "personal" | "project" };
/**
 * `removed`: the role that adoption made is gone from this layer, its original too unless another project uses it. `kept`: the person has
 * changed it since, or the adoption only reused it. `missing`: that request adopted nothing.
 */
export type CharacterTemplateRevertResult = { outcome: "removed"; role: CharacterRole["current"] } | { outcome: "kept" | "missing"; role: null };

export type CharacterRoleReadQuery =
  | { by: "role"; role: PersonalCharacterRef | ProjectCharacterMemberRef }
  | { by: "request"; layer: "personal" | "project"; request_id: string };

export type CharacterRoleReadInput = { queries: CharacterRoleReadQuery[] };

export type CharacterRoleReadResult =
  | { kind: "missing" }
  | { kind: "role"; role: CharacterRole }
  | { kind: "receipt"; receipt: CharacterTemplateAdoptionResult; current: CharacterRole | null };

export type CharacterRoleReadOutput = { results: CharacterRoleReadResult[] };

const nullValue = { type: "null" } as const;
const personalRef = objectSchema({ kind: { const: "personal" }, character_id: nonEmptyString });
const projectRef = objectSchema({ kind: { const: "project" }, member_id: nonEmptyString });
const pluginRef = objectSchema({ kind: { const: "plugin" }, plugin_id: nonEmptyString, role_id: nonEmptyString });
const assistant = objectSchema({ kind: { const: "assistant" } });
const projectRoleRef = objectSchema({ ...projectRef.properties, original: personalRef });
export const CHARACTER_ROLE_REF_SCHEMA: ActionSchema = { oneOf: [personalRef, projectRoleRef, pluginRef] };
/** A task's stable choice as a caller names it (never a version: the Host pins that): an original, a member, a Plugin's role, or the Assistant itself. */
export const CHARACTER_TASK_SELECTION_SCHEMA = { oneOf: [personalRef, projectRef, pluginRef, assistant] } as const;
/** The role a round is asked to work as, and which of its Skills (`AgentChosenNow`), in an action's input. */
export const CHOSEN_CHARACTER_PROPERTIES = { character: { anyOf: [CHARACTER_TASK_SELECTION_SCHEMA, { type: "null" }] }, character_skill_ids: { type: "array", items: { type: "string", minLength: 1 } } } as const;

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
  objectSchema({ layer: { const: "project" }, selection: { oneOf: [projectRef, pluginRef, assistant, nullValue] } }),
] });

export const CHARACTER_EFFECTIVE_SELECTION_SCHEMA: ActionSchema = { oneOf: [
  objectSchema({ kind: { const: "role" }, source: { const: "task" }, role: CHARACTER_ROLE_REF_SCHEMA }),
  objectSchema({ kind: { const: "role" }, source: { const: "project" }, role: { oneOf: [projectRoleRef, pluginRef] } }),
  objectSchema({ kind: { const: "role" }, source: { const: "personal" }, role: personalRef }),
  objectSchema({ kind: { const: "assistant" }, source: { enum: ["task", "project"] } }),
  objectSchema({
    kind: { const: "assistant" },
    source: { const: "assistant" },
    stopped_project_default: { oneOf: [projectRef, pluginRef] },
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
  /** The project the member belongs to or the Plugin's role is used in, or null for a personal original. */
  project_id: string | null;
  owner_actor_id: string;
  saved_at: string;
  /** How far a Plugin's role acts, where it says so: the round it is chosen for acts no further. */
  execution?: AgentRoleExecution;
};

/** Why a role cannot be chosen now. The page words it; nothing stores the words. */
const UNAVAILABLE_REASONS = ["disabled", "original_disabled", "plugin_stopped", "plugin_duplicate"] as const;
/** `plugin_stopped`: its Plugin is installed here and does not run. `plugin_duplicate`: the same Plugin offers it from two installations. */
export type CharacterRoleUnavailable = typeof UNAVAILABLE_REASONS[number];
/** What the person is told when a choice cannot run for that reason. */
export const CHARACTER_UNAVAILABLE_KEYS = {
  disabled: "common.error.character-disabled",
  original_disabled: "common.error.character-original-disabled",
  plugin_stopped: "common.error.character-plugin-stopped",
  plugin_duplicate: "workbench.plugin-role-offers.error.duplicate",
} as const satisfies Record<CharacterRoleUnavailable, string>;
export type CharacterRoleAvailability = { available: true } | { available: false; reason: CharacterRoleUnavailable };
/** What a role asks of a run: its tools, and the names of the Skills it imported (a run may pick some). */
type CharacterRoleTools = Pick<CharacterRoleContent, "host_tools" | "action_tools" | "skills"> & { imported_skills?: CharacterImportedSkillEntry[] };
export type CharacterImportedSkillEntry = { id: string; name: string; compatibility: "portable" | "native-only"; reason?: string };

/** What was asked about that a role may use, by the actions and Skills it names: for whoever answers where those are used. */
export const roleUsageParts = ({ action_tools, skills }: Pick<CharacterRoleContent, "action_tools" | "skills">, asked: ActionUsagesInput): ActionUsagePart[] => [
  ...(action_tools ?? []).filter(ref => referencesAction(ref, asked)).map(ref => ({ kind: "action" as const, id: ref.capability_id })),
  ...(skills ?? []).flatMap(({ source, skill_id }) => source.kind === "plugin" && source.plugin_id === asked.plugin_id ? [{ kind: "skill" as const, id: skill_id }] : []),
];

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
 * A role a Plugin of this project brings, usable without adopting it. The names are the Plugin's own, in the page's language, and its
 * instructions are read from the Plugin when a turn starts. Uninstalling the Plugin takes the entry out.
 */
export type CharacterPluginRoleEntry = CharacterRoleTools & {
  ref: PluginCharacterRef;
  title: string;
  purpose: string;
  plugin_title: string;
  /** `disabled`: the person turned it off in this project. The Plugin and other projects are not affected. */
  state: "active" | "disabled";
  availability: CharacterRoleAvailability;
};

/**
 * Everything the picker and the two settings pages show, read once: the person's originals, this project's members (none in personal
 * work), the roles its Plugins bring, the two default layers and the role a new task gets now. The capability-pack catalog reads scope, source and use from it too.
 */
export interface CharacterRoleCatalog {
  /** False in personal work: there is no project layer and no member. */
  in_project: boolean;
  originals: CharacterOriginalEntry[];
  members: CharacterMemberEntry[];
  plugin_roles: CharacterPluginRoleEntry[];
  defaults: CharacterDefaults;
  effective: EffectiveCharacterSelection;
}

export type CharacterDefaults = {
  personal: PersonalCharacterRef | null;
  project: ProjectCharacterMemberRef | PluginCharacterRef | { kind: "assistant" } | null;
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
  objectSchema({ available: { const: false }, reason: { enum: UNAVAILABLE_REASONS } }),
] } as const;
const memberRoleSchema = (roleSchema.oneOf as readonly ActionSchema[])[1]!;
const roleSkills = { type: "array", items: skillRefSchema } as const;
const defaultsSchema = objectSchema({
  personal: { oneOf: [personalRef, nullValue] },
  project: { oneOf: [projectRef, pluginRef, assistant, nullValue] },
});
const pluginRoleEntry = objectSchema({ ref: pluginRef, title: roleTitle, purpose: { type: "string" }, plugin_title: nonEmptyString, state, availability, host_tools: hostTools });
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
    host_tools: hostTools, action_tools: actionTools, skills: roleSkills, imported_skills: importedSkills,
  }, ["ref", "title", "state", "origin", "use", "availability", "host_tools"]) },
  members: { type: "array", items: objectSchema({ role: memberRoleSchema, title: roleTitle, availability, host_tools: hostTools, action_tools: actionTools, skills: roleSkills, imported_skills: importedSkills },
    ["role", "title", "availability", "host_tools"]) },
  plugin_roles: { type: "array", items: pluginRoleEntry },
  defaults: defaultsSchema,
  effective: CHARACTER_EFFECTIVE_SELECTION_SCHEMA,
});

const roleRef = { oneOf: [personalRef, projectRef, pluginRef] } as const;
const sectionName = { enum: ["work_style", "capabilities"] } as const;
/** What a member keeps of one section: it follows the original, or the person changed it, with what the original said then. */
export type CharacterMemberSections = {
  work_style: { mode: "follow" } | { mode: "override"; acknowledged: string };
  capabilities: { mode: "follow" } | { mode: "override"; acknowledged: CharacterSectionCapabilities; value: CharacterSectionCapabilities };
};
type CharacterSectionCapabilities = Pick<CharacterRoleContent, "host_tools" | "action_tools" | "skills">;
/** An original as one write found it. `instructions` is the member's own way of working, where it changed that section. */
export type CharacterOriginalBefore = Pick<CharacterRecord, "title" | "instructions" | "host_tools" | "action_tools" | "skills" | "state">;
export type CharacterMemberBefore = { state: "active" | "disabled" | "removed"; sections: CharacterMemberSections; instructions?: string };
/**
 * What one write of the person's roles changed, for `characters.restore`: each part it touched as it stood before (null: it was not there), and
 * `updated_at` or `after`, how it was left. A part that stands otherwise by now is not put back.
 */
export type CharacterChange = {
  original?: { character_id: string; updated_at: string; before: CharacterOriginalBefore | null };
  member?: { member_id: string; updated_at: string; before: CharacterMemberBefore | null };
  default?: { layer: "personal" | "project"; before: CharacterDefaults["personal"] | CharacterDefaults["project"]; after: CharacterDefaults["personal"] | CharacterDefaults["project"] };
};
const capabilities = objectSchema({ host_tools: hostTools, action_tools: actionTools, skills: roleSkills }, ["host_tools"]), follow = objectSchema({ mode: { const: "follow" } });
const storedDefault = { oneOf: [personalRef, projectRef, pluginRef, assistant, nullValue] };
export const CHARACTER_CHANGE_SCHEMA = objectSchema({
  original: objectSchema({ character_id: nonEmptyString, updated_at: nonEmptyString, before: { oneOf: [nullValue, objectSchema({ title: roleTitle, instructions: { type: "string" }, host_tools: hostTools, action_tools: actionTools,
    skills: roleSkills, state: { enum: ["active", "disabled"] } }, ["title", "instructions", "host_tools", "state"])] } }),
  member: objectSchema({ member_id: nonEmptyString, updated_at: nonEmptyString, before: { oneOf: [nullValue, objectSchema({ state: { enum: ["active", "disabled", "removed"] }, instructions: { type: "string" }, sections: objectSchema({
    work_style: { oneOf: [follow, objectSchema({ mode: { const: "override" }, acknowledged: { type: "string" } })] },
    capabilities: { oneOf: [follow, objectSchema({ mode: { const: "override" }, acknowledged: capabilities, value: capabilities })] } }) }, ["state", "sections"])] } }),
  default: objectSchema({ layer: { enum: ["personal", "project"] }, before: storedDefault, after: storedDefault }),
}, []) as ActionSchema;
/** Every write that says so in `undo` is put back by this one command. */
export const CHARACTER_UNDO = { capability_id: "characters.restore", input: { change: "undo" } } as const;
const memberResult = objectSchema({ role: memberRoleSchema, undo: CHARACTER_CHANGE_SCHEMA }, ["role"]);

export type CharacterRoleListInput = Record<string, never>;
export type CharacterContentReadInput = { role: CharacterChoiceRef };
export type CharacterMemberAddInput = { character_id: string; request_id?: string };
export type CharacterSectionPatch = { work_style?: { instructions: string }; capabilities?: Pick<CharacterRoleContent, "host_tools" | "action_tools" | "skills"> };
export type CharacterMemberSaveInput = CharacterSectionPatch & { member_id: string; original?: CharacterSectionPatch;
  follow?: CharacterRoleSection[] };
export type CharacterMemberSectionInput = { member_id: string; section: CharacterRoleSection; to: "follow" | "keep" };
export type CharacterMemberStateInput = { member_id: string; state: "active" | "disabled" | "removed"; restore?: boolean };
export type CharacterPluginRoleStateInput = Omit<PluginCharacterRef, "kind"> & { state: "active" | "disabled" };
export type CharacterRoleResolveInput = { selection?: CharacterTaskSelection };
type ProjectRole = Extract<CharacterRole, { layer: "project" }>;

const observation = { type: "string", pattern: "\\S" } as const;
const sectionPatch = {
  work_style: objectSchema({ instructions: { type: "string" } }),
  capabilities: objectSchema({ host_tools: hostTools, action_tools: actionTools, skills: roleSkills }, ["host_tools"]),
};

export const CHARACTER_ROLE_SCHEMAS = {
  list: { input: inputSchemaFor<CharacterRoleListInput>()(objectSchema({})), output: CHARACTER_ROLE_CATALOG_SCHEMA },
  content: { input: inputSchemaFor<CharacterContentReadInput>()(objectSchema({ role: roleRef })), output: CHARACTER_ROLE_CONTENT_SCHEMA },
  memberAdd: { input: inputSchemaFor<CharacterMemberAddInput>()(objectSchema({ character_id: nonEmptyString, request_id: observation }, ["character_id"])), output: memberResult as ActionSchema },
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
    output: objectSchema({ role: { anyOf: [memberRoleSchema, nullValue] }, title: roleTitle, undo: CHARACTER_CHANGE_SCHEMA }, ["role"]) as ActionSchema,
  },
  pluginRoleState: {
    input: inputSchemaFor<CharacterPluginRoleStateInput>()(objectSchema({ plugin_id: nonEmptyString, role_id: nonEmptyString, state: { enum: ["active", "disabled"] } })),
    output: objectSchema({ role: pluginRoleEntry }) as ActionSchema,
  },
  defaults: {
    input: CHARACTER_DEFAULT_SELECTION_SCHEMA,
    output: objectSchema({ defaults: defaultsSchema, effective: CHARACTER_EFFECTIVE_SELECTION_SCHEMA, undo: CHARACTER_CHANGE_SCHEMA }, ["defaults", "effective"]) as ActionSchema,
  },
  resolve: {
    input: inputSchemaFor<CharacterRoleResolveInput>()(objectSchema({ selection: CHARACTER_TASK_SELECTION_SCHEMA }, [])),
    output: objectSchema({ effective: CHARACTER_EFFECTIVE_SELECTION_SCHEMA, selection: CHARACTER_TASK_SELECTION_SCHEMA, title: roleTitle }, ["effective", "selection"]) as ActionSchema,
  },
} as const;

/** `undo`: what `characters.restore` takes; absent when nothing changed. */
export type CharacterMemberResult = { role: ProjectRole; undo?: CharacterChange };

// ── characters.ts ──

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

/** The Plugin's id (its `plugin_uuid`) and the role's id: what the person copies into a role of their own. */
export type PluginRoleTemplateRef = Omit<PluginCharacterRef, "kind">;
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
  undo?: typeof CHARACTER_UNDO, deletes?: true): ActionDefinition<I, O> {
  return { capability_id: capabilityId, operation, action: { title, description, kind: operation === "query" ? "query" : "operation",
    effect: operation === "query" ? "read" : "local_write", scope: "project", audiences: [...audiences], ...(audiences.includes("plugin") ? {} : { plugin: false }), permissions: [], subject_kinds: ["character"],
    input_schema: schemas.input, output_schema: schemas.output, ...(undo ? { undo } : {}), ...(deletes ? { deletes } : {}) } };
}

/**
 * The person's roles (specs/onboarding-coverage/role-service-design.md §3), defined once here, where the Assistant, Coding and any
 * plugin that runs a person's role find them; Characters answers them. The person and the project come from the call: in personal
 * work there is no project layer. Choosing a role grants nothing: a role only narrows what a task already opens.
 */
export const characterRoleActions: {
  pluginRoleState: ActionDefinition<CharacterPluginRoleStateInput, { role: CharacterPluginRoleEntry }>;
  adoptPluginTemplate: ActionDefinition<PluginRoleTemplateRef & { request_id: string }, CharacterTemplateAdoptionResult>;
  fromTemplate: ActionDefinition<CharacterTemplateAdoptionInput, CharacterTemplateAdoptionResult>;
  revertTemplate: ActionDefinition<CharacterTemplateRevertInput, CharacterTemplateRevertResult>;
  read: ActionDefinition<CharacterRoleReadInput, CharacterRoleReadOutput>;
  list: ActionDefinition<CharacterRoleListInput, CharacterRoleCatalog>;
  resolve: ActionDefinition<CharacterRoleResolveInput, CharacterRoleResolution>;
  content: ActionDefinition<CharacterContentReadInput, import("./characters.js").CharacterRoleContent>;
  memberAdd: ActionDefinition<CharacterMemberAddInput, CharacterMemberResult>;
  memberSave: ActionDefinition<CharacterMemberSaveInput, CharacterMemberResult>;
  memberSection: ActionDefinition<CharacterMemberSectionInput, CharacterMemberResult>;
  memberState: ActionDefinition<CharacterMemberStateInput, { role: CharacterMemberResult["role"] | null; title?: string; undo?: CharacterChange }>;
  defaults: ActionDefinition<CharacterDefaultSelection, { defaults: CharacterDefaults; effective: EffectiveCharacterSelection; undo?: CharacterChange }>;
  restore: ActionDefinition<{ change: CharacterChange }, { restored: true }>;
} = {
  pluginRoleState: roleAction("characters.plugin_roles.state", "command", "Turn a plugin's role on or off here",
    "Turn a role that a plugin brings on or off in this project only. Existing work retains the content captured at start.", ["user"], CHARACTER_ROLE_SCHEMAS.pluginRoleState),
  adoptPluginTemplate: roleAction("characters.roles.templates.adopt", "command", "Copy a plugin's role", "Copy a role a plugin brings, as it reads now, into a role of the person's own, added to this project. The copy no longer follows the plugin.", ["user"], {
    input: inputSchemaFor<PluginRoleTemplateRef & { request_id: string }>()(objectSchema({ ...pluginTemplateRef, request_id: observation })), output: CHARACTER_TEMPLATE_ADOPTION_RESULT_SCHEMA }),
  fromTemplate: roleAction("characters.from_template", "command", "Adopt a role template", "Create or reuse a role from the confirmed selection. Repeating the same request returns the original receipt.",
    ["user"], { input: CHARACTER_TEMPLATE_ADOPTION_INPUT_SCHEMA, output: CHARACTER_TEMPLATE_ADOPTION_RESULT_SCHEMA }),
  revertTemplate: roleAction("characters.from_template.revert", "command", "Take back an adopted role template", "Remove the role one adoption created, unless the person has changed it since. Its original stays while another project uses it.",
    ["user"], {
      input: inputSchemaFor<CharacterTemplateRevertInput>()(objectSchema({ adopt_request_id: observation, layer: { enum: ["personal", "project"] } })),
      output: { oneOf: [objectSchema({ outcome: { const: "removed" }, role: { oneOf: [personalRef, projectRoleRef] } }), objectSchema({ outcome: { enum: ["kept", "missing"] }, role: { type: "null" } })] },
    }),
  read: roleAction("characters.roles.read", "query", "Read roles and adoption receipts", "Read roles and receipts by role reference or adoption request.",
    ["user"], { input: CHARACTER_ROLE_READ_INPUT_SCHEMA, output: CHARACTER_ROLE_READ_OUTPUT_SCHEMA }),
  list: roleAction("characters.roles.list", "query", "List roles",
    "List personal roles with project usage counts, project roles with inherited or changed sections, and the roles this project's plugins bring. Include both defaults, the effective role for new work and current availability for each role.", READERS, CHARACTER_ROLE_SCHEMAS.list),
  resolve: roleAction("characters.roles.resolve", "query", "Resolve the role for new work",
    "Resolve the role and stable selection for new work in order of explicit selection, project default, personal default and assistant itself. If an explicitly selected role is unavailable, refuse with the reason. Never silently substitute another role.", READERS, CHARACTER_ROLE_SCHEMAS.resolve),
  content: roleAction("characters.content.read", "query", "Read role content", "Read current content from the original role, its project membership or a role one of this project's plugins brings. A plugin's role that is turned off here is refused.", CONTENT_READERS, CHARACTER_ROLE_SCHEMAS.content),
  memberAdd: roleAction("characters.members.add", "command", "Add a role to this project", "Add a personal role to the current project with both sections following the original.", WRITERS, CHARACTER_ROLE_SCHEMAS.memberAdd, CHARACTER_UNDO),
  memberSave: roleAction("characters.members.save", "command", "Save role changes",
    "Save selected role sections. If updating the original too, make those project sections follow it again.", WRITERS, CHARACTER_ROLE_SCHEMAS.memberSave, CHARACTER_UNDO),
  memberSection: roleAction("characters.members.section", "command", "Choose which role version to use",
    "For the selected role section, resume following the original or keep this project's own version.", WRITERS, CHARACTER_ROLE_SCHEMAS.memberSection, CHARACTER_UNDO),
  // It removes a role as well as switching one: a deletion to whoever is not the person or their AI. `title` names the role it removed.
  memberState: roleAction("characters.members.state", "command", "Manage a project role",
    "Enable, disable or remove this role in this project only. Removal keeps the original. Existing work retains the content captured at start.", WRITERS, CHARACTER_ROLE_SCHEMAS.memberState, CHARACTER_UNDO, true),
  defaults: roleAction("characters.defaults.set", "command", "Set a default role",
    "Set the personal or project default role. A project can explicitly use the assistant itself. Leaving the project default unset inherits the personal default.", WRITERS, CHARACTER_ROLE_SCHEMAS.defaults, CHARACTER_UNDO),
  restore: roleAction("characters.restore", "command", "Take back a role change", "Put back what one change of the person's roles replaced, with the undo it returned. Refused once the role was changed again.", ["user", "agent"],
    { input: objectSchema({ change: CHARACTER_CHANGE_SCHEMA }), output: objectSchema({ restored: { const: true } }) }),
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
export type CharacterContent = import("./characters.js").CharacterRoleContent & { character_id: string };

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

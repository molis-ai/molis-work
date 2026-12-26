import { isRecord, canonicalJsonText } from "./json-value.js";
import { intakeMaterial, isArtifactCompareAction, isArtifactPinAction, isArtifactPreviewAction, type ActionIntake, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { ATTENTION_CATEGORIES, isAttentionName } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { ATTENTION_SYNC_COLLECTION, ATTENTION_SYNC_COLLECTION_ID, PLUGIN_ATTENTION_WRITE_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { isPluginConnectionSlotId, PLUGIN_CONNECTIONS_PERMISSION, type PluginConnectionsDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { LOCALE_TAG } from "@molis-ai/molis-work-contracts/platform/ui";
import { NOTIFICATION_LEVELS, REMINDER_CHANNEL_ID } from "@molis-ai/molis-work-contracts/platform/notifications";
import { isPluginOrPlatformId } from "@molis-ai/molis-work-contracts/platform/plugin-identity";
import { keyOwnerProblem, textPrefixProblem, textRefProblems, pluginTextOwner, type TextOwner } from "./ui/text-lookup.js";
import { OBSERVATION_ENTRIES, OBSERVATION_FACT_PATTERN } from "@molis-ai/molis-work-contracts/services/observation";

// 「成果库只收人要留存、引用的固定版本」(AGENTS.md; specs/artifact-positioning A1, A4b, A7): a type a plugin pins is named, can be
// previewed by its owner, and says how it is fixed, compared and continued from. Only the built-in plugins were held to this, by a
// test; a Manifest read anywhere else could produce a version nobody can read. The rule is part of Manifest parsing, so the
// author-time check, the CLI, Runtime install and the development loader all apply the same one.

type Part = Record<string, unknown>;

type Role = "preview" | "pin" | "compare";

/** What each action a type names must be: the plugin's own, of the contract's shape, with the operation that kind of action has. */
const ROLES: Readonly<Record<Role, { label: string; operation: "query" | "command"; matches(action: object): boolean }>> = {
  preview: { label: "preview", operation: "query", matches: isArtifactPreviewAction },
  pin: { label: "pin", operation: "command", matches: isArtifactPinAction },
  compare: { label: "compare", operation: "query", matches: isArtifactCompareAction },
};

/**
 * What stops the 成果 types of a Manifest from being kept in the 成果库, in the order a reader goes through them: each produced
 * type (name, preview, pin, compare), the fields a type no longer carries, then each 「从这一版继续」 intake's types. `manifest` has passed
 * the shape rules; what it does not promise (a title that is not text, a reference that is not a pair, actions that are not a list) is
 * answered, not thrown.
 */
export function artifactDeclarationProblems(manifest: Pick<PluginManifest, "artifacts" | "actions">): string[] {
  const produced = records(manifest.artifacts?.produces), consumed = records(manifest.artifacts?.consumes);
  const actions = declaredActions(manifest.actions);
  return [...produced.flatMap(type => producedTypeProblems(type, actions)), ...linkProblems(manifest.artifacts?.links),
    ...[...produced, ...consumed].flatMap(type => (["continue", "file"] as const).filter(field => type[field] !== undefined)
      .map(field => `Artifact type ${keyOf(type)} no longer declares ${field}: "continue from this version" goes on the intake of the continuing action (accepts: [{ kind: "artifact", artifact_types, file? }], contract-design §2.3)`)),
    ...continueIntakeProblems([...produced, ...consumed], actions)];
}

/** A continue intake names only types this Manifest produces or reads, each once, and the files it reads are a list without repeats. */
function continueIntakeProblems(types: readonly Part[], actions: ReadonlyMap<string, Part>): string[] {
  const declared = new Set(types.map(keyOf)), problems: string[] = [];
  for (const [reference, definition] of actions) {
    const material = intakeMaterial((definition.action as { intake?: ActionIntake }).intake, "artifact");
    if (!material || !Array.isArray(material.artifact_types)) continue;
    const keys = material.artifact_types.map(type => keyOf({ ...type }));
    for (const key of keys) if (!declared.has(key)) problems.push(`Action ${reference} continues from artifact ${key}, but this Manifest does not declare that type in artifacts.produces or consumes`);
    if (new Set(keys).size !== keys.length) problems.push(`Action ${reference}: its intake lists the same artifact type more than once`);
    const extensions = material.file?.extensions;
    if (Array.isArray(extensions) && (extensions.length === 0 || new Set(extensions).size !== extensions.length)) problems.push(`Action ${reference}: intake file.extensions must be a non-empty array without duplicates`);
  }
  return problems;
}

/** `links` names the kinds of ledger edge a plugin writes to a 成果 version: each kind once, with a role. */
function linkProblems(links: unknown): string[] {
  if (links === undefined) return [];
  if (!Array.isArray(links)) return ["artifacts.links must be an array"];
  const problems: string[] = [], seen = new Set<string>();
  for (const value of links) {
    const link = value as Part | null;
    if (typeof link !== "object" || link === null || Array.isArray(link)) { problems.push("Each entry of artifacts.links must be an object"); continue; }
    const kind = link.kind;
    if (typeof kind !== "string" || !/^[a-z][a-z0-9_]*(?:\.[a-z0-9_]+)*$/u.test(kind)) problems.push(`Link kind ${String(kind)} must be a dot-separated name starting with a lowercase letter (such as "goal.input")`);
    else if (seen.has(kind)) problems.push(`Link kind ${kind} is declared more than once`);
    else seen.add(kind);
    if (link.role !== "input" && link.role !== "output") problems.push(`Link kind ${String(kind)}: role must be "input" or "output"`);
    if (link.proposal !== undefined && typeof link.proposal !== "boolean") problems.push(`Link kind ${String(kind)}: proposal must be a boolean`);
    for (const name of Object.keys(link)) if (name !== "kind" && name !== "role" && name !== "proposal") problems.push(`Link kind ${String(kind)} is missing ${name}`);
  }
  return problems;
}

function producedTypeProblems(type: Part, actions: ReadonlyMap<string, Part>): string[] {
  const key = keyOf(type), problems: string[] = [];
  if (typeof type.title !== "string" || !type.title.trim()) problems.push(`Artifact type ${key} is missing its display name (title)`);
  if (referenceOf(type.preview) === null) problems.push(`Artifact type ${key} is missing its preview action (preview)`);
  else problems.push(...roleProblems(type, "preview", actions));
  problems.push(...roleProblems(type, "pin", actions));
  // A version that can be pinned on the spot says whether it still matches its object (A4b), so the 成果库 can tell 「原文已改」.
  if (type.pin !== undefined && type.compare === undefined) problems.push(`Artifact type ${key} can be pinned on the spot, so it must declare a compare action (compare)`);
  else problems.push(...roleProblems(type, "compare", actions));
  problems.push(...searchableFieldProblems(key, type.searchable_fields));
  return problems;
}

/** The payload keys a type asks system search to read (M12): a short list of distinct snake_case names. */
function searchableFieldProblems(key: string, fields: unknown): string[] {
  if (fields === undefined) return [];
  if (!Array.isArray(fields) || fields.length === 0 || fields.length > 32) return [`Artifact type ${key}: searchable_fields must be an array of 1-32 entries`];
  const problems = fields.filter(field => typeof field !== "string" || !/^[a-z][a-z0-9_]{0,63}$/u.test(field)).map(field => `Artifact type ${key}: searchable field ${String(field)} must be a field name starting with a lowercase letter`);
  if (new Set(fields).size !== fields.length) problems.push(`Artifact type ${key}: searchable_fields has duplicates`);
  return problems;
}

/** The problem with the action a type names for `role`; nothing when it names none or names a fit one. */
function roleProblems(type: Part, role: Role, actions: ReadonlyMap<string, Part>): string[] {
  const named = type[role];
  if (named === undefined) return [];
  const { label, operation, matches } = ROLES[role];
  const reference = referenceOf(named);
  const definition = reference === null ? undefined : actions.get(reference);
  const action = definition?.action as Part | undefined;
  const key = keyOf(type);
  if (!definition || definition.operation !== operation || !action || !matches(action)) {
    return [`Artifact type ${key}: ${label} action ${reference ?? "(invalid reference)"} is not a ${label} ${operation === "query" ? "query" : "command"} declared by this plugin`];
  }
  // The pin names the one kind of work object it fixes; a type pinned from two kinds would have two owners for one line of versions.
  if (role === "pin" && !(Array.isArray(action.subject_kinds) && action.subject_kinds.length === 1)) {
    return [`Artifact type ${key}: pin action ${reference} must apply to exactly one kind of object`];
  }
  return [];
}

/** This Manifest's own actions by capability ID, skipping malformed entries. */
export function declaredActions(actions: unknown): ReadonlyMap<string, Part> {
  const declared = new Map<string, Part>();
  for (const definition of records(actions)) {
    const reference = referenceOf(definition);
    if (reference !== null && isRecord(definition.action)) declared.set(reference, definition);
  }
  return declared;
}

/** `capability_id` of a reference (or of a definition); null when it is not one. */
function referenceOf(value: unknown): string | null {
  if (!isRecord(value) || typeof value.capability_id !== "string" || !value.capability_id.trim()) return null;
  return `${value.capability_id}`;
}

function keyOf(type: Part): string {
  return `${String(type.artifact_type_id)}@${String(type.schema_version)}`;
}

function records(value: unknown): Part[] {
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

// The shape of a Manifest's `attention` (PG-087, S9-0b): the kinds of subject the plugin's own objects are, which is what lets it add
// an Inbox entry about one. Only the shape and the permission are checked here; what an entry may say, and when it may be written, is
// for the platform while it runs (apps/local-host `pluginAttentionFor`). `parsePluginManifest` is the one caller.

export function attentionDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["attention must be an object"];
  const extra = Object.keys(value).filter(field => field !== "subjects" && field !== "waiting");
  if (extra.length > 0) return [`attention does not accept these fields: ${extra.join(", ")}`];
  const problems: string[] = permissions.has(PLUGIN_ATTENTION_WRITE_PERMISSION) ? [] : [`Declaring attention.subjects also requires declaring permission ${PLUGIN_ATTENTION_WRITE_PERMISSION}`];
  if (!Array.isArray(value.subjects) || value.subjects.length === 0) return [...problems, "attention.subjects must declare at least one kind of object"];
  const seen = new Set<string>(), kinds = new Set<string>();
  for (const subject of value.subjects) {
    if (!isRecord(subject) || Object.keys(subject).some(field => field !== "type" && field !== "object_kind" && field !== "reasons")
      || !isAttentionName(subject.type) || !isAttentionName(subject.object_kind)) {
      problems.push("Each entry of attention.subjects needs type, object_kind (starting with a lowercase letter; lowercase letters, digits or underscores; at most 64) and reasons");
      continue;
    }
    if (seen.has(subject.type)) problems.push(`attention.subjects is repeated: ${subject.type}`);
    if (kinds.has(subject.object_kind)) problems.push(`Two kinds in attention.subjects point to the same object_kind: ${subject.object_kind}`);
    seen.add(subject.type);
    kinds.add(subject.object_kind);
    problems.push(...reasonProblems(subject.type, subject.reasons));
  }
  if (value.waiting !== undefined) problems.push(...waitingProblems(value.waiting, seen));
  return problems;
}

/** A type's reasons: at least one, each named once, with at most the one thing it asks of the person. */
function reasonProblems(type: string, reasons: unknown): string[] {
  if (!Array.isArray(reasons) || reasons.length === 0) return [`attention.subjects ${type} must declare at least one reason`];
  const problems: string[] = [], seen = new Set<string>();
  for (const reason of reasons) {
    if (!isRecord(reason) || Object.keys(reason).some(field => field !== "id" && field !== "attention") || !isAttentionName(reason.id)
      || (reason.attention !== undefined && !(ATTENTION_CATEGORIES as readonly unknown[]).includes(reason.attention))) {
      problems.push(`attention.subjects ${type}: a reason needs an id, and attention must be one of ${ATTENTION_CATEGORIES.join(", ")}`);
    } else if (seen.has(reason.id)) problems.push(`attention.subjects ${type}: reason is repeated: ${reason.id}`);
    else seen.add(reason.id);
  }
  return problems;
}

/** `attention.waiting` lists some of `attention.subjects`, each once: a kind the plugin cannot write is not one it can put on the person's waiting list. */
function waitingProblems(waiting: unknown, subjects: ReadonlySet<string>): string[] {
  if (!Array.isArray(waiting) || waiting.length === 0) return ["attention.waiting must list at least one kind of object; leave it out if nothing needs to go into Waiting for you"];
  const problems: string[] = [], seen = new Set<string>();
  for (const subject of waiting) {
    if (typeof subject !== "string" || !subjects.has(subject)) problems.push("attention.waiting can only list object kinds declared in attention.subjects");
    else if (seen.has(subject)) problems.push(`attention.waiting is repeated: ${subject}`);
    else seen.add(subject);
  }
  return problems;
}

/**
 * An owner with its own library carries its entries between devices by listing the platform's `ATTENTION_SYNC_COLLECTION` in its
 * `sync.collections`, as it lists its own. The id is the platform's: a collection of that id is exactly that one, and only an owner of
 * Attention with its own library declares it.
 */
export function attentionSyncDeclarationProblems(manifest: PluginManifest): string[] {
  const declared = manifest.sync?.collections.find(collection => collection.id === ATTENTION_SYNC_COLLECTION_ID);
  if (!declared) return [];
  const problems: string[] = [];
  if (canonicalJsonText(declared) !== canonicalJsonText(ATTENTION_SYNC_COLLECTION)) problems.push(`Sync collection ${ATTENTION_SYNC_COLLECTION_ID} must use the platform's ATTENTION_SYNC_COLLECTION as is`);
  if (!manifest.attention?.subjects.length || manifest.databases?.partition === undefined) {
    problems.push(`Sync collection ${ATTENTION_SYNC_COLLECTION_ID} is only for plugins that declare attention.subjects and have their own partition database`);
  }
  return problems;
}

// The shape of a Manifest's `background` (PG-038): the jobs an activation may keep (`services.background.keep`). Only the shape and the
// permissions are checked here; where a job may be kept from, and when its writes are refused, is for the platform while it runs
// (packages/plugin-runtime `createActivationJobs`). `parsePluginManifest` is the one caller.

/** The name a job goes by, the same rule as a plugin's store name. */
const JOB_ID = /^[a-z][a-z0-9-]*$/u;

const JOB_FIELDS = new Set(["job_id", "reason", "permissions"]);

export function backgroundDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["background must be an object"];
  const extra = Object.keys(value).filter(field => field !== "jobs");
  if (extra.length > 0) return [`background does not accept these fields: ${extra.join(", ")}`];
  if (!Array.isArray(value.jobs) || value.jobs.length === 0) return ["background.jobs must declare at least one entry"];
  const problems: string[] = [], seen = new Set<string>();
  for (const job of value.jobs) {
    if (!isRecord(job) || typeof job.job_id !== "string" || !JOB_ID.test(job.job_id)) {
      problems.push("A background job's job_id must be a name starting with a lowercase letter, containing only lowercase letters, digits and hyphens");
      continue;
    }
    const id = job.job_id;
    if (seen.has(id)) { problems.push(`Background job is repeated: ${id}`); continue; }
    seen.add(id);
    const unknown = Object.keys(job).filter(field => !JOB_FIELDS.has(field));
    if (unknown.length > 0) problems.push(`Background job ${id} does not accept these fields: ${unknown.join(", ")}`);
    if (typeof job.reason !== "string" || job.reason.trim().length === 0) problems.push(`Background job ${id} must state its purpose (reason)`);
    if (!Array.isArray(job.permissions) || job.permissions.some(permission => typeof permission !== "string")) {
      problems.push(`Background job ${id}: permissions must be an array of strings`);
      continue;
    }
    for (const permission of job.permissions as string[]) {
      if (!permissions.has(permission)) problems.push(`Background job ${id} uses undeclared permission ${permission}`);
    }
  }
  return problems;
}

// The shape of a Manifest's `connections` (S0b-2, S-57): the slots where the person may bind one of their accounts. Only the shape,
// service id syntax and the permission are checked here; which origins a request may reach is resolved from Manifest declarations
// in the Home's IntegrationRegistry with C-04 origin/SSRF validation at runtime (no closed platform service table).

const SLOT_FIELDS = new Set(["slot_id", "service_id", "service_kind", "reason", "reason_text", "binding"]);

const BINDINGS: readonly unknown[] = ["installation", "per_record"];

export function parseConnectionSlots(value: unknown, used: readonly string[]): PluginConnectionsDeclaration | undefined {
  const problems = connectionDeclarationProblems(value, new Set(used.length ? [PLUGIN_CONNECTIONS_PERMISSION] : []), used);
  if (problems.length) throw new Error("Invalid connection slot declaration", { cause: problems });
  return value as PluginConnectionsDeclaration | undefined;
}

/**
 * `connections:use` may stand without slots (统筹 12-05 ruling, decision 70's rule that the platform does not refuse a plugin over a
 * declaration's shape where no safety floor is at stake). Then it is the person's one agreement that what the plugin sets off may reach
 * their connected accounts: a source integration's pull using the account picked on the source (S-95, C7), or a call the plugin's own page
 * hands on to an action that names it (S-15). Without slots the plugin gets no `services.connections` (that service needs a slot to bind);
 * slots without the permission are still refused.
 */
export function connectionDeclarationProblems(value: unknown, permissions: ReadonlySet<string>, used?: readonly string[]): string[] {
  const declaresPermission = permissions.has(PLUGIN_CONNECTIONS_PERMISSION);
  if (value === undefined) return [];
  if (!isRecord(value)) return ["connections must be an object"];
  const extra = Object.keys(value).filter(field => field !== "slots");
  if (extra.length > 0) return [`connections does not accept these fields: ${extra.join(", ")}`];
  if (!Array.isArray(value.slots) || value.slots.length === 0) return ["connections.slots must declare at least one entry"];
  const problems: string[] = declaresPermission ? [] : [`Declaring connection slots also requires declaring permission ${PLUGIN_CONNECTIONS_PERMISSION}`];
  const seen = new Set<string>();
  let catalogSources = false;
  for (const slot of value.slots) {
    if (!isRecord(slot)) { problems.push("A connection slot must be an object"); continue; }
    const unknown = Object.keys(slot).filter(field => !SLOT_FIELDS.has(field));
    if (unknown.length > 0) problems.push(`A connection slot does not accept these fields: ${unknown.join(", ")}`);
    if (typeof slot.reason !== "string" || slot.reason.trim().length === 0) problems.push("A connection slot must state its purpose (reason)");
    if (slot.reason_text !== undefined && (textRefProblems(slot.reason_text).length > 0 || !isRecord(slot.reason_text) || !("key" in slot.reason_text))) problems.push("A connection slot's reason_text can only be { key }");
    if ("service_kind" in slot) {
      // S-71/S-97 (E2, 2026-12-10): only source integrations, and only a person's per-record binding.
      if (slot.service_kind !== "source" || slot.binding !== "per_record" || "slot_id" in slot || "service_id" in slot)
        problems.push("A directory connection slot must bind per record, with service_kind source; the directory decides the slot id and service id");
      if (catalogSources) problems.push("The source directory connection slot is repeated");
      catalogSources = true;
      continue;
    }
    if (!isPluginConnectionSlotId(slot.slot_id)) {
      problems.push("A connection slot's slot_id must be a name starting with a lowercase letter, containing only lowercase letters, digits and hyphens, at most 64 characters");
      continue;
    }
    const id = slot.slot_id;
    if (seen.has(id)) { problems.push(`Connection slot is repeated: ${id}`); continue; }
    seen.add(id);
    if (slot.binding !== undefined && !BINDINGS.includes(slot.binding)) problems.push(`Connection slot ${id}: binding can only be installation or per_record`);
    if (!isPluginConnectionSlotId(slot.service_id)) {
      problems.push(`Connection slot ${id}: service_id must be a name starting with a lowercase letter, containing only lowercase letters, digits and hyphens, at most 64 characters`);
    }
  }
  if (used && (used.some(id => !seen.has(id)) || [...seen].some(id => !used.includes(id))))
    problems.push('Every connection slot must be requested by an operation, and every connection effect must have a declared slot');
  return problems;
}

/**
 * Validates optional Manifest `file_handlers` declarations (S07).
 * Postel-tolerant: unknown keys on handler entries are ignored so future extensions remain forward-compatible.
 * Validates extension syntax, MIME syntax, and references to declared views (`ui.views[]`) and actions (`actions[]`).
 */

const FILE_EXTENSION_PATTERN = /^\.[a-z0-9][a-z0-9.+-]{0,31}$/u;

const MIME_TYPE_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/(?:\*|[a-z0-9][a-z0-9!#$&^_.+-]{0,127})$/u;

export const isValidFileHandlerExtension = (value: unknown): value is string =>
  typeof value === "string" && FILE_EXTENSION_PATTERN.test(value);

export const isValidFileHandlerMimeType = (value: unknown): value is string =>
  typeof value === "string" && MIME_TYPE_PATTERN.test(value);

export function fileHandlerDeclarationProblems(manifest: PluginManifest): string[] {
  const handlers: unknown = manifest.file_handlers;
  if (handlers === undefined) return [];
  if (!Array.isArray(handlers)) return ["file_handlers must be an array"];

  const declaredViews = new Set((manifest.ui?.views ?? []).filter(isRecord).map(view => view.view_id).filter((id): id is string => typeof id === "string" && id.trim().length > 0));
  const declaredActions = new Set((manifest.actions ?? []).filter(isRecord).map(action => action.capability_id).filter((id): id is string => typeof id === "string" && id.trim().length > 0));
  const problems: string[] = [];

  for (let index = 0; index < handlers.length; index += 1) {
    const entry = handlers[index];
    const at = `file_handlers[${index}]`;
    if (!isRecord(entry)) {
      problems.push(`${at} must be an object`);
      continue;
    }

    let hasMatcher = false;
    if (entry.extensions !== undefined) {
      if (!Array.isArray(entry.extensions) || entry.extensions.length === 0) {
        problems.push(`${at}.extensions must be a non-empty array`);
      } else {
        for (const ext of entry.extensions) {
          if (!isValidFileHandlerExtension(ext)) {
            problems.push(`${at}.extensions contains invalid extension ${JSON.stringify(ext)} (lowercase extensions starting with .)`);
          }
        }
        hasMatcher = true;
      }
    }

    if (entry.mime_types !== undefined) {
      if (!Array.isArray(entry.mime_types) || entry.mime_types.length === 0) {
        problems.push(`${at}.mime_types must be a non-empty array`);
      } else {
        for (const mime of entry.mime_types) {
          if (!isValidFileHandlerMimeType(mime)) {
            problems.push(`${at}.mime_types contains invalid MIME type ${JSON.stringify(mime)}`);
          }
        }
        hasMatcher = true;
      }
    }

    if (!hasMatcher) {
      problems.push(`${at} must declare at least one of extensions or mime_types`);
    }

    let hasTarget = false;
    if (entry.preview_view !== undefined) {
      hasTarget = true;
      if (typeof entry.preview_view !== "string" || !entry.preview_view.trim()) {
        problems.push(`${at}.preview_view must be a non-empty view ID`);
      } else if (!declaredViews.has(entry.preview_view)) {
        problems.push(`${at}.preview_view points to view ${entry.preview_view}, which is not declared in ui.views`);
      }
    }

    if (entry.import_action !== undefined) {
      hasTarget = true;
      if (typeof entry.import_action !== "string" || !entry.import_action.trim()) {
        problems.push(`${at}.import_action must be a non-empty action ID`);
      } else if (!declaredActions.has(entry.import_action)) {
        problems.push(`${at}.import_action points to action ${entry.import_action}, which is not declared in actions`);
      }
    }

    if (entry.extract_action !== undefined) {
      hasTarget = true;
      if (typeof entry.extract_action !== "string" || !declaredActions.has(entry.extract_action)) {
        problems.push(`${at}.extract_action must reference a declared action`);
      }
    }
    if (entry.skip_directories !== undefined && (!entry.extract_action || !Array.isArray(entry.skip_directories)
      || entry.skip_directories.some(name => typeof name !== "string" || !name || name === "." || name === ".." || /[\/\\\0]/u.test(name)))) {
      problems.push(`${at}.skip_directories must name individual directories of an extract_action`);
    }

    if (entry.export_action !== undefined) {
      hasTarget = true;
      if (typeof entry.export_action !== "string" || !entry.export_action.trim()) {
        problems.push(`${at}.export_action must be a non-empty action ID`);
      } else if (!declaredActions.has(entry.export_action)) {
        problems.push(`${at}.export_action points to action ${entry.export_action}, which is not declared in actions`);
      }
    }

    if (!hasTarget) {
      problems.push(`${at} must declare at least one of preview_view, extract_action, import_action or export_action`);
    }
  }

  return problems;
}

// Checks of `ui.locales` (specs/font-and-skin-system/a-section-contract.md §6.1). A tag is also a file name, `locales/<tag>.json`,
// so the shape check is what keeps a declared language inside the package. The files themselves are read by the platform, not here.

const TAG_PROBLEM = "Not a language tag (such as zh, en, zh-Hant, pt-BR, with this capitalization and hyphenation)";

const isLocaleTag = (value: unknown): value is string => typeof value === "string" && LOCALE_TAG.test(value);

function availableProblems(available: readonly unknown[]): string[] {
  const tags = available.filter(isLocaleTag);
  const seen = new Set<string>(), repeated = new Set<string>();
  for (const tag of tags) {
    if (seen.has(tag)) repeated.add(tag);
    seen.add(tag);
  }
  return [
    ...available.flatMap((tag, index) => isLocaleTag(tag) ? [] : [`ui.locales.available[${index}] ${TAG_PROBLEM}`]),
    ...(repeated.size > 0 ? [`ui.locales.available has repeated languages: ${[...repeated].join(", ")}`] : []),
  ];
}

function defaultProblems(defaultLocale: unknown, available: readonly unknown[]): string[] {
  if (defaultLocale === undefined) return ["ui.locales.default is missing"];
  if (!isLocaleTag(defaultLocale)) return [`ui.locales.default ${TAG_PROBLEM}`];
  return available.includes(defaultLocale) ? [] : [`ui.locales.default ${defaultLocale} must be listed in ui.locales.available`];
}

function localeListProblems(declared: unknown): string[] {
  if (declared === null || typeof declared !== "object" || Array.isArray(declared)) return ["ui.locales must be an object"];
  const { default: defaultLocale, available, text_prefix } = declared as { default?: unknown; available?: unknown; text_prefix?: unknown };
  const prefixProblem = text_prefix === undefined
    ? "text_prefix is missing: declaring locale files requires the first segment of the keys, such as notes (keys are written as notes.page.title)"
    : textPrefixProblem(text_prefix);
  return [
    ...(prefixProblem === null ? [] : [`ui.locales.${prefixProblem}`]),
    ...(Array.isArray(available) ? [...availableProblems(available), ...defaultProblems(defaultLocale, available)] : ["ui.locales.available must be an array"]),
  ];
}

export function localeDeclarationProblems(manifest: PluginManifest): string[] {
  const { locales } = manifest.ui;
  return locales === undefined ? [] : ownerLocaleProblems(pluginTextOwner(manifest), locales);
}

function ownerLocaleProblems(owner: TextOwner, locales: unknown): string[] {
  const ownerProblem = keyOwnerProblem(owner);
  return [...(ownerProblem === null ? [] : [`ui.locales cannot write keys: ${ownerProblem}`]), ...localeListProblems(locales)];
}

/**
 * Validates optional Manifest `observation.coverage` declarations (S22 / ai-03).
 * Postel-tolerant: unknown keys on `observation` or coverage entries are ignored.
 * Enforces owner-prefix isolation (`<plugin_uuid>.<fact>`), valid entries, states, reasons, and `record_kind`.
 */

const VALID_ENTRIES = new Set<string>(OBSERVATION_ENTRIES);

const VALID_STATES = new Set<string>(["complete", "not_connected", "unavailable", "not_applicable", "by_rule"]);

const VALID_RECORD_KINDS = new Set<string>(["flow", "content"]);

const FACT_REGEX = new RegExp(OBSERVATION_FACT_PATTERN, "u");

const REASON_KEY_REGEX = /^[a-z][a-z_]*$/u;

export function observationDeclarationProblems(manifest: PluginManifest): string[] {
  const observation: unknown = manifest.observation;
  if (observation === undefined) return [];
  if (!isRecord(observation)) return ["observation must be an object"];
  if (observation.coverage === undefined) return [];
  if (!Array.isArray(observation.coverage)) return ["observation.coverage must be an array"];

  const prefix = `${manifest.plugin_uuid}.`;
  const seenFacts = new Set<string>();
  const problems: string[] = [];

  for (let index = 0; index < observation.coverage.length; index += 1) {
    const entry = observation.coverage[index];
    const at = `observation.coverage[${index}]`;
    if (!isRecord(entry)) {
      problems.push(`${at} must be an object`);
      continue;
    }

    const fact = entry.fact;
    if (typeof fact !== "string" || !fact.startsWith(prefix) || !FACT_REGEX.test(fact)) {
      problems.push(`${at}.fact must start with this plugin's prefix ${prefix} and follow the fact naming format`);
    } else if (seenFacts.has(fact)) {
      problems.push(`${at}.fact declares ${fact} twice`);
    } else {
      seenFacts.add(fact);
    }

    if (!Array.isArray(entry.entries) || entry.entries.length === 0) {
      problems.push(`${at}.entries must be a non-empty array`);
    } else {
      for (const item of entry.entries) {
        if (typeof item !== "string" || !VALID_ENTRIES.has(item)) {
          problems.push(`${at}.entries contains invalid entry ${JSON.stringify(item)}`);
        }
      }
    }

    const state = entry.state;
    if (typeof state !== "string" || !VALID_STATES.has(state)) {
      problems.push(`${at}.state must be complete, not_connected, unavailable, not_applicable or by_rule`);
    } else if (state === "complete") {
      if (entry.reason !== undefined) {
        problems.push(`${at}.reason cannot be given when state is complete`);
      }
    } else if (typeof entry.reason !== "string" || !REASON_KEY_REGEX.test(entry.reason)) {
      problems.push(`${at}.reason must be a lowercase underscore reason key when state is not complete`);
    }

    if (entry.record_kind !== undefined && (typeof entry.record_kind !== "string" || !VALID_RECORD_KINDS.has(entry.record_kind))) {
      problems.push(`${at}.record_kind can only be flow or content`);
    }
  }

  return problems;
}

// The shape of a Manifest's `owner_files` (PG-102): the top-level entries a plugin may touch under its own files root. The root is the
// Host's to place (`plugin-files/<owner>/`, named by the plugin's UUID); the plugin names no folder. `parsePluginManifest` is the one caller.

const OWNER_FILES_FIELDS = new Set(["entries", "read_permission", "write_permission"]);

const ENTRY_FIELDS = new Set(["name", "kind"]);

const ENTRY_KINDS = ["file", "directory"];

export function ownerFilesDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["owner_files must be an object"];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !OWNER_FILES_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`owner_files does not accept these fields: ${unknown.join(", ")}`);
  if (!permissions.has("storage:private")) problems.push("owner_files requires this Manifest to declare storage:private in permissions");
  for (const field of ["read_permission", "write_permission"] as const) {
    const permission = value[field];
    if (typeof permission !== "string" || !permissions.has(permission)) problems.push(`owner_files.${field} must be a permission this Manifest declares in permissions`);
  }
  if (!Array.isArray(value.entries) || value.entries.length === 0) {
    problems.push("owner_files.entries must have at least one top-level entry");
    return problems;
  }
  const names = new Set<string>();
  for (const entry of value.entries) {
    if (!isRecord(entry) || Object.keys(entry).some(field => !ENTRY_FIELDS.has(field))) { problems.push("Each entry of owner_files.entries can only have name and kind"); continue; }
    if (typeof entry.name !== "string" || !/^[^/\\\u0000]+$/u.test(entry.name) || entry.name === "." || entry.name === ".." || names.has(entry.name)) {
      problems.push("Names in owner_files.entries must be distinct single-segment names without paths");
    } else names.add(entry.name);
    if (!ENTRY_KINDS.includes(entry.kind as string)) problems.push("kind in owner_files.entries can only be file or directory");
  }
  return problems;
}

// The shape of a Manifest's `read_groups` (specs/proactive-assistant/schedule-task-reads.md §3.2): the switches a person sees when
// letting another plugin's background task read this plugin's data. A group may hold only what such a task can be given: the
// plugin's own actions, offered to agents, that only read (a query whose effect is `read`, the same test as the Home's aggregates).
// Which groups a task may read is the Host's to decide while it runs; `parsePluginManifest` is the one caller.

const DECLARED_ID = /^[a-z][a-z0-9-]{0,63}$/u;

const READ_GROUP_FIELDS = new Set(["group_id", "title", "title_text", "description", "description_text", "actions"]);

export function readGroupDeclarationProblems(groups: unknown, actions: readonly ActionDefinition[] | undefined): string[] {
  if (groups === undefined) return [];
  if (!Array.isArray(groups) || groups.length === 0) return ["read_groups must declare at least one group; omit it otherwise"];
  const declared = new Map<string, ActionDefinition[]>();
  // A malformed action is the action checks' to report (they run in the same pass); here it is simply not one a group can name.
  const entries: readonly unknown[] = Array.isArray(actions) ? actions : [];
  for (const action of entries) if (namedAction(action)) declared.set(action.capability_id, [...declared.get(action.capability_id) ?? [], action]);
  const problems: string[] = [], ids = new Set<string>(), grouped = new Set<string>();
  for (const [index, group] of groups.entries()) {
    if (!isRecord(group)) { problems.push("Each entry in read_groups must be an object"); continue; }
    const extra = Object.keys(group).filter(field => !READ_GROUP_FIELDS.has(field));
    if (extra.length > 0) problems.push(`Unknown fields in read_groups: ${extra.join(", ")}`);
    const valid = typeof group.group_id === "string" && DECLARED_ID.test(group.group_id);
    // The later messages name the group; one without a usable id is named by its place in the list.
    const name = valid ? String(group.group_id) : `group #${index + 1}`;
    if (!valid) problems.push("read_groups group_id must start with a lowercase letter and use only lowercase letters, digits, and '-' (at most 64 chars)");
    else if (ids.has(name)) problems.push(`Duplicate read_groups group_id: ${name}`);
    else ids.add(name);
    if (!words(group.title, 80)) problems.push(`Read group ${name} requires a title (at most 80 chars)`);
    if (!words(group.description, 200)) problems.push(`Read group ${name} requires a description (at most 200 chars)`);
    problems.push(...memberProblems(name, group.actions, declared, grouped));
  }
  return problems;
}

/** Each member is one of this Manifest's own actions that a task can be given, and in no other group. */
function memberProblems(group: string, members: unknown, declared: ReadonlyMap<string, readonly ActionDefinition[]>, grouped: Set<string>): string[] {
  if (!Array.isArray(members) || members.length === 0) return [`Read group ${group} must list at least one action`];
  const problems: string[] = [], listed = new Set<string>();
  for (const member of members) {
    if (typeof member !== "string" || !declared.has(member)) { problems.push(`Read group ${group} may only list actions declared by this plugin: ${String(member)}`); continue; }
    if (listed.has(member)) { problems.push(`Read group ${group} lists action ${member} more than once`); continue; }
    listed.add(member);
    if (grouped.has(member)) { problems.push(`Action ${member} may only belong to one read group`); continue; }
    grouped.add(member);
    for (const action of declared.get(member) ?? []) {
      const metadata = isRecord(action.action) ? action.action : undefined;
      if (!Array.isArray(metadata?.audiences) || !metadata.audiences.includes("agent")) problems.push(`Action ${member} in read group ${group} must include the agent audience`);
      if (action.operation !== "query" || !metadata || metadata.effect !== "read") problems.push(`Read group ${group} may only contain read-only queries; ${member} is not`);
    }
  }
  return problems;
}

/** Enough of an action to be named by a group; whether the rest of it is well formed is for the action checks. */
function namedAction(value: unknown): value is ActionDefinition {
  return isRecord(value) && typeof value.capability_id === "string";
}

function words(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

const line = (value: unknown, max: number): boolean => words(value, max) && !/[\u0000-\u001f\u007f]/u.test(value);

// The shape of a Manifest's `notifications` (125-3a): the kinds of notification a person sees under this plugin in Settings, each with a
// name, when it is sent and the level it starts at. `parsePluginManifest` is the one caller.

const CHANNEL_FIELDS = new Set(["channel_id", "name", "name_text", "description", "description_text", "recommended"]);

export function notificationDeclarationProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["notifications must be an object"];
  const extra = Object.keys(value).filter(field => field !== "channels");
  if (extra.length > 0) return [`Unknown fields in notifications: ${extra.join(", ")}`];
  if (!Array.isArray(value.channels) || value.channels.length === 0) return ["notifications.channels must declare at least one kind; omit notifications otherwise"];
  const problems: string[] = [], ids = new Set<string>();
  for (const [index, channel] of value.channels.entries()) {
    if (!isRecord(channel)) { problems.push("Each entry in notifications.channels must be an object"); continue; }
    const unknown = Object.keys(channel).filter(field => !CHANNEL_FIELDS.has(field));
    if (unknown.length > 0) problems.push(`Unknown fields in notifications.channels: ${unknown.join(", ")}`);
    const valid = typeof channel.channel_id === "string" && DECLARED_ID.test(channel.channel_id);
    // The later messages name the kind; one without a usable id is named by its place in the list.
    const name = valid ? String(channel.channel_id) : `#${index + 1}`;
    if (!valid) problems.push("notifications.channels channel_id must start with a lowercase letter and use only lowercase letters, digits, and '-' (at most 64 chars)");
    else if (name === REMINDER_CHANNEL_ID) problems.push(`Notification kind ${name} is the platform's: a plugin that keeps reminder times has it without declaring it`);
    else if (ids.has(name)) problems.push(`Duplicate notifications.channels channel_id: ${name}`);
    else ids.add(name);
    if (!line(channel.name, 80)) problems.push(`Notification kind ${name} requires a name on one line (at most 80 chars)`);
    if (!line(channel.description, 200)) problems.push(`Notification kind ${name} requires a description on one line (at most 200 chars)`);
    if (!(NOTIFICATION_LEVELS as readonly unknown[]).includes(channel.recommended)) problems.push(`Notification kind ${name} recommended must be one of ${NOTIFICATION_LEVELS.join(", ")}`);
  }
  return problems;
}

// The shape of a Manifest's `memory` (116-3): the categories and cards a plugin brings for the person's memory, and the categories of
// others its AI asks to read. Whether a category it names exists is not known here: its owner may not be installed yet.

const GUIDE_FIELDS = ["name", "name_text", "keeps", "keeps_text", "open_when", "open_when_text", "suggested_scope"];
const CATEGORY_FIELDS = ["category_id", "cards", ...GUIDE_FIELDS], CARD_FIELDS = ["card_id", ...GUIDE_FIELDS];
const READ_FIELDS = ["provider_id", "category_id", "reason", "reason_text"];
const ID_RULE = "must start with a lowercase letter and use only lowercase letters, digits, and '-' (at most 64 chars)";

export function memoryDeclarationProblems(value: unknown, pluginId: string): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["memory must be an object"];
  const problems = unknownFields("memory", value, ["categories", "reads"]);
  for (const field of ["categories", "reads"] as const) if (value[field] !== undefined && !Array.isArray(value[field])) problems.push(`memory.${field} must be a list`);
  const categories = Array.isArray(value.categories) ? value.categories : [], reads = Array.isArray(value.reads) ? value.reads : [];
  if (problems.length === 0 && categories.length + reads.length === 0) return ["memory must declare a category or a read; omit memory otherwise"];
  problems.push(...guides(categories, "memory.categories", "category_id", CATEGORY_FIELDS, "Memory category ", (category, name) => {
    if (category.cards === undefined) return [];
    if (!Array.isArray(category.cards)) return [`Memory category ${name} cards must be a list`];
    return guides(category.cards, `${name}.cards`, "card_id", CARD_FIELDS, `Memory card ${name}/`);
  }));
  const seen = new Set<string>();
  for (const [index, read] of reads.entries()) {
    if (!isRecord(read)) { problems.push("Each entry in memory.reads must be an object"); continue; }
    problems.push(...unknownFields("memory.reads", read, READ_FIELDS));
    const { provider_id: provider, category_id: category } = read;
    const known = isPluginOrPlatformId(provider) && typeof category === "string" && DECLARED_ID.test(category), name = known ? `${provider}/${category}` : `#${index + 1}`;
    if (!known) problems.push(`memory.reads ${name} must name a plugin UUID or system.<name> as provider_id, and one of its categories as category_id`);
    else if (provider === pluginId) problems.push(`memory.reads ${name} is the plugin's own category, which it reads without asking`);
    else if (seen.has(name)) problems.push(`Duplicate memory.reads entry: ${name}`);
    seen.add(name);
    if (!line(read.reason, 200)) problems.push(`memory.reads ${name} requires a reason on one line (at most 200 chars)`);
  }
  return problems;
}

const unknownFields = (place: string, value: Part, known: readonly string[]): string[] => {
  const extra = Object.keys(value).filter(field => !known.includes(field));
  return extra.length ? [`Unknown fields in ${place}: ${extra.join(", ")}`] : [];
};

/** Categories and cards are checked alike: an id of its own, a name, what belongs there, when to open it. */
function guides(list: readonly unknown[], place: string, idField: "category_id" | "card_id", known: readonly string[], label: string,
  inside: (entry: Part, name: string) => string[] = () => []): string[] {
  const problems: string[] = [], ids = new Set<string>();
  for (const [index, entry] of list.entries()) {
    if (!isRecord(entry)) { problems.push(`Each entry in ${place} must be an object`); continue; }
    problems.push(...unknownFields(place, entry, known));
    const id = entry[idField], valid = typeof id === "string" && DECLARED_ID.test(id), name = valid ? id : `#${index + 1}`;
    if (!valid) problems.push(`${place} ${idField} ${ID_RULE}`);
    else if (ids.has(id)) problems.push(`Duplicate ${place} ${idField}: ${id}`);
    ids.add(name);
    if (!line(entry.name, 80)) problems.push(`${label}${name} requires a name on one line (at most 80 chars)`);
    if (!line(entry.keeps, 200)) problems.push(`${label}${name} requires keeps, what belongs there, on one line (at most 200 chars)`);
    if (!line(entry.open_when, 200)) problems.push(`${label}${name} requires open_when, when to open it, on one line (at most 200 chars)`);
    if (entry.suggested_scope !== undefined && entry.suggested_scope !== "everywhere") problems.push(`${label}${name} suggested_scope may only be "everywhere"; leave it out otherwise`);
    problems.push(...inside(entry, name));
  }
  return problems;
}

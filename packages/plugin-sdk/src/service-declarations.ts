import { isRecord } from "./json-value.js";
import { textRefProblems } from "./ui/text-ref.js";
// The shape of a Manifest's `image_generation` (PG-102), `local_tools` (PG-112), `runtime` (PG-011) and `limits` (R2):
// the image connections a plugin uses, the command-line tools it looks for, where it runs and its default budgets. Only the shape is checked here. Whether the Home's store registry holds the directory or namespace as
// this plugin's own is for the Host to check when it starts the plugin.
// `parsePluginManifest` is the one caller.

import { PLUGIN_LOCAL_TOOLS_PERMISSION } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_VCS_PERMISSION, PLUGIN_VCS_PROGRAMS } from "@molis-ai/molis-work-contracts/platform/plugin-vcs";
import { PLUGIN_REVIEW_DOCUMENT_SHAPES, PLUGIN_REVIEW_PERMISSION_PREFIX } from "@molis-ai/molis-work-contracts/platform/plugin-reviews";

const LOCAL_TOOLS_FIELDS = new Set(["tools", "directories", "custom_executables"]);
const LOCAL_TOOL_ID = /^[a-z][a-z0-9-]*$/u;
/** A bare file name: no separator, no leading dot, no spaces. */
const LOCAL_BINARY = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]*$/u;
/** `~/…` or an absolute path; characters that are not part of a plain path are refused. */
const LOCAL_DIRECTORY = /^(?:~\/|\/)[\p{L}\p{M}\p{N}._\/ -]+$/u;
const RUNTIME_FIELDS = new Set(["scope"]);
const LOCAL_ACCESS_FIELDS = new Set(["files", "network", "reason_text"]);
const IMAGE_FIELDS = new Set(["read_permission", "write_permission", "generate_permission"]);

export function imageGenerationDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["image_generation must be an object"];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !IMAGE_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`Unknown fields in image_generation: ${unknown.join(", ")}`);
  for (const field of ["read_permission", "write_permission", "generate_permission"] as const) {
    const permission = value[field];
    if (typeof permission !== "string" || !permissions.has(permission)) problems.push(`image_generation.${field} must name a permission declared in permissions`);
  }
  if (!permissions.has("model:invoke")) problems.push("image_generation requires declaring model:invoke in permissions");
  return problems;
}

export function localToolsDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["local_tools must be an object"];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !LOCAL_TOOLS_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`Unknown fields in local_tools: ${unknown.join(", ")}`);
  const { tools, directories } = value;
  if (!Array.isArray(tools) || tools.length === 0) {
    problems.push("local_tools.tools must be a non-empty array of tool declarations");
  } else {
    const seen = new Set<string>();
    for (const tool of tools as unknown[]) {
      if (!isRecord(tool) || Object.keys(tool).some(field => field !== "tool_id" && field !== "binaries")) { problems.push("Each entry in local_tools.tools may only declare tool_id and binaries"); continue; }
      const id = typeof tool.tool_id === "string" && LOCAL_TOOL_ID.test(tool.tool_id) ? tool.tool_id : undefined;
      if (!id) problems.push("local_tools.tools[].tool_id must start with a lowercase letter and contain only lowercase letters, digits, and hyphens");
      else if (seen.has(id)) problems.push(`Duplicate tool_id in local_tools.tools: ${id}`);
      else seen.add(id);
      const names = tool.binaries;
      if (!Array.isArray(names) || names.length === 0
        || names.some(name => typeof name !== "string" || !LOCAL_BINARY.test(name))) {
        problems.push("local_tools.tools[].binaries must be a non-empty array of bare filenames without paths");
      }
    }
  }
  if (directories !== undefined) {
    if (!Array.isArray(directories)
      || directories.some(directory => typeof directory !== "string" || !LOCAL_DIRECTORY.test(directory) || directory.split("/").includes(".."))) {
      problems.push("Each entry in local_tools.directories must start with ~/ or / and contain no '..' segment");
    }
  }
  if (value.custom_executables !== undefined && value.custom_executables !== true) problems.push("local_tools.custom_executables must be true");
  if (!permissions.has(PLUGIN_LOCAL_TOOLS_PERMISSION)) problems.push(`local_tools requires declaring ${PLUGIN_LOCAL_TOOLS_PERMISSION} in permissions`);
  return problems;
}

/** `runtime` says where a plugin runs (PG-011): `scope: "home"` for a package whose registry is the Home's (S-80); absent, once in each partition. */
export function runtimeDeclarationProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["runtime must be an object"];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !RUNTIME_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`Unknown fields in runtime: ${unknown.join(", ")}`);
  if (value.scope !== "home") problems.push('runtime.scope must be "home" (omit runtime for project-scoped plugins)');
  return problems;
}

/**
 * Manifest `local_access` (batch 113): whether the plugin's own code touches this machine's files or network, and why. Only the shape is
 * checked; the one question at install and the grant it records are the Host's.
 */
export function localAccessDeclarationProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["local_access must be an object"];
  const unknown = Object.keys(value).filter(field => !LOCAL_ACCESS_FIELDS.has(field));
  const problems = unknown.length > 0 ? [`Unknown fields in local_access: ${unknown.join(", ")}`] : [];
  if ((value.files !== undefined && typeof value.files !== "boolean") || (value.network !== undefined && typeof value.network !== "boolean")) {
    problems.push("local_access.files and local_access.network must be booleans");
  }
  if (textRefProblems(value.reason_text).length > 0) problems.push("local_access.reason_text must be a text reference explaining why direct local file or network access is needed");
  return problems;
}

/**
 * Manifest `vcs` (batch 109-2): the executor's programs this plugin runs itself, only together with `vcs:run`. `vcs:run` alone is the person's
 * agreement that the plugin drives actions that run git or gh (another plugin's, such as Git's), with no service of its own (batch 113 #2627,
 * coordinator ruling 12-05, not the user's words).
 */
export function vcsDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value) || Object.keys(value).some(field => field !== "programs")) return ["vcs may only declare programs"];
  const programs = value.programs, problems: string[] = [];
  if (!Array.isArray(programs) || programs.length === 0 || programs.some(program => !(PLUGIN_VCS_PROGRAMS as readonly unknown[]).includes(program))
    || new Set(programs).size !== programs.length) {
    problems.push(`vcs.programs must be one or more unique entries from ${PLUGIN_VCS_PROGRAMS.join(", ")}`);
  }
  if (!permissions.has(PLUGIN_VCS_PERMISSION)) problems.push(`vcs requires declaring ${PLUGIN_VCS_PERMISSION} in permissions`);
  return problems;
}

const REVIEW_KIND = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
const REVIEW_KIND_FIELDS = new Set(["kind", "document", "title_text", "writes_workspace", "reconcile_action"]);

/**
 * Manifest `reviews.kinds` (batch 109-2): each kind is the plugin's own, declared once, with its permission `review:<kind>`; a `review:`
 * permission without a declared kind, or a kind without its permission, is refused. The platform knows no kind by name.
 */
export function reviewsDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  const asked = [...permissions].filter(permission => permission.startsWith(PLUGIN_REVIEW_PERMISSION_PREFIX)).map(permission => permission.slice(PLUGIN_REVIEW_PERMISSION_PREFIX.length));
  if (value === undefined) return asked.length ? [`Permissions ${asked.map(kind => PLUGIN_REVIEW_PERMISSION_PREFIX + kind).join(", ")} must be declared in reviews.kinds`] : [];
  if (!isRecord(value) || Object.keys(value).some(field => field !== "kinds")) return ["reviews may only declare kinds"];
  const kinds = value.kinds;
  if (!Array.isArray(kinds) || kinds.length === 0) return ["reviews.kinds must contain at least one entry"];
  const problems: string[] = [], declared = new Set<string>();
  for (const entry of kinds as unknown[]) {
    if (!isRecord(entry) || Object.keys(entry).some(field => !REVIEW_KIND_FIELDS.has(field)) || typeof entry.kind !== "string" || !REVIEW_KIND.test(entry.kind) || entry.kind.length > 64) {
      problems.push("Each entry in reviews.kinds requires a kebab-case kind and may only contain kind, document, title_text, writes_workspace, and reconcile_action");
      continue;
    }
    if (declared.has(entry.kind)) problems.push(`Duplicate kind in reviews.kinds: ${entry.kind}`);
    declared.add(entry.kind);
    if (!(PLUGIN_REVIEW_DOCUMENT_SHAPES as readonly unknown[]).includes(entry.document)) problems.push(`reviews.kinds[${entry.kind}].document must be one of ${PLUGIN_REVIEW_DOCUMENT_SHAPES.join(", ")}`);
    const title = entry.title_text;
    if (!isRecord(title) || Object.keys(title).length !== 1 || typeof title.key !== "string" || !title.key) problems.push(`reviews.kinds[${entry.kind}].title_text must be { key }`);
    if (typeof entry.writes_workspace !== "boolean") problems.push(`reviews.kinds[${entry.kind}].writes_workspace must be a boolean`);
    const reconcile = entry.reconcile_action;
    if (reconcile !== undefined && (!isRecord(reconcile) || typeof reconcile.capability_id !== "string" || Object.keys(reconcile).length !== 1)) {
      problems.push(`reviews.kinds[${entry.kind}].reconcile_action must be { capability_id }`);
    }
    if (!permissions.has(PLUGIN_REVIEW_PERMISSION_PREFIX + entry.kind)) problems.push(`reviews.kinds[${entry.kind}] requires declaring ${PLUGIN_REVIEW_PERMISSION_PREFIX}${entry.kind} in permissions`);
  }
  for (const kind of asked) if (!declared.has(kind)) problems.push(`Permission ${PLUGIN_REVIEW_PERMISSION_PREFIX}${kind} is not declared in reviews.kinds`);
  return problems;
}

/** The services a Manifest's `limits` may set default budgets for, and each one's fields (`PluginLimitsDeclaration`). */
const LIMIT_FIELDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([["source_pull", new Set(["max_items", "max_bytes", "deadline_ms"])]]);

/** The Manifest's `limits`: default budgets by service, each value a positive integer. A service or a field not listed is refused. */
export function limitsDeclarationProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["limits must be an object"];
  const problems: string[] = [];
  for (const [service, declared] of Object.entries(value)) {
    const fields = LIMIT_FIELDS.get(service);
    if (!fields) { problems.push(`Unknown service in limits: ${service}`); continue; }
    if (!isRecord(declared)) { problems.push(`limits.${service} must be an object`); continue; }
    for (const [field, amount] of Object.entries(declared)) {
      if (!fields.has(field)) problems.push(`Unknown field in limits.${service}: ${field}`);
      else if (!Number.isSafeInteger(amount) || (amount as number) <= 0) problems.push(`limits.${service}.${field} must be a positive integer`);
    }
  }
  return problems;
}

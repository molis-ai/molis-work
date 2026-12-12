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
const LOCAL_TOOL_ID = /^[a-z][a-z0-9-]{0,63}$/u;
/** A bare file name: no separator, no leading dot, no spaces. */
const LOCAL_BINARY = /^[\p{L}\p{N}][\p{L}\p{M}\p{N}._-]{0,63}$/u;
/** `~/…` or an absolute path; characters that are not part of a plain path are refused. */
const LOCAL_DIRECTORY = /^(?:~\/|\/)[\p{L}\p{M}\p{N}._\/ -]{1,300}$/u;
const RUNTIME_FIELDS = new Set(["scope"]);
const LOCAL_ACCESS_FIELDS = new Set(["files", "network", "reason_text"]);
const IMAGE_FIELDS = new Set(["read_permission", "write_permission", "generate_permission"]);

export function imageGenerationDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["image_generation 必须为对象"];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !IMAGE_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`image_generation 不认这些字段：${unknown.join("、")}`);
  for (const field of ["read_permission", "write_permission", "generate_permission"] as const) {
    const permission = value[field];
    if (typeof permission !== "string" || !permissions.has(permission)) problems.push(`image_generation.${field} 必须是这份 Manifest 在 permissions 里声明的权限`);
  }
  if (!permissions.has("model:invoke")) problems.push("image_generation 需要这份 Manifest 在 permissions 里声明 model:invoke");
  return problems;
}

export function localToolsDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["local_tools 必须为对象"];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !LOCAL_TOOLS_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`local_tools 不认这些字段：${unknown.join("、")}`);
  const { tools, directories } = value;
  if (!Array.isArray(tools) || tools.length === 0) {
    problems.push(`local_tools.tools 必须是 非空工具数组`);
  } else {
    const seen = new Set<string>();
    for (const tool of tools as unknown[]) {
      if (!isRecord(tool) || Object.keys(tool).some(field => field !== "tool_id" && field !== "binaries")) { problems.push("local_tools.tools 的每一项只能写 tool_id 和 binaries"); continue; }
      const id = typeof tool.tool_id === "string" && LOCAL_TOOL_ID.test(tool.tool_id) ? tool.tool_id : undefined;
      if (!id) problems.push("local_tools.tools[].tool_id 必须是小写字母开头、只含小写字母、数字和连字符的名字");
      else if (seen.has(id)) problems.push(`local_tools.tools 里 ${id} 重复`);
      else seen.add(id);
      const names = tool.binaries;
      if (!Array.isArray(names) || names.length === 0
        || names.some(name => typeof name !== "string" || !LOCAL_BINARY.test(name))) {
        problems.push(`local_tools.tools[].binaries 必须是 非空的文件名数组，文件名不能含路径`);
      }
    }
  }
  if (directories !== undefined) {
    if (!Array.isArray(directories)
      || directories.some(directory => typeof directory !== "string" || !LOCAL_DIRECTORY.test(directory) || directory.split("/").includes(".."))) {
      problems.push(`local_tools.directories 每个是以 ~/ 或 / 开头、不含 .. 的路径`);
    }
  }
  if (value.custom_executables !== undefined && value.custom_executables !== true) problems.push("local_tools.custom_executables 只能写 true");
  if (!permissions.has(PLUGIN_LOCAL_TOOLS_PERMISSION)) problems.push(`local_tools 需要这份 Manifest 在 permissions 里声明 ${PLUGIN_LOCAL_TOOLS_PERMISSION}`);
  return problems;
}

/** `runtime` says where a plugin runs (PG-011): `scope: "home"` for a package whose registry is the Home's (S-80); absent, once in each partition. */
export function runtimeDeclarationProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["runtime 必须为对象"];
  const problems: string[] = [];
  const unknown = Object.keys(value).filter(field => !RUNTIME_FIELDS.has(field));
  if (unknown.length > 0) problems.push(`runtime 不认这些字段：${unknown.join("、")}`);
  if (value.scope !== "home") problems.push("runtime.scope 只能写 \"home\"（项目级插件不写 runtime）");
  return problems;
}

/**
 * Manifest `local_access` (batch 113): whether the plugin's own code touches this machine's files or network, and why. Only the shape is
 * checked; the one question at install and the grant it records are the Host's.
 */
export function localAccessDeclarationProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["local_access 必须为对象"];
  const unknown = Object.keys(value).filter(field => !LOCAL_ACCESS_FIELDS.has(field));
  const problems = unknown.length > 0 ? [`local_access 不认这些字段：${unknown.join("、")}`] : [];
  if ((value.files !== undefined && typeof value.files !== "boolean") || (value.network !== undefined && typeof value.network !== "boolean")) {
    problems.push("local_access.files 与 local_access.network 只能写 true 或 false");
  }
  if (textRefProblems(value.reason_text).length > 0) problems.push("local_access.reason_text 要写成文字引用，说明插件为什么要直接用本机文件或网络");
  return problems;
}

/**
 * Manifest `vcs` (batch 109-2): the executor's programs this plugin runs itself, only together with `vcs:run`. `vcs:run` alone is the person's
 * agreement that the plugin drives actions that run git or gh (another plugin's, such as Git's), with no service of its own (batch 113 #2627,
 * coordinator ruling 12-05, not the user's words).
 */
export function vcsDeclarationProblems(value: unknown, permissions: ReadonlySet<string>): string[] {
  if (value === undefined) return [];
  if (!isRecord(value) || Object.keys(value).some(field => field !== "programs")) return ["vcs 只能写 programs"];
  const programs = value.programs, problems: string[] = [];
  if (!Array.isArray(programs) || programs.length === 0 || programs.some(program => !(PLUGIN_VCS_PROGRAMS as readonly unknown[]).includes(program))
    || new Set(programs).size !== programs.length) {
    problems.push(`vcs.programs 必须是 ${PLUGIN_VCS_PROGRAMS.join("、")} 里不重复的一到多项`);
  }
  if (!permissions.has(PLUGIN_VCS_PERMISSION)) problems.push(`vcs 需要这份 Manifest 在 permissions 里声明 ${PLUGIN_VCS_PERMISSION}`);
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
  if (value === undefined) return asked.length ? [`permissions 里的 ${asked.map(kind => PLUGIN_REVIEW_PERMISSION_PREFIX + kind).join("、")} 要在 reviews.kinds 里申报`] : [];
  if (!isRecord(value) || Object.keys(value).some(field => field !== "kinds")) return ["reviews 只能写 kinds"];
  const kinds = value.kinds;
  if (!Array.isArray(kinds) || kinds.length === 0) return ["reviews.kinds 至少要有一项"];
  const problems: string[] = [], declared = new Set<string>();
  for (const entry of kinds as unknown[]) {
    if (!isRecord(entry) || Object.keys(entry).some(field => !REVIEW_KIND_FIELDS.has(field)) || typeof entry.kind !== "string" || !REVIEW_KIND.test(entry.kind) || entry.kind.length > 64) {
      problems.push("reviews.kinds 的每一项要有 kind（小写词用连字符连起来），只认 kind、document、title_text、writes_workspace、reconcile_action");
      continue;
    }
    if (declared.has(entry.kind)) problems.push(`reviews.kinds 里 ${entry.kind} 重复`);
    declared.add(entry.kind);
    if (!(PLUGIN_REVIEW_DOCUMENT_SHAPES as readonly unknown[]).includes(entry.document)) problems.push(`reviews.kinds 里 ${entry.kind} 的 document 只能是 ${PLUGIN_REVIEW_DOCUMENT_SHAPES.join("、")}`);
    const title = entry.title_text;
    if (!isRecord(title) || Object.keys(title).length !== 1 || typeof title.key !== "string" || !title.key) problems.push(`reviews.kinds 里 ${entry.kind} 的 title_text 只能写 { key }`);
    if (typeof entry.writes_workspace !== "boolean") problems.push(`reviews.kinds 里 ${entry.kind} 要写 writes_workspace（true 或 false）`);
    const reconcile = entry.reconcile_action;
    if (reconcile !== undefined && (!isRecord(reconcile) || typeof reconcile.capability_id !== "string" || Object.keys(reconcile).length !== 1)) {
      problems.push(`reviews.kinds 里 ${entry.kind} 的 reconcile_action 只能写 { capability_id }`);
    }
    if (!permissions.has(PLUGIN_REVIEW_PERMISSION_PREFIX + entry.kind)) problems.push(`reviews.kinds 里 ${entry.kind} 要在 permissions 里声明 ${PLUGIN_REVIEW_PERMISSION_PREFIX}${entry.kind}`);
  }
  for (const kind of asked) if (!declared.has(kind)) problems.push(`permissions 里的 ${PLUGIN_REVIEW_PERMISSION_PREFIX}${kind} 没有在 reviews.kinds 里申报`);
  return problems;
}

/** The services a Manifest's `limits` may set default budgets for, and each one's fields (`PluginLimitsDeclaration`). */
const LIMIT_FIELDS: ReadonlyMap<string, ReadonlySet<string>> = new Map([["public_feed_pull", new Set(["max_items", "max_bytes", "deadline_ms"])]]);

/** The Manifest's `limits`: default budgets by service, each value a positive integer. A service or a field not listed is refused. */
export function limitsDeclarationProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value)) return ["limits 必须为对象"];
  const problems: string[] = [];
  for (const [service, declared] of Object.entries(value)) {
    const fields = LIMIT_FIELDS.get(service);
    if (!fields) { problems.push(`limits 不认这个服务：${service}`); continue; }
    if (!isRecord(declared)) { problems.push(`limits.${service} 必须为对象`); continue; }
    for (const [field, amount] of Object.entries(declared)) {
      if (!fields.has(field)) problems.push(`limits.${service} 不认这个字段：${field}`);
      else if (!Number.isSafeInteger(amount) || (amount as number) <= 0) problems.push(`limits.${service}.${field} 必须是正整数`);
    }
  }
  return problems;
}

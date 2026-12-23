import { isArtifactContinueAction, isArtifactPinAction, isArtifactPreviewAction } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  OVERVIEW_KINDS, OVERVIEW_TABLE_SQL, PERSON_SETTING_KEY_PATTERN, PERSON_SETTING_KINDS, PLUGIN_MARKET_CATEGORIES,
  PUSH_POINTER_PATTERN,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { declaredActions } from "./host-declarations.js";
import { isRecord } from "./json-value.js";
import { isPluginUuid } from "./declaration-problems.js";
import { staticDirectoryTextRefProblem } from "./ui/plugin-locales.js";
import { pluginTextOwner, type TextOwner } from "./ui/text-lookup.js";

/**
 * The Manifest fields of the unified partitions (specs/unified-partition-plugins §4–§7, batch 106): `overview_projection`, `market`,
 * `dependencies`, `person_settings` and `push`. Each is checked whole here, so a plugin learns at install, not at its first use, that a
 * declaration cannot work. A person setting of a kind that must stay on this machine marked `portable` is refused here
 * (S-person-settings-private): a secret, a connection or a path never follows the person through sync.
 */
/** The Manifest fields these checks read; a caller hands the whole Manifest or just these. */
export type PartitionDeclarationFields = Pick<PluginManifest, "plugin_uuid">
  & Partial<Pick<PluginManifest, "databases" | "overview_projection" | "market" | "dependencies" | "person_settings" | "actions" | "artifacts" | "push">>
  & { readonly ui?: Pick<PluginManifest["ui"], "locales"> };

export function partitionDeclarationProblems(manifest: PartitionDeclarationFields): string[] {
  return [
    ...overviewProblems(manifest.overview_projection, manifest.databases?.partition?.schema, pluginTextOwner(manifest), Boolean(manifest.ui?.locales)),
    ...marketProblems(manifest.market),
    ...dependencyProblems(manifest.dependencies, manifest.plugin_uuid),
    ...personSettingProblems(manifest.person_settings),
    ...pushProblems(manifest),
  ];
}

const only = (value: Record<string, unknown>, fields: readonly string[]) => Object.keys(value).filter(field => !fields.includes(field));

function overviewProblems(value: unknown, partitionSchema: unknown, owner: TextOwner, hasLocales: boolean): string[] {
  if (value === undefined) return [];
  // The table lives in the plugin's own partition library, written exactly as the platform gives it, so the platform can read it.
  if (typeof partitionSchema !== "string" || !partitionSchema.includes(OVERVIEW_TABLE_SQL)) {
    return ["overview_projection 要求 databases.partition（schema 原样写入平台的 OVERVIEW_TABLE_SQL）"];
  }
  if (!isRecord(value)) return ["overview_projection 必须为对象"];
  const extra = only(value, ["kinds", "title_text", "rolling_window", "event_window_days", "refresh"]);
  if (extra.length) return [`overview_projection 不认这些字段：${extra.join(", ")}（只声明种类，不写列名与 SQL）`];
  if (!Array.isArray(value.kinds) || value.kinds.length === 0) return [`overview_projection.kinds 至少要声明一种：${OVERVIEW_KINDS.join(", ")}`];
  const problems: string[] = [], seen = new Set<string>();
  if (value.event_window_days !== undefined && (typeof value.event_window_days !== "number" || !Number.isSafeInteger(value.event_window_days) || value.event_window_days < 1)) {
    problems.push("overview_projection.event_window_days 必须为正整数");
  }
  if (value.rolling_window !== undefined && (value.rolling_window !== true || partitionSchema === undefined)) {
    problems.push("overview_projection.rolling_window 只接受 true，且须有独立分区库来处理窗口刷新");
  }
  for (const kind of value.kinds) {
    if (!(OVERVIEW_KINDS as readonly unknown[]).includes(kind)) problems.push(`overview_projection.kinds 里的 ${String(kind)} 不是平台的总览种类（${OVERVIEW_KINDS.join(", ")}）`);
    else if (seen.has(kind)) problems.push(`overview_projection.kinds 重复：${kind}`);
    seen.add(String(kind));
  }
  if (value.title_text !== undefined) {
    const problem = staticDirectoryTextRefProblem("overview_projection.title_text", value.title_text, owner, hasLocales);
    if (problem !== null) problems.push(problem);
  }
  return problems;
}

function marketProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value) || only(value, ["category"]).length || !(PLUGIN_MARKET_CATEGORIES as readonly unknown[]).includes(value.category)) {
    return [`market 只写 category，取 ${PLUGIN_MARKET_CATEGORIES.join(", ")} 之一`];
  }
  return [];
}

/** `{ key }` naming a line in the plugin's own language files. */
const textKey = (value: unknown): boolean => isRecord(value) && Object.keys(value).length === 1 && typeof value.key === "string" && /^[a-z0-9][a-z0-9_.-]{0,159}$/u.test(value.key);

function dependencyProblems(value: unknown, pluginId: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return ["dependencies 必须为数组"];
  const problems: string[] = [], seen = new Set<string>();
  for (const entry of value) {
    if (!isRecord(entry) || only(entry, ["plugin_uuid", "enable_with", "optional", "reason", "reason_text"]).length || !isPluginUuid(entry.plugin_uuid)) {
      problems.push("dependencies 的每一项要有合法的 plugin_uuid 与 reason，可选 enable_with、optional、reason_text");
      continue;
    }
    if (entry.plugin_uuid === pluginId) problems.push("dependencies 不能写插件自己");
    if (seen.has(entry.plugin_uuid)) problems.push(`dependencies 重复：${entry.plugin_uuid}`);
    seen.add(entry.plugin_uuid);
    if (entry.enable_with !== undefined && entry.enable_with !== true) problems.push(`dependencies 里 ${entry.plugin_uuid} 的 enable_with 只能写 true`);
    if (entry.optional !== undefined && entry.optional !== true) problems.push(`dependencies 里 ${entry.plugin_uuid} 的 optional 只能写 true`);
    if (typeof entry.reason !== "string" || entry.reason.trim().length === 0) problems.push(`dependencies 里 ${entry.plugin_uuid} 要写一句给本人看的 reason（至多 200 字）`);
    if (entry.reason_text !== undefined && !textKey(entry.reason_text)) problems.push(`dependencies 里 ${entry.plugin_uuid} 的 reason_text 只能写 { key }，key 是这个插件语言文件里的键`);
  }
  return problems;
}

function personSettingProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value) || only(value, ["keys"]).length || !Array.isArray(value.keys)) return ["person_settings 只写 keys（数组）"];
  if (value.keys.length === 0) return [`person_settings.keys 要有 至少一项`];
  const problems: string[] = [], seen = new Set<string>();
  for (const entry of value.keys) {
    if (!isRecord(entry) || only(entry, ["key", "kind", "portable"]).length || typeof entry.key !== "string" || !PERSON_SETTING_KEY_PATTERN.test(entry.key)
      || !(PERSON_SETTING_KINDS as readonly unknown[]).includes(entry.kind)) {
      problems.push(`person_settings.keys 的每一项要有 key（小写字母开头）与 kind（${PERSON_SETTING_KINDS.join(", ")}），可选 portable`);
      continue;
    }
    if (seen.has(entry.key)) problems.push(`person_settings.keys 重复：${entry.key}`);
    seen.add(entry.key);
    if (entry.portable !== undefined && entry.portable !== true) problems.push(`person_settings 的 ${entry.key}：portable 只能写 true`);
    else if (entry.portable === true && entry.kind !== "preference") {
      problems.push(`person_settings 的 ${entry.key} 是 ${String(entry.kind)}，只能留在这台电脑上，不能标 portable（密钥、连接与本机路径不同步）`);
    }
  }
  return problems;
}

const PUSH_ACTIONS = [
  ["pin_action", "command", isArtifactPinAction],
  ["preview_action", "query", isArtifactPreviewAction],
  ["continue_action", "command", isArtifactContinueAction],
] as const;
const PUSH_KIND_FIELDS = ["kind", ...PUSH_ACTIONS.map(([field]) => field), "local_refs"];

function pushProblems({ push: value, actions, artifacts }: PartitionDeclarationFields): string[] {
  if (value === undefined) return [];
  if (!isRecord(value) || only(value, ["kinds"]).length || !Array.isArray(value.kinds) || value.kinds.length === 0) return ["push 只写 kinds（至少一种）"];
  const own = declaredActions(actions);
  const problems: string[] = [], seen = new Set<string>();
  if (!artifacts?.produces?.length) problems.push("push 需要在 artifacts.produces 声明要固定的成果类型");
  for (const entry of value.kinds) {
    if (!isRecord(entry) || typeof entry.kind !== "string" || !/^[a-z][a-z0-9_]*$/u.test(entry.kind)) {
      problems.push("push.kinds 每项要有 kind（小写字母开头，只用小写字母、数字和下划线）");
      continue;
    }
    const at = `push 的 ${entry.kind}`;
    const extra = only(entry, PUSH_KIND_FIELDS);
    if (extra.length) problems.push(`${at} 不认这些字段：${extra.join(", ")}`);
    if (seen.has(entry.kind)) problems.push(`push.kinds 重复：${entry.kind}`);
    seen.add(entry.kind);
    for (const [field, operation, matches] of PUSH_ACTIONS) {
      const id = entry[field];
      const definition = typeof id === "string" ? own.get(id) : undefined;
      if (!definition) {
        problems.push(`${at}：${field} 要写这个插件自己声明的动作`);
      } else if (definition.operation !== operation || !isRecord(definition.action) || !matches(definition.action)) {
        problems.push(`${at}：${field} 的动作 ${id} 不符合平台的成果动作协议`);
      } else if (field === "pin_action" && (!Array.isArray(definition.action.subject_kinds) || !definition.action.subject_kinds.includes(entry.kind))) {
        problems.push(`${at}：pin_action 的 subject_kinds 必须包含 ${entry.kind}`);
      }
    }
    if (entry.local_refs !== undefined) {
      if (!Array.isArray(entry.local_refs)
        || entry.local_refs.some(ref => !isRecord(ref) || only(ref, ["path", "on_push"]).length || typeof ref.path !== "string" || !PUSH_POINTER_PATTERN.test(ref.path)
          || (ref.on_push !== "strip" && ref.on_push !== "remap"))) {
        problems.push(`${at}：local_refs 每项写 path（如 /folder_id）与 on_push（strip 或 remap）`);
      }
    }
  }
  return problems;
}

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
    return ["overview_projection requires databases.partition (the schema includes the platform's OVERVIEW_TABLE_SQL as is)"];
  }
  if (!isRecord(value)) return ["overview_projection must be an object"];
  const extra = only(value, ["kinds", "title_text", "rolling_window", "event_window_days", "refresh"]);
  if (extra.length) return [`overview_projection does not accept these fields: ${extra.join(", ")} (declare only kinds, not column names or SQL)`];
  if (!Array.isArray(value.kinds) || value.kinds.length === 0) return [`overview_projection.kinds must declare at least one of: ${OVERVIEW_KINDS.join(", ")}`];
  const problems: string[] = [], seen = new Set<string>();
  if (value.event_window_days !== undefined && (typeof value.event_window_days !== "number" || !Number.isSafeInteger(value.event_window_days) || value.event_window_days < 1)) {
    problems.push("overview_projection.event_window_days must be a positive integer");
  }
  if (value.rolling_window !== undefined && (value.rolling_window !== true || partitionSchema === undefined)) {
    problems.push("overview_projection.rolling_window only accepts true, and needs its own partition database to refresh the window");
  }
  for (const kind of value.kinds) {
    if (!(OVERVIEW_KINDS as readonly unknown[]).includes(kind)) problems.push(`${String(kind)} in overview_projection.kinds is not a platform overview kind (${OVERVIEW_KINDS.join(", ")})`);
    else if (seen.has(kind)) problems.push(`overview_projection.kinds is repeated: ${kind}`);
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
    return [`market only takes category, one of ${PLUGIN_MARKET_CATEGORIES.join(", ")}`];
  }
  return [];
}

/** `{ key }` naming a line in the plugin's own language files. */
const textKey = (value: unknown): boolean => isRecord(value) && Object.keys(value).length === 1 && typeof value.key === "string" && /^[a-z0-9][a-z0-9_.-]{0,159}$/u.test(value.key);

function dependencyProblems(value: unknown, pluginId: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return ["dependencies must be an array"];
  const problems: string[] = [], seen = new Set<string>();
  for (const entry of value) {
    if (!isRecord(entry) || only(entry, ["plugin_uuid", "enable_with", "optional", "reason", "reason_text"]).length || !isPluginUuid(entry.plugin_uuid)) {
      problems.push("Each entry of dependencies needs a valid plugin_uuid and reason, with optional enable_with, optional and reason_text");
      continue;
    }
    if (entry.plugin_uuid === pluginId) problems.push("dependencies cannot list the plugin itself");
    if (seen.has(entry.plugin_uuid)) problems.push(`dependencies is repeated: ${entry.plugin_uuid}`);
    seen.add(entry.plugin_uuid);
    if (entry.enable_with !== undefined && entry.enable_with !== true) problems.push(`dependencies ${entry.plugin_uuid}: enable_with can only be true`);
    if (entry.optional !== undefined && entry.optional !== true) problems.push(`dependencies ${entry.plugin_uuid}: optional can only be true`);
    if (typeof entry.reason !== "string" || entry.reason.trim().length === 0) problems.push(`dependencies ${entry.plugin_uuid} needs a reason written for the person (at most 200 characters)`);
    if (entry.reason_text !== undefined && !textKey(entry.reason_text)) problems.push(`dependencies ${entry.plugin_uuid}: reason_text can only be { key }, where key is a key in this plugin's locale files`);
  }
  return problems;
}

function personSettingProblems(value: unknown): string[] {
  if (value === undefined) return [];
  if (!isRecord(value) || only(value, ["keys"]).length || !Array.isArray(value.keys)) return ["person_settings only takes keys (an array)"];
  if (value.keys.length === 0) return ["person_settings.keys needs at least one entry"];
  const problems: string[] = [], seen = new Set<string>();
  for (const entry of value.keys) {
    if (!isRecord(entry) || only(entry, ["key", "kind", "portable"]).length || typeof entry.key !== "string" || !PERSON_SETTING_KEY_PATTERN.test(entry.key)
      || !(PERSON_SETTING_KINDS as readonly unknown[]).includes(entry.kind)) {
      problems.push(`Each entry of person_settings.keys needs key (starting with a lowercase letter) and kind (${PERSON_SETTING_KINDS.join(", ")}), with optional portable`);
      continue;
    }
    if (seen.has(entry.key)) problems.push(`person_settings.keys is repeated: ${entry.key}`);
    seen.add(entry.key);
    if (entry.portable !== undefined && entry.portable !== true) problems.push(`person_settings ${entry.key}: portable can only be true`);
    else if (entry.portable === true && entry.kind !== "preference") {
      problems.push(`person_settings ${entry.key} is ${String(entry.kind)}, which can only stay on this computer and cannot be marked portable (secrets, connections and local paths are not synced)`);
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
  if (!isRecord(value) || only(value, ["kinds"]).length || !Array.isArray(value.kinds) || value.kinds.length === 0) return ["push only takes kinds (at least one)"];
  const own = declaredActions(actions);
  const problems: string[] = [], seen = new Set<string>();
  if (!artifacts?.produces?.length) problems.push("push requires declaring the artifact types to pin in artifacts.produces");
  for (const entry of value.kinds) {
    if (!isRecord(entry) || typeof entry.kind !== "string" || !/^[a-z][a-z0-9_]*$/u.test(entry.kind)) {
      problems.push("Each entry of push.kinds needs kind (starting with a lowercase letter; only lowercase letters, digits and underscores)");
      continue;
    }
    const at = `push ${entry.kind}`;
    const extra = only(entry, PUSH_KIND_FIELDS);
    if (extra.length) problems.push(`${at} does not accept these fields: ${extra.join(", ")}`);
    if (seen.has(entry.kind)) problems.push(`push.kinds is repeated: ${entry.kind}`);
    seen.add(entry.kind);
    for (const [field, operation, matches] of PUSH_ACTIONS) {
      const id = entry[field];
      const definition = typeof id === "string" ? own.get(id) : undefined;
      if (!definition) {
        problems.push(`${at}: ${field} must be an action this plugin declares`);
      } else if (definition.operation !== operation || !isRecord(definition.action) || !matches(definition.action)) {
        problems.push(`${at}: action ${id} in ${field} does not follow the platform's artifact action protocol`);
      } else if (field === "pin_action" && (!Array.isArray(definition.action.subject_kinds) || !definition.action.subject_kinds.includes(entry.kind))) {
        problems.push(`${at}: pin_action subject_kinds must include ${entry.kind}`);
      }
    }
    if (entry.local_refs !== undefined) {
      if (!Array.isArray(entry.local_refs)
        || entry.local_refs.some(ref => !isRecord(ref) || only(ref, ["path", "on_push"]).length || typeof ref.path !== "string" || !PUSH_POINTER_PATTERN.test(ref.path)
          || (ref.on_push !== "strip" && ref.on_push !== "remap"))) {
        problems.push(`${at}: each local_refs entry gives path (such as /folder_id) and on_push (strip or remap)`);
      }
    }
  }
  return problems;
}

import { HOST_EVENT_TYPES } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import { PLUGIN_PACKAGE_FILES, contributionPolicies } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentManifest, AgentRoleDeclaration, AgentSubagentRoleDeclaration, AgentSubagentsDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { OwnedTextRef, UiFileProblem } from "@molis-ai/molis-work-contracts/platform/ui";
import { isRecord } from "./json-value.js";
import { isInvalidateTopic } from "./manifest-refresh.js";
import { SYNC_COLLECTION_FIELDS, SYNC_DECLARATION_FIELDS } from "./plugin-sync.js";
import { PLATFORM_TEXT_OWNER } from "./ui/text-keys.js";

const REFRESH_KEYS = {
  "query-invalidates": "common.plugin-refresh.query-invalidates",
  "unsubscribed-trigger": "common.plugin-refresh.unsubscribed-trigger",
  "undeclared-refresh-action": "common.plugin-refresh.undeclared-refresh-action",
  "short-refresh-interval": "common.plugin-refresh.short-refresh-interval",
  "invalidate-without-receiver": "common.plugin-refresh.invalidate-without-receiver",
  "unknown-invalidate-topic": "common.plugin-refresh.unknown-invalidate-topic",
} as const;

/** Build tools use the same file and field locations as other author diagnostics. The presenter resolves the message. */
export interface ManifestAdvisory extends Pick<UiFileProblem, "file" | "path"> {
  readonly code: "query-invalidates" | "unsubscribed-trigger" | "undeclared-refresh-action" | "short-refresh-interval"
    | "invalidate-without-receiver" | "unknown-invalidate-topic" | "unknown-agent-field" | "unknown-sync-field"
    | "unknown-evolution-field";
  readonly message: Extract<OwnedTextRef, { key: string }>;
}

const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];
const record = (value: unknown) => isRecord(value) ? value : undefined;
const SUGGESTED_MIN_INTERVAL_MS = 1_000;

const agentFields = { work_policies: true, directory_input_port: true, text_sources: true, roles: true, compaction: true,
  ending_review: true, skills: true, mcp: true, characters: true, subagents: true } satisfies Record<keyof AgentManifest, true>;
const roleFields = { role_id: true, name: true, execution: true, workspace: true, prompts: true,
  skills: true, host_tools: true, result_schema: true, subagent_workspaces: true } satisfies Record<keyof AgentRoleDeclaration, true>;
const promptFields = { prompt_id: true, kind: true, class: true, reply_language: true, title: true, purpose: true, used_by: true,
  layer: true, role_id: true, skills: true } satisfies Record<keyof PromptDeclaration, true>;
const subagentFields = { parent_role_ids: true, roles: true } satisfies Record<keyof AgentSubagentsDeclaration, true>;
const subagentRoleFields = { role_id: true, name: true, execution: true, host_tools: true,
  parent_role_ids: true } satisfies Record<keyof AgentSubagentRoleDeclaration, true>;

function agentFieldAdvisories(agent: unknown, prompts: unknown): ManifestAdvisory[] {
  const notes: ManifestAdvisory[] = [];
  function inspect(value: unknown, fields: object, path: string): void {
    if (!isRecord(value)) return;
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(fields, key)) notes.push({ code: "unknown-agent-field", file: PLUGIN_PACKAGE_FILES.manifest,
        path: `${path}.${key}`, message: { owner: PLATFORM_TEXT_OWNER, key: "common.plugin-manifest.unknown-agent-field" } });
    }
  }
  for (const [i, prompt] of list(prompts).entries()) inspect(prompt, promptFields, `prompts[${i}]`);
  if (!isRecord(agent)) return notes;
  inspect(agent, agentFields, "agent");
  for (const [i, role] of list(agent.roles).entries()) inspect(role, roleFields, `agent.roles[${i}]`);
  const subagents = record(agent.subagents);
  inspect(subagents, subagentFields, "agent.subagents");
  for (const [i, role] of list(subagents?.roles).entries()) inspect(role, subagentRoleFields, `agent.subagents.roles[${i}]`);
  return notes;
}

/** The sync declaration ignores unknown keys at install; this build-time note names them (a misspelling, or a field such as
 * `cascade_children` that only the Host can declare). It never blocks installing. */
function syncFieldAdvisories(sync: unknown): ManifestAdvisory[] {
  const notes: ManifestAdvisory[] = [];
  const inspect = (value: unknown, fields: object, path: string) => {
    if (!isRecord(value)) return;
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(fields, key)) notes.push({ code: "unknown-sync-field", file: PLUGIN_PACKAGE_FILES.manifest,
        path: `${path}.${key}`, message: { owner: PLATFORM_TEXT_OWNER, key: "common.plugin-manifest.unknown-sync-field" } });
    }
  };
  inspect(sync, SYNC_DECLARATION_FIELDS, "sync");
  for (const [i, collection] of list(record(sync)?.collections).entries()) inspect(collection, SYNC_COLLECTION_FIELDS, `sync.collections[${i}]`);
  return notes;
}

// Look for a direct call in code, including optional chaining. Quoted examples and comments are not calls.
const commentsAndStrings = /\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`/gu;
const invalidateCall = /(?<![\w$])(?:services\s*\??\.\s*ui|host)\s*\??\.\s*invalidate\s*(?:\?\.\s*)?\(/u;
function callsInvalidate(source: string): boolean {
  return source.includes("invalidate") && invalidateCall.test(source.replace(commentsAndStrings, token => token.startsWith("/") ? " " : "#"));
}

/**
 * Inspect the author's JSON-parsed manifest (for a validated package, parsePluginPackageManifest preserves it).
 * parsePluginManifest's effective result can also be inspected, but it has already discarded unrecognized topics.
 * Optional files are package-relative paths and their decoded source text. This pass never loads or executes plugin code.
 */
function evolutionFieldAdvisories(manifest: Record<string, unknown>): ManifestAdvisory[] {
  const notes: ManifestAdvisory[] = [];
  const inspect = (value: unknown, fields: ReadonlySet<string>, path: string) => {
    if (!isRecord(value)) return;
    for (const key of Object.keys(value)) {
      if (!fields.has(key)) notes.push({ code: "unknown-evolution-field", file: PLUGIN_PACKAGE_FILES.manifest,
        path: `${path}.${key}`, message: { owner: PLATFORM_TEXT_OWNER, key: "common.plugin-manifest.unknown-field" } });
    }
  };
  const smFields = new Set(["machine_id", "version", "states", "initial", "terminal"]);
  for (const [i, machine] of list(manifest.state_machines).entries()) inspect(machine, smFields, `state_machines[${i}]`);
  const localeFields = new Set(["default", "available", "text_prefix"]);
  inspect(record(manifest.ui)?.locales, localeFields, "ui.locales");
  inspect(manifest.blueprint, new Set(["locales"]), "blueprint");
  const composerFields = new Set(["title", "title_text", "layers"]);
  const placementFields = new Set(["relation", "role", "target"]);
  const placementTargetFields = new Set(["kind", "noun", "noun_text", "open_view"]);
  for (const [i, definition] of list(manifest.actions).entries()) {
    const action = record(record(definition)?.action);
    if (!action) continue;
    inspect(action.composer_source, composerFields, `actions[${i}].action.composer_source`);
    inspect(action.placement_relation, placementFields, `actions[${i}].action.placement_relation`);
    inspect(record(action.placement_relation)?.target, placementTargetFields, `actions[${i}].action.placement_relation.target`);
  }
  return notes;
}

export function manifestAdvisories(manifest: unknown, files?: ReadonlyMap<string, string>): ManifestAdvisory[] {
  if (!isRecord(manifest)) return [];
  const notes = [...agentFieldAdvisories(manifest.agent, manifest.prompts), ...syncFieldAdvisories(manifest.sync), ...evolutionFieldAdvisories(manifest)];
  const note = (code: Exclude<ManifestAdvisory["code"], "unknown-agent-field" | "unknown-sync-field" | "unknown-evolution-field">, path: string, file: string = PLUGIN_PACKAGE_FILES.manifest) => {
    notes.push({ code, file, path, message: { owner: PLATFORM_TEXT_OWNER, key: REFRESH_KEYS[code] } });
  };
  const actions = list(manifest.actions);
  const actionIds = new Set(actions.map(definition => record(definition)?.capability_id));
  const events = new Set(HOST_EVENT_TYPES.map(event => event.event_type_id));
  for (const entry of list(record(manifest.events)?.subscribes)) {
    if (isRecord(entry) && typeof entry.event_type_id === "string") events.add(entry.event_type_id);
  }

  // Every surface the Manifest opts into, from the platform's one list of contribution points (views, aggregates, search sources).
  const policies = contributionPolicies(manifest);
  for (const { path, refresh: value } of policies) {
    const refresh = record(value);
    if (!refresh) continue;
    for (const [index, trigger] of list(refresh.triggers).entries()) {
      if (typeof trigger === "string" && !events.has(trigger)) note("unsubscribed-trigger", `${path}.refresh.triggers[${index}]`);
    }
    if (typeof refresh.action === "string" && !actionIds.has(refresh.action)) note("undeclared-refresh-action", `${path}.refresh.action`);
    if (typeof refresh.interval_ms === "number" && (!Number.isFinite(refresh.interval_ms) || refresh.interval_ms < SUGGESTED_MIN_INTERVAL_MS)) note("short-refresh-interval", `${path}.refresh.interval_ms`);
  }
  for (const [index, definition] of actions.entries()) {
    if (!isRecord(definition) || !isRecord(definition.action)) continue;
    const { action } = definition;
    const path = `actions[${index}].action`;
    if (definition.operation === "query" && Object.hasOwn(action, "invalidates")) note("query-invalidates", `${path}.invalidates`);
    if (!Array.isArray(action.invalidates)) continue;
    for (const [i, topic] of action.invalidates.entries()) {
      if (!isInvalidateTopic(topic)) note("unknown-invalidate-topic", `${path}.invalidates[${i}]`);
    }
  }
  if (!policies.length && files) {
    for (const [file, source] of files) {
      if (/\.[cm]?[jt]sx?$/iu.test(file) && callsInvalidate(source)) note("invalidate-without-receiver", file, file);
    }
  }
  return notes;
}

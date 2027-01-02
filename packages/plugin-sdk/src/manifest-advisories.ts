import { MAX_TIMER_MS } from "@molis-ai/molis-work-contracts/platform/timer";
import { actionResultKind, isObjectPutter, isObjectRemover } from "@molis-ai/molis-work-contracts/platform/actions";
import { isInvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { sanitizePluginFrameStyleFeatures, sanitizeUiRecordRow, type OwnedTextRef, type UiFileProblem } from "@molis-ai/molis-work-contracts/platform/ui";
import { schemaFields, schemaPathExists } from "./action-cross-references.js";
import { isRecord } from "./json-value.js";
import { HOST_EVENT_TYPES } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import { PLUGIN_PACKAGE_FILES, contributionPolicies } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { AgentManifest, AgentRoleDeclaration, AgentSubagentRoleDeclaration, AgentSubagentsDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { SYNC_COLLECTION_FIELDS, SYNC_DECLARATION_FIELDS } from "./plugin-sync.js";
import { PLATFORM_TEXT_OWNER } from "./ui/text-lookup.js";

type Reader = (value: unknown) => unknown;

const string = (value: unknown) => typeof value === "string" ? value : undefined;

const boolean = (value: unknown) => typeof value === "boolean" ? value : undefined;

const yes = (value: unknown) => value === true ? true : undefined;

/** Author checks and the effective manifest recognize exactly the same topics: the contracts' one recognizer. */
export { isInvalidateTopic };

/** Read only the optional refresh controls. Preserve extension fields and share unchanged declarations with the original manifest. */
function fields(value: unknown, readers: Readonly<Record<string, Reader>>): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  let result = value;
  for (const [key, read] of Object.entries(readers)) {
    if (!Object.hasOwn(value, key)) continue;
    const next = read(value[key]);
    if (next === value[key]) continue;
    if (result === value) result = { ...value };
    if (next === undefined) delete result[key];
    else result[key] = next;
  }
  return result;
}

function refreshList(value: unknown, read: Reader): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined;
  let result: unknown[] | undefined;
  for (const [index, entry] of value.entries()) {
    const next = read(entry);
    if (!result && (next !== entry || next === undefined)) result = value.slice(0, index);
    if (result && next !== undefined) result.push(next);
  }
  return result ?? value;
}

const strings = (value: unknown) => refreshList(value, string);

function refresh(value: unknown) {
  return fields(value, {
    interval_ms: interval => typeof interval === "number" && Number.isFinite(interval) && interval > 0 ? Math.min(interval, MAX_TIMER_MS) : undefined,
    revalidate_on_visible: boolean,
    revalidate_on_focus: boolean,
    triggers: strings,
    action: string,
  });
}

/** The optional shell-facing view fields (S11): an unusable value is dropped on its own, the view stays. */
function view(value: unknown) {
  return fields(value, { refresh, keep_alive: boolean, deep_link_aliases: strings, record_kinds: strings, embeddable: yes, keys: string });
}

function searchKind(value: unknown) {
  if (!isRecord(value) || typeof value.kind !== "string" || typeof value.title !== "string" || typeof value.surface !== "string") return undefined;
  return fields(value, { glyph: string });
}

function searchSource(value: unknown) {
  if (!isRecord(value) || !Array.isArray(value.kinds)) return undefined;
  return fields(value, { refresh, kinds: kinds => refreshList(kinds, searchKind) });
}

/** Existing view/action/overview requirements have already been checked by parsePluginManifest. */
export function readManifestRefreshFields(manifest: Record<string, unknown>): unknown {
  return fields(manifest, {
    ui: ui => fields(ui, {
      views: views => refreshList(views, view),
      search_row: sanitizeUiRecordRow,
      record_row: sanitizeUiRecordRow,
      style_features: sanitizePluginFrameStyleFeatures,
    }),
    home: home => fields(home, { refresh }),
    overview_projection: overview => fields(overview, { refresh }),
    mainline: mainline => fields(mainline, { refresh }),
    badges: badges => fields(badges, { refresh }),
    actions: actions => refreshList(actions, definition => fields(definition, {
      action: action => fields(action, {
        invalidates: targets => refreshList(targets, target => isInvalidateTopic(target) ? target : undefined),
        search_source: searchSource,
      }),
    })),
  });
}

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
    | "unknown-evolution-field" | "unnamed-action-object";
  readonly message: Extract<OwnedTextRef, { key: string }>;
}

const list = (value: unknown): readonly unknown[] => Array.isArray(value) ? value : [];

const record = (value: unknown) => isRecord(value) ? value : undefined;

const SUGGESTED_MIN_INTERVAL_MS = 1_000;

// `conversation` is held to its own fields where the Manifest is checked: an unknown one there refuses the package.
const agentFields = { work_policies: true, roles: true, conversation: true, mcp: true, subagents: true } satisfies Record<keyof AgentManifest, true>;

const roleFields = { role_id: true, name: true, execution: true, prompts: true,
  skills: true, host_tools: true, result_schema: true, reviews: true } satisfies Record<keyof AgentRoleDeclaration, true>;

const promptFields = { prompt_id: true, kind: true, class: true, reply_language: true, title: true, purpose: true, used_by: true,
  layer: true, role_id: true, skills: true, memory_cards: true, person_words: true } satisfies Record<keyof PromptDeclaration, true>;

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

/**
 * Whether the platform can tell which object a command was about, by what `actionResultSubject` and `actionInputSubject` read, taken off its
 * declaration. `result_subject: false` tells it too: none of the plugin's objects, or several at once.
 */
function namesItsObject(action: Record<string, unknown>): boolean {
  const kinds = list(action.subject_kinds), { input_schema: input, output_schema: output } = action;
  if (!kinds.length || action.result_subject === false) return true;
  // The platform's own move and copy call these two, with the object in hand.
  if (isObjectPutter(action) || isObjectRemover(action)) return true;
  if (kinds.length > 1) {
    const result = record(action.result_subject);
    return typeof result?.id === "string" && typeof result.kind === "string" && Boolean(actionResultKind({
      subject_kinds: kinds.filter((kind): kind is string => typeof kind === "string"), result_subject: { id: result.id, kind: result.kind },
    }));
  }
  return Boolean(action.result_subject || action.input_subject) || schemaPathExists(input, "id") || schemaPathExists(output, "id")
    || schemaFields(output).properties.filter(field => schemaPathExists(output, `${field}.id`)).length === 1;
}

/** Without the object, a conversation and a workflow step cannot say what the command changed. The command runs all the same. */
function actionObjectAdvisories(actions: unknown): ManifestAdvisory[] {
  return list(actions).flatMap((definition, index): ManifestAdvisory[] => {
    const action = record(record(definition)?.action);
    if (!action || record(definition)?.operation !== "command" || action.kind === "query" || action.kind === "navigation" || action.effect === "read" || namesItsObject(action)) return [];
    return [{ code: "unnamed-action-object", file: PLUGIN_PACKAGE_FILES.manifest, path: `actions[${index}].action.${list(action.subject_kinds).length > 1 ? "subject_kinds" : "result_subject"}`,
      message: { owner: PLATFORM_TEXT_OWNER, key: "common.plugin-manifest.unnamed-action-object" } }];
  });
}

export function manifestAdvisories(manifest: unknown, files?: ReadonlyMap<string, string>): ManifestAdvisory[] {
  if (!isRecord(manifest)) return [];
  const notes = [...agentFieldAdvisories(manifest.agent, manifest.prompts), ...syncFieldAdvisories(manifest.sync), ...evolutionFieldAdvisories(manifest),
    ...actionObjectAdvisories(manifest.actions)];
  const note = (code: Exclude<ManifestAdvisory["code"], "unknown-agent-field" | "unknown-sync-field" | "unknown-evolution-field" | "unnamed-action-object">, path: string, file: string = PLUGIN_PACKAGE_FILES.manifest) => {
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

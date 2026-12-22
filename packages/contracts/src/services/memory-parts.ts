import type { MemoryScope, MemoryClassRestriction, MemoryConsumer, MemoryKind, MemoryItem, MemorySource, MemoryState, MemoryFormalKind } from "./memory.js";
import { inputSchemaFor } from "../platform/action-types-meta.js";
import type { ActionDefinition } from "../platform/actions.js";
import type { AgentMemoryMeta, AgentMemoryPage } from "./agent-host-memory.js";
import { isPluginSceneName, SCENE_NAME_PATTERN, PLATFORM_SCENE_NAMES } from "../platform/plugin-agent.js";
import type { AgentSessionRef } from "./agent-host.js";

// ── memory-forgetting.ts ──

/** The fixed, authorized selection. It carries no source or memory body and no SDK receipt. */
export interface MemoryForgettingSelection {
  readonly selection_mode: "related" | "exact-identities";
  readonly operation_id: string;
  readonly actor_id: string;
  readonly scope: MemoryScope;
  readonly owner: string;
  readonly memories: readonly { readonly memory_id: string; readonly version: number }[];
  readonly candidates: readonly { readonly candidate_id: string; readonly version: number }[];
  readonly source_event_ids: readonly string[];
}

/** Acceptance is irreversible; the original SDK/ledger owners still confirm physical cleanup separately. */
export interface MemoryForgettingDecision extends MemoryForgettingSelection {
  readonly accepted_at: string;
}

export interface MemoryForgettingFacts {
  readonly format_version: 1;
  readonly decisions: readonly MemoryForgettingDecision[];
}

/** Storage owns acceptance; callers must already have authorized and frozen the whole selection. */
export interface MemoryForgettingPort {
  read(): MemoryForgettingFacts;
  accept(selection: MemoryForgettingSelection): MemoryForgettingDecision;
}

// ── memory-learning.ts ──

/** References only: canonical bodies remain with their existing Session owner. */
export interface MemoryLearningRequest { session_id: string; run_id: string }
export interface MemoryLearningTaskRequest extends MemoryLearningRequest { task_key: string }
export interface MemoryLearningResult { outcome: "completed" | "skipped" }
export interface MemoryLearningEnqueued { outcome: "queued" | "skipped"; task_key: string | null }
export type MemoryLearningOwnedSource = Readonly<{ event_id: string; version: string; session_id: string }>;

const ref = { type: "string", minLength: 1, maxLength: 200 } as const;
const taskRef = { type: "string", minLength: 1, maxLength: 2000 } as const;
const request = { type: "object", properties: { session_id: ref, run_id: ref }, required: ["session_id", "run_id"] } as const;
const task = { ...request, properties: { ...request.properties, task_key: taskRef }, required: ["session_id", "run_id", "task_key"] } as const;
const result = { type: "object", properties: { outcome: { enum: ["completed", "skipped"] } }, required: ["outcome"] };
const command = { scope: "project", kind: "operation", effect: "local_write", audiences: ["plugin"], permissions: [], subject_kinds: [], scheduling: "concurrent", execution: { cost: "metered" } } as const;

/** Admission, current source owner invocation, and formation share the original memory.learn runner. */
export const memoryLearningActions = {
  enqueue: { capability_id: "memory.learning.enqueue", operation: "command", action: { ...command,
    title: "Queue memory learning for completed work", description: "Accept only complete references to the person's originals from a finished run in this installation. Durable queueing does not mean extraction is complete.", input_schema: inputSchemaFor<MemoryLearningRequest>()(request),
    output_schema: { type: "object", properties: { outcome: { enum: ["queued", "skipped"] }, task_key: { anyOf: [taskRef, { type: "null" }] } }, required: ["outcome", "task_key"] } } } as ActionDefinition<MemoryLearningRequest, MemoryLearningEnqueued>,
  run: { capability_id: "memory.learning.run", operation: "command", action: { ...command,
    title: "Run memory learning in the source owner", description: "Keep the source owner's current synchronous business checks in force until the original formation and accounting finish.", input_schema: inputSchemaFor<MemoryLearningTaskRequest>()(task), output_schema: result } } as ActionDefinition<MemoryLearningTaskRequest, MemoryLearningResult>,
  form: { capability_id: "memory.learning.form", operation: "command", action: { ...command,
    title: "Form memories for accepted work", description: "Use the original SDK formation and promotion path only while the current source owner's call is still active.", input_schema: inputSchemaFor<MemoryLearningTaskRequest>()(task), output_schema: result } } as ActionDefinition<MemoryLearningTaskRequest, MemoryLearningResult>,
};

// ── memory-preferences.ts ──

/** Marker namespace for a single preference profile, including its revision and durable request receipts. */
export const memoryPreferenceMarkerPrefix = (profile: string): string => "settings/" + JSON.stringify(profile) + "/";

/** Switches of one scope: the person's (personal memories), or one project's. */
export interface MemoryPrefs {
  /** 总开关；关闭仍允许本人管理读取与清除，不允许新写或恢复。 */
  enabled: boolean;
  /** 自动为当前任务读取；关闭不影响 Host 确认的显式回忆。 */
  task_recall: boolean;
  /** 允许记住: off, nothing new is kept and no candidates are made (existing ones are still used). */
  form: boolean;
  /** 自动记住低风险的偏好与经验: off, what would be written automatically waits for the person instead. */
  auto: boolean;
  /** Merge model-identified duplicates of automatically learned memories; otherwise offer the pair for review. */
  auto_merge: boolean;
  /** 从工作里提出建议. */
  learn_from_work: boolean;
  /** 从界面操作里学习. */
  learn_from_ui: boolean;
  /** 谁可以用. `mcp` is off by default for personal memories. */
  consumers: Record<MemoryConsumer, boolean>;
  /** Per plugin: whether it may read, and which kinds. Absent: plugins follow `consumers.plugin` with preferences and conventions only. */
  plugins: Record<string, { allowed: boolean; kinds: MemoryKind[] }>;
  /** Replaces this profile’s restrictions; omission from an update preserves them. */
  class_restrictions: MemoryClassRestriction[];
}

export type MemoryPreset = "off" | "manual" | "reviewed" | "assisted";

/** The switches to change. One left out, a consumer or a plugin's kinds included, stays as it is saved. */
export interface MemoryPrefsChange extends Partial<Omit<MemoryPrefs, "consumers" | "plugins">> {
  consumers?: Partial<MemoryPrefs["consumers"]>;
  plugins?: Record<string, { allowed: boolean; kinds?: MemoryKind[] }>;
}

/** Exactly one source of changes; the recipe is not another persisted setting. */
export type MemoryPrefsWriteRequest = { scope?: MemoryScope } &
  ({ prefs: MemoryPrefsChange; preset?: never } | { preset: MemoryPreset; prefs?: never });

export interface MemoryPrefsView {
  scope: MemoryScope;
  project_id: string | null;
  prefs: MemoryPrefs;
}

// ── memory-queries.ts ──

/** Management displays all declared kinds; write and formation retain their narrower product contract. */
export type MemoryManagementKind = MemoryFormalKind;
export interface MemoryManagementItem extends Omit<MemoryItem, "kind"> {
  /** Canonical selected-set target; never a grant. */
  owner: string;
  kind: MemoryManagementKind;
  classification: NonNullable<AgentMemoryMeta["classification"]> | null;
  expired: boolean;
}
export interface MemoryPageFilter {
  scenes?: string[];
  kinds?: MemoryManagementKind[];
  lifecycles?: string[];
  states?: MemoryState[];
  sources?: MemorySource[];
  expired?: boolean;
  unclassified?: boolean;
}
export interface MemoryPageRequest {
  scope?: MemoryScope;
  character_id?: string;
  filter?: MemoryPageFilter;
  query?: string;
  limit?: number;
  cursor?: string;
}
export interface MemoryPageResponse extends Omit<AgentMemoryPage, "items"> { items: MemoryManagementItem[] }

const text = { type: "string" };
const identifiers = { type: "array", items: { type: "string", minLength: 1, maxLength: 200 } } as const;
const counted = { type: "integer", minimum: 0 }, measured = { anyOf: [counted, { const: "unknown" }] };
const cost = { type: "object", properties: { directory_entries: measured, directory_enumerations: measured,
  directory_traversal: { enum: ["full", "bounded", "unknown"] }, metadata_reads: measured, body_reads: counted },
  required: ["directory_entries", "directory_enumerations", "directory_traversal", "metadata_reads", "body_reads"] };
const classification = { type: "object", properties: { scenes: { type: "array", items: text }, lifecycle: text,
  extra: { type: "object", additionalProperties: { type: "array", items: text } } }, required: ["scenes", "lifecycle"] };
const ownerProperties = { scope: { enum: ["personal", "project", "character"] }, character_id: { type: "string", minLength: 1, maxLength: 200 } } as const;
const filterProperties = { states: { type: "array", items: { enum: ["active", "disabled"] } },
  expired: { type: "boolean" }, unclassified: { type: "boolean" } } as const;
const continuationProperties = { query: { type: "string" }, limit: { type: "integer", minimum: 1 },
  cursor: { type: "string", minLength: 1 } } as const;
const pageProperties = { cursor: text, exhausted: { type: "boolean" }, stopped: { enum: ["end", "limit", "scan-limit", "unknown"] },
  total: { anyOf: [{ type: "object", properties: { kind: { const: "exact" }, value: { type: "integer", minimum: 0 } }, required: ["kind", "value"] },
    { type: "object", properties: { kind: { const: "unknown" } }, required: ["kind"] }] }, scanned: counted, cost };

/** Built at the existing memory Action owner; reuse the formal item schema without broadening write outputs. */
export function memoryPageAction(item: { properties: Record<string, unknown>; required: string[] }, permission: string, writeKinds: readonly MemoryKind[], sources: readonly MemorySource[]): ActionDefinition<MemoryPageRequest, MemoryPageResponse> {
  const kinds = { enum: [...writeKinds, "habit", "project-decision"] } as const;
  return { capability_id: "memory.page", operation: "query", action: {
    scope: "home", subject_kinds: [], kind: "query", effect: "read", scheduling: "concurrent", audiences: ["user"], permissions: [permission],
    title: "Browse memories in batches", description: "Page through memories with their actual categories, states and expiration under current management rights. Do not infer a total before reading all pages.",
    input_schema: inputSchemaFor<MemoryPageRequest>()({ type: "object", properties: {
      ...ownerProperties,
      filter: { type: "object", properties: { scenes: identifiers, kinds: { type: "array", items: kinds }, lifecycles: identifiers,
        ...filterProperties, sources: { type: "array", items: { enum: [...sources] } } } },
      ...continuationProperties,
    } }),
    output_schema: { type: "object", properties: {
      items: { type: "array", items: { type: "object", properties: { ...item.properties, owner: { type: "string", minLength: 1 }, kind: kinds,
        classification: { anyOf: [{ type: "null" }, classification] }, expired: { type: "boolean" } },
        required: [...item.required, "owner", "classification", "expired"] } },
      ...pageProperties,
    }, required: ["items", "exhausted", "stopped", "total", "scanned", "cost"] },
  } };
}

// ── memory-scene.ts ──

/**
 * A memory scene: the Assistant's `assistant`, the shared `common`, or a scene a plugin declares on its Manifest (`memory_scene`,
 * PEQ-09, BL-b44-coding-scene-enum). The platform names no plugin's scene.
 */
export type MemoryScene = string;
/** What a plugin may declare on its Manifest (`memory_scene`): its own scene name, or `common` for none of its own. */
export type MemoryPluginScene = string;
export const isMemoryScene = (value: unknown): value is MemoryScene => value === "assistant" || value === "common" || isPluginSceneName(value);
export const isMemoryPluginScene = (value: unknown): value is MemoryPluginScene => value === "common" || isPluginSceneName(value);
/** A memory scene as a schema. */
export const MEMORY_SCENE_SCHEMA = { anyOf: [{ enum: ["assistant", "common"] }, { type: "string", pattern: SCENE_NAME_PATTERN, not: { enum: ["agent", "both"] } }] } as const;
/** The scene of a business session whose memory is managed: the Assistant's, or a plugin's own (never `common`). */
export const MEMORY_SESSION_SCENE_SCHEMA = { anyOf: [{ const: "assistant" }, { type: "string", pattern: SCENE_NAME_PATTERN, not: { enum: ["common", "agent", "both"] } }] } as const;
export const isMemorySessionScene = (value: unknown): value is MemoryScene => value === "assistant" || isPluginSceneName(value);

/** Typed action-role protocol for reading a plugin session's runtime binding (`memory-session-binding`, PEQ-09). */
export const MEMORY_SESSION_BINDING_INPUT_TYPE = "molis.memory.session-binding.v1.request";
export const MEMORY_SESSION_BINDING_OUTPUT_TYPE = "molis.memory.session-binding.v1.result";

export function isMemorySessionBindingAction(view: {
  readonly operation: string;
  readonly action: { readonly input_type?: string; readonly output_type?: string };
}): boolean {
  return view.operation === "query"
    && view.action.input_type === MEMORY_SESSION_BINDING_INPUT_TYPE
    && view.action.output_type === MEMORY_SESSION_BINDING_OUTPUT_TYPE;
}

/** Resolve a memory caller's scene from explicit context only, never by hardcoding a plugin id (PEQ-09). */
export function memorySceneOfCaller(caller: { readonly current_scene?: string; readonly consumer?: string }): string {
  return caller.current_scene ?? (caller.consumer === "assistant" ? "assistant" : "common");
}

// ── memory-session.ts ──

/** A business selector is navigation, never an execution identity or permission. */
export interface MemorySessionTarget {
  /** The session owner's scene: `assistant`, or the plugin's declared scene (its Manifest's `memory_scene`). */
  readonly kind: MemoryScene;
  readonly id: string;
  readonly project_id: string | null;
  /** Exact owning plugin identity for plugin sessions; absent for `assistant`. */
  readonly plugin_id?: string;
  /** Exact registered action provider identity for plugin sessions; absent for `assistant`. */
  readonly provider_id?: string;
}
/** Serializable projection of the binding checked by the protected Host entry. */
export interface MemorySessionBinding {
  readonly session: AgentSessionRef;
  readonly current_scene: MemoryScene;
  readonly target: MemorySessionTarget;
}
export type MemorySessionClearItem = ({ kind: "memory"; memory_id: string } | { kind: "memory-candidate"; candidate_id: string }) & {
  outcome: "completed" | "already-absent" | "conflict" | "not-executed" | "unknown";
  forgetting: "accepted" | "not-accepted";
  cleanup: "complete" | "pending" | "needs-reconcile";
};
export interface MemorySessionClearResult { complete: boolean; items: MemorySessionClearItem[] }
export type MemorySessionPendingOperation = {
  kind: "session-clear"; operation_id: string; at: string; forgetting: "accepted" | "not-accepted" | "unknown";
} & ({ cleanup: "pending"; target: MemorySessionTarget } | { cleanup: "needs-reconcile" });

/** App-internal body-free SDK bridge. These tuples are never an Action or browser input. */
export interface MemorySessionPurgeSelection {
  readonly session_ref: { readonly kind: "session"; readonly id: string; readonly revision: 1 };
  readonly operation_id: string;
}
export interface MemorySessionPurgeTarget<S extends string = MemoryScope> {
  readonly kind: "memory" | "memory-candidate";
  readonly id: string; readonly scope: S; readonly owner: string; readonly version: number;
  readonly operation_id: string; readonly selection: MemorySessionPurgeSelection;
}
export interface MemorySessionPurgePage<S extends string = MemoryScope> {
  readonly outcome: "completed" | "partial" | "cancelled";
  readonly items: readonly { readonly kind: "memory" | "memory-candidate"; readonly id: string; readonly scope: S; readonly owner: string;
    readonly version: number; readonly state: string; readonly session_ref?: MemorySessionPurgeSelection["session_ref"] }[];
  readonly issues: readonly { readonly code: string }[]; readonly exhausted: boolean; readonly cursor?: string;
}

const id = { type: "string", minLength: 1, maxLength: 200 } as const;
const pluginScene = { type: "string", pattern: SCENE_NAME_PATTERN, not: { enum: [...PLATFORM_SCENE_NAMES] } } as const;
export const memorySessionTargetSchema = {
  oneOf: [
    {
      type: "object",
      properties: { kind: { const: "assistant" }, id, project_id: { anyOf: [id, { type: "null" }] } },
      required: ["kind", "id", "project_id"],
    },
    {
      type: "object",
      properties: { kind: pluginScene, id, project_id: id, plugin_id: id, provider_id: id },
      required: ["kind", "id", "project_id", "plugin_id", "provider_id"],
    },
  ],
} as const;

const isTargetId = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= 200;
const hasExactKeys = (value: object, allowed: readonly string[]) => {
  const keys = Object.keys(value);
  return keys.length === allowed.length && keys.every(field => allowed.includes(field));
};

/** Strict Stage-1 target check: plugin sessions must name exact `plugin_id` and `provider_id`; `assistant` omits both. */
export function isMemorySessionTarget(value: unknown): value is MemorySessionTarget {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const target = value as MemorySessionTarget;
  if (!isTargetId(target.id)) return false;
  if (target.kind === "assistant") {
    return hasExactKeys(target, ["kind", "id", "project_id"]) && (target.project_id === null || isTargetId(target.project_id));
  }
  return isPluginSceneName(target.kind)
    && hasExactKeys(target, ["kind", "id", "project_id", "plugin_id", "provider_id"])
    && isTargetId(target.project_id)
    && isTargetId(target.plugin_id)
    && isTargetId(target.provider_id);
}
const operation = { kind: { const: "session-clear" }, operation_id: id, at: { type: "string" }, forgetting: { enum: ["accepted", "not-accepted", "unknown"] } } as const;
export const memorySessionOperationSchemas = [
  { type: "object", properties: { ...operation, cleanup: { const: "pending" }, target: memorySessionTargetSchema },
    required: ["kind", "operation_id", "at", "forgetting", "cleanup", "target"] },
  { type: "object", properties: { ...operation, cleanup: { const: "needs-reconcile" } }, required: ["kind", "operation_id", "at", "forgetting", "cleanup"] },
] as const;
const itemState = { outcome: { enum: ["completed", "already-absent", "conflict", "not-executed", "unknown"] },
  forgetting: { enum: ["accepted", "not-accepted"] }, cleanup: { enum: ["complete", "pending", "needs-reconcile"] } } as const;
const item = { oneOf: [
  { type: "object", properties: { kind: { const: "memory" }, memory_id: id, ...itemState }, required: ["kind", "memory_id", "outcome", "forgetting", "cleanup"] },
  { type: "object", properties: { kind: { const: "memory-candidate" }, candidate_id: id, ...itemState }, required: ["kind", "candidate_id", "outcome", "forgetting", "cleanup"] },
] } as const;
const base = { scope: "home", audiences: ["user"], permissions: ["memory:configure"], subject_kinds: [] } as const;

/** The protected Host context supplies the binding; neither action accepts a raw execution ref. */
export const memorySessionActions = {
  sessionClear: { capability_id: "memory.session.clear", operation: "command", action: { ...base,
    title: "Clear this session's memory only", description: "Resume the original fixed cleanup plan. Preserve the conversation and unselected long-term memories. Report confirmed results individually.", kind: "operation", effect: "destructive",
    input_schema: inputSchemaFor<Record<string, never>>()({ type: "object", properties: {} }),
    output_schema: { type: "object", properties: { complete: { type: "boolean" }, items: { type: "array", items: item } },
      required: ["complete", "items"] } } } as ActionDefinition<Record<string, never>, MemorySessionClearResult>,
} as const;

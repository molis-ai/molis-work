import { randomUUID } from "node:crypto";
import type { ActionDefinition, ActionExecutionContext, ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionError, actionViewFor } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ArtifactReference, ArtifactVersionRecord, FixedVersionRecord, ProcessItemRecord } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { CodingChangeSet } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { PluginFixedVersion, PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import type { PluginActionClient, PluginArtifactClient, PluginConsumableFilter, PluginHostServices, PluginProcessItemClient, PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { codingResultDocumentHandler } from "@molis-ai/molis-work-plugin-coding";
import { codingResultDocument } from "@molis-ai/molis-work-plugin-coding/contract";
import { shelfRuntimeActionHandlers, shelfRuntimeActions } from "@molis-ai/molis-work-module-shelf/surface";
import type { ShelfService } from "@molis-ai/molis-work-module-shelf";

import { UNNAMED_TEST_PLUGIN } from "./principals.js";
/** Fixed Coding results and a fake platform around them, for the tests of Coding's text action and of the copy Shelf makes of it (W5-01-CODING). */

export const CODING_PLUGIN = "4195638c-0ef3-4d89-9f95-e97baad5e8c8";
export const SHELF_PLUGIN = "system.shelf";
export const PROJECT_ID = "project-1";
export const PROJECT_PATH = "/projects/project-1";
export const OWNER = "web-user";

const fixed = (over: Partial<FixedVersionRecord> & Pick<FixedVersionRecord, "version_uuid" | "artifact_id" | "artifact_type_id" | "payload">): FixedVersionRecord => ({
  version: 1, project_id: PROJECT_ID, schema_version: 1, producer_plugin_id: CODING_PLUGIN, 
  owner_actor_id: OWNER, content_kind: "inline", content_ref: null, content_digest: "digest",
  size_bytes: 1, metadata: {}, scope: "personal", availability: "available", unavailable_reason: null, lifecycle_state: "active",
  supersedes_version: null, created_by: OWNER, created_at: "2026-10-20T08:30:00.000Z", archived_at: null, archived_by: null, ...over });

export const REPORT_REFERENCE: ArtifactReference = { version_uuid: "422cdc12-098e-5d53-b96f-e0261eb1f1cd" };
export const REPORT_BODY = "## 完整原文\r\n含 ``` 与 <script>，不重新请求模型。\n最后一行🌲";

/**
 * A Coding run report as the 成果库 holds it: a reference to the version Coding keeps itself (batch 111-3b), whose body is `payload` here. The
 * fake platform answers that body from `content` and Coding's `readJson`, and `read` answers the record without it, as the 成果库 does.
 */
export function reportRecord(over: Partial<ArtifactVersionRecord> = {}): ArtifactVersionRecord {
  return { ...fixed({ ...REPORT_REFERENCE, artifact_id: "coding-report:session-a:run-1", artifact_type_id: "coding.report.v1", metadata: { title: "已固定的原报告" },
    payload: { title: "已固定的原报告", run_id: "run-1", source: { session_id: "session-a" }, body_markdown: REPORT_BODY } }),
  content_kind: "reference", content_ref: over.version_uuid ?? REPORT_REFERENCE.version_uuid,
  origin: { kind: "pinned", subject: { kind: "coding_session", id: "session-a" }, revision: "run-1" }, title: "已固定的原报告", media_type: "application/json", trace: [], ...over };
}

/** Another session's report, whose identity inside agrees with the one it is held under. */
export function reportOf(sessionId: string, runId: string, over: Partial<ArtifactVersionRecord> = {}): ArtifactVersionRecord {
  const title = `报告 ${runId}`;
  return reportRecord({ version_uuid: randomUUID(), artifact_id: `coding-report:${sessionId}:${runId}`, metadata: { title }, title,
    payload: { title, run_id: runId, source: { session_id: sessionId }, body_markdown: `正文 ${runId}` },
    origin: { kind: "pinned", subject: { kind: "coding_session", id: sessionId }, revision: runId }, ...over });
}

export const CHANGESET_REFERENCE: ArtifactReference = { version_uuid: "b4300c92-dc91-5595-9c6d-f92b22c94f28" };

/** One file changed with its review, one created, one rejected, and one whose write is not known. */
export const CHANGE_SET: CodingChangeSet = {
  scope: "run-frozen", run_id: "run-1", applied: true, coverage: "text-reviews",
  origin: { session_id: "session-a", runtime_session_id: "runtime-1", workspace_id: "workspace-1", workspace_name: "demo" },
  files: [
    { path: "src/a.ts", kind: "modified", added_lines: 1, removed_lines: 1,
      review: { review_id: "review-1", before_text: "const a = 1;\n", after_text: "const a = 2; // `tick`\n", decision: "approved", execution: "applied" } },
    { path: "src/b.md", kind: "added", added_lines: 2, removed_lines: 0,
      review: { review_id: "review-2", before_text: null, after_text: "# B\n```ts\nlet b;\n```\n", decision: "approved", execution: "applied" } },
    { path: "src/c.ts", kind: "modified", added_lines: 1, removed_lines: 0,
      review: { review_id: "review-3", before_text: "", after_text: "c", decision: "rejected", execution: "not-applied" } },
    { path: "src/d.ts", kind: "modified", added_lines: 1, removed_lines: 0,
      review: { review_id: "review-4", before_text: "d", after_text: "dd", decision: "approved", execution: "unknown" } },
  ],
};

/** The change set of the fixtures as Markdown, written out: what a person reading the copy sees after Shelf's heading. */
export const CHANGE_SET_MARKDOWN = [
  "## Change 1 · src/a.ts\n\nDecision: Approved; execution status when saved: Applied\nOriginal review: review-1\n\nBefore:\n```\nconst a = 1;\n\n```\n\nAfter:\n```\nconst a = 2; // `tick`\n\n```",
  "## Change 2 · src/b.md\n\nDecision: Approved; execution status when saved: Applied\nOriginal review: review-2\n\nBefore (file did not exist):\n```\n\n```\n\nAfter:\n````\n# B\n```ts\nlet b;\n```\n\n````",
  "## Change 3 · src/c.ts\n\nDecision: Rejected; execution status when saved: Not applied\nOriginal review: review-3\n\nBefore:\n```\n\n```\n\nAfter:\n```\nc\n```",
  "## Change 4 · src/d.ts\n\nDecision: Approved; execution status when saved: Outcome unconfirmed\nOriginal review: review-4\n\nBefore:\n```\nd\n```\n\nAfter:\n```\ndd\n```",
].join("\n\n");

/** A Coding change set as its process-item store holds it (exchange data, not a 成果). */
export function changeSetRecord(over: Partial<ProcessItemRecord> = {}): ProcessItemRecord {
  return fixed({ ...CHANGESET_REFERENCE, artifact_id: "coding-changeset:session-a:run-1", artifact_type_id: "workspace.run-changeset.v1", metadata: { title: "这一轮的固定变更" }, payload: structuredClone(CHANGE_SET) as unknown as ProcessItemRecord["payload"], ...over });
}

/**
 * What the platform answers one plugin about the project's versions: `read` only what the plugin may still use (the Manifest's consumed
 * types, nothing archived or unavailable), a 成果 without its body, which `content` answers; a process item's `readOwn` by UUID or by line and
 * number for its own recovery, and the listing of both stores. Whose Manifest consumes what is `consumes`; the real service is the artifacts
 * plugin's `plugin-operations.ts`, which these answers follow.
 */
export interface FakePlatform {
  artifacts(pluginId: string): PluginArtifactClient;
  processItems(pluginId: string): PluginProcessItemClient;
  /** The versions a plugin keeps itself: the library's records it produced, with their content as kept. */
  fixedVersions(pluginId: string): Pick<PluginFixedVersionsClient, "get" | "list" | "readJson">;
}

export function fakePlatform(held: { artifacts?: readonly ArtifactVersionRecord[]; processItems?: readonly ProcessItemRecord[] }, consumes: ReadonlySet<string>): FakePlatform {
  const artifacts = new Map((held.artifacts ?? []).map(record => [record.version_uuid, record]));
  const processItems = new Map((held.processItems ?? []).map(record => [record.version_uuid, record]));
  const own = <T extends FixedVersionRecord>(pluginId: string, records: ReadonlyMap<string, T>, line: ArtifactReference | Pick<FixedVersionRecord, "artifact_id" | "version">): T | null => {
    const record = "version_uuid" in line ? records.get(line.version_uuid) : [...records.values()].find(row => row.artifact_id === line.artifact_id && row.version === line.version);
    // As `ownsRecord`: the producer is the plugin, and the binding the platform stamped is that plugin's UUID (decision 70).
    if (record && record.producer_plugin_id !== pluginId) throw new ActionError("artifacts.plugin_denied", "这条成果线不是这个插件的", { text_key: "" });
    return record ?? null;
  };
  const usable = <T extends FixedVersionRecord>(record: T | undefined): T | null => {
    if (!record) return null;
    if (!consumes.has(record.artifact_type_id)) throw new ActionError("artifacts.plugin_incompatible", "插件没有声明消费这个类型", { text_key: "" });
    // As the real service: the reason travels in `details`, so a plugin can say it in its own words.
    if (record.lifecycle_state !== "active") throw new ActionError("artifacts.plugin_incompatible", "原成果已归档", { text_key: "", details: { reason: "artifact_archived" } });
    if (record.availability !== "available") throw new ActionError("artifacts.plugin_incompatible", "原成果已失效", { text_key: "", details: { reason: "artifact_unavailable" } });
    return record;
  };
  const listed = (record: FixedVersionRecord, kind: "artifact" | "process_item") => ({ version_uuid: record.version_uuid, artifact_id: record.artifact_id, version: record.version, kind,
    artifact_type_id: record.artifact_type_id, schema_version: record.schema_version, title: typeof record.metadata.title === "string" ? record.metadata.title : null,
    producer_plugin_id: record.producer_plugin_id });
  // The platform narrows by the caller's filter after the declarations, as `listConsumable` does (BL-375).
  const usableRows = (records: Iterable<FixedVersionRecord>, filter: PluginConsumableFilter = {}) => [...records].filter(record => consumes.has(record.artifact_type_id)
    && record.lifecycle_state === "active" && record.availability === "available"
    && (filter.artifact_type_id === undefined || record.artifact_type_id === filter.artifact_type_id)
    && (filter.producer_plugin_id === undefined || record.producer_plugin_id === filter.producer_plugin_id));
  return {
    artifacts: () => ({
      // As the real service: a 成果's record holds no body (its owner keeps it, or the 成果库 does); a process item's holds its content.
      read: ref => { const record = usable(artifacts.get(ref.version_uuid) ?? processItems.get(ref.version_uuid)); return record && "origin" in record ? { ...record, payload: null } : record; },
      content: async ref => usable(artifacts.get(ref.version_uuid) ?? processItems.get(ref.version_uuid))?.payload ?? null,
      listConsumable: filter => [...usableRows(artifacts.values(), filter).map(record => listed(record, "artifact")), ...usableRows(processItems.values(), filter).map(record => listed(record, "process_item"))],
    }),
    fixedVersions: pluginId => {
      const keptBy = (record: ArtifactVersionRecord | undefined) => record && record.producer_plugin_id === pluginId && record.origin.kind === "pinned" ? record : undefined;
      const view = (record: ArtifactVersionRecord): PluginFixedVersion => {
        const origin = record.origin as Extract<ArtifactVersionRecord["origin"], { kind: "pinned" }>;
        return { version_uuid: record.version_uuid as PluginFixedVersion["version_uuid"], object_kind: origin.subject.kind, object_id: origin.subject.id, ordinal: record.version,
          source_revision: origin.revision, artifact_type_id: record.artifact_type_id, schema_version: record.schema_version, title: record.title, media_type: record.media_type,
          sha256: "0".repeat(64), size: record.size_bytes, fixed_at: record.created_at, fixed_by: record.created_by, withdrawn_at: null, local_refs_json: null };
      };
      return {
        get: uuid => { const record = keptBy(artifacts.get(uuid)); return record ? view(record) : null; },
        list: (kind, id) => [...artifacts.values()].flatMap(record => { const kept = keptBy(record); return kept ? [view(kept)] : []; })
          .filter(version => version.object_kind === kind && version.object_id === id).sort((a, b) => b.ordinal - a.ordinal),
        readJson: async uuid => { const record = keptBy(artifacts.get(uuid)); if (!record) throw new ActionError("actions.not_found", "没有这一版", { text_key: "" }); return record.payload; },
      };
    },
    processItems: pluginId => ({
      readOwn: line => own(pluginId, processItems, line),
      head: () => null,
      record: () => { throw new Error("recording is not under test"); },
    }),
  };
}

/** A start context in the project, with only the services a test hands it. */
export function startContext(pluginId: string, services: Partial<PluginHostServices>, over: Partial<PluginStartContext> = {}): PluginStartContext {
  return { install_id: `${pluginId}-install`, installation_generation: "1", plugin_id: pluginId, provider_id: pluginId, deployment: "local", grants: ["artifact:read", "storage:private"],
    project_id: PROJECT_ID, actor_id: OWNER, requireGrant: () => {}, services: { ui: { register: () => {}, unregister: () => {}, invalidate: () => {} }, ...services }, ...over };
}

/** The caller of an action: the local owner in the project, as the plugin audience when a plugin asks. */
export const callerFor = (over: Partial<ActionExecutionContext> = {}): ActionExecutionContext => ({ actor_id: OWNER, project_id: PROJECT_ID, audience: "plugin", principal: { kind: "plugin", plugin_uuid: UNNAMED_TEST_PLUGIN },
  permissions: ["artifact:read"], beforeEffect: async () => {}, ...over });

export function handlerOf(handlers: readonly ActionHandlerBinding[], definition: Pick<ActionDefinition, "capability_id">): ActionHandlerBinding {
  const found = handlers.find(handler => handler.capability_id === definition.capability_id);
  if (!found) throw new Error(`no handler for ${definition.capability_id}`);
  return found;
}

/** Coding's own start context over the fake platform, and its text action as a plugin asks for it. */
export function codingDocumentHandler(platform: FakePlatform): ActionHandlerBinding {
  return codingResultDocumentHandler(startContext(CODING_PLUGIN, { artifacts: platform.artifacts(CODING_PLUGIN), processItems: platform.processItems(CODING_PLUGIN),
    fixedVersions: platform.fixedVersions(CODING_PLUGIN) as PluginFixedVersionsClient }));
}

/**
 * Shelf's result actions over the fake platform, as its Home instance binds them for a caller in the project. Its
 * `services.actions.dependencies.invoke` runs Coding's real handler, as the platform does for a consumed action, and records what it
 * was asked. Without an injected Shelf, a receive is recorded and refused.
 */
export async function startShelf(platform: FakePlatform, shelf?: Pick<ShelfService, "admit" | "snapshot">) {
  const coding = codingDocumentHandler(platform), asked: string[] = [];
  const codingView = {
    capability_id: codingResultDocument.capability_id, operation: codingResultDocument.operation,
    provider: { provider_id: CODING_PLUGIN, kind: "plugin" as const, title: "Coding", plugin_id: CODING_PLUGIN, project_id: PROJECT_ID },
    action: codingResultDocument.action, availability: { available: true as const },
  };
  const actions: PluginActionClient = {
    discover: async () => [],
    discoverOne: async ref => shelf && ref.provider_id === SHELF_PLUGIN && ref.capability_id === shelfRuntimeActions.receive.capability_id
      ? { ...shelfRuntimeActions.receive, provider: { provider_id: SHELF_PLUGIN, plugin_id: SHELF_PLUGIN, plugin_install_id: SHELF_PLUGIN + "-install",
        kind: "plugin", title: "Shelf", project_id: PROJECT_ID }, availability: { available: true } }
      : undefined,
    availability: () => ({ available: false, code: "actions.missing", reason: "not under test" }),
    invokeQuery: async () => { throw new Error("a plugin-only action is reached by invoke"); },
    invoke: async () => { throw new Error("Shelf discovers document providers via actions.dependencies"); },
    dependencies: {
      discover: async () => [codingView], discoverOne: async reference => actionViewFor([codingView], reference),
      check: async () => {},
      invoke: async <Output>(reference: { capability_id: string; provider_id?: string }, input: unknown) => {
        asked.push(`${reference.capability_id}`);
        if (reference.capability_id !== coding.capability_id) throw new ActionError("actions.forbidden", "未知能力", { text_key: "" });
        const answer: unknown = await coding.handle(callerFor(), input);
        return answer as Output;
      },
    },
  };
  const written: unknown[] = [];
  const refuse = async (input?: unknown): Promise<never> => { written.push(input); throw new Error("receiving is not under test"); };
  const store = (): Pick<ShelfService, "admit" | "snapshot"> => shelf ?? ({ admit: refuse, snapshot: () => { throw new Error("receiving is not under test"); } });
  const context = startContext(SHELF_PLUGIN, { artifacts: platform.artifacts(SHELF_PLUGIN), actions }, { project_id: undefined });
  return { handlers: shelfRuntimeActionHandlers(context, store), asked, written };
}

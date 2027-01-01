import { ARTIFACT_REFERENCE_SCHEMA } from "@molis-ai/molis-work-contracts/modules/artifacts";
import type { ActionMetadata, ActionSchema, InferActionInput } from "@molis-ai/molis-work-contracts/platform/actions";
import { MATERIALS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { OWNED_TEXT_REF_SCHEMA, type UiPageContribution } from "@molis-ai/molis-work-contracts/platform/ui";
import {
  CODING_CHANGESET_TYPE,
  DIFF_CHANGESET_SCHEMA_VERSION,
  DIFF_CHANGESET_TYPE,
  FILE_SNAPSHOT_SCHEMA_VERSION,
  FILE_SNAPSHOT_TYPE,
  type TextDiff,
} from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { createActionDefinition, defineDirectoryListAction, definePrimaryPageContribution, objectSchema as object } from "@molis-ai/molis-work-plugin-sdk";
import { DIFF_PLUGIN_ID, DIFF_TEXT_PREFIX, type DiffSource, type DiffView } from "./comparison.js";

export { DIFF_PLUGIN_ID };

export const DIFF_BEFORE_INPUT_PORT = "before";
export const DIFF_AFTER_INPUT_PORT = "after";
export const DIFF_CHANGESET_INPUT_PORT = "changeset";
export const DIFF_GIT_INPUT_PORT = "git-changeset";

export const DIFF_SNAPSHOTS_GROUP = "snapshots";
export const DIFF_CHANGESET_GROUP = "change-set";
export const DIFF_GIT_GROUP = "git-change-set";

export const DIFF_UI_CONTRIBUTION_ID = "io.molis.work.native.diff.ui.v1";

export const diffUiContribution: UiPageContribution = definePrimaryPageContribution(DIFF_UI_CONTRIBUTION_ID, "Diff", {
  surfaces: [
    { surface_id: "comparison", target_slot_id: "workbench.main", format: "declarative-html" },
    { surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" },
  ],
});

const text = { type: "string" } as const, version = { type: "integer", minimum: 1 }, count = { type: "integer", minimum: 0 } as const, boolean = { type: "boolean" };
const groupOf = { enum: ["snapshots", "change-set", "git-change-set"] } as const;
const side = object({ workspace_id: text, workspace_name: text, path: text, source_plugin_id: text, content_version: version });
const row = object({ kind: { enum: ["equal", "delete", "insert"] }, before_number: version, after_number: version, text, ending: text }, ["kind", "text", "ending"]);
const review = object({ decision: { enum: ["pending", "approved", "rejected", "cancelled"] }, execution: { enum: ["applied", "failed", "unknown", "not-applied"] } });
const view = object({ phase: { enum: ["waiting", "unavailable", "ready"] }, mode: { enum: ["unified", "split"] },
  review,
  display: object({ message: OWNED_TEXT_REF_SCHEMA, recovery: OWNED_TEXT_REF_SCHEMA, metadata: { type: "array", items: OWNED_TEXT_REF_SCHEMA },
    fileReviews: { type: "array", items: review } }, []),
  group: { enum: [null, ...groupOf.enum] }, message: text, recovery: text,
  coarse: boolean, identical: boolean, metadata_changes: { type: "array", items: text }, empty: boolean, created: boolean, removed: boolean,
  mismatch: boolean, partial: boolean, before: side, after: side, rows: { type: "array", items: row },
  files: { type: "array", items: object({ path: text, kind: { enum: ["added", "modified", "deleted"] }, added_lines: count, removed_lines: count }) } },
  ["phase", "mode", "group", "message", "coarse", "identical", "empty", "created", "removed", "mismatch", "partial", "rows", "files"]);
const source = object({ group: groupOf, ready: boolean, pinned: { type: "array", items: text }, pinned_at: text }, ["group", "ready", "pinned"]);
const base = { kind: "query" as const, effect: "read" as const, scope: "project" as const, audiences: ["user", "agent", "workflow", "mcp"] as const, subject_kinds: ["text", "artifact"] };
const define = <O>() => <const S extends ActionSchema>(name: string, metadata: Omit<ActionMetadata, "input_schema" | "output_schema">, input: S, output: ActionSchema) =>
  createActionDefinition<InferActionInput<S>, O>(`diff.${name}`, "query", { ...metadata, input_schema: input, output_schema: output });
const stateInput = object({ reference: ARTIFACT_REFERENCE_SCHEMA,
  group: { ...groupOf, description: "Choose which pinned inputs to compare: snapshots for two file versions, change-set for a coding round, or git-change-set for one Git change. The default is the group selected in the project. See sources in the result for the groups that have content." },
  change_index: { ...count, description: "For a coding round, choose the file by zero-based index. The default is the first file. Omit for other kinds of saved diff." } }, []);

/** Input shape for `diff.state`, shared with the action handler in `plugin.ts`. */
export type DiffStateInput = InferActionInput<typeof stateInput>;
/** `sources` is left out when one fixed version was asked for by reference: the project's inputs have no part in it. */
interface DiffState { view: DiffView; sources?: readonly DiffSource[] }

export const diffActions = {
  directoryList: defineDirectoryListAction("diff.directory.list", ["artifact:read"]),
  state: define<DiffState>()("state", { ...base, audiences: [...base.audiences, "plugin"],
    title: "读取差异对比", title_text: { key: "diff.cap.state.title" },
    description: "Read a saved comparison or the selected inputs, including version numbers, source and availability. For a coding turn, review gives the selected proposal’s decision and execution outcome at the time it was saved. This does not read live files.", description_text: { key: "diff.cap.state.description" },
    permissions: ["artifact:read"], tells_of: ["workspace:read"],
  }, stateInput, object({ view, sources: { type: "array", items: source } }, ["view"])),
  compare: define<TextDiff>()("compare", { ...base,
    title: "比较两段文本", title_text: { key: "diff.cap.compare.title" },
    description: "Compare two supplied texts line by line, preserving line endings. If alignment exceeds the calculation budget, keep the matching prefix and suffix and show the middle as a deletion and insertion. Neither modify files nor save an artifact.", description_text: { key: "diff.cap.compare.description" },
    permissions: [],
  }, object({ before: text, after: text }),
    object({ identical: boolean, empty: boolean, coarse: boolean,
      ops: { type: "array", items: { oneOf: [
        object({ kind: { const: "equal" }, line: object({ text, ending: text }), before: version, after: version }),
        object({ kind: { const: "delete" }, line: object({ text, ending: text }), before: version }),
        object({ kind: { const: "insert" }, line: object({ text, ending: text }), after: version }),
      ] } } })),
};
export const DIFF_ACTIONS = Object.values(diffActions);

const CONSUMED_TYPES = [
  { artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION },
  { artifact_type_id: DIFF_CHANGESET_TYPE, schema_version: DIFF_CHANGESET_SCHEMA_VERSION },
  { artifact_type_id: CODING_CHANGESET_TYPE, schema_version: 1 },
];

/**
 * Diff: one comparison surface for three interchangeable kinds of input.
 *
 * The three groups exist because the user must be able to tell *which* thing
 * they are looking at: two files they captured, a change a Run proposed, or a
 * change already in the working tree. Merging them into one port set would
 * make the same screen mean three different things with no way to say which.
 *
 * Every input port is optional: a group that is not selected must not block
 * activation, and Diff with nothing bound is a legitimate, explainable state.
 */
export const diffManifest: PluginManifest = {
  plugin_uuid: DIFF_PLUGIN_ID,
  name: "Diff", name_text: { key: "diff.directory.name" },
  summary: "Compare file versions and changes line by line without modifying files.", summary_text: { key: "diff.directory.summary" },
  market: { category: "develop" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  // Git's working-tree changes are read here; without Git, Diff still compares fixed versions (batch 109-2).
  dependencies: [{ plugin_uuid: "920e5488-c8d1-41dc-a336-5bcfd3581a69", optional: true, reason: "在此逐项对比 Git 的工作区改动；未启用 Git 时仍可对比已保存的文件版本",
    reason_text: { key: "diff.dependency.git.reason" } }],
  permissions: [
    { permission: "artifact:read", reason: "读取用于对比的已保存文件版本与改动", reason_text: { key: "diff.permission.artifact-read.reason" } },
  ],
  capabilities: { provides: [] },
  actions: DIFF_ACTIONS,
  artifacts: { produces: [], consumes: CONSUMED_TYPES },
  process_items: { produces: [], consumes: CONSUMED_TYPES },
  ports: {
    inputs: [
      {
        port: DIFF_BEFORE_INPUT_PORT,
        artifact_type_id: FILE_SNAPSHOT_TYPE,
        schema_version: FILE_SNAPSHOT_SCHEMA_VERSION,
        optional: true,
        default_source: { plugin_id: MATERIALS_PROVIDER_ID, port: "before" },
      },
      {
        port: DIFF_AFTER_INPUT_PORT,
        artifact_type_id: FILE_SNAPSHOT_TYPE,
        schema_version: FILE_SNAPSHOT_SCHEMA_VERSION,
        optional: true,
        default_source: { plugin_id: MATERIALS_PROVIDER_ID, port: "after" },
      },
      {
        port: DIFF_CHANGESET_INPUT_PORT,
        artifact_type_id: CODING_CHANGESET_TYPE,
        schema_version: 1,
        optional: true,
        default_source: { plugin_id: "4195638c-0ef3-4d89-9f95-e97baad5e8c8", port: "changeset" },
      },
      {
        port: DIFF_GIT_INPUT_PORT,
        artifact_type_id: DIFF_CHANGESET_TYPE,
        schema_version: DIFF_CHANGESET_SCHEMA_VERSION,
        optional: true,
        default_source: { plugin_id: "920e5488-c8d1-41dc-a336-5bcfd3581a69", port: "changeset" },
      },
    ],
    outputs: [],
    input_groups: [
      {
        group_id: DIFF_SNAPSHOTS_GROUP,
        title: "两份文件版本",
        ports: [DIFF_BEFORE_INPUT_PORT, DIFF_AFTER_INPUT_PORT],
        default: true,
      },
      {
        group_id: DIFF_CHANGESET_GROUP,
        title: "Coding 本轮改动",
        ports: [DIFF_CHANGESET_INPUT_PORT],
      },
      {
        group_id: DIFF_GIT_GROUP,
        title: "Git 工作区改动",
        ports: [DIFF_GIT_INPUT_PORT],
      },
    ],
  },
  routes: [{ route_id: "diff.state", method: "GET", path: "/state" }],
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: DIFF_TEXT_PREFIX },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "diff.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "diff.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "diff.help.example-1" }, { key: "diff.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "diff.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "diff.help.advanced-summary" }, body: { key: "diff.help.advanced" } },
        ],
      }],
    },
    contributions: [DIFF_UI_CONTRIBUTION_ID],
    views: [
      { view_id: "browse", slot: "navigator", title: "Diff", title_text: { key: "diff.directory.name" }, contribution_id: DIFF_UI_CONTRIBUTION_ID, icon: "git-compare", order: 65, refresh: { revalidate_on_visible: true } },
      {
        view_id: "comparison",
        refresh: { revalidate_on_visible: true },
        slot: "stage",
        title: "Diff",
        title_text: { key: "diff.directory.name" },
        contribution_id: DIFF_UI_CONTRIBUTION_ID,
        icon: "git-compare",
        order: 40,
      },
    ],
  },
};

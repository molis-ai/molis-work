import { MATERIALS_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/project-materials";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import {
  CODING_CHANGESET_TYPE,
  DIFF_CHANGESET_SCHEMA_VERSION,
  DIFF_CHANGESET_TYPE,
  FILE_SNAPSHOT_SCHEMA_VERSION,
  FILE_SNAPSHOT_TYPE,
} from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import { DIFF_ACTIONS } from "./actions.js";
import { DIFF_UI_CONTRIBUTION_ID } from "./ui.js";

export const DIFF_PLUGIN_ID = "io.molis.work.diff";
/** What the project database stores for this Plugin. */
export const DIFF_PROJECT_PLUGIN_ID = "diff";

export const DIFF_BEFORE_INPUT_PORT = "before";
export const DIFF_AFTER_INPUT_PORT = "after";
export const DIFF_CHANGESET_INPUT_PORT = "changeset";
export const DIFF_GIT_INPUT_PORT = "git-changeset";

export const DIFF_SNAPSHOTS_GROUP = "snapshots";
export const DIFF_CHANGESET_GROUP = "change-set";
export const DIFF_GIT_GROUP = "git-change-set";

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
  schema_version: /* @version manifest.schema */ 1,
  host_api_version: /* @version host.api */ 1,
  plugin_id: DIFF_PLUGIN_ID,
  version: /* @version product.release */ "0.1.0",
  name: "Diff",
  summary: "比较固定版本，逐项阅读差异。", summary_text: { key: "diff.directory.summary" },
  kind: "app",
  publisher: { publisher_id: "molis", signature: "official-diff-binding" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
  // Git's working-tree changes are read here; without Git, Diff still compares fixed versions (batch 109-2).
  dependencies: [{ plugin_id: "io.molis.work.git", optional: true, reason: "Git 的工作区改动在这里逐项比较；没有 Git 时仍可比较固定版本",
    reason_text: { key: "diff.dependency.git.reason" } }],
  permissions: [
    { permission: "artifact:read", required: true, reason: "读取用于对比的固定文件版本与变更", reason_text: { key: "diff.permission.artifact-read.reason" } },
  ],
  capabilities: { provides: [], consumes: [] },
  actions: DIFF_ACTIONS,
  artifacts: {
    produces: [],
    consumes: [
      { artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION },
      { artifact_type_id: DIFF_CHANGESET_TYPE, schema_version: DIFF_CHANGESET_SCHEMA_VERSION },
      { artifact_type_id: CODING_CHANGESET_TYPE, schema_version: /* @version type.coding.changeset */ 1 },
    ],
  },
  process_items: {
    produces: [],
    consumes: [
      { artifact_type_id: FILE_SNAPSHOT_TYPE, schema_version: FILE_SNAPSHOT_SCHEMA_VERSION },
      { artifact_type_id: DIFF_CHANGESET_TYPE, schema_version: DIFF_CHANGESET_SCHEMA_VERSION },
      { artifact_type_id: CODING_CHANGESET_TYPE, schema_version: /* @version type.coding.changeset */ 1 },
    ],
  },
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
        schema_version: /* @version type.coding.changeset */ 1,
        optional: true,
        default_source: { plugin_id: "io.molis.work.coding", port: "changeset" },
      },
      {
        port: DIFF_GIT_INPUT_PORT,
        artifact_type_id: DIFF_CHANGESET_TYPE,
        schema_version: DIFF_CHANGESET_SCHEMA_VERSION,
        optional: true,
        default_source: { plugin_id: "io.molis.work.git", port: "changeset" },
      },
    ],
    outputs: [],
    input_groups: [
      {
        group_id: DIFF_SNAPSHOTS_GROUP,
        title: "两份快照",
        ports: [DIFF_BEFORE_INPUT_PORT, DIFF_AFTER_INPUT_PORT],
        default: true,
      },
      {
        group_id: DIFF_CHANGESET_GROUP,
        title: "Coding 准备的变更",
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
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"] },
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
      { view_id: "browse", slot: "navigator", title: "Diff", contribution_id: DIFF_UI_CONTRIBUTION_ID, icon: "git-compare", hue: "cyan", order: 65 },
      {
        view_id: "comparison",
        slot: "stage",
        title: "Diff",
        contribution_id: DIFF_UI_CONTRIBUTION_ID,
        icon: "git-compare",
        order: 40,
      },
    ],
  },
};

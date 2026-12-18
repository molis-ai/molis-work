import { riskPublication } from "./publication.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { RISK_READ, riskActions } from "./actions.js";
import { RISK_DATABASE } from "./database.js";
import { RISK_PLUGIN_ID } from "./identity.js";
import { localizeManifestActions, skillBodyPath } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT } from "./manifest-action-text.js";
import { riskMethods } from "./methods.js";
import { riskPresentation, riskPresentationActions } from "./presentation.js";
import { riskSync } from "./replication.js";
import { riskReviewActions } from "./review.js";
import { riskSearchActions } from "./search.js";
import { RISK_UI_CONTRIBUTION_ID } from "./ui.js";

const RISK_ACTIONS = [...Object.values(riskActions), ...Object.values(riskReviewActions), ...riskPresentationActions, riskSearchActions.entries, riskSearchActions.subject];
const ACTION_PERMISSIONS = [...new Set(RISK_ACTIONS.flatMap(definition => definition.action.permissions))];

/**
 * Risk: a project's risks as their own records, the overview grouped by status, and the source other plugins cite (a Goal's concern
 * names a risk by `{ kind: "risk", id }`; Work Brief reads them through `risk.list` and the reader). Placement is declarative; the
 * plugin runs under Plugin Runtime, one instance per project (`createRiskPlugin`).
 */
export const riskManifest: PluginManifest = {
  plugin_uuid: RISK_PLUGIN_ID,
  name: "风险", name_text: { key: "risk.directory.name" },
  summary: "Record project risks, track them by status, and review them when due.", summary_text: { key: "risk.directory.summary" },
  market: { category: "plan" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "artifact:write", reason: "将所选内容固定为可发布的版本", reason_text: { key: "risk.permission.artifact-write.reason" } },
    ...ACTION_PERMISSIONS.map(permission => ({ permission, reason: "按你的权限读取或管理项目里的风险", reason_text: { key: "risk.permission.action.reason" } })),
    { permission: "storage:private", reason: "保存这个项目里的风险、关联内容和进展记录", reason_text: { key: "risk.permission.storage-private.reason" } },
    { permission: "actions:delegate", reason: "按你的权限核对要关联的内容，并在 Schedule 里安排或删除风险复查", reason_text: { key: "risk.permission.actions-delegate.reason" } },
  ],
  home: { refresh: {} },
  presentation: riskPresentation,
  actions: localizeManifestActions([...RISK_ACTIONS, ...riskPublication.actions], ACTION_TEXT),
  methods: riskMethods.map(({ body: _body, ...declared }) => ({ ...declared, tools: [...declared.tools], body: skillBodyPath(declared.skill_id) })),
  // What another plugin's background task may be let read, one switch per group (specs/proactive-assistant/schedule-task-reads.md §3.2).
  read_groups: [{ group_id: "risk", title: "风险", title_text: { key: "risk.read-group.risk.title" },
    description: "项目里的风险、它们的关联与进展", description_text: { key: "risk.read-group.risk.description" },
    actions: [riskActions.list.capability_id, riskActions.get.capability_id, riskSearchActions.subject.capability_id, riskSearchActions.entries.capability_id] }],
  databases: { partition: RISK_DATABASE },
  sync: riskSync,
  // A risk's review is a Schedule task (review.ts); called as the risk action's caller.
  capabilities: { provides: [] },
  artifacts: { produces: [riskPublication.produces], consumes: [] },
  push: { kinds: [{ ...riskPublication.push, local_refs: [{ path: "/links", on_push: "remap" }] }] },
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "risk" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "risk.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "risk.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "risk.help.example-1" }, { key: "risk.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "risk.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "risk.help.advanced-summary" }, body: { key: "risk.help.advanced" } },
        ],
      }],
    },
    // A risk's row on the overview (browser/overview.ts): ⌘/Ctrl- or middle-click opens that risk in its own tab behind, and in a
    // risk's own tab another row opens there too; the view takes the object by id (`accepts_objects`, `molis-work:select-item`).
    record_row: { selector: "[data-risk-row][data-risk-id]", id_dataset: "riskId" },
    contributions: [RISK_UI_CONTRIBUTION_ID],
    views: [
      { view_id: "overview", refresh: { revalidate_on_visible: true }, slot: "navigator", title: "风险", title_text: { key: "risk.view.overview" }, contribution_id: RISK_UI_CONTRIBUTION_ID, icon: "shield", hue: "orange",
        order: 44, accepts_objects: true },
      // An open that names one risk (from a Goal's concern, the Assistant, search) lands here first (§4.3); 展开 opens it on the stage.
      { view_id: "record", refresh: { revalidate_on_visible: true }, slot: "side", title: "风险", title_text: { key: "risk.view.record" }, contribution_id: RISK_UI_CONTRIBUTION_ID, icon: "shield", opens_items: true },
    ],
  },
};

export { RISK_READ };

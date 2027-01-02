import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { definePublishedKind, localizeManifestActions, skillBodyPath } from "@molis-ai/molis-work-plugin-sdk";
import { RISK_READ, riskActions, riskPresentation, riskPresentationActions, riskReviewActions, riskSearchActions } from "./actions.js";
import { RISK_KIND, RISK_PLUGIN_ID, type RiskRecord } from "./model.js";
import { methodBody } from "./native-markdown.js";
import { riskSync } from "./replication.js";
import { RISK_DATABASE } from "./store.js";
import { RISK_UI_CONTRIBUTION_ID } from "./ui.js";

type Snapshot = Pick<RiskRecord, "title" | "statement" | "impact" | "likelihood" | "treatment" | "owner_name" | "status">
  & { notes: string[]; links: ActionSubject[] };

export const riskPublication = definePublishedKind<Snapshot>({
  kind: RISK_KIND, artifact_type_id: "risk.record", title: "风险", title_text: { key: "risk.record.artifact" },
  read: RISK_READ, write: ["risk:write"],
});

/** Risk's one method: when to record or only cite a risk, how to schedule a review, and what a review round does. Risk calls no model itself. */
export const riskMethods: readonly PluginMethodDefinition[] = [{
  skill_id: "risk-review", name: "Record and review risks",
  summary: "Record, cite or review a risk. Change only what the person explicitly requested. Scheduled reviews are read-only and can suggest changes.",
  tools: ["find-capabilities", "read-capability", "change-capability", "ask-user"],
  description: "Record, cite or review a risk. Change only what the person explicitly requested. Scheduled reviews are read-only and can suggest changes.",
  when_to_use: "Use for a new concern to track, an update, a scheduled review or a request to assess a recorded risk.",
  when_not_to_use: "Use a goal concern for an issue that needs no separate tracking, or a to-do for a concrete action.",
  applies_to: "assistant",
  body: methodBody("risk-review"),
}];

const ACTION_TEXT = {
  "risk.record.pin": ["risk.record.artifact.pin.title", "risk.record.artifact.pin.description"],
  "risk.record.preview": ["risk.record.artifact.preview.title", "risk.record.artifact.preview.description"],
  "risk.record.compare": ["risk.record.artifact.compare.title", "risk.record.artifact.compare.description"],
  "risk.record.continue": ["risk.record.artifact.continue.title", "risk.record.artifact.continue.description"],
  "risk.list": ["risk.actions.list.title", "risk.actions.list.description"],
  "risk.get": ["risk.actions.get.title", "risk.actions.get.description"],
  "risk.create": ["risk.actions.create.title", "risk.actions.create.description"],
  "risk.discard": ["risk.actions.discard.title", "risk.actions.discard.description"],
  "risk.update": ["risk.actions.update.title", "risk.actions.update.description"],
  "risk.restore": ["risk.actions.restore.title", "risk.actions.restore.description"],
  "risk.status.set": ["risk.actions.status-set.title", "risk.actions.status-set.description"],
  "risk.status.restore": ["risk.actions.status-restore.title", "risk.actions.status-restore.description"],
  "risk.links.add": ["risk.actions.links-add.title", "risk.actions.links-add.description"],
  "risk.links.remove": ["risk.actions.links-remove.title", "risk.actions.links-remove.description"],
  "risk.notes.add": ["risk.actions.notes-add.title", "risk.actions.notes-add.description"],
  "risk.notes.discard": ["risk.actions.notes-discard.title", "risk.actions.notes-discard.description"],
  "risk.links.find": ["risk.actions.links-find.title", "risk.actions.links-find.description"],
  "risk.review.get": ["risk.actions.review-get.title", "risk.actions.review-get.description"],
  "risk.review.schedule": ["risk.actions.review-schedule.title", "risk.actions.review-schedule.description"],
  "risk.review.enabled": ["risk.actions.review-enabled.title", "risk.actions.review-enabled.description"],
  "risk.review.cancel": ["risk.actions.review-cancel.title", "risk.actions.review-cancel.description"],
  "risk.review.revert": ["risk.actions.review-revert.title", "risk.actions.review-revert.description"],
  "risk.presentation.values": ["risk.actions.presentation-values.title", "risk.actions.presentation-values.description"],
  "risk.presentation.overview": ["risk.actions.presentation-overview.title", "risk.actions.presentation-overview.description"],
  "risk.search.entries": ["risk.actions.search-entries.title", "risk.actions.search-entries.description"],
  "risk.subject.read": ["risk.actions.subject-read.title", "risk.actions.subject-read.description"],
} as const;

const RISK_ACTIONS = [...Object.values(riskActions), ...Object.values(riskReviewActions), ...riskPresentationActions, riskSearchActions.entries, riskSearchActions.subject];
const ACTION_PERMISSIONS = [...new Set(RISK_ACTIONS.flatMap(definition => definition.action.permissions))];

/**
 * Risk: a project's risks as their own records, the overview grouped by status, and the source other plugins cite (a Goal's concern
 * names a risk by `{ kind: "risk", id }`; Work Brief reads them through `risk.list` and the reader). Placement is declarative; the
 * plugin runs under Plugin Runtime, one instance per project (`createRiskPlugin`).
 */
export const riskManifest: PluginManifest = {
  plugin_uuid: RISK_PLUGIN_ID,
  name: "Risk", name_text: { key: "risk.directory.name" },
  summary: "Record project risks, track them by status, and review them when due.", summary_text: { key: "risk.directory.summary" },
  market: { category: "plan" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "artifact:write", reason: "将所选内容固定为可发布的版本", reason_text: { key: "risk.permission.artifact-write.reason" } },
    ...ACTION_PERMISSIONS.map(permission => ({ permission, reason: "按你的权限读取或管理项目里的风险", reason_text: { key: "risk.permission.action.reason" } })),
    { permission: "storage:private", reason: "保存这个项目里的风险、关联内容和进展记录", reason_text: { key: "risk.permission.storage-private.reason" } },
    { permission: "actions:delegate", reason: "按你的权限核对要关联的内容，并在「自动」里安排或删除风险复查", reason_text: { key: "risk.permission.actions-delegate.reason" } },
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
  // A risk's review is a Schedule task; called as the risk action's caller.
  capabilities: { provides: [] },
  artifacts: { produces: [riskPublication.produces], consumes: [] },
  push: { kinds: [{ ...riskPublication.push, local_refs: [{ path: "/links", on_push: "remap" }] }] },
  ui: { style_features: ["composition"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "risk" },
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
    // A risk's row on the overview: ⌘/Ctrl- or middle-click opens that risk in its own tab behind, and in a
    // risk's own tab another row opens there too; the view takes the object by id (`accepts_objects`, `molis-work:select-item`).
    record_row: { selector: "[data-risk-row][data-risk-id]", id_dataset: "riskId" },
    contributions: [RISK_UI_CONTRIBUTION_ID],
    views: [
      { view_id: "overview", refresh: { revalidate_on_visible: true }, slot: "navigator", title: "风险", title_text: { key: "risk.view.overview" }, contribution_id: RISK_UI_CONTRIBUTION_ID, icon: "shield",
        order: 44, accepts_objects: true },
      // An open that names one risk (from a Goal's concern, the Assistant, search) lands here first (§4.3); 展开 opens it on the stage.
      { view_id: "record", refresh: { revalidate_on_visible: true }, slot: "side", title: "风险", title_text: { key: "risk.view.record" }, contribution_id: RISK_UI_CONTRIBUTION_ID, icon: "shield", opens_items: true },
    ],
  },
};

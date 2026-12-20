import { feedPrompts } from "./prompts.js";
import { FEED_PAGE_INPUTS } from "./page-input.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { HOST_CONNECTION_CHANGED_EVENT } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import { FEED_PLUGIN_ID, INBOX_PLUGIN_ID, FEED_CAPTURE_ARTIFACT_TYPE_ID, FEED_CAPTURE_SCHEMA_VERSION } from "./identity.js";
import { feedSync } from './replication.js';
import { FEED_DATABASE } from "./database.js";
import { feedPresentation } from "./presentation.js";
import { feedReconcileJob } from "./runtime-reconcile.js";
import { FEED_PERMISSIONS } from "./permissions.js";
import { sourcePublication, rulePublication } from "./publication.js";
import { FEED_ACTIONS } from "./runtime-actions.js";
import { localizeManifestActions } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT } from "./manifest-action-text.js";
import { feedQueryActions } from "./query-actions.js";
import { feedRuntimeCaptureScene } from "./scenes.js";
import { FEED_UI_CONTRIBUTION_ID } from "./ui.js";
export { FEED_PLUGIN_ID } from "./identity.js";

/**
 * Feed's declaration: each partition that enables Feed runs one instance over its partition library (`databases.partition`). The evidence bodies its
 * sources hold are recorded in the platform's ledger (`services.evidence`, batch 109), so Feed has no Home half. Every permission is required
 * except `functions:manage` (RAC-1038).
 */
export const feedManifest: PluginManifest = {
  prompts: feedPrompts,
  plugin_uuid: FEED_PLUGIN_ID,
  name: "Feed", name_text: { key: "feed.directory.name" },
  summary: "Follow sources, read updates, and save what matters.", summary_text: { key: "feed.directory.summary" },
  market: { category: "inform" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: FEED_PERMISSIONS,
  // A Goal's material is read after the Goal itself has been read, as the caller (`feed.goals.context`).
  capabilities: { provides: [] },
  presentation: feedPresentation,
  actions: localizeManifestActions(FEED_ACTIONS, ACTION_TEXT),
  push: { kinds: [sourcePublication.push, { ...rulePublication.push, local_refs: [{ path: "/links", on_push: "remap" }] }] },
  artifacts: { produces: [sourcePublication.produces, rulePublication.produces, { artifact_type_id: FEED_CAPTURE_ARTIFACT_TYPE_ID, schema_version: FEED_CAPTURE_SCHEMA_VERSION, title: "捕获的消息", title_text: { key: "feed.artifacts.type-title" }, searchable_fields: ["source_label", "tags"],
    preview: { capability_id: "feed.artifacts.preview" } }], consumes: [] },
  requires: [],
  // Enabling Feed enables Inbox with it, so the attention entries it adds have somewhere to show (V9).
  dependencies: [{ plugin_uuid: INBOX_PLUGIN_ID, enable_with: true, reason: "Feed 把值得处理的消息放进收件箱", reason_text: { key: "feed.dependency.inbox.reason" } }],
  sync: feedSync,
  databases: { partition: FEED_DATABASE },
  // Its scheduled and missed pulls, as rows of the platform's summary table in the partition's main database (V17). An upcoming pull whose
  // time has passed changes with no write, so the overview reads again whenever the person comes back to it.
  overview_projection: { kinds: ["scheduled_run"], refresh: { revalidate_on_visible: true, revalidate_on_focus: true } },
  home: { refresh: { revalidate_on_visible: true } },
  mainline: { refresh: { revalidate_on_visible: true } },
  // The kinds of Inbox entry Feed adds and removes: an item's, and a source's fault. Both are the person's Inbox: Feed writes them under
  // its own plugin id, and the platform lists an owned entry in the Inbox only for the kinds its owner declares there (PG-094 S12).
  attention: {
    subjects: [
      { type: "feed_item", object_kind: "feed_item", reasons: [{ id: "manual" }, { id: "source_rule" }, { id: "artifact_out_failed", attention: "failed" }] },
      { type: "source_fault", object_kind: "source", reasons: [{ id: "source_fault", attention: "failed" }] },
    ],
    waiting: ["feed_item", "source_fault"],
  },
  // E2 (2026-12-10), S-71/S-97: the person binds each record's account to a source service in this Home's catalog.
  connections: { slots: [{ binding: "per_record", service_kind: "source", reason: "Read the account you selected for this source" }] },
  action_scenes: [feedRuntimeCaptureScene],
  // The page's requests: each adapts one HTTP call to Feed's own actions (`createFeedRouteHandlers`), under /api/plugins/<plugin_id>/. The
  // project instance answers with data. Feed draws the page in its frame.
  routes: [
    { route_id: "feed.snapshot", method: "GET", path: "/snapshot", permission: "feed:read" },
    { route_id: "feed.out-rules.judgments", method: "GET", path: "/out-rules/judgments", permission: "feed:read" },
    { route_id: "feed.out-rules.preview-judgment", method: "POST", path: "/out-rules/preview-judgment", permission: "feed:read" },
    { route_id: "feed.out-rules.list", method: "GET", path: "/out-rules", permission: "feed:read" },
    { route_id: "feed.out-rules.evaluate", method: "POST", path: "/out-rules/evaluate", permission: "feed:write" },
    { route_id: "feed.out-rules.preview", method: "POST", path: "/out-rules/preview", permission: "feed:read" },
    { route_id: "feed.out-rules.create", method: "POST", path: "/out-rules", permission: "feed:write" },
    { route_id: "feed.out-rules.update", method: "PATCH", path: "/out-rules/:rule_id", permission: "feed:write" },
    { route_id: "feed.out-rules.delete", method: "DELETE", path: "/out-rules/:rule_id", permission: "feed:write" },
    { route_id: "feed.sources.create", method: "POST", path: "/sources", permission: "feed:write" },
    { route_id: "feed.sources.add-account", method: "POST", path: "/sources/accounts", permission: "feed:write" },
    { route_id: "feed.sources.update", method: "PATCH", path: "/sources/:source_id", permission: "feed:write" },
    { route_id: "feed.sources.delete", method: "DELETE", path: "/sources/:source_id", permission: "feed:write" },
    { route_id: "feed.sources.schedule", method: "PUT", path: "/sources/:source_id/schedule", permission: "feed:write" },
    { route_id: "feed.sources.action", method: "POST", path: "/sources/:source_id/:action", permission: "feed:write" },
    { route_id: "feed.item.action", method: "POST", path: "/items/:item_id/:action", permission: "feed:write" },
  ],
  // The Home says when a connection changed (never which account); the kept job then looks at each account source again.
  events: { publishes: [], subscribes: [{ event_type_id: HOST_CONNECTION_CHANGED_EVENT, type_version: 1 }] },
  background: { jobs: [feedReconcileJob] },
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "feed" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "feed.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "feed.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "feed.help.example-1" }, { key: "feed.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "feed.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "feed.help.advanced-summary" }, body: { key: "feed.help.advanced" } },
        ],
      }],
    },
    // The reader is Feed's own page on the reading measure (91B-2), so it takes no shared detail-card sheet.
    style_features: ["keep-edits", "settings-document", "source-ladder"],
    search_row: { selector: "[data-feed-task-toggle]", id_dataset: "feedTaskToggle" },
    record_row: { selector: "[data-feed-entry-id]", id_dataset: "feedEntryId" },
    contributions: [FEED_UI_CONTRIBUTION_ID],
    views: [
      { view_id: "directory", slot: "navigator", title: "Feed", contribution_id: FEED_UI_CONTRIBUTION_ID, icon: "rss", order: 40, group: "advance", rail: "core", pinned_default: true, accepts_objects: true,
        deep_link_aliases: ["sources"], record_kinds: ["source"],
        refresh: { revalidate_on_visible: true, triggers: [HOST_CONNECTION_CHANGED_EVENT] },
        stage_data: { action: feedQueryActions.stage.capability_id, read_input: FEED_PAGE_INPUTS,
          frame_assets: { filter: JSON.stringify({ status: "all" }) }, object_action: feedQueryActions.reader.capability_id }, stage_surfaces: ["workbench", "source-workbench"] },
    ],
    // A Goal made from a message keeps that message's text; the person's page reads it for the prompt that advances the Goal (GAS-01).
    subject_context: [{ subject_kind: "goal", action: feedQueryActions.linkedContext.capability_id }],
  },
};

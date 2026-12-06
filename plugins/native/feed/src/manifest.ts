import { FEED_PAGE_INPUTS } from "./page-input.js";
import { feedSearchEntriesAction, feedSearchKinds } from "./content-actions.js";
import { feedWorkEventsAction } from "./work-events.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { HOST_CONNECTION_CHANGED_EVENT } from "@molis-ai/molis-work-contracts/platform/plugin-events";
import { CONNECTOR_REQUEST_SERVICES } from "@molis-ai/molis-work-contracts/services/connector-host";
import { FEED_PLUGIN_ID, INBOX_PLUGIN_ID, FEED_CAPTURE_ARTIFACT_TYPE_ID, FEED_CAPTURE_SCHEMA_VERSION } from "./identity.js";
import { feedSync } from './replication.js';
import { FEED_PROJECT_DATABASE } from "./database.js";
import { feedPresentation } from "./presentation.js";
import { feedReconcileJob } from "./runtime-reconcile.js";
import { feedWakeJob } from "./runtime-wake.js";
import { FEED_PERMISSIONS } from "./permissions.js";
import { FEED_ACTIONS, GOAL_CONTRACT, WAKE } from "./runtime-actions.js";
import { localizeManifestActions } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT } from "./manifest-action-text.js";
import { FEED_STAGE_INBOX_READ, feedQueryActions } from "./query-actions.js";
import { feedRuntimeCaptureScene } from "./scenes.js";
import { feedDemoSeedAction } from "./demo-seed.js";
import { FEED_UI_CONTRIBUTION_ID } from "./ui.js";
export { FEED_PLUGIN_ID } from "./identity.js";
/** What the project database stores for this Plugin. */
export const FEED_PROJECT_PLUGIN_ID = "feed";

/**
 * Feed's declaration: each partition that enables Feed runs one instance over its main database (`databases.project`). The evidence bodies its
 * sources hold are recorded in the platform's ledger (`services.evidence`, batch 109), so Feed has no Home half. Every permission is required
 * except `functions:manage` (RAC-1038).
 */
export const feedManifest: PluginManifest = {
  plugin_uuid: FEED_PLUGIN_ID,
  version: "0.1.0",
  name: "Feed",
  summary: "订阅来源，读消息，留下值得留的。", summary_text: { key: "feed.directory.summary" },
  kind: "native",
  publisher: { publisher_id: "molis", signature: "official-feed-binding" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
  permissions: FEED_PERMISSIONS,
  // A Goal's material is read after the Goal itself has been read, as the caller (`feed.goals.context`).
  capabilities: { provides: [], consumes: ["functions.authoring.create", "functions.authoring.list", "functions.authoring.get", "functions.authoring.update", "functions.authoring.preview", GOAL_CONTRACT.capability_id, FEED_STAGE_INBOX_READ.capability_id, "inbox.pages.generate"] },
  presentation: feedPresentation,
  actions: localizeManifestActions(FEED_ACTIONS, ACTION_TEXT),
  demo_seed: { capability_id: feedDemoSeedAction.capability_id, version: feedDemoSeedAction.version },
  artifacts: { produces: [{ artifact_type_id: FEED_CAPTURE_ARTIFACT_TYPE_ID, schema_version: FEED_CAPTURE_SCHEMA_VERSION, title: "捕获的消息", title_text: { key: "feed.artifacts.type-title" }, searchable_fields: ["source_label", "tags"],
    preview: { capability_id: "feed.artifacts.preview", version: 1 } }], consumes: [] },
  requires: [],
  // Enabling Feed enables Inbox with it, so the attention entries it adds have somewhere to show (V9).
  dependencies: [{ plugin_uuid: INBOX_PLUGIN_ID, enable_with: true, reason: "Feed 把值得处理的消息放进收件箱", reason_text: { key: "feed.dependency.inbox.reason" } }],
  sync: feedSync,
  databases: { project: FEED_PROJECT_DATABASE },
  // Its scheduled and missed pulls, as rows of the platform's summary table in the partition's main database (V17).
  overview_projection: { kinds: ["scheduled_run"], refresh: { revalidate_on_visible: true } },
  home: { refresh: { revalidate_on_visible: true } },
  search: { sources: [{ kinds: feedSearchKinds, list_action: feedSearchEntriesAction.capability_id, refresh: {} }] },
  mainline: { events_action: feedWorkEventsAction.capability_id, refresh: { revalidate_on_visible: true } },
  // The kinds of Inbox entry Feed adds and removes: an item's, and a source's fault. Both are the person's Inbox: Feed writes them under
  // its own plugin id, and the platform lists an owned entry in the Inbox only for the kinds its owner declares there (PG-094 S12).
  attention: {
    subjects: [
      { type: "feed_item", object_kind: "feed_item", reasons: [{ id: "manual" }, { id: "source_rule" }, { id: "artifact_out_failed", attention: "failed" }] },
      { type: "source_fault", object_kind: "source", reasons: [{ id: "source_fault", attention: "failed" }] },
    ],
    waiting: ["feed_item", "source_fault"],
  },
  // The person binds an account to each account source: one slot per service the platform can pull for (its own list is the only one), the record being the source.
  connections: { slots: Object.keys(CONNECTOR_REQUEST_SERVICES).map(service => ({ slot_id: service, service_id: service, reason: "读取你为这个来源选好的账号", binding: "per_record" as const })) },
  action_scenes: [feedRuntimeCaptureScene],
  // The page's requests: each adapts one HTTP call to Feed's own actions (`createFeedRouteHandlers`), under /api/plugins/<plugin_id>/. The
  // project instance answers them; the page's HTML is the shell's (`/api/stage/feed`).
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
  background: { jobs: [feedWakeJob, feedReconcileJob], wakeups: [{ action: { capability_id: WAKE.capability_id, version: WAKE.version }, reason: WAKE.action.title }] },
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
    page_routes: [{ route_id: "feed-stage", path: "/api/stage/feed", query: FEED_PAGE_INPUTS }],
    contributions: [FEED_UI_CONTRIBUTION_ID],
    views: [
      { view_id: "directory", slot: "navigator", title: "Feed", contribution_id: FEED_UI_CONTRIBUTION_ID, icon: "rss", hue: "brown", order: 40, rail: "core", pinned_default: true, accepts_objects: true,
        refresh: { revalidate_on_visible: true, triggers: [HOST_CONNECTION_CHANGED_EVENT] },
        stage_data: { action: feedQueryActions.stage.capability_id, input: FEED_PAGE_INPUTS, object_action: feedQueryActions.reader.capability_id }, stage_surfaces: ["workbench", "source-workbench"] },
    ],
    // A Goal made from a message keeps that message's text; the person's page reads it for the prompt that advances the Goal (GAS-01).
    subject_context: [{ subject_kind: "goal", action: feedQueryActions.linkedContext.capability_id }],
  },
};

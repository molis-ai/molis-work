// QEA-09: these calls exercise the shared binding through real Feed actions, including owner rules and persistence.
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildSync, transformSync } from "esbuild";

import {
  FEED_PLUGIN_ID,
  FEED_STYLES,
  FEED_UI_CONTRIBUTION_ID,
  createFeedRouteHandlers,
  createFeedQueryHandlers,
  feedQueryActions,
  feedManifest,
  feedUiContribution,
  type FeedPluginRouteHandler,
  type FeedUiModel,
  type PersistedFeedDetailModel,
} from "@molis-ai/molis-work-plugin-feed";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { LocalProjectDatabase, pluginPackageText, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { FEED_SAVE_OPTION_ID } from "@molis-ai/molis-work-plugin-feed";
import { buildFeedReaderUiModel, buildFeedStageUiModel } from "../plugins/native/feed/dist/browser/stage-ui.js";
import { renderFeedWorkbench, renderSourceWorkbench, renderPersistedFeedItemDetail } from "../plugins/native/feed/dist/browser/workbench.js";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginRouteMatcher } from "@molis-ai/molis-work-plugin-runtime";
import { pageText } from "./fixtures/page-text.js";
import { typedActionClient } from "./fixtures/typed-actions.js";

function drawFeed(request: { surface: "workbench" | "source-workbench"; model: FeedUiModel }
  | { surface: "persisted-detail"; model: PersistedFeedDetailModel }, locale: "zh" | "en" | "ja" = "zh"): string {
  installHostUiText();
  const words = pluginPackageText(feedManifest);
  assert.ok(words);
  return runWithLocale(locale, () => runWithRegisteredText(words, () => {
    if (request.surface === "persisted-detail") return renderPersistedFeedItemDetail(request.model);
    return request.surface === "source-workbench" ? renderSourceWorkbench(request.model) : renderFeedWorkbench(request.model);
  }));
}

const primitives: FeedUiModel["primitives"] = {
  escape: (value) => String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;"),
  icon: (name) => `<i data-icon="${name}"></i>`,
  text: pageText("zh", "feed"),
  formatDate: (value) => value,
  richText: (value) => `<p>${value ?? ""}</p>`,
  plainText: (value) => value ?? "",
  safeExternalHref: (value) => value,
};

function model(overrides: Partial<FeedUiModel> = {}): FeedUiModel {
  return {
    route_prefix: "/projects/project-test",
    preset: "feed",
    entries: [],
    sources: [],
    out_rules: [],
    source_catalog: [],
    connector_auth: { github: { bound: false }, gmail: { bound: false } },
    primitives,
    active: true,
    ...overrides,
  };
}

function source(overrides: Partial<FeedUiModel["sources"][number]> = {}): FeedUiModel["sources"][number] {
  return {
    project_id: "project-test",
    source_id: "source-a",
    kind: "rss",
    definition_id: null,
    sync_kind: "public_source",
    name: "Design",
    description: "Design feed",
    status: "active",
    enabled: true,
    origin: "molis_work",
    config: {},
    schedule: { mode: "manual" },
    connection_ref: null,
    account_label: null,
    last_sync_at: null,
    last_outcome: null,
    last_error_code: null,
    imported_at: "2026-09-17T00:00:00.000Z",
    updated_at: "2026-09-17T00:00:00.000Z",
    item_count: 0,
    ignored_count: 0,
    set_aside: 0,
    missing: 0,
    ui_kind: "subscription",
    type_label: "RSS / Atom",
    status_kind: "active",
    status_label: "运行正常",
    last_fetch_label: "尚未拉取",
    next_fetch_label: "手动",
    schedule_label: "手动拉取",
    scope_label: "全部",
    scope_options: [],
    configured_endpoint: "https://example.com/feed.xml",
    protocol_status: null,
    home_url: null,
    searched_with: null,
    fields: [{ key: "feed_url", label: "Address", value: "https://example.com/feed.xml", editable: true }],
    messages: [],
    runs: [],
    runs_next_cursor: null,
    ...overrides,
  };
}

function itemEntry(overrides: {
  entry_id: string;
  source_id: string | null;
  title: string;
  provider?: FeedUiModel["entries"][number]["provider"];
  source_label?: string;
}): FeedUiModel["entries"][number] {
  const provider = overrides.provider ?? "subscription";
  const sourceLabel = overrides.source_label ?? "Design";
  return {
    entry_id: overrides.entry_id,
    item_id: overrides.entry_id,
    inbox_entry: null,
    preset: "feed",
    provider,
    kind_label: "Feed",
    source_label: sourceLabel,
    disposition: "feed",
    title: overrides.title,
    summary: "",
    updated_at: "2026-08-30T14:18:00+08:00",
    read: false,
    attention_rank: 0,
    item: {
      project_id: "project-test",
      item_id: overrides.entry_id,
      source_id: overrides.source_id,
      signal_id: null,
      signal_revision: null,
      body_omitted: false,
      attachments: [],
      item_type: "feed",
      provider,
      kind: provider,
      title: overrides.title,
      summary: "",
      body: "",
      source_kind: provider,
      source_label: sourceLabel,
      external_id: overrides.entry_id,
      url: null,
      origin_status: "ok",
      priority: "normal",
      tags: [],
      author: null,
      disposition: "inbox",
      linked_goal_id: null,
      read_at: null,
      revision: 1,
      source_created_at: "2026-08-30T14:18:00+08:00",
      source_updated_at: "2026-08-30T14:18:00+08:00",
      imported_at: "2026-08-30T14:18:00+08:00",
      updated_at: "2026-08-30T14:18:00+08:00",
      materials: [],
    },
  };
}

function sourceMenuRow(html: string, sourceId: string): string {
  const start = html.indexOf(`data-feed-task="${sourceId}"`);
  assert.ok(start >= 0, `missing source menu row ${sourceId}`);
  return html.slice(start, html.indexOf("</button>", start));
}

function taskConfigPanel(html: string, sourceId: string): string {
  const start = html.indexOf(`<section data-feed-task-config="${sourceId}"`);
  assert.ok(start >= 0, `missing task config ${sourceId}`);
  const next = html.indexOf('<section data-feed-task-config="', start + 1);
  return html.slice(start, next >= 0 ? next : html.length);
}

function persistedDetail(overrides: Partial<PersistedFeedDetailModel["item"]> = {}): PersistedFeedDetailModel {
  return {
    route_prefix: "/projects/project-test",
    entry_id: "item-1",
    inbox_entry: null,
    inbox_active: false,
    primitives,
    item: {
      project_id: "project-test",
      item_id: "item-1",
      body_omitted: false,
      attachments: [],
      source_id: "source-a",
      signal_id: null,
      signal_revision: null,
      item_type: "feed",
      provider: "subscription",
      kind: "rss",
      title: "Launch notes",
      summary: "Ship the launch notes",
      body: "Body",
      source_kind: "rss",
      source_label: "Design",
      external_id: "item-1",
      url: "https://example.com/launch",
      origin_status: "ok",
      priority: "normal",
      tags: [],
      author: null,
      disposition: "inbox",
      linked_goal_id: null,
      read_at: null,
      revision: 1,
      source_created_at: "2026-08-30T14:18:00+08:00",
      source_updated_at: "2026-08-30T14:18:00+08:00",
      imported_at: "2026-08-30T14:18:00+08:00",
      updated_at: "2026-08-30T14:18:00+08:00",
      materials: [],
      suggested_behavior_ids: [],
      ...overrides,
    },
  };
}

test("Workbench registers the Feed UI Contribution through the generic UI Host", () => {
  const host = new UiHost();
  host.register({ descriptor: { ...feedUiContribution.descriptor, plugin_id: FEED_PLUGIN_ID } });
  assert.deepEqual(host.list().map((item) => item.contribution_id), [FEED_UI_CONTRIBUTION_ID]);
  assert.throws(
    () => host.register({ descriptor: { ...feedUiContribution.descriptor, plugin_id: FEED_PLUGIN_ID } }),
    (error) => error instanceof ActionError && error.code === "ui_host.contribution_conflict",
  );

  assert.deepEqual(host.list()[0]?.surfaces?.map(surface => surface.surface_id), ["workbench", "source-workbench", "persisted-detail", "frame-block"]);
  const workbench = drawFeed({
    surface: "workbench",
    model: model(),
  });
  assert.match(workbench, /data-feed-stage-directory="true"/);
  assert.match(workbench, /data-feed-stage-shell/);
  assert.match(workbench, /plugin-stage-shell/);
  assert.doesNotMatch(workbench, /data-feed-stage-group/);
  assert.match(workbench, /data-feed-empty-title>还没有来源/);
  assert.match(workbench, /data-feed-add-toggle/);
  assert.match(workbench, /data-feed-source-filter hidden/);
  assert.doesNotMatch(workbench, /接入来源后，消息和 Feed 会出现在这里|选择一项查看详情/);
  assert.doesNotMatch(workbench, new RegExp(String.raw`data-directory-panel="${FEED_PLUGIN_ID}"`));

  const failed = drawFeed({
    surface: "workbench",
    model: model({ error: "temporary failure" }),
  });
  assert.match(failed, /role="alert"/);
  assert.match(failed, /temporary failure/);
  assert.match(failed, /data-retry-feed-detail/);

  const overlays = drawFeed({
    surface: "workbench",
    model: model(),
  });
  assert.doesNotMatch(overlays, /data-feed-add-out-rule-contains/);
  assert.match(overlays, /data-feed-source-rail/);
  assert.doesNotMatch(overlays, /data-feed-advanced|data-feed-advanced-open/);
  assert.doesNotMatch(overlays, /Relay|data-relay-import|导入已有历史|与迁移/);
  assert.doesNotMatch(overlays, /data-feed-choose-kind="source:/);
  assert.doesNotMatch(overlays, /网站与博客|持续收集新文章|先选择你想关注的来源/);
  assert.doesNotMatch(overlays, /data-feed-choose-kind="preset:catalog-1"/);

  const catalogOverlays = drawFeed({
    surface: "workbench",
    model: model({
      source_catalog: [{ id: "catalog-1", name: "Notes", setup: { fields: [{ key: "address", label: "Address" }],
        target: { transport: "https", url_field: "address" }, presets: [{ id: "notes", label: "Latent Space", values: { address: "https://example.org" } }] } }],
    }),
  });
  assert.match(catalogOverlays, /data-feed-choose-kind="source:catalog-1"/);
  assert.match(catalogOverlays, /Latent Space/);
  assert.match(catalogOverlays, /data-feed-choose-kind="preset:catalog-1"/);
});

test("Feed capture rules belong to a task, not the directory", () => {
  const sourceA = source({ source_id: "source-a", name: "Design" });
  const sourceB = source({ source_id: "source-b", name: "Release" });
  const uiModel = model({
    sources: [sourceA, sourceB],
    out_rules: [
      { rule_id: "rule-a", name: "A launch", enabled: true, contains: "launch", source_id: "source-a", source_kind: null, judgment: null },
      { rule_id: "rule-b", name: "B release", enabled: true, contains: "release", source_id: "source-b", source_kind: null, judgment: null },
      { rule_id: "rule-global", name: "Global", enabled: true, contains: "global", source_id: null, source_kind: null, judgment: null },
    ],
  });
  const workbench = drawFeed({
    surface: "workbench",
    model: uiModel,
  });
  const overlays = drawFeed({
    surface: "workbench",
    model: uiModel,
  });
  assert.doesNotMatch(workbench, /data-feed-advanced-open|<dialog[^>]*data-feed-sources-dialog/);
  assert.match(workbench, /data-feed-source-rail/);
  assert.match(workbench, /data-feed-view="rules"/);
  assert.doesNotMatch(workbench, /mw-dir-row--nested/);
  assert.match(workbench, /data-feed-task="all"/);
  assert.ok(
    workbench.indexOf("data-feed-add-toggle") < workbench.indexOf('data-feed-task="source-a"'),
    "Feed add task sits above source rows",
  );
  assert.match(workbench, /data-feed-task="source-a"/);
  assert.match(workbench, /data-icon="check"|data-icon="alert"|href="#icon-check"|href="#icon-alert"/);
  const panelA = taskConfigPanel(overlays, "source-a");
  const panelB = taskConfigPanel(overlays, "source-b");
  assert.match(panelA, /data-feed-out-rules="source-a"/);
  assert.match(panelA, /A launch/);
  assert.match(panelA, /data-feed-out-rule-create/);
  assert.doesNotMatch(panelA, /B release|Global/);
  assert.match(panelB, /B release/);
  assert.doesNotMatch(panelB, /A launch|Global/);
});

test("BL-917: another service's account source is offered for every service the Home can pull, by its name, and not at all when there is none", () => {
  const draw = (others?: FeedUiModel["connector_auth"]["others"]) => drawFeed({ surface: "workbench",
    model: model({ connector_auth: { github: { bound: false }, gmail: { bound: false }, ...(others ? { others } : {}) } }) });
  const offered = draw([{ service_id: "linear", integration_id: "linear-issues", title: "Linear", bound: true }, { service_id: "notion", integration_id: "notion", title: "Notion", bound: false }]);
  assert.match(offered, /data-feed-choose-kind="account"/);
  assert.ok(offered.includes('value="linear-issues"'));
  assert.ok(offered.includes('value="notion"'));
  assert.match(offered, /<form class="feed-account-source" data-feed-add-account="">/);
  const name = offered.split('data-feed-add-account=""')[1]?.split("data-feed-account-name")[1]?.split("</textarea>")[0]?.split(">")[1];
  assert.equal(name, "Linear", "the source is named after the first service until the person names it");
  const words = pageText("zh", "feed");
  assert.ok(offered.includes(">Linear · " + words("feed.ui.connected") + "</option>"));
  const two = draw(["linear-issues", "linear-comments"].map(integration_id => ({ service_id: "linear", integration_id, title: "Linear" })));
  assert.ok(two.includes(">Linear · linear-issues</option>") && two.includes(">Linear · linear-comments</option>"));
  assert.match(offered, /connector=linear/);
  assert.match(offered, /data-feed-filter-option="type" data-feed-filter-value="connector"/);
  assert.ok(offered.includes('<option value="connector">' + words("feed.add-source.other-account") + "</option>"));
  for (const html of [draw(), draw([])]) {
    assert.doesNotMatch(html, /data-feed-choose-kind="account"|data-feed-account-service/);
    assert.match(html, /data-feed-add-account="github"/);
  }
});

test("P1-62: selecting the other-account source option hides the generic add form and footer primary button", async t => {
  const previousText = (globalThis as { t?: unknown }).t;
  (globalThis as { t: unknown }).t = { text: pageText("zh", "feed") };
  t.after(() => {
    if (previousText === undefined) delete (globalThis as { t?: unknown }).t;
    else (globalThis as { t: unknown }).t = previousText;
  });
  const previousDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { document: unknown }).document = { createElement: () => ({ innerHTML: "", textContent: "" }) };
  t.after(() => {
    if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document: unknown }).document = previousDocument;
  });
  const dir = mkdtempSync(join(tmpdir(), "feed-p162-sources-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bundlePath = join(dir, "sources.mjs");
  const bundled = buildSync({
    entryPoints: [fileURLToPath(new URL("../plugins/native/feed/src/browser/sources.ts", import.meta.url))],
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
  });
  writeFileSync(bundlePath, bundled.outputFiles[0]!.text);
  const { feedSources } = await import(pathToFileURL(bundlePath).href);
  const makeNode = (dataset: Record<string, string> = {}) => ({
    hidden: false,
    disabled: false,
    inert: false,
    textContent: "",
    dataset,
    hasAttribute: () => false,
    setAttribute: () => {},
    removeAttribute: () => {},
    querySelectorAll: () => [],
  });
  const draft = makeNode();
  const create = makeNode();
  const workbench = makeNode();
  const dialog = makeNode();
  const panels = new Map(["web_query", "github", "gmail", "account"].map(kind => [kind, makeNode({ feedSetupKind: kind })]));
  const queryOne = (selector: string) => {
    if (selector === "[data-feed-sources-dialog]") return dialog;
    if (selector === "[data-feed-workbench]") return workbench;
    if (selector === "[data-feed-add-form]") return draft;
    if (selector === "[data-feed-source-register]") return create;
    return null;
  };
  const queryAll = (selector: string) => selector === "[data-feed-setup-kind]" ? [...panels.values()] : [];
  const sources = feedSources({
    host: { root: workbench, mount: { surface: "workbench" } },
    panel: "messages",
    selection: "all",
    q: queryOne,
    all: queryAll,
    listen: () => {},
    flushMessages: () => {},
  } as never);
  for (const kind of ["account", "github", "gmail"] as const) {
    sources.show("setup", kind);
    assert.equal(draft.hidden, true, `${kind} hides #feed-add-task-form`);
    assert.equal(create.hidden, true, `${kind} hides [data-feed-source-register]`);
    assert.equal(panels.get(kind)!.hidden, false, `${kind} shows its own card`);
  }
  sources.show("setup", "web_query");
  assert.equal(draft.hidden, false);
  assert.equal(create.hidden, false);
  assert.equal(panels.get("account")!.hidden, true);
});

test("pull now finds a new position only when the service no longer keeps the last one, and the words name that button", () => {
  const lost = source({ status: "error", last_error_code: "connector.stale_history" });
  for (const locale of ["zh", "en", "ja"] as const) {
    const html = drawFeed({ surface: "workbench", model: model({ sources: [lost] }) }, locale);
    assert.match(taskConfigPanel(html, "source-a"), /data-source-runtime-action="sync" data-source-rebuild data-source-id="source-a">/, locale);
    assert.match(html, /data-feed-source-rebuild/, locale);
    const text = pageText(locale, "feed");
    const notice = text("feed.error.pull-history-expired");
    assert.ok(notice.includes(text("feed.ui.pull-now")), `${locale}: the sentence says which button repairs it`);
    assert.ok(taskConfigPanel(html, "source-a").includes(notice), `${locale}: the warning remains beside the button after reopening the source`);
    const other = drawFeed({ surface: "workbench", model: model({ sources: [source({ status: "error", last_error_code: "connector.provider" })] }) }, locale);
    assert.ok(!other.includes(notice));
  }
  assert.doesNotMatch(drawFeed({ surface: "workbench", model: model({ sources: [source({ status: "error", last_error_code: "connector.provider" })] }) }), /source-rebuild/);
});

test("a source with a message that could not be read in says so where it is listed and offers to retry it", () => {
  for (const locale of ["zh", "en", "ja"] as const) {
    const words = pageText(locale, "feed")("feed.ui.not-read-in-count", { count: 2 });
    const html = drawFeed({ surface: "workbench", model: model({ sources: [source({ set_aside: 2 })] }) }, locale);
    const panel = taskConfigPanel(html, "source-a");
    assert.match(panel, /data-source-runtime-action="sync" data-source-retry-set-aside data-source-id="source-a">/, locale);
    assert.ok(panel.includes(words), `${locale}: the settings say how many`);
    assert.ok(html.slice(0, html.indexOf("<section data-feed-task-config=")).includes(words), `${locale}: the source menu says it too`);
  }
  assert.doesNotMatch(drawFeed({ surface: "workbench", model: model({ sources: [source()] }) }), /data-source-retry-set-aside/);
});

test("an interrupted account pull shows its missing count and local retry beside the source and in settings", () => {
  const account = source({ kind: "gmail", ui_kind: "gmail", sync_kind: "gmail", missing: 2, status: "error" });
  for (const locale of ["zh", "en", "ja"] as const) {
    const text = pageText(locale, "feed"), count = text("feed.ui.missing-count", { count: 2 });
    const html = drawFeed({ surface: "workbench", model: model({ sources: [account] }) }, locale);
    for (const place of [html.slice(0, html.indexOf("</nav>")), taskConfigPanel(html, "source-a")]) {
      assert.ok(place.includes(count), locale);
      assert.ok(place.includes(text("feed.ui.missing-hint")), locale);
      assert.ok(place.includes('data-source-runtime-action="retry" data-source-id="source-a"'), locale);
      assert.ok(!place.includes("data-source-retry-set-aside"));
    }
    const both = taskConfigPanel(drawFeed({ surface: "workbench", model: model({ sources: [{ ...account, set_aside: 1 }] }) }, locale), "source-a");
    assert.ok(both.includes(text("feed.ui.not-read-in-hint")));
    assert.ok(both.includes(text("feed.ui.retry")) && both.includes(text("feed.ui.reimport")));
    assert.notEqual(text("feed.ui.retry"), text("feed.ui.reimport"));
    assert.equal(both.split('data-source-name="Design"').length - 1, 2);
  }
  const draw = (overrides: Partial<typeof account>) => drawFeed({ surface: "workbench", model: model({ sources: [{ ...account, ...overrides }] }) });
  assert.ok(!draw({ missing: 0 }).includes('data-source-runtime-action="retry"'));
  assert.ok(draw({ status: "disconnected" }).includes('data-source-runtime-action="retry" data-source-id="source-a" disabled'));
});

test("Feed capture rule selector loads the shared directory instead of embedding a function list", () => {
  const overlays = drawFeed({
    surface: "workbench",
    model: model({
      sources: [source()],
    }),
  });
  const panel = taskConfigPanel(overlays, "source-a");
  assert.match(panel, /data-feed-out-rule-function-key/);
  assert.match(panel, /选择判断规则/);
  assert.doesNotMatch(panel, /value="system_admit_inbox"/);
  assert.doesNotMatch(panel, /placeholder="system_admit_inbox"/);
  assert.match(panel, /data-feed-rule-instructions/);
  assert.match(panel, /data-feed-rule-field="natural"[^>]*>.*?href="\/settings\/models"/s);
  assert.doesNotMatch(panel, /connector=model-api/);
  assert.match(panel, /data-feed-rule-preview-run/);
});

test("outside the personal space Feed does not offer writing a rule by description, and says where those are written", () => {
  // A rule by description writes one of the person's judgment rules, which live in the personal space (统筹 12-05 ruling 2), so a project's
  // Feed offers no way to write one that can never work: keyword rules and judgments already there stay, with an entry to the personal space.
  const panel = (here: boolean) => taskConfigPanel(drawFeed({ surface: "workbench",
    model: model({ sources: [source()], rule_authoring_here: here }) }), "source-a");
  const project = panel(false);
  for (const present of [/data-feed-rule-mode="keyword"/, /data-feed-rule-mode="existing"/, /data-feed-out-rule-function-key/]) assert.match(project, present);
  for (const absent of [/data-feed-rule-mode="natural"/, /data-feed-rule-instructions/]) assert.doesNotMatch(project, absent);
  assert.match(project, new RegExp(String.raw`data-feed-rule-elsewhere[^>]*>[^<]*<a href="\/projects\/personal\/\?openPlugin=${FEED_PLUGIN_ID}">`));
  const personal = panel(true);
  for (const present of [/data-feed-rule-mode="natural"/, /data-feed-rule-mode="existing"/, /data-feed-rule-instructions/, /data-feed-out-rule-function-key/]) assert.match(personal, present);
  assert.doesNotMatch(personal, /data-feed-rule-elsewhere/);
});

test("Feed judgment capture rule row renders in-place re-selection controls and trilingual plain copy while keyword rows omit them", () => {
  const rules: FeedUiModel["out_rules"] = [
    {
      rule_id: "rule-judgment",
      name: "需要判断的规则",
      enabled: true,
      contains: "",
      source_id: "source-a",
      source_kind: null,
      admission: "inbox",
      judgment: { capability_id: "functions.rule.deleted_one", provider_id: "system.functions" },
    },
    {
      rule_id: "rule-keyword",
      name: "关键词规则",
      enabled: true,
      contains: "release",
      source_id: "source-a",
      source_kind: null,
      admission: "suggest",
      judgment: null,
    },
  ];
  for (const [locale, words] of [
    ["zh", { bound: "使用判断规则", rechoose: "更换判断规则", use: "应用此规则" }],
    ["en", { bound: "Uses a judgment rule", rechoose: "Change judgment rule", use: "Use this rule" }],
    ["ja", { bound: "判断ルールを使用", rechoose: "判断ルールを変更", use: "このルールを適用" }],
  ] as const) {
    const html = taskConfigPanel(drawFeed({
        surface: "workbench",
      model: model({ sources: [source()], out_rules: rules }),
    }, locale), "source-a");
    const judgmentRow = html.match(/<article[^>]*data-feed-out-rule-row="rule-judgment"[\s\S]*?<\/article>/)?.[0] ?? "";
    const keywordRow = html.match(/<article[^>]*data-feed-out-rule-row="rule-keyword"[\s\S]*?<\/article>/)?.[0] ?? "";
    assert.ok(judgmentRow, `${locale}: judgment row rendered`);
    assert.ok(keywordRow, `${locale}: keyword row rendered`);
    assert.match(judgmentRow, /data-feed-rule-judgment-part/);
    assert.ok(judgmentRow.includes(words.bound), `${locale}: plain judgment label`);
    assert.match(judgmentRow, /data-feed-rule-status-wrap/);
    assert.match(judgmentRow, /data-feed-rule-attention-icon[^>]*hidden/);
    assert.match(judgmentRow, /data-feed-out-rule-rechoose="rule-judgment"[^>]*hidden/);
    assert.ok(judgmentRow.includes(words.rechoose), `${locale}: rechoose button`);
    assert.match(judgmentRow, /data-feed-out-rule-rechoose-form[^>]*hidden/);
    assert.match(judgmentRow, /data-feed-out-rule-rechoose-select/);
    assert.match(judgmentRow, /data-feed-out-rule-rechoose-save="rule-judgment"/);
    assert.ok(judgmentRow.includes(words.use), `${locale}: save replacement button`);
    const text = pageText(locale, "feed");
    assert.ok(judgmentRow.includes(text("feed.ui.no-rule-to-rechoose")), `${locale}: empty replacement note`);
    const scope = text("feed.ui.apply-source-rules-scope");
    assert.ok(html.includes(scope) && html.indexOf(scope) < html.indexOf("data-feed-out-rules-evaluate"), `${locale}: scope, fees and Inbox writes are disclosed before running rules`);
    assert.ok(html.includes(text("feed.ui.run-source-rules")));
    assert.doesNotMatch(keywordRow, /data-feed-out-rule-rechoose|data-feed-rule-judgment-part/);
  }
});

test("the reader has no promotion button where promotion cannot run, and the other entries stay", () => {
  const render = (model: PersistedFeedDetailModel) => drawFeed({ surface: "persisted-detail", model });
  assert.match(render({ ...persistedDetail(), promote_available: true }), /data-feed-action="promote"/);
  assert.match(render(persistedDetail()), /data-feed-action="promote"/, "a model that says nothing keeps the button");
  const hidden = render({ ...persistedDetail(), promote_available: false });
  assert.doesNotMatch(hidden, /data-feed-action="promote"/);
  for (const action of ["inbox", "save", "archive"]) assert.match(hidden, new RegExp(`data-feed-action="${action}"`));
  // A rule suggesting promotion does not bring the button back.
  const suggested = render({ ...persistedDetail({ suggested_behavior_ids: ["feed.promote"] }), promote_available: false });
  assert.doesNotMatch(suggested, /data-feed-action="promote"/);
  assert.match(suggested, /data-feed-action="inbox"[^>]*>手动加入收件箱/);
});

test("Feed suggestions retain an explicit manual Inbox override", () => {
  const defaults = drawFeed({
    surface: "persisted-detail",
    model: persistedDetail(),
  });
  assert.match(defaults, /data-feed-action="inbox"/);
  assert.match(defaults, /data-feed-action="save"/);
  assert.match(defaults, /data-feed-action="promote"/);
  assert.match(defaults, /data-feed-action="archive"/);
  assert.match(defaults, /打开原文/);

  const stay = drawFeed({
    surface: "persisted-detail",
    model: persistedDetail({ suggested_behavior_ids: ["feed.open"] }),
  });
  assert.match(stay, /data-feed-action="inbox"[^>]*>手动加入收件箱/);
  assert.match(stay, /data-feed-action="save"/);
  assert.match(stay, /data-feed-action="promote"/);
  assert.match(stay, /data-feed-action="archive"/);
  assert.match(stay, /打开原文/);

  const illegal = drawFeed({
    surface: "persisted-detail",
    model: persistedDetail({ suggested_behavior_ids: ["invented.behavior", "invented.other"] }),
  });
  assert.match(illegal, /data-feed-action="inbox"/);

  const promote = drawFeed({
    surface: "persisted-detail",
    model: persistedDetail({ suggested_behavior_ids: ["feed.promote"] }),
  });
  assert.match(promote, /data-feed-action="promote"/);
  assert.match(promote, /data-feed-action="inbox"[^>]*>手动加入收件箱/);
  assert.doesNotMatch(promote, /data-feed-action="save"/);
  assert.doesNotMatch(promote, /data-feed-action="archive"/);
  assert.match(promote, /打开原文/);
});

test("Gmail source detail opens Connectors with the current project", () => {
  const gmail = source({
    source_id: "gmail-account",
    kind: "gmail",
    sync_kind: "gmail",
    ui_kind: "gmail",
    name: "Gmail · owner@example.com",
    account_label: "owner@example.com",
    status: "error",
    status_kind: "attention",
    last_error_code: "connector.needs_auth",
  });
  const html = drawFeed({
    surface: "source-workbench",
    model: model({ sources: [gmail] }),
  });
  assert.match(html, /href="\/settings\/connections\?connector=gmail&amp;project=project-test"/);
  assert.match(html, /在「外部连接」管理账号/);
});

test("RING-05 Feed pull history separates running, interrupted, failed and completed receipts", () => {
  const receipt = { outcome: null, error_code: null, created_count: 2, deduped_count: 1, started_at: "2026-10-13T00:00:00Z", completed_at: null };
  const html = drawFeed({ surface: "source-workbench", model: model({ sources: [source({ runs: [
    { ...receipt, phase: "running" },
    { ...receipt, phase: "interrupted" },
    { ...receipt, phase: "terminal", error_code: "connector_rate_limited" },
    { ...receipt, phase: "terminal", outcome: "completed", completed_at: "2026-10-13T00:00:01Z" },
    { ...receipt, phase: "terminal", outcome: "partial", completed_at: "2026-10-13T00:00:02Z" },
  ] })] }) });
  const rows = [...html.matchAll(/<li data-run-state="([^"]+)">([\s\S]*?)<\/li>/g)];
  assert.equal(rows.length, 5);
  const expected = [
    ["running", "syncing", "正在拉取", "正在等待来源响应…"],
    ["error", "interrupted", "拉取已中断", "已有内容仍在，请稍后重试。"],
    ["error", "failed", "拉取失败", "已有内容仍在，请稍后重试。"],
    ["complete", "done", "拉取完成", "新增 2 条 · 已有 1 条"],
    ["complete", "done", "仅拉取部分内容", "新增 2 条 · 已有 1 条"],
  ];
  for (const [index, row] of rows.entries()) {
    const [phase, ring, title, summary] = expected[index]!;
    assert.equal(row[1], phase);
    assert.ok(row[2]!.includes(`data-mw-state="${ring}"`));
    assert.ok(row[2]!.includes(`<strong>${title}</strong><p>${summary}</p>`));
  }
  assert.ok(rows[3]![2]!.includes("2026-10-13T00:00:01Z"));
});

// Soft Workbench (specs/archive/soft-workbench-rollout): the Feed column is one timeline, as in the approved prototype; the
// per-source folds became a source menu. Attribution, counts, empty sources and source state are still checked here.
test("Feed stage list is one timeline and the source menu keeps each source's count and state", () => {
  const sourceA = source({ source_id: "source-a", name: "GitHub · adeptify", ui_kind: "github" });
  const sourceB = source({ source_id: "source-b", name: "Gmail · product", ui_kind: "gmail" });
  const emptySource = source({ source_id: "source-empty", name: "空任务", ui_kind: "subscription" });
  const pausedSource = source({ source_id: "source-paused", name: "暂停任务", ui_kind: "subscription", status_kind: "paused" });
  const workbench = drawFeed({
    surface: "workbench",
    model: model({
      sources: [sourceA, sourceB, emptySource, pausedSource],
      entries: [
        itemEntry({ entry_id: "entry-b", source_id: "source-b", title: "Gmail item", provider: "gmail", source_label: "Gmail · product" }),
        itemEntry({ entry_id: "entry-a", source_id: "source-a", title: "GitHub item", provider: "github", source_label: "GitHub · adeptify" }),
        itemEntry({ entry_id: "entry-orphan", source_id: "missing-source", title: "Orphan item", provider: "other", source_label: "Unknown" }),
      ],
    }),
  });
  assert.doesNotMatch(workbench, /data-feed-stage-group|mw-collection-fold|goal-collection-fold/);
  assert.match(workbench, /data-feed-rows/);
  // Every row names the source it came from, and the menu scope it belongs to.
  assert.match(workbench, /data-feed-entry-id="entry-a"[^>]*data-feed-entry-source-id="source-a" data-feed-entry-task="source-a"/);
  assert.match(workbench, /data-feed-entry-id="entry-b"[^>]*data-feed-entry-source-id="source-b" data-feed-entry-task="source-b"/);
  assert.match(workbench, /data-feed-entry-id="entry-orphan"[^>]*data-feed-entry-task="other"/);
  assert.match(workbench, /class="mw-entry-source">GitHub · adeptify</);
  // The source menu keeps configured order, counts, empty sources and a state mark that is not colour alone.
  const github = sourceMenuRow(workbench, "source-a");
  assert.match(github, /<strong>GitHub · adeptify<\/strong>/);
  assert.match(github, /<em>1<\/em>/);
  assert.match(github, /class="is-ready"/);
  // RING-05: the menu keeps each source's distinct state in the shared presentation.
  assert.match(github, /<svg[^>]*data-mw-state="connected"/);
  assert.match(sourceMenuRow(workbench, "source-empty"), /<em>0<\/em>/);
  // 91B-2: amber is the person's turn. A paused source is not, so its mark stays quiet; one that needs the person keeps amber.
  const paused = sourceMenuRow(workbench, "source-paused");
  assert.match(paused, /class="is-quiet"/);
  assert.match(paused, /<svg[^>]*data-mw-state="paused"/);
  assert.match(sourceMenuRow(workbench, "other"), /<strong>其他<\/strong>/);
  assert.ok(
    workbench.indexOf('data-feed-task="source-a"') < workbench.indexOf('data-feed-task="source-b"'),
    "the menu follows source order",
  );
  assert.ok(
    workbench.indexOf('data-feed-task="source-b"') < workbench.indexOf('data-feed-task="other"'),
    "unmatched items sit after configured sources",
  );
  assert.match(workbench, /data-feed-entry-detail="entry-a"/);
  // Status choices and the advanced filters are available from the full page.
  assert.match(workbench, /data-feed-quick="all"[^>]*aria-pressed="true"/);
  assert.match(workbench, /data-feed-quick="unread"/);
  assert.match(workbench, /data-feed-quick="saved"/);
  assert.match(workbench, /data-feed-filter-trigger/);
});

test("Feed draws only what its model holds: an inbox-bound entry keeps the stage's row anatomy, and nothing of the old demo is left", () => {
  const entry = { ...itemEntry({ entry_id: "entry-inbox", source_id: "source-a", title: "Review request", provider: "github", source_label: "GitHub · design" }), disposition: "inbox" };
  const real = model({ entries: [entry], sources: [source({ source_id: "source-a", name: "GitHub · design", ui_kind: "github" })] });
  const detail = drawFeed({ surface: "workbench", model: real });
  const sourceStage = drawFeed({ surface: "source-workbench", model: real });
  assert.match(detail, /data-feed-entry-task="source-a"/);
  assert.match(detail, /data-feed-entry-persisted="true"/);
  assert.match(detail, /class="mw-stage-entry directory-list-row"/);
  assert.match(detail, /class="mw-stage-leading"/);
  // 91B-2: an item handed to Inbox waits there, not here, so its mark in Feed is quiet, and the row rests dimmed.
  assert.match(detail, /mw-status mw-status--quiet mw-status--plain mw-entry-status/);
  assert.doesNotMatch(detail, /mw-status--attention/);
  assert.match(detail, /data-dimmed[^>]*data-feed-entry-id="entry-inbox"/);
  assert.match(detail, /已加入收件箱/);
  assert.doesNotMatch(detail, /feed-entry-chevron|feed-entry-origin|feed-stage-entry-copy/);
  assert.doesNotMatch(detail, /class="feed-list-item/);
  assert.match(detail, /data-feed-task="source-a"/);
  assert.match(detail, /data-feed-task="all"/);
  assert.doesNotMatch(detail, /mw-dir-row--nested/);
  // The old page-local demo (fake GitHub, Gmail and RSS sources and messages whose buttons only changed the page) is gone.
  assert.doesNotMatch(detail + sourceStage, /data-prototype|data-feed-entry-prototype|feed-detail--prototype|prototype-honesty-note|演示|模拟/);
  assert.match(sourceStage, /data-real-source-id="source-a"/);
});

test("Missing page data gives Feed's own explanation to the browser in each language", () => {
  installHostUiText();
  const words = pluginPackageText(feedManifest);
  assert.ok(words);
  for (const locale of ["zh", "en", "ja"] as const) runWithLocale(locale, () => runWithRegisteredText(words, () => {
    const read = pageText(locale, "feed");
    assert.throws(() => buildFeedStageUiModel({}, ""), { name: "Error", message: read("feed.stage-ui.stage-data-unavailable") });
    assert.throws(() => buildFeedReaderUiModel({}, ""), { name: "Error", message: read("feed.stage-ui.item-data-unavailable") });
  }));
});

test("A demo project whose Feed holds nothing is given no invented sources or messages (E-3)", () => {
  const built = buildFeedStageUiModel({
    data: { snapshot: { items: [], sources: [], runs: [], out_rules: [], next_cursor: null, facets: [], run_cursors: {}, set_aside: {}, missing: {} }, attention_entries: [], source_catalog: [], source_messages: {}, source_presentations: {},
      connector_auth: { github: { bound: false }, gmail: { bound: false } }, rule_authoring_here: false } }, "/projects/demo");
  assert.deepEqual(built.entries, []);
  assert.deepEqual(built.sources, []);
  assert.equal("demo" in built, false, "the model has no demo flag for the plugin to draw a prototype from");
});

test("P1-65: missing presentation for a disabled Gmail or catalog-presented connector degrades that source without crashing the page", () => {
  installHostUiText();
  const words = pluginPackageText(feedManifest);
  assert.ok(words);
  const baseSource = source();
  const built = runWithLocale("zh", () => runWithRegisteredText(words, () => buildFeedStageUiModel({
    data: {
      snapshot: {
        items: [],
        sources: [
          { ...baseSource, source_id: "src-gmail", kind: "gmail", definition_id: "gmail", sync_kind: "gmail", name: "My Gmail", cursor: {}, credential_ref: null },
          { ...baseSource, source_id: "src-rss", kind: "rss", definition_id: "custom-rss", sync_kind: "public_source", name: "My RSS", cursor: {}, credential_ref: null },
          { ...baseSource, source_id: "src-ext", kind: "linear", definition_id: "linear-issues", sync_kind: "connector", name: "Linear", cursor: {}, credential_ref: null },
        ],
        runs: [],
        out_rules: [],
        next_cursor: null,
        facets: [],
        run_cursors: {},
        set_aside: {},
        missing: {},
      },
      attention_entries: [],
      source_catalog: [{ id: "linear-issues", name: "Linear", presentation: "linear:issues" }],
      source_messages: {},
      source_presentations: {},
      connector_auth: { github: { bound: false }, gmail: { bound: false } },
      rule_authoring_here: false,
    },
  }, "/projects/demo")));
  assert.deepEqual(built.sources.map(row => row.source_id), ["src-gmail", "src-rss", "src-ext"]);
  for (const id of ["src-gmail", "src-ext"]) {
    const degraded = built.sources.find(row => row.source_id === id)!;
    assert.deepEqual(degraded.scope_options, []);
    assert.equal(degraded.protocol_status, null);
    assert.equal(degraded.home_url, null);
  }
});

/** Top-level rules of a stylesheet, descending into conditional at-rules; keyframes and font faces are kept whole. */
function cssRules(css: string): Array<{ prelude: string; body: string }> {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: Array<{ prelude: string; body: string }> = [];
  let start = 0;
  for (let at = 0; at < source.length; at += 1) {
    if (source[at] === ";") { start = at + 1; continue; }
    if (source[at] !== "{") continue;
    let depth = 1;
    let end = at + 1;
    for (; end < source.length && depth > 0; end += 1) depth += source[end] === "{" ? 1 : source[end] === "}" ? -1 : 0;
    const prelude = source.slice(start, at).trim();
    const body = source.slice(at + 1, end - 1);
    rules.push({ prelude, body });
    if (/^@(media|container|supports|layer)\b/.test(prelude)) rules.push(...cssRules(body));
    at = end - 1;
    start = end;
  }
  return rules;
}

test("The Feed stylesheet keeps every rule whole: no selector list runs into the next rule, and the reader keeps its own block", () => {
  // Inspect every selector, including the reader and list rules nested under the stage.
  const sheet = transformSync(FEED_STYLES, { loader: "css", supported: { nesting: false } });
  assert.deepEqual(sheet.warnings, []);
  const rules = cssRules(sheet.code);
  for (const { prelude } of rules) {
    assert.doesNotMatch(prelude, /,\s*$/, `a selector list ends in a comma and swallowed the next rule: ${prelude.slice(-80)}`);
    if (!prelude.startsWith("@")) assert.doesNotMatch(prelude, /@\w/, `a selector swallowed an at-rule: ${prelude.slice(-80)}`);
  }
  // 91B-2: the article is Feed's own page on the platform's reading measure, not the shared `.mw-detail` card.
  const reading = rules.filter(({ prelude }) => /\.feed-stage-item-detail \.feed-reader$/.test(prelude));
  assert.equal(reading.length, 1, "the reader's own .feed-reader block");
  assert.match(reading[0].body, /max-width:\s*var\(--measure-reading\)/);
  assert.doesNotMatch(reading[0].body, /box-shadow|border-radius|background/);
  assert.ok(!rules.some(({ prelude }) => /\.mw-detail\b/.test(prelude)), "no rule of Feed's styles the shared detail card");
  // The reader rises once with the product's shared arrival (DESIGN「Motion」); the Workbench does not animate its frame too.
  assert.match(reading[0].body, /animation:\s*craft-rise var\(--dur-arrive\)/);
  assert.ok(!rules.some(({ prelude }) => prelude.startsWith("@keyframes")), "Feed writes no keyframes of its own");
});

test("91B-2 a closed Feed row is its source line and title: no summary, a read ring, handled rows dimmed and no amber", () => {
  const unread = itemEntry({ entry_id: "entry-unread", source_id: "source-a", title: "Unread item" });
  const read = { ...itemEntry({ entry_id: "entry-read", source_id: "source-a", title: "Read item" }), read: true, summary: "A summary of the read item" };
  const ignored = { ...itemEntry({ entry_id: "entry-ignored", source_id: "source-a", title: "Ignored item" }), disposition: "archived" };
  const html = drawFeed({ surface: "workbench", model: model({ sources: [source({ source_id: "source-a" })], entries: [unread, read, ignored] }) });
  const row = (id: string) => { const start = html.lastIndexOf("<button", html.indexOf(`data-feed-entry-id="${id}"`)); return html.slice(start, html.indexOf("</button>", start)); };
  for (const id of ["entry-unread", "entry-read", "entry-ignored"]) {
    assert.doesNotMatch(row(id), /feed-entry-preview|feed-entry-foot/, `${id}: the summary is the reader's, not the closed row's`);
    assert.match(row(id), /<span class="feed-entry-meta">[\s\S]*class="mw-entry-source"[\s\S]*<time /, `${id}: the state sits on the source line`);
  }
  assert.doesNotMatch(html, /没有附加摘要|A summary of the read item<\/span>/);
  assert.match(row("entry-unread"), /class="mw-status mw-status--quiet mw-status--plain mw-entry-status feed-entry-read"[\s\S]*data-mw-state="unread"/);
  assert.match(row("entry-read"), /data-mw-state="read"/);
  assert.doesNotMatch(row("entry-unread") + row("entry-read"), /data-dimmed/);
  assert.match(row("entry-ignored"), /^<button[^>]*data-dimmed/);
  assert.doesNotMatch(html, /mw-status--attention/, "nothing in a list of messages is the person's turn");
  // DGT-05. The shared stage switches between the complete list and one open message.
  assert.doesNotMatch(html, /data-feed-column|data-feed-reader-idle|plugin-stage-chrome/);
});

test("91B-2 the Feed reader is one page on the reading measure, and every visible choice is the platform's select", () => {
  const reader = drawFeed({ surface: "persisted-detail", model: persistedDetail({ summary: "The lead" }) });
  assert.match(reader, /^<article class="feed-reader" data-feed-detail="item-1"/);
  assert.doesNotMatch(reader, /mw-detail|mw-detail-kicker/, "no shared detail card and no kicker repeating the bar and the footer");
  const head = reader.slice(reader.indexOf('<header class="feed-reader-head">'), reader.indexOf("</header>"));
  assert.match(head, /<h1>[^<]+<\/h1>/);
  assert.ok(head.indexOf("</h1>") < head.indexOf("data-open-source-record") && head.indexOf("data-open-source-record") < head.indexOf("<p>The lead</p>"),
    "the message title, source and lead follow one another in reading order");
  assert.match(reader, /data-destination-state="feed"/);
  const pages = drawFeed({ surface: "workbench", model: model({ sources: [source({ source_id: "source-a" })] }) })
    + drawFeed({ surface: "source-workbench", model: model({ sources: [source({ source_id: "source-a" })] }) });
  const selects = [...pages.matchAll(/<select\b[^>]*>/g)].map(match => match[0]);
  assert.ok(selects.length > 0);
  for (const select of selects) {
    if (/\bhidden\b/.test(select)) assert.match(select, /aria-hidden="true"/, "a hidden select only holds a value for its menu");
    else assert.match(select, /class="mw-select"/);
  }
  assert.doesNotMatch(pages, /\d+ min<\/option>/, "a frequency is said in the person's language");
});

test("91B-2 a source's settings read the same in the Feed page's panel and on the source's own page: four titled parts, one save, frequencies in words", () => {
  const scheduled = source({ schedule: { mode: "interval", enabled: true, interval_minutes: 360, next_pull_at: null }, item_count: 4, ignored_count: 2 });
  const panel = taskConfigPanel(drawFeed({ surface: "workbench", model: model({ sources: [scheduled] }) }), "source-a");
  const page = drawFeed({ surface: "source-workbench", model: model({ sources: [scheduled] }) });
  const titles = (html: string) => [...html.matchAll(/<header class="mw-settings-section__head"><h2[^>]*>([^<]+)<\/h2>/g)].map(match => match[1]);
  assert.deepEqual(titles(panel), ["来源信息", "拉取计划", "拉取管理", "移除来源"]);
  assert.deepEqual(titles(page), [...titles(panel), "此来源的最新消息"], "the page adds what the source brought in lately");
  // The settings, without the rule page and the add flow that share the panel and are hidden while the settings show.
  const settingsOf = (html: string) => html.slice(html.indexOf('<div class="feed-source-settings"'), html.includes('data-feed-config-section="rules"') ? html.indexOf('data-feed-config-section="rules"') : html.length);
  for (const html of [panel, page]) {
    assert.equal(settingsOf(html).match(/mw-btn--primary/g)?.length, 1, "one primary on the screen: the one save");
    assert.match(html, /<button class="mw-btn mw-btn--primary" type="button" data-source-config-save data-source-id="source-a" disabled>保存来源设置<\/button>/);
    assert.doesNotMatch(html, /data-source-schedule-save|data-source-detail-tab|data-feed-config-submit/, "no second save and no tabs");
    const frequency = html.slice(html.indexOf("<select class=\"mw-select\" data-source-schedule-frequency"), html.indexOf("</select>", html.indexOf("data-source-schedule-frequency")));
    assert.deepEqual([...frequency.matchAll(/<option value="([^"]+)"( selected)?>([^<]+)</g)].map(match => `${match[1]}${match[2] ? "*" : ""}:${match[3]}`),
      ["manual:手动拉取", "15:每 15 分钟", "30:每 30 分钟", "60:每小时", "360*:每 6 小时", "720:每 12 小时", "1440:每天"]);
    assert.match(html, /收到 4 条消息，其中 2 条已忽略/, "the count says it includes the ignored messages the list leaves out");
    assert.ok(html.indexOf("data-source-runtime-action=\"sync\"") < html.indexOf("data-source-delete="), "removing comes last");
    assert.match(html, /class="mw-btn mw-btn--danger" type="button" data-source-delete="delete_local_history"/);
  }
  // A source an Agent set to another interval keeps it, said in words.
  const odd = drawFeed({ surface: "source-workbench", model: model({ sources: [source({ schedule: { mode: "interval", enabled: true, interval_minutes: 2880, next_pull_at: null } })] }) });
  assert.match(odd, /<option value="2880" selected>每 2 天<\/option>/);
  const english = drawFeed({ surface: "source-workbench", model: model({ sources: [scheduled] }) }, "en");
  assert.match(english, /<option value="15">Every 15 minutes<\/option><option value="30">Every 30 minutes<\/option><option value="60">Hourly<\/option><option value="360" selected>Every 6 hours<\/option>/);
});

test("Feed with nothing to show says so: no sources, or a source with no messages, never fabricated rows", () => {
  const none = drawFeed({ surface: "workbench", model: model() });
  assert.match(none, /<strong data-feed-empty-title>还没有来源<\/strong>/);
  assert.equal(none.match(/data-feed-entry-id=/g)?.length ?? 0, 0);
  assert.equal(none.match(/data-feed-task="/g)?.length ?? 0, 1, "only the “all” row, no invented sources");
  const quiet = drawFeed({ surface: "workbench", model: model({ sources: [source()] }) });
  const emptyText = pageText("zh", "feed")("feed.ui.messages-will-appear-here-after-first-pull");
  assert.ok(quiet.includes(`<strong data-feed-empty-title>${emptyText}</strong>`));
  assert.notEqual(emptyText, pageText("zh", "feed")("feed.ui.no-matching-messages"));
  assert.equal(quiet.match(/data-feed-entry-id=/g)?.length ?? 0, 0);
  assert.doesNotMatch(none + quiet, /data-prototype|adeptify|Latent Space/);
});

test("Feed's Manifest declares exactly the routes Feed answers, matched under its plugin prefix", async () => {
  let observed: { itemId: string; action: string } | null = null;
  const unused = () => {
    throw new Error("unused Feed route port");
  };
  const handlers = createFeedRouteHandlers({ actions: { invoke: unused } });
  // The page's HTML is the shell's stage (`/api/stage/feed`); Feed declares only JSON routes, each with a handler of its own.
  assert.deepEqual(Object.keys(handlers).sort(), (feedManifest.routes ?? []).map(({ route_id }) => route_id).sort());
  assert.ok(!Object.keys(handlers).some((routeId) => routeId === "feed.workbench" || routeId === "feed.item.detail"));
  const match = pluginRouteMatcher(feedManifest);
  const routed = match("POST", "/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/items/item%2Fone/archive");
  assert.equal(routed?.route_id, "feed.item.action");
  assert.deepEqual(routed?.params, { item_id: "item/one", action: "archive" });
  const echo: FeedPluginRouteHandler = ({ params }) => {
    observed = { itemId: params.item_id!, action: params.action! };
    return { status: 200, body: observed };
  };
  assert.equal((await echo({ params: routed!.params, request: { method: "POST", pathname: "", query: new URLSearchParams(), body: {} } })).status, 200);
  assert.deepEqual(observed, { itemId: "item/one", action: "archive" });
  assert.equal(match("GET", "/api/not-feed"), null);
  assert.equal(match("GET", "/api/feed/out-rules"), null, "the Host's retired edge is not Feed's");
  assert.equal(match("GET", "/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/out-rules")?.route_id, "feed.out-rules.list");
  assert.equal(match("GET", "/api/plugins/04e96c4f-993a-405f-8b01-d65d1b47ef51/workbench"), null);
});


test("RAC-2507 RAC-2512 Feed stage and reader keep instance data, current suggestions and independent action availability", async t => {
  const directory = mkdtempSync(join(tmpdir(), "feed-owner-stage-")), databasePath = join(directory, "project.db"), projectId = "feed-stage-project";
  seedDemoBoard(databasePath, projectId);
  const database = new LocalProjectDatabase(databasePath);
  t.after(() => { database.close(); rmSync(directory, { recursive: true, force: true }); });
  const feed = createLocalFeedApplication(database.db);
  const source = (await createLocalFeedSourceService(database.db, projectId).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "owner-stage" } })).source;
  const item = feed.ingestItem({ source, externalId: "reader", title: "Owner stage item", summary: "Owner summary", body: "Exact owner body", occurredAt: "2026-11-01T00:00:00Z", attention: false }).item;
  feed.ensureInboxEntryForFeedItem(projectId, item.item_id, "manual");
  let entries = feed.listInboxEntries(projectId), promote = true, catalogReads = 0;
  let recommendationsFailure: Error | undefined;
  let waitForInbox: (() => Promise<typeof entries>) | undefined;
  const catalog = [{ id: "instance-only", name: "This instance's vocabulary", setup: { fields: [{ key: "address", label: "URL" }], target: { transport: "https" as const, url_field: "address" } } }];
  const definitions = Object.values(feedQueryActions);
  const service = typedActionClient(new ActionService());
  const dispose = service.registerProvider({ provider: { provider_id: feedManifest.plugin_uuid, plugin_id: feedManifest.plugin_uuid, kind: "plugin", title: "Feed", project_id: projectId }, definitions,
    handlers: createFeedQueryHandlers(feed, projectId, { hydrate: async value => value, attachments: () => [], authStatus: () => ({ github: { bound: true }, gmail: { bound: false } }), linkedContext: async () => null, pulling: () => false,
      stage: { sourceCatalog: async () => { catalogReads++; return catalog; }, recommendations: async () => {
        if (recommendationsFailure) throw recommendationsFailure;
        return { recommendations: [{ item_id: item.item_id, suggested_behavior_ids: [FEED_SAVE_OPTION_ID] }] };
      }, inboxEntries: async () => waitForInbox ? waitForInbox() : entries, promoteAvailable: async () => promote } }) });
  t.after(dispose);
  const caller: ActionCallContext = { actor_id: "stage-reader", audience: "user", principal: { kind: "human", entry: "workbench" }, project_id: projectId, permissions: [...new Set(definitions.flatMap(definition => definition.action.permissions))] };
  const stage = await service.invoke(caller, feedQueryActions.stage, {});
  assert.deepEqual(stage.source_catalog, catalog); assert.equal(catalogReads, 1);
  assert.equal(stage.connector_auth.github.bound, true);
  const row = stage.snapshot.items.find(row => row.item_id === item.item_id);
  assert.equal(row?.body, null); assert.deepEqual(row?.suggested_behavior_ids, [FEED_SAVE_OPTION_ID]);
  assert.equal(stage.attention_entries.some(entry => entry.subject_id === item.item_id), true);
  const reader = await service.invoke(caller, feedQueryActions.reader, { object_id: item.item_id });
  assert.equal(reader.item.body, "Exact owner body"); assert.deepEqual(reader.item.suggested_behavior_ids, [FEED_SAVE_OPTION_ID]);
  assert.equal(reader.inbox_active, true); assert.equal(reader.promote_available, true);
  entries = entries.map(entry => ({ ...entry, status: "done" })); promote = false;
  const closed = await service.invoke(caller, feedQueryActions.reader, { object_id: item.item_id });
  assert.equal(closed.inbox_active, false); assert.equal(closed.promote_available, false);
  // FBR-10 / N1204: source previews do not inherit the message page filter.
  for (let n = 0; n < 4; n++) feed.ingestItem({ source, externalId: `preview-${n}`, title: `Preview ${n}`, summary: "preview", body: "body", occurredAt: `2026-11-0${n + 2}T00:00:00Z`, attention: false });
  const filtered = await service.invoke(caller, feedQueryActions.stage, { filter: JSON.stringify({ search: "no-matching-message" }) });
  assert.equal(filtered.snapshot.items.length, 0);
  assert.deepEqual(filtered.source_messages[source.source_id], ["Preview 3", "Preview 2", "Preview 1"]);
  const materialIds = ["material-a", "material-b", "material-c"];
  for (const id of materialIds) database.db.prepare("INSERT INTO feed_materials (material_id,item_id,title,source_name,preview,imported_at,updated_at) VALUES (?,?,?,?,?,?,?)")
    .run(id, item.item_id, id, "source", "", item.imported_at, item.updated_at);
  const firstMaterial = await service.invoke(caller, feedQueryActions.reader, { object_id: item.item_id, page_size: 1 });
  assert.deepEqual(firstMaterial.materials.items.map(row => row.material_id), ["material-a"]);
  assert.ok(firstMaterial.materials.next_cursor);
  database.db.prepare("DELETE FROM feed_materials WHERE material_id = ?").run("material-a");
  const rest = await service.invoke(caller, feedQueryActions.reader, { object_id: item.item_id, cursor: firstMaterial.materials.next_cursor, page_size: 2 });
  assert.deepEqual(rest.materials.items.map(row => row.material_id), ["material-b", "material-c"]);
  assert.equal(rest.materials.next_cursor, null);
  const occurredAt = "2026-11-01T00:00:00.000Z";
  for (const [externalId, url] of [["local", "file:///tmp/private.txt"], ["web", "https://example.org/news"]] as const) {
    const { item: message } = feed.ingestItem({ source, externalId, url, title: "Link", summary: "Summary", body: "Shared body", occurredAt, attention: false });
    const { item: owner, frame_reading } = await service.invoke(caller, feedQueryActions.reader, { object_id: message.item_id });
    assert.equal(owner.url, url);
    assert.equal(frame_reading.body, "Shared body");
    assert.equal(frame_reading.time, occurredAt);
    if (externalId === "web") assert.equal(frame_reading.original?.href, url);
    else assert.ok(!Object.hasOwn(frame_reading, "original"));
  }
  // Feed reads each source's latest page of pulls; the earlier ones follow that source's run cursor when the person asks for them.
  const runIds = Array.from({ length: 25 }, (_, n) => "pull-" + String(n).padStart(2, "0"));
  for (const [n, id] of runIds.entries()) {
    const at = `2099-01-01T00:00:${String(59 - n).padStart(2, "0")}Z`;
    database.db.prepare("INSERT INTO feed_source_runs (run_id,operation_id,source_id,phase,started_at,updated_at) VALUES (?,?,?,'terminal',?,?)").run(id, id, source.source_id, at, at);
  }
  const latestRuns = await service.invoke(caller, feedQueryActions.stage, {});
  assert.deepEqual(latestRuns.snapshot.runs.map(run => run.run_id), runIds.slice(0, 20));
  installHostUiText();
  const words = pluginPackageText(feedManifest);
  assert.ok(words);
  for (const locale of ["zh", "en", "ja"] as const) runWithLocale(locale, () => runWithRegisteredText(words, () => {
    const text = pageText(locale, "feed");
    const [last, previous] = latestRuns.snapshot.runs;
    assert.ok(last && previous);
    const rateLimit = "connector.rate_limited";
    const later = "2099-01-02T01:25:00.000Z";
    const render = (limited: boolean, until: string) => buildFeedStageUiModel({ data: { ...latestRuns, snapshot: {
      ...latestRuns.snapshot,
      items: latestRuns.snapshot.items.map(row => ({ ...row, source_updated_at: null, source_created_at: occurredAt, updated_at: later })),
      sources: [{ ...source, status: limited ? "error" : "active", last_error_code: limited ? rateLimit : null, schedule: { mode: "manual" } }],
      runs: [
        { ...last, error_code: limited ? rateLimit : null, receipt: limited ? { retry_after_at: until } : null },
        { ...previous, error_code: rateLimit, receipt: { retry_after_at: later } },
      ],
    } } }, "/projects/" + projectId);
    const recovered = render(false, later);
    assert.equal(recovered.entries[0]!.updated_at, occurredAt, "the time comes from the source, even after a local edit");
    const waiting = text("feed.stage-ui.waiting-manual-pull");
    assert.equal(recovered.sources[0]!.next_fetch_label, waiting, "an earlier rate limit did not survive recovery");
    assert.equal(render(true, "2000-01-01T00:00:00Z").sources[0]!.next_fetch_label, waiting, "an expired limit does not delay a pull");
    assert.equal(render(true, later).sources[0]!.next_fetch_label, text("feed.stage-ui.retry-after-rate-limit-time", { time: recovered.primitives.formatDate(later) }));
  }));
  const runCursor = latestRuns.snapshot.run_cursors[source.source_id];
  assert.ok(runCursor);
  // The whole page is read again, with this source's runs continuing from its cursor.
  const earlierRuns = await service.invoke(caller, feedQueryActions.stage, { runs: JSON.stringify({ source_id: source.source_id, cursor: runCursor }) });
  assert.deepEqual(earlierRuns.snapshot.runs.map(run => run.run_id), runIds.slice(20));
  assert.equal(earlierRuns.snapshot.run_cursors[source.source_id], null);
  assert.deepEqual(earlierRuns.snapshot.items.map(row => row.item_id), latestRuns.snapshot.items.map(row => row.item_id));
  const before = feed.getFeedItem(projectId, item.item_id);
  recommendationsFailure = new Error("the real recommendation service failed");
  await assert.rejects(service.invoke(caller, feedQueryActions.stage, {}), error => error === recommendationsFailure);
  recommendationsFailure = undefined;
  const entered = Promise.withResolvers<void>(), resumed = Promise.withResolvers<typeof entries>();
  waitForInbox = () => { entered.resolve(); return resumed.promise; };
  let current = true;
  const pending = service.invoke({ ...caller, validate_authority: async () => { if (!current) throw new ActionError("actions.forbidden", "The original authority was withdrawn", { text_key: "" }); } }, feedQueryActions.reader, { object_id: item.item_id });
  await entered.promise; current = false; resumed.resolve(entries);
  await assert.rejects(pending, { code: "actions.forbidden" });
  assert.deepEqual(feed.getFeedItem(projectId, item.item_id), before, "owner queries and a refused late read do not alter the item");
});

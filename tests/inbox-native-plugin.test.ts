import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import { INBOX_ACTIONS, INBOX_ACTION_PERMISSIONS, createInboxActionHandlers, inboxActions, type InboxActionEntry } from "@molis-ai/molis-work-plugin-inbox";
import assert from "node:assert/strict";
import nodeTest, { type TestContext } from "node:test";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { readText, runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";

import {
  INBOX_UI_CONTRIBUTION_ID,
  buildInboxUiEntries,
  createInboxRouteHandlers,
  inboxManifest,
  inboxUiContribution,
  type InboxUiEntry,
} from "@molis-ai/molis-work-plugin-inbox";
import type { AttentionEntryRecord } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import type { JudgmentRecord } from "@molis-ai/molis-work-contracts/modules/functions";
import { inboxStageBody, renderInboxWorkbench, type InboxUiModel } from "../plugins/native/inbox/dist/browser/workbench.js";
import { UiHost } from "@molis-ai/molis-work-ui-host";
import { pluginRouteMatcher } from "@molis-ai/molis-work-plugin-runtime";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { createInboxContentHandlers, inboxSearchEntriesAction, inboxWorkEventsAction } from "../plugins/native/inbox/dist/content-actions.js";

installHostUiText();
const owner = pluginPackageText(inboxManifest);
assert.ok(owner);
const test = (name: string, run: (context: TestContext) => void | Promise<void>) => nodeTest(name, context => runWithLocale("zh", () => runWithRegisteredText(owner, () => run(context))));

test("Inbox history keeps a denied or failed read distinct from no provider", async () => {
  for (const code of ["actions.forbidden", "actions.execution_failed", "actions.dependency_unknown"] as const) {
    const failure = new ActionError(code, "Document history unavailable", { text_key: "common.error.unavailable" });
    const routes = createInboxRouteHandlers({ actions: {
      discoverOne: async () => undefined, discover: async () => [], invoke: async () => { throw failure; },
    } });
    await assert.rejects(async () => routes["inbox.pages.results"]!({
      params: {}, request: { method: "GET", pathname: "/pages", query: new URLSearchParams("entry_key=one"), body: {} },
    }), error => error === failure);
  }
});

const primitives: InboxUiModel["primitives"] = {
  escape: (value) => String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;"),
  icon: (name) => `<i data-icon="${name}"></i>`,
  text: (value, variables) => Object.entries(variables ?? {}).reduce(
    (result, [key, replacement]) => result.replaceAll(`{${key}}`, String(replacement)),
    value,
  ),
  formatDate: (value) => value,
};

function entry(overrides: Partial<InboxUiEntry> = {}): InboxUiEntry {
  return {
    entry_id: "entry-open",
    revision: 1,
    subject_type: "feed_item",
    subject_id: "item-1",
    reason: "manual",
    status: "open",
    kind_label: "Inbox · 手工加入",
    source_label: "GitHub",
    title: "确认对象边界",
    reason_label: "你手工加入",
    relation_label: "GitHub",
    next_action: "查看原消息并处理，或直接完成 / 忽略这条注意力引用。",
    status_label: "待处理",
    updated_at: "2026-09-14T12:00:00.000Z",
    available: true,
    open: { kind: "feed", item_id: "item-1" },
    attention_rank: 2,
    suggested_behavior_ids: [],
    ...overrides,
    // A rendered row is named by its key; these page fixtures use the bare id as one.
    entry_key: overrides.entry_key ?? overrides.entry_id ?? "entry-open",
  };
}

function model(overrides: Partial<InboxUiModel> = {}): InboxUiModel {
  return {
    entries: [],
    primitives,
    ...overrides,
  };
}

/** The owner the entries below stand for (an entry always has one). */
const FEED_OWNER = "04e96c4f-993a-405f-8b01-d65d1b47ef51";
const ownedInboxUiContribution = {
  ...inboxUiContribution,
  descriptor: { ...inboxUiContribution.descriptor, plugin_id: inboxManifest.plugin_uuid },
};

test("Workbench registers the Inbox UI Contribution through the generic UI Host", () => {
  const host = new UiHost();
  host.register(ownedInboxUiContribution);
  assert.deepEqual(host.list().map((item) => item.contribution_id), [INBOX_UI_CONTRIBUTION_ID]);
  assert.throws(
    () => host.register(ownedInboxUiContribution),
    (error) => error instanceof ActionError && error.code === "ui_host.contribution_conflict",
  );

  assert.deepEqual(host.list()[0]!.surfaces!.map(surface => surface.target_slot_id), ["workbench.main"]);
  const workbench = renderInboxWorkbench(model());
  assert.match(workbench, /data-inbox-list/);
  assert.match(workbench, /目前没有需要你处理的事项/);
  assert.doesNotMatch(workbench, /data-inbox-judgment/);
  assert.doesNotMatch(workbench, /inbox-scene-bind/);
  assert.doesNotMatch(workbench, /Goal 待判断、来源故障|会出现在这里/);
  assert.doesNotMatch(workbench, /data-feed-directory|data-feed-list|data-feed-entry-id/);
  assert.doesNotMatch(workbench, /选择一条需要处理的事项/);
  const partial = renderInboxWorkbench(model({ partial: true }));
  assert.ok(partial.includes(readText("inbox.empty.partial")));
  assert.ok(!partial.includes(readText("inbox.ui.nothing-needs-attention-right-now")));
});

test("Inbox lists Attention reason, related object, and next step without copying a body", () => {
  const host = new UiHost();
  host.register(ownedInboxUiContribution);
  const done = entry({
    entry_id: "entry-done",
    status: "done",
    status_label: "已完成",
    attention_rank: 1,
    next_action: "可以重新打开，原对象仍保留。",
  });
  const goal = entry({
    entry_id: "entry-goal",
    subject_type: "goal_decision",
    subject_id: "goal-1",
    reason: "goal_decision",
    kind_label: "收件箱 · 目标决定",
    source_label: "Molis Work",
    title: "确认高保真边界",
    reason_label: "Molis Work 等待决定",
    relation_label: "Molis Work",
    next_action: "到 Goals 完成判断，Inbox 不内嵌决定表单。",
    open: { kind: "goal", href: "/projects/project-test/goals/goal-1" },
    attention_rank: 3,
  });
  const source = entry({
    entry_id: "entry-source",
    subject_type: "source_fault",
    subject_id: "source-1",
    reason: "source_fault",
    kind_label: "收件箱 · 来源故障",
    source_label: "Gmail",
    title: "来源「Gmail」需要处理",
    reason_label: "来源需要人工恢复",
    relation_label: "Gmail",
    next_action: "检查来源配置、授权或拉取范围后重新同步。",
    open: { kind: "source", source_id: "source-1" },
    attention_rank: 3,
  });
  const open = entry();
  const workbench = renderInboxWorkbench(model({ entries: [open, done, goal, source] }));
  // One multi-select list of every entry (91B-2): a row is an option, its mark handles it (open) or opens it again (done).
  assert.match(workbench, /data-inbox-rows role="listbox" aria-multiselectable="true"/);
  assert.equal([...workbench.matchAll(/role="option"/g)].length, 4);
  assert.doesNotMatch(workbench, /role="listitem"|data-inbox-stage-group/);
  assert.match(workbench, /data-inbox-done aria-label="标记已处理：确认对象边界"[^>]*><i data-icon="circle">/);
  assert.match(workbench, /href="#icon-check"|data-icon="check"/);
  assert.match(workbench, /data-inbox-detail="entry-open"[^>]*hidden|data-inbox-detail="entry-open" hidden/);
  assert.match(workbench, /data-inbox-row data-inbox-entry-key="entry-open"/);
  assert.doesNotMatch(workbench, /feed-list-item/);
  assert.match(workbench, /data-inbox-subject-type="goal_decision"[^>]*data-inbox-subject-id="goal-1"/);
  assert.match(workbench, /你手工加入/);
  // A handled row steps back and waits under 「已处理」; the page opens on 「待处理」 with its three.
  assert.match(workbench, /hidden aria-labelledby="[^"]*" data-dimmed data-inbox-row data-inbox-entry-key="entry-done" data-inbox-status="done"/);
  assert.match(workbench, /data-inbox-view="open" aria-pressed="true"><span>待处理<\/span><small class="mw-num" data-inbox-view-count>3</);
  assert.match(workbench, /data-inbox-view="done" aria-pressed="false"><span>已处理<\/span><small class="mw-num" data-inbox-view-count>1</);
  // Only what waits on the person's own decision is amber.
  assert.equal([...workbench.matchAll(/mw-status--attention/g)].length, 2, "the goal decision's row and its page");
  assert.doesNotMatch(workbench, /这条消息的完整正文不应该出现/);
  assert.match(workbench, /data-inbox-detail="entry-open"/);
  assert.match(workbench, /data-inbox-open-feed="item-1"/);
  assert.match(workbench, /data-feed-task-config-open="source-1"/);
  assert.match(workbench, /href="\/projects\/project-test\/goals\/goal-1"/);
  assert.match(workbench, /到 Goals 完成判断，Inbox 不内嵌决定表单。/);
  assert.match(workbench, /data-inbox-action="done"/);
  assert.match(workbench, /data-inbox-action="dismissed"/);
  // The browser tests check the actions' positions and keyboard order. Check the information and choices for this entry here.
  const detail = workbench.slice(workbench.indexOf('data-inbox-detail="entry-open"'), workbench.indexOf("</article>"));
  assert.match(detail, /你手工加入/);
  assert.match(detail, /GitHub/);
  assert.match(detail, /data-inbox-origin-slot[^>]*data-origin-id="item-1"/);
  assert.match(detail, /没有正文预览/);
  assert.match(detail, /data-inbox-action="dismissed"/);
  assert.match(detail, /data-inbox-action="done"/);
  assert.doesNotMatch(workbench, /当前状态|mw-presentation--chip/, "the status is not said again in the page, nor by a chip by the title");
  assert.doesNotMatch(workbench, /Inbox 只保存这条引用和进入原因/);
  assert.doesNotMatch(workbench, /data-feed-workbench|data-feed-detail=/);
});

test("Inbox recommends an action while preserving the person's other choices", () => {
  const open = entry();
  const suggested = entry({
    entry_id: "entry-suggested",
    suggested_behavior_ids: ["inbox.done"],
  });
  const illegal = entry({
    entry_id: "entry-illegal",
    suggested_behavior_ids: ["invented.behavior", "invented.other"],
  });
  const defaults = renderInboxWorkbench(model({ entries: [open] }));
  assert.match(defaults, /data-inbox-detail="entry-open"[\s\S]*data-inbox-action="done"/);
  assert.match(defaults, /data-inbox-detail="entry-open"[\s\S]*data-inbox-action="dismissed"/);
  assert.match(defaults, /data-inbox-open-feed="item-1"/);

  const judged = renderInboxWorkbench(model({ entries: [suggested] }));
  assert.match(judged, /data-inbox-detail="entry-suggested"[\s\S]*data-inbox-action="done"/);
  assert.match(judged, /data-inbox-detail="entry-suggested"[\s\S]*data-inbox-action="dismissed"/);
  assert.match(judged, /data-inbox-open-feed="item-1"/);

  const fallback = renderInboxWorkbench(model({ entries: [illegal] }));
  assert.match(fallback, /data-inbox-detail="entry-illegal"[\s\S]*data-inbox-action="done"/);
  assert.match(fallback, /data-inbox-detail="entry-illegal"[\s\S]*data-inbox-action="dismissed"/);
});

test("Inbox separates preparation, verification and uncertain judgment without completing items", () => {
  const render = (outcome: "ok" | "needs_review", action = "inbox.verify") => renderInboxWorkbench(model({
    entries: [entry({ suggested_behavior_ids: outcome === "ok" ? [action] : [], next_judgment: {
      judgment_id: "j1", function_key: "next", function_config_hash: null, outcome, suggested_behavior_ids: outcome === "ok" ? [action] : [],
      subject: { kind: "inbox_entry", id: "entry-open", project_id: "p" }, use_id: "inbox.next", error_code: null, created_at: "2026-09-22T08:00:00Z",
    } })],
  }));
  const html = render("ok");
  assert.ok(html.includes(readText("inbox.ui.suggested-action-choose-whether-proceed", { action: readText("inbox.ui.verify-first") })));
  assert.match(html, /data-inbox-compose-mode="verify"/);
  assert.match(html, /data-inbox-compose-mode="compose"/);
  assert.match(html, /data-inbox-action="dismissed"/);
  assert.ok(render("needs_review").includes(readText("inbox.ui.judgment-incomplete-review-manually-retry")));
  const unknown = render("ok", "unknown.action");
  assert.ok(unknown.includes(readText("inbox.ui.no-suggested-action")));
  assert.ok(!unknown.includes(readText("inbox.ui.suggested-action-choose-whether-proceed", { action: readText("inbox.ui.view-original-message") })));
  const english = runWithLocale("en", () => runWithRegisteredText(owner, () => render("ok")));
  const verify = runWithLocale("en", () => runWithRegisteredText(owner, () => readText("inbox.ui.verify-first")));
  const choice = (mode: string) => english.split("</button>").find(button => button.includes(`data-inbox-compose-mode="${mode}"`));
  assert.ok(choice("verify")?.includes(verify));
  assert.ok(choice("compose")?.includes("Create a document"));
});

test("W6 the suggested-rule summary draws its reason itself and never the unavailable placeholder", () => {
  // A reason can be another owner's own sentence (an unavailable scene's reason): it is original text, drawn as written.
  const summary = { name: "收件箱下一步", enabled: true, available: false, reason: "此能力需要已配置的个人服务" };
  const render = (locale: "zh" | "en") => runWithLocale(locale, () => runWithRegisteredText(owner, () => renderInboxWorkbench(model({ judgment: summary }))));
  for (const locale of ["zh", "en"] as const) {
    const html = render(locale), start = html.indexOf('class="inbox-more"');
    assert.ok(start >= 0, `${locale}: the suggested-rule summary is drawn`);
    const block = html.slice(start, html.indexOf("</div>", start));
    assert.match(block, /此能力需要已配置的个人服务/u, `${locale}: an owner's reason is kept, not looked up as a key`);
    assert.doesNotMatch(block, /…|这句话暂时显示不了|This text cannot be shown right now/u, `${locale}: no unavailable placeholder`);
    assert.doesNotMatch(block, /inbox\.[a-z-]+(?:\.[a-z0-9-]+)+/u, `${locale}: no bare key`);
    assert.match(block, /收件箱下一步/u);
  }
  assert.match(render("zh"), /下一步建议/u);
  assert.match(render("en"), /Suggested next step/u);
  // The sentence Inbox itself writes for "nothing bound" is a language-file word: it is drawn from the words of the read,
  // not passed through the page's text lookup again (which is what used to print the placeholder).
  const fixed = { name: "收件箱下一步", enabled: false, available: false, reason: "No rule is bound yet" };
  const english = runWithLocale("en", () => runWithRegisteredText(owner, () => renderInboxWorkbench(model({ judgment: fixed }))));
  assert.match(english, /No rule is bound yet/u);
  assert.doesNotMatch(english, /…|This text cannot be shown right now/u);
});

test("Inbox list does not paint a board-level judgment binder", () => {
  const workbench = renderInboxWorkbench(model({
      entries: [entry()],
    }));
  assert.doesNotMatch(workbench, /data-inbox-judgment/);
  assert.doesNotMatch(workbench, /下一步判断/);
  assert.doesNotMatch(workbench, /inbox-scene-bind/);
});

test("Inbox judgment routes select and pause the current rule through Host ports", async () => {
  let key: string | null = null;
  const service = new ActionService();
  service.registerProvider({ provider: { provider_id: "inbox-test", kind: "plugin", title: "Inbox", project_id: "project-one" },
    definitions: INBOX_ACTIONS, handlers: createInboxActionHandlers({
    listEntries: () => ({ items: [], next_cursor: null }), entry: () => undefined,
    setStatus: () => {
      throw new Error("unused");
    },
    readJudgment: () => ({
      function_key: key,
      functions: [{ function_key: "system_pick_inbox_next", name: "挑收件箱下一步" }],
    }),
    writeJudgment: (next) => {
      key = next;
      return { function_key: next };
    },
  }) });
  const handlers = createInboxRouteHandlers({
    actions: bindActionClient(service, () => ({ actor_id: "test", project_id: "project-one", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS] })),
  });
  const judgment = (method: "GET" | "POST", payload: Record<string, unknown> = {}) => handlers[method === "GET" ? "inbox.judgment.read" : "inbox.judgment.write"]!({
    params: {}, request: { method, pathname: "/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/judgment", query: new URLSearchParams(), body: payload },
  });
  const listed = await judgment("GET");
  assert.equal(listed.status, 200);
  assert.equal((listed.body as { function_key: string | null }).function_key, null);

  const bound = await judgment("POST", { function_key: "system_pick_inbox_next" });
  assert.equal(bound.status, 200);
  assert.equal((bound.body as { function_key: string }).function_key, "system_pick_inbox_next");

  const reread = await judgment("GET");
  assert.equal((reread.body as { function_key: string }).function_key, "system_pick_inbox_next");

  const unbound = await judgment("POST", { function_key: null });
  assert.equal((unbound.body as { function_key: string | null }).function_key, null);
  assert.equal(((await judgment("GET")).body as { function_key: string | null }).function_key, null);
});

test("Inbox projection keeps references and ranks active entries first", () => {
  const records: Array<Parameters<typeof buildInboxUiEntries>[0][number]> = [
    {
      project_id: "p1",
      entry_id: "done-1",
      owner_plugin_uuid: FEED_OWNER,
      subject_type: "feed_item",
      subject_id: "item-1",
      reason: "manual",
      status: "done",
      detail: {},
      revision: 2,
      incarnation: "incarnation-1",
      created_at: "2026-09-14T10:00:00.000Z",
      updated_at: "2026-09-14T13:00:00.000Z",
      completed_at: "2026-09-14T13:00:00.000Z",
    },
    {
      project_id: "p1",
      entry_id: "open-1",
      owner_plugin_uuid: FEED_OWNER,
      subject_type: "feed_item",
      subject_id: "item-1",
      reason: "source_rule",
      status: "open",
      detail: {},
      revision: 1,
      incarnation: "incarnation-1",
      created_at: "2026-09-14T11:00:00.000Z",
      updated_at: "2026-09-14T11:00:00.000Z",
      completed_at: null,
      suggested_behavior_ids: ["inbox.done"],
    },
  ];
  const entries = buildInboxUiEntries(records, () => ({
    available: true,
    title: "确认对象边界",
    source_label: "GitHub",
    open: { kind: "feed", item_id: "item-1" },
  }), readText);
  assert.equal(entries[0]?.entry_id, "open-1");
  assert.equal(entries[0]?.reason_label, readText("inbox.projection.matched-source-rule"));
  assert.deepEqual(entries[0]?.suggested_behavior_ids, ["inbox.done"]);
  assert.equal(entries[1]?.status, "done");
  assert.deepEqual(entries[1]?.suggested_behavior_ids, []);
});

test("Inbox labels third-party and workflow entries without presenting identifiers as titles or inventing a source rule", async () => {
  const id = inboxManifest.plugin_uuid, documents = builtinPluginUuid("pages");
  const entry: AttentionEntryRecord = {
    project_id: "isolated-test-project", owner_plugin_uuid: documents, subject_type: "review", subject_id: "owner-record",
    entry_id: "read", reason: "owner_review", status: "open", detail: {}, revision: 1, incarnation: "one",
    created_at: "2026-10-12T00:00:00Z", updated_at: "2026-10-12T00:00:00Z", completed_at: null,
  };
  const workflow = { ...entry, owner_plugin_uuid: FEED_OWNER, subject_type: "feed_item", subject_id: "note", entry_id: "delivery", reason: "manual", detail: { added_by: "workflow" } };
  const entries = [entry, workflow];
  const unsupported = (): never => assert.fail("the list is read-only");
  const handlers = createInboxContentHandlers({
    entries: () => entries, entry: key => entries.find(value => attentionEntryKey(value) === key)!,
    briefs: async () => ({ items: new Map(), sources: new Map() }),
    async readSubject(subject) {
      if (subject.kind === "goal") throw new ActionError("actions.forbidden", "Attachment not readable", { text_key: "common.error.forbidden" });
      return { subject, revision: "1", title: "Draft", content: "Review this", truncated: false, next_cursor: null,
        open: { surface: documents, id: "opening-id" }, attached_to: [{ kind: "goal", id: "private-goal-id" }] };
    },
    readFeed: unsupported, receiveFeed: unsupported, receiveAvailability: unsupported, admit: unsupported,
  });
  const provider = { provider_id: id, plugin_id: id, kind: "plugin" as const, title: inboxManifest.name };
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: "owner", project_id: entry.project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS] },
    plugins: [{ id, actions: [inboxSearchEntriesAction, inboxWorkEventsAction].map(action => ({ ...action, provider, availability: { available: true } })),
      invoke: (ref, input, caller) => handlers.find(action => action.capability_id === ref.capability_id)!.handle({ ...caller, beforeEffect: async () => {} }, input) }],
  });
  for (const locale of ["zh", "en", "ja"] as const) await runWithLocale(locale, () => runWithRegisteredText(owner, async () => {
    const { source, events } = await boundActions.invoke(inboxWorkEventsAction, { from: "2026-10-11T00:00:00Z", now: "2026-10-12T00:00:00Z", to: "2026-10-13T00:00:00Z" });
    const [event] = events;
    assert.equal(source.title, readText("inbox.directory.name"));
    assert.equal(event?.open?.surface, documents);
    assert.ok(event && !JSON.stringify([event.facts, event.summary]).includes(documents));
    assert.ok(event.facts.some(([, value]) => value === readText("inbox.ui.original-object-unavailable")));
    const { entries: found } = await boundActions.invoke(inboxSearchEntriesAction, { cursor: null, limit: 10 });
    const summary = (item: AttentionEntryRecord) => found.find(hit => hit.subject.id === attentionEntryKey(item))?.summary;
    assert.equal(summary(entry), readText("inbox.projection.needs-you"));
    assert.equal(summary(workflow), readText("inbox.projection.handed-over-workflow"));
  }));
});

test("Inbox declares its page routes in the Manifest, the Runtime matches them, and each has a handler", async () => {
  const handlers = createInboxRouteHandlers({ actions: { discoverOne: async () => undefined, discover: async () => [], invoke: async () => { throw new Error("unused"); } } });
  const routes = inboxManifest.routes ?? [];
  assert.ok(routes.length > 0);
  assert.deepEqual(routes.filter(route => !handlers[route.route_id]).map(route => route.route_id), []);
  assert.deepEqual(Object.keys(handlers).filter(id => !routes.some(route => route.route_id === id)), [], "a handler without a declared route is unreachable");
  const match = pluginRouteMatcher(inboxManifest);
  const key = attentionEntryKey({ owner_plugin_uuid: FEED_OWNER, entry_id: "entry/one" });
  const status = match("POST", `/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries/${encodeURIComponent(key)}/status`);
  assert.equal(status?.route_id, "inbox.entry.status");
  assert.deepEqual(status?.params, { entry_key: key });
  assert.equal(match("GET", "/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/entries/entry-1/status"), null, "the status route answers POST only");
  assert.equal(match("GET", "/api/plugins/41df8c2c-f1c7-4cd6-8f20-e59848760bc1/workbench"), null, "the stage fragment is the shell's, not a route of the plugin");
  assert.equal(match("GET", "/api/inbox"), null);
});


test("RAC-2511 RAC-2514 Inbox stage retains missing subjects and filters their recommendations without swallowing failures", async t => {
  const record = (id: string, subject_type: AttentionEntryRecord["subject_type"]): InboxActionEntry => ({ entry_id: id, entry_key: attentionEntryKey({ owner_plugin_uuid: FEED_OWNER, entry_id: id }), owner_plugin_uuid: FEED_OWNER, project_id: "owner-stage", subject_type,
    subject_id: id + "-subject", reason: subject_type === "source_fault" ? "source_fault" : subject_type === "goal_decision" ? "goal_decision" : "manual", status: "open", revision: 1, incarnation: "incarnation-1", detail: {},
    created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", completed_at: null });
  const missingGoal = { ...record("missing-goal", "goal_decision"), owner_plugin_uuid: builtinPluginUuid("goals") };
  missingGoal.entry_key = attentionEntryKey(missingGoal);
  const records = [record("present", "feed_item"), record("missing-item", "feed_item"), record("missing-source", "source_fault"), missingGoal];
  let failure: Error | undefined, allMissing = false;
  let reached: ReadonlySet<string> | undefined;
  let listReads = 0;
  const lookedUp: string[] = [];
  const service = new ActionService();
  const dispose = service.registerProvider({ provider: { provider_id: inboxManifest.plugin_uuid, plugin_id: inboxManifest.plugin_uuid, kind: "plugin", title: "Inbox", project_id: "owner-stage" }, definitions: INBOX_ACTIONS,
    handlers: createInboxActionHandlers({ listEntries: () => { listReads++; return { items: records, next_cursor: null }; },
      entry: key => { lookedUp.push(key); return records.find(row => row.entry_key === key); }, setStatus: () => { throw new Error("No write belongs to a stage read"); },
      stageSubjects: async entries => { if (failure) throw failure; return entries.map(entry => ({ entry_key: entry.entry_key, title: !allMissing && entry.entry_id === "present" ? "Readable owner item" : null, source_label: "Feed" })); },
      readJudgment: () => ({ function_key: null, functions: [], summary: { name: null, enabled: false, available: false, reason: "尚未绑定规则" } }),
      recommendations: async (_caller, ids) => { reached = ids; return { judgments: [] }; } }) });
  t.after(dispose);
  const caller = { actor_id: "stage-owner", audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: "owner-stage", permissions: [...INBOX_ACTION_PERMISSIONS] };
  const bound = bindActionClient(service, () => caller);
  const data = await bound.invoke(inboxActions.stage, {});
  assert.deepEqual(data.entries, records); assert.deepEqual([...reached!], [records[0]!.entry_key]);
  const scoped = await bound.invoke(inboxActions.stage, { entry_keys: [records[0]!.entry_key, "gone", records[0]!.entry_key] });
  assert.deepEqual(scoped.entries, [records[0]]);
  assert.deepEqual(lookedUp, [records[0]!.entry_key, "gone"]);
  assert.equal(listReads, 1, "the scoped read never enumerates unrelated entries");
  assert.deepEqual([...reached!], [records[0]!.entry_key]);
  const render = (value: typeof data) => inboxStageBody({ data: value }, "/projects/owner-stage", "zh");
  const html = render(data);
  assert.match(html, /Readable owner item/); assert.match(html, /原消息内容已不可用/); assert.ok(html.includes(readText("inbox.ui.original-source-unavailable"))); assert.match(html, /原目标已不可用/);
  for (const entry of records) assert.ok(html.includes(`data-inbox-entry-key="${attentionEntryKey(entry)}"`));
  const custom = { ...record("outside", "review"), owner_plugin_uuid: builtinPluginUuid("pages"), object_kind: "document", reason: "owner_review" };
  custom.entry_key = attentionEntryKey(custom);
  const shown = render({ ...data, partial: true, entries: [custom], subjects: [{ entry_key: custom.entry_key, title: "Owner draft", source_label: null, open: { surface: "pages", id: "opening-id" } }] });
  assert.match(shown, /data-inbox-open-original="pages" data-original-id="opening-id"/);
  assert.match(shown, /data-origin-kind="document"/);
  assert.ok(shown.includes(readText("inbox.projection.handle-item")));
  assert.ok(!shown.includes(readText("inbox.projection.open-handle-original-message-complete-ignore-attention-reference")));
  assert.ok(html.includes(readText("inbox.projection.unavailable-item")));
  assert.match(shown, /部分来源暂时无法读取/);
  const handled = render({ ...data, entries: [{ ...records[0]!, status: "done" }] });
  assert.doesNotMatch(handled, /data-inbox-compose-mode/);
  allMissing = true;
  assert.match(render(await bound.invoke(inboxActions.stage, {})), /原消息内容已不可用/);
  assert.equal(reached?.size, 0);
  failure = new Error("The subject owner failed while reading");
  await assert.rejects(service.invoke(caller, inboxActions.stage, {}), error => error === failure);
  assert.deepEqual(data.entries, records);
});

test("113-6 current suggestions page across tied times after the prior anchor is withdrawn", async t => {
  const latest = "2026-11-02T00:00:00Z", earlier = "2026-11-01T00:00:00Z";
  const record = (id: string, created_at: string): JudgmentRecord => ({ judgment_id: id, created_at, use_id: "inbox.next",
    subject: { kind: "inbox_entry", id, project_id: "paging" }, outcome: "ok", suggested_behavior_ids: ["inbox.done"],
    function_key: "rule", function_config_hash: null, error_code: null });
  let judgments = [record("b", earlier), record("z", latest), record("a", earlier), record("x", latest), record("y", latest)];
  const service = new ActionService(), definition = inboxActions.recommendations;
  const handlers = createInboxActionHandlers({ listEntries: () => ({ items: [], next_cursor: null }), entry: () => undefined,
    setStatus: () => { throw new Error("read only"); }, recommendations: async () => ({ judgments }) });
  t.after(service.registerProvider({ provider: { kind: "plugin", provider_id: inboxManifest.plugin_uuid, title: "Inbox", project_id: "paging" },
    definitions: [definition], handlers: handlers.filter(handler => handler.capability_id === definition.capability_id) }));
  const caller = { actor_id: "owner", audience: "user" as const, principal: { kind: "human" as const, entry: "workbench" as const }, project_id: "paging", permissions: ["inbox:read", "feed:read"] };
  const bound = bindActionClient(service, () => caller);
  const first = await bound.invoke(definition, { page_size: 2 });
  assert.deepEqual(first.items.map(row => row.judgment_id), ["x", "y"]);
  assert.ok(first.next_cursor);
  judgments = judgments.filter(row => row.judgment_id !== "y");
  const next = await bound.invoke(definition, { cursor: first.next_cursor, page_size: 3 });
  assert.deepEqual(next.items.map(row => row.judgment_id), ["z", "a", "b"]);
  assert.equal(next.next_cursor, null);
});

import { PAGE_REGISTRATIONS } from "./fixtures/shipped-registrations.js";
import { builtinPluginUuid, SHELF_PLUGIN_ID } from "./fixtures/builtin-plugin-uuids.js";
import { renderStagePage } from "@molis-ai/molis-work-app-workbench";
import { pageClientScript } from "./fixtures/page-client-script.js";
import { pageText, pageTextScript } from "./fixtures/page-text.js";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { createOpenRecordHandler } from "@molis-ai/molis-work-plugin-sdk/open-record";
import { createUiFailureView } from "@molis-ai/molis-work-ui-host";

import {
  islandEntries, pluginMarketCards, railEntries,
} from "@molis-ai/molis-work-app-workbench/testing";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { LINGGUANG_UI_CONTRIBUTION_ID, LINGGUANG_PLUGIN_ID, lingguangActions, lingguangManifest } from "@molis-ai/molis-work-plugin-lingguang";
import { openLingguangStore } from "./fixtures/plugin-home-stores.js";
import { bindActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  renderMolisWorkWeb,
  renderMolisWorkWorkbenchClientScript,
  type MolisWorkWebView,
} from "./workbench-renderer-fixture.js";

import { serveLingguang } from "./fixtures/lingguang-runtime.js";
import type { LingguangSpark, LingguangSparkDetail, LingguangSparkSummary } from "@molis-ai/molis-work-plugin-lingguang/contract";
import type { LingguangConversationState } from "@molis-ai/molis-work-plugin-lingguang";
import { BUILTIN_PLUGIN_IDS } from "@molis-ai/molis-work-app-local-host";
import { pagePluginDirectory } from "@molis-ai/molis-work-app-local-host/testing";
import { withHostPluginFacts } from "./fixtures/host-plugin-facts.js";
const hostFacts = (view: MolisWorkWebView): MolisWorkWebView => withHostPluginFacts(view as never) as unknown as MolisWorkWebView;
const PROJECT = "project-lingguang";

test("PRR-10 material.read reports each extraction progress once", { timeout: 120_000 }, async t => {
  const f = await serveLingguang(t);
  const events: unknown[] = [];
  const caller = { ...f.caller, on_progress: (event: unknown) => { events.push(event); } };
  const bound = bindActionClient(f.client, () => caller);
  await bound.invoke(lingguangActions.readFile, { file_name: "note.md", data_base64: Buffer.from("# Note\n\n正文").toString("base64") });
  assert.ok(events.length > 0, "the extraction reports progress");
  const keys = events.map(event => JSON.stringify(event));
  assert.equal(new Set(keys).size, keys.length, `the same progress reached the caller twice: ${keys.join(" ")}`);
});

test("PRR-11 each Lingguang route has its own body limit", () => {
  const limits = Object.fromEntries((lingguangManifest.routes ?? []).map(route => [route.route_id, route.max_body_bytes]));
  assert.equal(limits["lingguang.material_read"], 36_000_000);
  // A spark keeps what a reading gave it (B2 L1): saving one takes the reading's bound, a bound of its own all the same.
  const sparkWrites = ["lingguang.create", "lingguang.update"];
  for (const route of sparkWrites) assert.equal(limits[route], limits["lingguang.material_read"], `${route} keeps what a reading returns`);
  for (const [route, bytes] of Object.entries(limits)) {
    if (bytes === undefined || route === "lingguang.material_read" || sparkWrites.includes(route)) continue;
    assert.ok(bytes <= 1_000_000, `${route} accepts ${bytes} bytes`);
  }
});

function emptyView(): MolisWorkWebView {
  return {
    snapshot: {
      board: {
        project_id: "board-lingguang",
        title: "灵光",
        active_goal_id: null,
        created_at: "2026-09-21T00:00:00.000Z",
        updated_at: "2026-09-21T00:00:00.000Z",
      },
      cursor: 0,
      goals: [],
      relations: [],
      goal_tree_proposals: [],
      
    },
    project: { project_id: PROJECT, display_name: "灵光" },
    projects: [{ project_id: PROJECT, display_name: "灵光" }],
    route_prefix: `/projects/${PROJECT}`,
    enabled_plugins: [builtinPluginUuid("lingguang")],
    demo: false,
    active_goal_id: null,
    goals: [],
    archived_goals: [],
    trashed_goals: [],
    counts: {},
    input_bindings: [],
    policy_bindings: [],
    events: [],
    feed: {
      sources: [],
      feed_items: [],
      attention_entries: [],
      runs: [],
      out_rules: [],
    },
  } as MolisWorkWebView;
}

test("灵光由项目按分区启用（第 107 批做法 A），岛上叫灵光、图标用 idea", () => {
  assert.equal(BUILTIN_PLUGIN_IDS.includes(builtinPluginUuid("lingguang")), true);
  const enabled = [builtinPluginUuid("goals"), lingguangManifest.plugin_uuid, "files"] as const;
  assert.equal(railEntries([...enabled], pagePluginDirectory()).some((item) => item.id === lingguangManifest.plugin_uuid), false);
  const entry = islandEntries([...enabled], pagePluginDirectory()).find((item) => item.id === lingguangManifest.plugin_uuid);
  assert.equal(entry?.label, "灵光");
  assert.equal(entry?.glyph, "idea");
  const market = pluginMarketCards(pagePluginDirectory()).find((card) => card.surface === LINGGUANG_PLUGIN_ID);
  assert.equal(market?.id, lingguangManifest.plugin_uuid);
  assert.ok(market?.copy.trim());
  assert.equal(market.copy, pageText("zh", "lingguang")("lingguang.directory.summary"));
  parsePluginManifest(lingguangManifest);
  assert.ok(lingguangManifest.ui.views?.some(view => view.slot === "stage" && view.view_id === "workbench"));
});

test("PRR-12 the Manifest fallback only renders stages no host path already rendered, and only for shown plugins", () => {
  const pack = PAGE_REGISTRATIONS.find(entry => entry.manifest.plugin_uuid === LINGGUANG_PLUGIN_ID)!;
  const contribution = pack.workbench.contributions.find(item => item.descriptor.contribution_id === LINGGUANG_UI_CONTRIBUTION_ID)!;
  const stage = renderStagePage(lingguangManifest, contribution, { projection: "/projects/fixture/plugins/selected?frame=workbench", producer: "live-spark" });
  const view = {
    ...emptyView(),
    enabled_plugins: ["goals", "lingguang", "issues"].map(builtinPluginUuid),
    plugin_stage_surfaces: stage.surfaces, plugin_stages: [stage.html],
  } as MolisWorkWebView;
  const html = renderMolisWorkWeb(hostFacts(view));
  assert.equal(html.split('data-plugin-producer="live-spark"').length - 1, 1, "the running stage is kept once");
  const spark = `data-work-surface="${LINGGUANG_PLUGIN_ID}"`;
  assert.equal(html.split(spark).length - 1, 1, "the fallback did not create a second Lingguang stage");
  const issues = `data-work-surface="${builtinPluginUuid("issues")}"`;
  assert.ok(html.includes(issues), "Issues, which needs no model, still comes from the Manifest stage");
  const fallback = renderMolisWorkWeb(hostFacts({ ...view, plugin_stage_surfaces: [], plugin_stages: [] } as MolisWorkWebView));
  assert.ok(fallback.includes(spark), "without the host's stage, Lingguang comes from its Manifest stage");

  const hiddenIssues = { ...view, enabled_plugins: ["goals", "lingguang"].map(builtinPluginUuid) } as MolisWorkWebView;
  assert.ok(!renderMolisWorkWeb(hostFacts(hiddenIssues)).includes(issues), "a plugin the project does not show gets no fallback stage");
});

test("PRR-12 工作台按声明挂上灵光工作面和右栏入口", () => {
  const html = renderMolisWorkWeb(hostFacts(emptyView()));
  assert.match(html, new RegExp(String.raw`data-work-surface-open="${LINGGUANG_PLUGIN_ID}"`));
  const stack = html.split("data-work-bar")[1]!.split("<script")[0]!;
  const tabs = [...stack.matchAll(/data-side-tool="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(tabs.slice(0, 6), [`plugin:${SHELF_PLUGIN_ID}/side`, `plugin:${LINGGUANG_PLUGIN_ID}/side`, "files", "browser", "computer", "discussion"], "侧栏的格按 order 排：Shelf（平台部件）、灵光、文件、浏览器、电脑、讨论，没写 order 的插件格排在后面");
  assert.match(stack, /data-assistant-island/);
  assert.match(stack, /data-assistant-composer/);
  // #1761（BL-953）把输入框改成一行起步的 textarea，才能保留多行粘贴的换行。
  // K3: the bar uses the platform's unified composer, still a one-line textarea to start.
  assert.match(stack, /<textarea class="mw-composer__input"[^>]*\brows="1"/);
  assert.doesNotMatch(stack, /assistant-composer-toolbar/);
  assert.doesNotMatch(stack, /<input class="mw-composer__input"/);
  assert.match(stack, /data-assistant-thread/);
  assert.match(stack, /data-composer-send/);
  assert.doesNotMatch(html, /data-lingguang="workbench"/);
});

test("工作台客户端脚本挂上灵光后仍能解析，确认不用 window.confirm", () => {
  const script = renderMolisWorkWorkbenchClientScript();
  assert.doesNotThrow(() => new Function(script));
  assert.match(script, /data-assistant-composer/);
  const module = readFileSync("plugins/native/lingguang/dist/client.mjs", "utf8");
  assert.match(module, /mw-stage-entry directory-list-row/);
  assert.doesNotMatch(module, /window\.confirm/);
  assert.doesNotMatch(module, /openai|anthropic|api\.openai/i);
});

test("RAC-31 RAC-32 快记、重开还在；项目隔离；丢掉后离开列表", async t => {
  const f = await serveLingguang(t), projectId = f.project.project_id;
  const spark = (await f.http<{ spark: LingguangSpark }>("", { title: "窗边的光", body: "下午三点，灰尘在亮里转。" })).spark;
  assert.deepEqual([spark.project_id, spark.source_kind, spark.status], [projectId, "manual", "inbox"]);
  const second = (await f.http<{ spark: LingguangSpark }>("", { body: "再丢一条没有标题的" })).spark;
  const third = (await f.http<{ spark: LingguangSpark }>("", { title: "要丢掉的", body: "确认后离开" })).spark;
  const listed = await f.http<{ items: LingguangSpark[] }>("");
  assert.deepEqual(new Set(listed.items.map(item => item.title)), new Set(["要丢掉的", "再丢一条没有标题的", "窗边的光"]));
  assert.equal((await f.request("?project_id=other")).status, 403);
  assert.equal((await f.request("", { project_id: "other", title: "Denied" })).status, 403);
  assert.equal((await f.http<{ items: LingguangSpark[] }>("")).items.length, 3, "identity comes from the Runtime instance");
  assert.equal((await f.http("/discard", { ids: [third.id, second.id] }) as { ok: boolean }).ok, true);
  await f.host.closeProject(f.project.reference);
  const kept = await f.http<{ items: LingguangSparkSummary[] }>("");
  assert.equal(kept.items.length, 1);
  assert.equal(kept.items[0]?.summary, "下午三点，灰尘在亮里转。");
  assert.equal("body" in kept.items[0]!, false, "a list row carries the first line, not the body");
  const reopened = openLingguangStore(f.home, f.project.project_id), other = openLingguangStore(f.home, "other");
  try { assert.deepEqual(reopened.list(), kept.items); assert.deepEqual(other.list(), [], "another partition's library has none of them"); } finally { reopened.close(); other.close(); }
});

test("Lingguang merge undo preserves a later rename and later lines through the Host", async t => {
  const f = await serveLingguang(t);
  const { spark } = await f.http<{ spark: LingguangSpark }>("", { title: "Original", body: "First\nSecond\n" });
  const write = (patch: object) => f.http<{ spark: LingguangSpark; previous: LingguangSpark }>("/" + spark.id, patch);
  await write({ title: "Their title", body: "First\nSecond\nTheir line\n" });
  const mine = "My line\nSecond\n";
  const { previous, spark: merged } = await write({ title: "My title", body: mine, read: { body: spark.body } });
  assert.equal(previous.title, "Their title");
  assert.equal(merged.body, "My line\nSecond\nTheir line\n");
  const later = "Later title\n  後で付けた名前";
  await write({ title: later, body: merged.body + "Later line\n" });
  const undo = { title: previous.title, undo_title_from: merged.title, body: mine, read: { body: merged.body } };
  const { spark: result } = await write(undo);
  assert.equal(result.title, later);
  assert.equal(result.body, "My line\nSecond\nLater line\n");
  assert.equal((await write(undo)).spark.title, later);
  await f.host.closeProject(f.project.reference);
  const reopened = (await f.http<{ spark: LingguangSpark }>("/" + spark.id)).spark;
  assert.deepEqual([reopened.title, reopened.body], [later, "My line\nSecond\nLater line\n"]);
  const newer = await write({ title: "New title" });
  await write({ body: "Only the body changed\n" });
  const restored = await write({ title: later, undo_title_from: newer.spark.title });
  assert.deepEqual([restored.spark.title, restored.spark.body], [later, "Only the body changed\n"]);
});

test("RAC-31 改正文会写入原库；头脑风暴使用注入模型并保存真实回复", async t => {
  const f = await serveLingguang(t, { completeText: async () => "可以先记录明天窗边光线的变化。" });
  const { spark } = await f.http<{ spark: LingguangSpark }>("", { title: "种子", body: "从这一句往下聊" });
  const updated = await f.http<{ spark: LingguangSpark }>(`/${spark.id}`, { title: "种子", body: "改过的正文" });
  assert.equal(updated.spark.body, "改过的正文");
  const read = () => f.http<LingguangSparkDetail>(`/${spark.id}`);
  const other = await f.http<LingguangSparkDetail>("", { title: "一起讨论的想法" });
  await f.http("/conversations", { spark_ids: [spark.id, other.spark.id] });
  assert.equal((await read()).discussion, undefined, "opening the idea neither starts a conversation nor brings in a group discussion");
  assert.equal((await read()).discussion, undefined, "a second read still has no conversation");
  const opened = await f.http<LingguangConversationState>("/conversations", { spark_ids: [spark.id] });
  assert.deepEqual((await read()).discussion, { id: opened.conversation.id, updated_at: opened.conversation.updated_at, count: 0 });
  assert.equal(opened.sparks[0]?.body, "改过的正文");
  const replied = await f.http<LingguangConversationState>(`/conversations/${opened.conversation.id}/messages`, { body: "明天试试" });
  assert.ok(replied.conversation.updated_at > opened.conversation.updated_at);
  assert.deepEqual(replied.messages.map(row => [row.role, row.body]), [["user", "明天试试"], ["assistant", "可以先记录明天窗边光线的变化。"]]);
  const reopened = openLingguangStore(f.home, f.project.project_id);
  try {
    assert.deepEqual(reopened.openConversation([spark.id]).messages, replied.messages);
    assert.deepEqual((await read()).discussion, { id: opened.conversation.id, updated_at: replied.conversation.updated_at, count: 2 });
  } finally { reopened.close(); }
});

// Run the shipped page against one Host port and one document per instance. The fixture supplies no location.
class SparkElement extends EventTarget {
  readonly dataset: Record<string, string> = {};
  readonly classList = { toggle() {}, add() {}, remove() {} };
  readonly attributes = new Map<string, string>();
  readonly controls = new Map<string, SparkElement>();
  value = "";
  textContent = "";
  hidden = true;
  getAttribute(name: string) { return this.attributes.get(name); }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  toggleAttribute() {}
  querySelector(name: string): SparkElement {
    if (!this.controls.has(name)) this.controls.set(name, new SparkElement());
    return this.controls.get(name)!;
  }
  querySelectorAll() { return []; }
  append() {}
  replaceChildren() {}
}

function sparkPage(t: test.TestContext, read: (path: string) => unknown, pluginId: string = LINGGUANG_PLUGIN_ID) {
  const lifetime = new AbortController(), { signal } = lifetime;
  t.after(() => lifetime.abort());
  const records = createOpenRecordHandler(signal);
  const root = new SparkElement(), unreadable: string[] = [];
  let refresh: (event: { signal: AbortSignal }) => Promise<void>;
  root.dataset.workSurface = LINGGUANG_PLUGIN_ID;
  root.addEventListener("molis-work:item-unreadable", event => unreadable.push((event as CustomEvent).detail.itemId));
  const life = {
    signal, get alive() { return !signal.aborted; }, assertCurrent: () => signal.throwIfAborted(),
    own: (dispose: () => void) => signal.addEventListener("abort", dispose), whenVisible() {},
  };
  const host = {
    root, pluginId, placeKey: "initial", onOpenRecord: records.onOpenRecord,
    onRefresh(handler: typeof refresh) { refresh = handler; return () => {}; },
    mountPluginClient: () => life, view: { onClosing() {} }, pluginRoute: (path: string) => path, route: (path: string) => path,
  };
  // A failure reaches the note through the platform's own failure view, so an error that carries words reads as those words.
  const failureView = createUiFailureView({
    createElement: () => new SparkElement() as never, readText: pageText("zh", "lingguang"),
    copy: async () => {}, setTimeout, clearTimeout: clearTimeout as never,
  });
  runInNewContext(`${pageTextScript("zh", "lingguang")}\n(${pageClientScript("lingguang")})(host)`, {
    host, window: new EventTarget(), Error, CustomEvent, AbortController,
    URLSearchParams, queueMicrotask, clearTimeout, setTimeout,
    document: Object.assign(new EventTarget(), { documentElement: {}, querySelector: () => root, createElement: () => new SparkElement() }),
    molisWorkRequest: Object.assign(
      async (path: string) => path === "/api/placement/describe" ? { associations: [] } : read(path),
      { show: failureView.show },
    ),
  });
  return {
    host, unreadable, open: records.receive, close: () => lifetime.abort(),
    refresh: () => refresh({ signal }),
    select: (itemId: string | null) => !root.dispatchEvent(new CustomEvent("molis-work:select-item", { cancelable: true, detail: { itemId } })),
    body: () => root.querySelector("[data-lingguang-body]").value,
    note: () => root.querySelector("[data-lingguang-note]").textContent,
    visible: () => !root.querySelector("[data-lingguang-stage-workspace]").hidden,
  };
}

const listed = (...ids: string[]) => ({ items: ids.map(id => ({ id, title: id })), next_cursor: null });
const detail = (id: string) => ({ spark: { id, title: id, body: "Body " + id, status: "inbox" } });

test("P1-01 129-5 91B-0b a workflow step opens only its own spark after list and body arrive, even after an empty selection", async t => {
  const first = Promise.withResolvers<unknown>(), body = Promise.withResolvers<unknown>(), reading = Promise.withResolvers<void>();
  const calls: string[] = [];
  const target = sparkPage(t, path => {
    calls.push(path);
    if (path === "/sparks") return first.promise;
    if (path === "/sparks?cursor=next") return listed("B");
    reading.resolve();
    return body.promise;
  });
  const sibling = sparkPage(t, () => listed("A", "B"));
  assert.equal(target.select("B"), true);
  let answered = false;
  const opened = target.open({ id: "B", kind: "lingguang_spark", reason: "link" }).then(shown => { answered = true; return shown; });
  target.select(null);
  first.resolve({ ...listed("A"), next_cursor: "next" });
  await reading.promise;
  assert.equal(answered, false);
  assert.equal(target.visible(), false);
  body.resolve(detail("B"));
  assert.equal(await opened, true);
  assert.equal(target.body(), "Body B");
  assert.equal(target.visible(), true);
  assert.equal(sibling.visible(), false);
  assert.deepEqual(calls, ["/sparks", "/sparks?cursor=next", "/sparks/B"]);
  assert.equal(await target.open({ id: "B", reason: "restore" }), true);
  assert.equal(calls.length, 3, "reopening the same editor preserves it");
});

test("91B-0b a fresh Lingguang list settles the link before an older startup read returns", async t => {
  const first = Promise.withResolvers<unknown>();
  let lists = 0;
  const page = sparkPage(t, path => {
    if (path === "/sparks") return ++lists === 1 ? first.promise : listed("B");
    return detail("B");
  });
  const opening = page.open({ id: "B", reason: "link" });
  await Promise.resolve();
  await page.refresh();
  assert.equal(await opening, true);
  assert.equal(page.body(), "Body B");
  first.resolve(listed("A"));
  assert.equal(await page.open({ id: "B", reason: "restore" }), true);
  assert.equal(lists, 2);
  assert.deepEqual(page.unreadable, []);
});

test("91B-0b Lingguang refuses another owner, an unrelated kind and stale body replies", async t => {
  const foreign = sparkPage(t, () => listed("A"), builtinPluginUuid("goals"));
  assert.equal(foreign.select("A"), false);
  assert.equal(await foreign.open({ id: "A", reason: "link" }), false);
  const late = Promise.withResolvers<unknown>(), started = Promise.withResolvers<void>();
  const page = sparkPage(t, path => {
    if (path === "/sparks") return listed("A", "B");
    if (path === "/sparks/A") { started.resolve(); return late.promise; }
    return detail("B");
  });
  assert.equal(await page.open({ id: "A", kind: "goal", reason: "search" }), false);
  const old = page.open({ id: "A", reason: "restore" });
  await started.promise;
  assert.equal(await page.open({ id: "B", reason: "link" }), true);
  late.resolve(detail("A"));
  assert.equal(await old, false);
  assert.equal(await page.open({ id: "A", reason: "restore" }), false, "a late restore cannot replace the chosen spark");
  assert.equal(page.body(), "Body B");
  assert.deepEqual(page.unreadable, []);
  page.close();
  assert.equal(await page.open({ id: "B", reason: "link" }), false);
});

test("91B-0b Lingguang ignores a previous place's response in a reused page", async t => {
  const started = Promise.withResolvers<void>(), late = Promise.withResolvers<unknown>();
  const page = sparkPage(t, path => {
    if (path === "/sparks") return listed("A");
    started.resolve();
    return late.promise;
  });
  const opening = page.open({ id: "A", reason: "link" });
  await started.promise;
  page.host.placeKey = "another";
  page.select(null);
  late.resolve(detail("A"));
  assert.equal(await opening, false);
  assert.equal(page.visible(), false);
  assert.deepEqual(page.unreadable, []);
  assert.equal(page.note(), "");
});

test("91B-0b missing and refused sparks answer false, a restore stays quiet and a later link can succeed", async t => {
  let refused = true;
  const page = sparkPage(t, path => {
    if (path === "/sparks") return listed("A");
    if (refused) throw Object.assign(new Error("Read denied"), { status: 403 });
    return detail("A");
  });
  assert.equal(await page.open({ id: "gone", reason: "restore" }), false);
  assert.equal(await page.open({ id: "A", reason: "restore" }), false);
  assert.equal(page.note(), "");
  assert.equal(await page.open({ id: "gone", reason: "link" }), false);
  assert.equal(page.note(), pageText("zh", "lingguang")("lingguang.error.gone"));
  assert.equal(await page.open({ id: "A", reason: "link" }), false);
  assert.equal(page.note(), "Read denied");
  assert.deepEqual(page.unreadable, ["gone", "A", "gone", "A"]);
  assert.equal(page.visible(), false);
  refused = false;
  assert.equal(await page.open({ id: "A", reason: "link" }), true);
  assert.equal(page.body(), "Body A");
});

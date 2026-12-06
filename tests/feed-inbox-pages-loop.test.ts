import { modelPromptText } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { feedCaptureFixture } from "./feed-capture-fixture.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readResearchLibrary } from "@molis-ai/molis-work-integration-catalog";
import { generatePagesFromMaterials, ownPagesStores, type PagesStore } from "@molis-ai/molis-work-plugin-pages";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { checkedFeedInformationPlan, createFeedContentHandlers, createFeedInformationPlanHandler, feedContentActions, feedInformationPlanContext, feedInformationPlanData, FEED_PLAN_DRAFT_TARGET, FEED_PLUGIN_ID } from "@molis-ai/molis-work-plugin-feed";
import { inboxActions } from "@molis-ai/molis-work-plugin-inbox";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService, assertActionInput } from "@molis-ai/molis-work-kernel";
import type { PagesGenerationRecord } from "@molis-ai/molis-work-plugin-pages/contract";
import { hostCompleteText } from "@molis-ai/molis-work-app-local-host";
import { ASSISTANT_ISLAND_FACTORY_SCRIPT } from "../apps/workbench/dist/scripts/client/assistant-island.js";
import { registration as inboxRegistration } from "@molis-ai/molis-work-plugin-inbox/registration";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { pagePack } from "./fixtures/page-text.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";

/** Feed's own words, so a refused plan carries its sentence. */
const feedText = (t: { after(fn: () => void): void }) => t.after(installTextForTest({ locale: "zh", packs: [pagePack("feed", "zh")] }));

/** Generation as the Runtime gives it: Pages' own stores, an original caller that is never refused, and the model's whole result. */
const generate = (store: PagesStore, record: PagesGenerationRecord, completeText?: (input: Parameters<NonNullable<Parameters<typeof generatePagesFromMaterials>[3]>>[0]) => Promise<string>) =>
  generatePagesFromMaterials(ownPagesStores(run => run(store)), { beforeEffect: async () => {} }, record,
    completeText ? async input => ({ text: await completeText(input), validateResult: () => {} }) : undefined);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
function publishedPackage() {
  const path = "packages/twitter-ai-observation/daily-v1";
  const research = JSON.stringify({ source_records: [{ id: "s1", title: "作者自述", url: "https://example.com/source", summary: "待核验", read_scope: "SUMMARY_EXPORT", boundary: "未重读全文" }], findings: [{ id: "f1", claim: "一个有边界的观察", support: "材料支持有限", boundary: "不是效果证明", source_ids: ["s1"] }], unknowns: ["没有独立复现"] });
  const report = "# 真实包格式的测试材料";
  const manifest = JSON.stringify({ id: "daily-v1", source_id: "twitter-ai-observation", usage: "BOUNDED", limitations: ["摘要导出"], files: [{ path: "research.json", sha256: sha(research) }, { path: "report.md", sha256: sha(report) }] });
  return new Map([["sources.json", JSON.stringify({ sources: [{ id: "twitter-ai-observation", publication_state: "ENABLED", name: "研究" }] })], ["catalog.json", JSON.stringify({ packages: [{ id: "daily-v1", source_id: "twitter-ai-observation", path, published_at: "2026-09-22T00:00:00Z", manifest_sha256: sha(manifest), usage: "BOUNDED" }] })], [`${path}/manifest.json`, manifest], [`${path}/research.json`, research], [`${path}/report.md`, report]]);
}

test("research adapter verifies publication hashes and retains reading boundaries", async () => {
  const files = publishedPackage();
  const input = { repository: "molis-ai/research-library", source_id: "twitter-ai-observation", revision: "a".repeat(40), readText: async (path: string) => { const value = files.get(path); if (!value) throw new Error("missing"); return value; } };
  const entries = await readResearchLibrary(input);
  assert.equal(entries.length, 1);
  assert.match(entries[0]!.body, /SUMMARY_EXPORT/);
  assert.match(entries[0]!.body, /没有独立复现/);
  assert.match(entries[0]!.url, /\/blob\/a{40}\//);
  files.set("packages/twitter-ai-observation/daily-v1/research.json", "{}");
  await assert.rejects(readResearchLibrary(input), /哈希/);
});

function request(): PagesGenerationRecord {
  return { request_id: "request-123", project_id: "project-a", request_hash: "hash-a", status: "running", document_id: null, title: "观察文稿", instructions: "保留原始边界", error: null, updated_at: new Date().toISOString(), inputs: [{ entry_id: "entry-1", item_id: "item-1", revision: 2, title: "研究材料", body: "SUMMARY_EXPORT。原帖未核验。", url: "https://example.com/source", source_label: "研究库", captured_at: new Date().toISOString(), provenance: [{ usage: "BOUNDED" }] }] };
}

test("a failed run cannot complete or fail a retry started in the same millisecond", t => {
  const home = mkdtempSync(join(tmpdir(), "molis-pages-generation-race-"));
  const store = openPagesStore(home, "project-a");
  t.mock.method(Date, "now", () => Date.parse("2026-09-25T00:00:00Z"));
  try {
    const old = store.beginGeneration(request());
    store.failGeneration(old, "first attempt failed");
    const next = store.beginGeneration(request());
    assert.notEqual(next.updated_at, old.updated_at);
    assert.throws(() => store.completeGeneration(old, { type: "doc" }), /另一次处理/);
    store.failGeneration(old, "late stale failure");
    assert.deepEqual(store.generation(next.request_id), next);
    const saved = store.completeGeneration(next, { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Latest result" }] }] });
    store.failGeneration(old, "another late failure");
    store.failGeneration(next, "late current failure");
    assert.equal(store.generation(next.request_id)!.status, "completed");
    assert.equal(store.completeGeneration(old, { type: "doc" }).id, saved.id);
    assert.equal(store.list().length, 1);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test("Pages retries saved input, rejects concurrent generation and preserves later user edits", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-loop-pages-"));
  const store = openPagesStore(home, "project-a");
  try {
    const record = request();
    await assert.rejects(generate(store, record), /尚未配置/);
    assert.equal(store.generation(record.request_id)?.status, "failed");
    let calls = 0;
    let finish!: (value: string) => void;
    const first = generate(store, record, async input => { const prompt = modelPromptText(input); calls++; assert.match(prompt, /SUMMARY_EXPORT/); return new Promise(resolve => { finish = resolve; }); });
    await assert.rejects(generate(store, record, async () => "duplicated"), /仍在生成/);
    finish("# 观察\n\n有边界的内容。");
    const saved = await first;
    assert.match(JSON.stringify(saved.document.body), /原帖未核验/);
    store.update(saved.document.id, { title: "用户改过的标题" });
    const replay = await generate(store, record, async () => { calls++; return "should not run"; });
    assert.equal(calls, 1);
    assert.equal(replay.document.title, "用户改过的标题");
    const other = openPagesStore(home, "project-b");
    try {
      assert.equal(other.generations().items.length, 0, "another partition's library has none of its generations");
      assert.throws(() => other.get(saved.document.id), /找不到/);
    } finally { other.close(); }
    await assert.rejects(generate(store, { ...record, request_hash: "changed" }, async () => "text"), /已改变/);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test("explicit auto admission separates positive, negative and review outcomes and dedupes Inbox", async t => {
  feedText(t);
  const home = mkdtempSync(join(tmpdir(), "molis-loop-rules-"));
  const dbPath = join(home, "project.db"); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  const fixture = feedCaptureFixture(content => ({ status: content.includes("review-item") ? "needs_review" : "ok",
    suggested_behavior_ids: content.includes("admit-item") ? ["inbox.admit"] : ["feed.open"] }));
  try {
    const feed = createLocalFeedApplication(store.db, fixture.options);
    fixture.attach(feed, DEMO_PROJECT_ID);
    const source = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID).register({ kind: "research_library", repository: "molis-ai/research-library", research_source: "twitter-ai-observation" }).source;
    feed.outRules.create(DEMO_PROJECT_ID, { name: "语义筛选", match: { source_id: source.source_id }, judgment: fixture.reference, admission: "inbox" });
    const ids = ["admit-item", "leave-item", "review-item"].map(id => feed.ingestItem({ source, externalId: id, title: id, summary: "", occurredAt: new Date().toISOString(), attention: false }).item.item_id);
    await feed.flushPendingJudgments();
    const entries = feed.listInboxEntries(DEMO_PROJECT_ID).filter(entry => ids.includes(entry.subject_id) && entry.reason === "source_rule");
    assert.equal(entries.length, 2); assert.equal(entries.find(entry => entry.subject_id === ids[2])?.detail.needs_review, true);
    await feed.evaluateItems(DEMO_PROJECT_ID, ids);
    assert.equal(feed.listInboxEntries(DEMO_PROJECT_ID).filter(entry => ids.includes(entry.subject_id) && entry.reason === "source_rule").length, 2);
    const snapshot = feed.snapshot(DEMO_PROJECT_ID), context = feedInformationPlanContext({ sources: snapshot.sources, items: snapshot.feed_items,
      attention_entries: snapshot.attention_entries, titleOf: () => undefined }, DEMO_PROJECT_ID, { prompt: "整理" });
    // An action naming another project's entries is not offered to run; the paid answer is kept and shown (spec slimming §5.4).
    const held = checkedFeedInformationPlan({ message: "ok", action: { kind: "draft_pages", entry_keys: [attentionEntryKey({ owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: "other-project" })], title: "t", instructions: "i" } }, context);
    assert.equal(held.action, null); assert.match(held.message, /^ok\n\n/);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test("Host uses configured model transport and never fabricates text on failure", async () => {
  const complete = hostCompleteText({ env: { MINIMAX_API_KEY: "test-key" }, resolveInference: async () => ({ completeTextResult: async (input: {model:string}) => { assert.equal(input.model, "MiniMax-M3"); return { value: "真实接口形状", configuredModel: input.model, state: "completed", run_ref: { kind: "run", id: "fixture", revision: 1 }, reportedModels: [], usage: [] }; } }) as never });
  assert.equal(await complete!("input"), "真实接口形状");
  const failed = hostCompleteText({ env: { MINIMAX_API_KEY: "test-key" }, resolveInference: async () => ({ completeTextResult: async () => { throw Object.assign(new Error("private error"), { status: 500 }); } }) as never });
  await assert.rejects(failed!("input"), /模型返回 500/);
  assert.equal(hostCompleteText({ env: {} }), undefined);
  new Function("return " + ASSISTANT_ISLAND_FACTORY_SCRIPT);
  assert.equal(typeof new Function("return (" + inboxRegistration.workbench!.clientFactory! + ")")(), "function", "the registered Inbox owner factory parses");
});

test("Multi-material document retains every source and a project-scoped return link", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-loop-multi-")); const store = openPagesStore(home, "project-a");
  try {
    const record = request();
    const multi = { ...record, inputs: [...record.inputs, { ...record.inputs[0]!, entry_id: "entry-2", item_id: "item-2", body: "第二个来源只支持有限推断", url: "https://example.com/second" }] };
    const result = await generate(store, multi, async input => { const prompt = modelPromptText(input);
      assert.match(prompt, /第二个来源只支持有限推断/); return "两条材料支持范围不同。[材料 1][材料 2]";
    });
    const body = JSON.stringify(result.document.body);
    assert.match(body, /SUMMARY_EXPORT/); assert.match(body, /第二个来源只支持有限推断/);
    assert.match(body, /\/projects\/project-a\/\?openPlugin=inbox&openItem=entry-1"/);
    assert.match(body, /\/projects\/project-a\/\?openPlugin=inbox&openItem=entry-2"/);
    assert.deepEqual(store.generation(record.request_id)?.inputs.map(i => i.entry_id), ["entry-1", "entry-2"]);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test("PG-070: an Inbox return link is the platform's object link, and page startup names no plugin's parameter", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-loop-link-")); const store = openPagesStore(home, "project-a");
  try {
    const result = await generate(store, request(), async () => "材料支持这个结论。[材料 1]");
    const links = [...JSON.stringify(result.document.body).matchAll(/\/projects\/project-a\/\?([^)"\\]+)/gu)].map(match => new URLSearchParams(match[1]));
    assert.equal(links.length, 1);
    // The keys the shell opens an object from (`?openPlugin=&openItem=`), the same link a framed page's click is allowed to follow.
    assert.deepEqual([...links[0]!.keys()], ["openPlugin", "openItem"]);
    assert.equal(links[0]!.get("openPlugin"), "inbox"); assert.equal(links[0]!.get("openItem"), "entry-1");
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
  const startup = readFileSync(new URL("../apps/workbench/src/scripts/client/initialization.ts", import.meta.url), "utf8");
  assert.doesNotMatch(startup, /inbox/iu, "the workbench's startup opens objects through the generic link, not an Inbox parameter");
});

test("an Inbox operation drains only its own queued event with its original caller", async () => {
  const directory = mkdtempSync(join(tmpdir(), "inbox-event-owner-"));
  const databasePath = join(directory, "project.db"); seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  const received: { id: string; actor: string | undefined }[] = [];
  const feed = createLocalFeedApplication(store.db, { inboxJudgment: async (entry, caller) => { received.push({ id: entry.entry_id, actor: caller?.actor_id }); } });
  try {
    const source = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID).register({ kind: "research_library", repository: "fixture/events", research_source: "queue" }).source;
    const create = (id: string) => feed.ingestItem({ source, externalId: id, title: id, summary: "材料", occurredAt: new Date().toISOString(), attention: false }).item;
    const background = feed.ensureInboxEntryForFeedItem(DEMO_PROJECT_ID, create("background").item_id, "manual").entry;
    const own = feed.ensureInboxEntryForFeedItem(DEMO_PROJECT_ID, create("own").item_id, "manual").entry;
    await feed.flushPendingInboxJudgments({ actor_id: "workflow-user", project_id: "project", audience: "workflow", principal: { kind: "workflow", workflow_id: "workflow-user" }, permissions: [] }, [own.entry_id]);
    assert.deepEqual(received, [{ id: own.entry_id, actor: "workflow-user" }]);
    await feed.flushPendingInboxJudgments();
    assert.deepEqual(received, [{ id: own.entry_id, actor: "workflow-user" }, { id: background.entry_id, actor: undefined }]);
    await feed.flushPendingInboxJudgments();
    assert.equal(received.length, 2, "each event is removed once and other producers' events are preserved");
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("a workflow receive into Feed judges what its own ingest queued, never another producer's pending judgments under its caller", async () => {
  const directory = mkdtempSync(join(tmpdir(), "feed-receive-owner-"));
  const databasePath = join(directory, "project.db"); seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  const judged: string[] = [];
  const note = (kind: string, id: string, caller?: ActionCallContext) => { judged.push(`${kind}:${id}:${caller?.actor_id ?? "background"}`); };
  const feed = createLocalFeedApplication(store.db, {
    captureJudgment: async (item, caller) => note("capture", item.item_id, caller),
    homeJudgment: async (subject, caller) => note(`home-${subject.kind}`, subject.id, caller),
    inboxJudgment: async (entry, caller) => note("inbox", attentionEntryKey(entry), caller),
  });
  try {
    const source = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID).register({ kind: "research_library", repository: "fixture/receive", research_source: "queue" }).source;
    const create = (id: string) => feed.ingestItem({ source, externalId: id, title: id, summary: "材料", occurredAt: new Date().toISOString(), attention: false }).item;
    // Another producer (a source sync) has queued a feed item and an Inbox entry; it flushes them itself, under its own authority.
    const background = create("background");
    const admitted = create("background-entry");
    const backgroundEntry = feed.ensureInboxEntryForFeedItem(DEMO_PROJECT_ID, admitted.item_id, "manual").entry;
    // A rule that admits what the workflow delivers, so the receive itself queues an Inbox entry too.
    feed.outRules.create(DEMO_PROJECT_ID, { name: "工作流交来的", match: { contains: "工作流交来的内容" }, admission: "inbox" });

    const receive = createFeedContentHandlers(feed, DEMO_PROJECT_ID, item => item).find(handler => handler.capability_id === feedContentActions.receive.capability_id)!;
    const caller: ActionCallContext = { actor_id: "workflow-user", project_id: DEMO_PROJECT_ID, audience: "workflow", principal: { kind: "workflow", workflow_id: "workflow-user" }, permissions: ["feed:write"] };
    const actions = new ActionService();
    actions.registerProvider({ provider: { provider_id: "feed", title: "Feed", kind: "system", project_id: DEMO_PROJECT_ID },
      definitions: [feedContentActions.receive], handlers: [receive] });
    // Retained judgment authority comes from the real dispatch, including its current action and provider.
    const received = { item_id: (await actions.invoke(caller, feedContentActions.receive, { title: "工作流交来的内容", body: "正文", request_id: "workflow:queue-test:1" })).subject.id };
    const ownEntry = feed.listInboxEntries(DEMO_PROJECT_ID).find(entry => entry.subject_id === received.item_id)!;
    assert.ok(ownEntry, "the delivery was admitted to the Inbox by the rule");
    assert.equal(feed.getFeedItem(DEMO_PROJECT_ID, received.item_id).source_label, "工作流程", "W4-6-05 a workflow audience files under 「工作流程」");

    assert.deepEqual(judged.slice().sort(), [`capture:${received.item_id}:workflow-user`, `home-feed_item:${received.item_id}:workflow-user`,
      `home-inbox_entry:${attentionEntryKey(ownEntry)}:workflow-user`, `inbox:${attentionEntryKey(ownEntry)}:workflow-user`].sort(),
      "the receive judges its own item and the entry its ingest created, as its caller, and nothing another producer queued");

    judged.length = 0;
    await feed.flushPendingJudgments();
    assert.deepEqual(judged.slice().sort(), [background, admitted].flatMap(item => [`capture:${item.item_id}:background`, `home-feed_item:${item.item_id}:background`])
      .concat(`home-inbox_entry:${attentionEntryKey(backgroundEntry)}:background`, `inbox:${attentionEntryKey(backgroundEntry)}:background`).sort(),
      "what the other producer queued is still there for it, under its own authority");
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("RAC-2186: a generated document is at most 100,000 characters, however many units its characters take", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-pages-generation-length-"));
  const store = openPagesStore(home, "project-a");
  try {
    const accepted = await generate(store, { ...request(), request_id: "length-accepted", request_hash: "hash-accepted" }, async () => "😀".repeat(100_000));
    assert.equal(accepted.document.title, "观察文稿");
    assert.equal(accepted.replayed, false, "100,000 two-unit characters are saved, not refused for taking 200,000 units");
    await assert.rejects(generate(store, { ...request(), request_id: "length-refused", request_hash: "hash-refused" }, async () => "😀".repeat(100_001)), /文稿为空或过长/);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test("RAC-2275: a document of 100,001 one-unit characters is refused by the character limit, though its 100,001 units are far under the unit limit", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-pages-generation-ascii-length-"));
  const store = openPagesStore(home, "project-a");
  try {
    const accepted = await generate(store, { ...request(), request_id: "ascii-accepted", request_hash: "hash-ascii-accepted" }, async () => "a".repeat(100_000));
    assert.equal(accepted.replayed, false);
    // 100,001 one-unit characters are 100,001 units, way under the 200,000-unit half of the check: only the character count can refuse them.
    await assert.rejects(generate(store, { ...request(), request_id: "ascii-refused", request_hash: "hash-ascii-refused" }, async () => "a".repeat(100_001)), /文稿为空或过长/);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test("RAC-2409: the information planner cuts feed titles and source names to 200 whole characters before the prompt is built", () => {
  // Neither a feed title nor a source name has a length limit of its own (Feed keeps the title as it arrived), so the planner caps both
  // in whole characters, as it already caps a summary at 1,000: a cut never keeps half of a two-unit character.
  const title = "😀".repeat(250), sourceName = "😀".repeat(250);
  const context = feedInformationPlanContext({ sources: [{ source_id: "s1", name: sourceName, enabled: true }],
    items: [{ item_id: "i1", source_id: "s1", title, summary: "摘要" }],
    attention_entries: [{ entry_id: "e1", subject_type: "feed_item", subject_id: "i1", status: "open" }], titleOf: () => undefined }, "project-a", { prompt: "整理" });
  const shown = feedInformationPlanData(context, "整理");
  const fenced = extractFencedMaterials(shown);
  assert.ok(fenced, "feed information plan data fences untrusted Feed/Inbox context");
  assert.ok(shown.endsWith("\n\n用户请求：整理"), "the person's request follows the fenced context");
  const data = fenced.data as { sources: { name: string }[]; items: { title: string }[]; inbox: { title: string }[] };
  assert.deepEqual([data.items[0]!.title, data.inbox[0]!.title, data.sources[0]!.name], ["😀".repeat(200), "😀".repeat(200), "😀".repeat(200)],
    "the prompt carries 200 whole characters of the feed title, the inbox entry's feed title and the source name, not 250");
  assert.deepEqual(checkedFeedInformationPlan({ message: "ok", action: null }, context).context, { project_id: "project-a", items: 1, inbox: 1 });
});

test("INFORMATION-PLANNER-SOURCES-LIMIT: the plan describes at most 20 sources in the prompt, so the data stays bounded", () => {
  // A Home can have many enabled sources; with no count bound the context could outgrow the port's data position. The items and inbox
  // entries are already capped at 20, and the source list is capped the same way, in the snapshot's own order.
  const sources = Array.from({ length: 25 }, (_, index) => ({ source_id: `s${index}`, name: `来源 ${index}`, enabled: true }));
  const context = feedInformationPlanContext({ sources, items: [], attention_entries: [], titleOf: () => undefined }, "project-a", { prompt: "整理" });
  assert.equal(context.sources.length, 20, "at most 20 sources are described, like items and inbox entries");
  assert.deepEqual(context.sources.map(source => source.name), Array.from({ length: 20 }, (_, index) => `来源 ${index}`), "the first 20 enabled sources, in the snapshot's order");
});

test("BL-b44-information-plan-to-feed: an open Inbox entry older than the recent items still gets its own item's title, and a plan is held to this project", t => {
  feedText(t);
  const context = feedInformationPlanContext({ sources: [{ source_id: "s1", name: "来源", enabled: true }], items: [{ item_id: "new", source_id: "s1", title: "新消息" }],
    attention_entries: [{ entry_id: "e-old", subject_type: "feed_item", subject_id: "old", status: "in_progress" }, { entry_id: "e-done", subject_type: "feed_item", subject_id: "new", status: "done" }],
    titleOf: id => id === "old" ? "旧消息" : undefined }, "project-a", { prompt: "整理" });
  const feedKey = (entry_id: string) => attentionEntryKey({ owner_plugin_uuid: FEED_PLUGIN_ID, entry_id });
  assert.deepEqual(context.inbox, [{ entry_key: feedKey("e-old"), item_id: "old", title: "旧消息" }], "only open entries, titled by their own item, named by Inbox's key");
  assert.equal(checkedFeedInformationPlan({ message: "m", action: { kind: "draft_pages", entry_keys: ["e-old"], title: "t", instructions: "i" } }, context).action, null, "a bare id is not a key");
  assert.equal(checkedFeedInformationPlan({ message: "m", action: { kind: "draft_pages", entry_keys: [feedKey("e-old")], title: "t", instructions: "i" } }, context).action?.kind, "draft_pages");
  // What is not this project's (a closed entry, a source that is not here) is not offered to run, and what the model said is still shown.
  for (const action of [{ kind: "draft_pages", entry_keys: [feedKey("e-done")], title: "t", instructions: "i" }, { kind: "configure_filter", source_id: "s9", sample_item_id: "new", name: "n", instructions: "i" },
    { kind: "delete_everything" }, { kind: "configure_filter", source_id: "s1", sample_item_id: "new", name: "", instructions: "i" }]) {
    const plan = checkedFeedInformationPlan({ message: "m", action }, context);
    assert.equal(plan.action, null); assert.match(plan.message, /^m\n\n/);
  }
  assert.equal(checkedFeedInformationPlan("plain words", context).message.startsWith("plain words"), true, "a reply that is not an object is still shown");
  // No length of the model's fields is capped: a rule name past the old 80 characters is offered as written.
  assert.equal(checkedFeedInformationPlan({ message: "m", action: { kind: "configure_filter", source_id: "s1", sample_item_id: "new", name: "名".repeat(81), instructions: "i" } }, context).action?.kind, "configure_filter");
});

test("a writing proposal is offered to run only if Inbox's generation takes its input; one it would refuse keeps what the model said and offers nothing to run", async t => {
  feedText(t);
  const home = mkdtempSync(join(tmpdir(), "molis-plan-target-"));
  const dbPath = join(home, "project.db"); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  try {
    const feed = createLocalFeedApplication(store.db);
    let reply: unknown = null;
    const checked: unknown[] = [];
    const handler = createFeedInformationPlanHandler(feed, DEMO_PROJECT_ID, {
      model: { availability: () => ({ available: true }), complete: async () => ({ value: reply, validateResult: () => {} }) } as never,
      inboxEntries: async () => [{ entry_id: "e1", subject_type: "feed_item", subject_id: "i1", status: "open" }] as never,
      // As the directory's check does: the target's own input schema, nothing run.
      checkTarget: async (reference, input) => {
        assert.equal(reference.capability_id, FEED_PLAN_DRAFT_TARGET.capability_id); checked.push(input);
        assertActionInput(inboxActions.generatePages.action.input_schema, input);
      },
    });
    const caller = { actor_id: "owner", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {} } as never;
    reply = { message: "可以整理", action: { kind: "draft_pages", entry_keys: [attentionEntryKey({ owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: "e1" })], title: "周报", instructions: "按事实整理" } };
    const offered = await handler.handle(caller, { prompt: "整理" }) as { action: { kind: string } | null };
    assert.equal(offered.action?.kind, "draft_pages");
    reply = { message: "可以整理", action: { kind: "draft_pages", entry_keys: [attentionEntryKey({ owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: "e1" })], title: "长".repeat(81), instructions: "按事实整理" } };
    const held = await handler.handle(caller, { prompt: "整理" }) as { action: unknown; message: string };
    assert.equal(held.action, null); assert.match(held.message, /^可以整理\n\n/);
    assert.equal(checked.length, 2);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

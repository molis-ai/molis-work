import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import { promptCallData } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { extractFencedMaterials } from "./fixtures/fenced-materials.js";
import { feedCaptureFixture } from "./feed-capture-fixture.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readResearchLibrary } from "@molis-ai/molis-work-integration-catalog";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import { generatePagesFromMaterials, type PagesStore } from "@molis-ai/molis-work-plugin-pages";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { checkedFeedInformationPlan, createFeedContentHandlers, createFeedInformationPlanHandler, feedContentActions, feedInformationPlanContext, feedInformationPlanPrompt, feedItemContext, FEED_PLAN_DRAFT_TARGET, FEED_PLUGIN_ID, type FeedInformationPlan } from "@molis-ai/molis-work-plugin-feed";
import { inboxActions } from "@molis-ai/molis-work-plugin-inbox";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ActionService, assertActionInput } from "@molis-ai/molis-work-kernel";
import type { PagesGenerationRecord } from "@molis-ai/molis-work-plugin-pages/contract";
import { hostCompleteText } from "@molis-ai/molis-work-service-models/testing";
import { assistantModule } from "./fixtures/assistant-browser-module.js";
import { workbench as inboxWorkbench } from "@molis-ai/molis-work-plugin-inbox/registration";
import { createLocalFeedApplication, createLocalFeedSourceService } from "./fixtures/feed-library.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";

/** Feed's own words, so a refused plan carries its sentence. */
import { feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { installHostUiText } from "@molis-ai/molis-work-app-local-host";
import { pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithLocale, runWithRegisteredText } from "@molis-ai/molis-work-host-base";

function feedText<T>(run: () => T) {
  installHostUiText();
  return runWithLocale("zh", () => runWithRegisteredText(pluginPackageText(feedManifest)!, run));
}

/** Generation as the Runtime gives it: Pages' own stores, an original caller that is never refused, and the model's whole result. */
const generate = (store: PagesStore, record: PagesGenerationRecord, completeText?: (input: Parameters<NonNullable<Parameters<typeof generatePagesFromMaterials>[3]>>[0]) => Promise<string>) =>
  generatePagesFromMaterials(ownPartitionStores(run => run(store)), { beforeEffect: async () => {} }, record,
    completeText ? async input => ({ text: await completeText(input), validateResult: () => {} }) : undefined);

const sha = (text: string) => createHash("sha256").update(text).digest("hex");
function publishedPackage(options: { duplicate?: boolean; refs?: unknown; url?: string } = {}) {
  const path = "packages/twitter-ai-observation/daily-v1";
  const source = { id: "s1", title: "作者自述", url: options.url ?? "https://example.com/source", summary: "待核验", read_scope: "SUMMARY_EXPORT", boundary: "未重读全文" };
  const research = JSON.stringify({ source_records: options.duplicate ? [source, { ...source, title: "另一个来源" }] : [source],
    findings: [{ id: "f1", claim: "一个有边界的观察", support: "材料支持有限", boundary: "不是效果证明", source_ids: options.refs ?? ["s1"] }], unknowns: ["没有独立复现"] });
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
  for (const options of [{ duplicate: true }, { refs: ["s1", 3] }, { refs: "s1" }, { url: "https://reader@example.com/private" }]) {
    const invalid = publishedPackage(options);
    await assert.rejects(readResearchLibrary({ ...input, readText: async path => invalid.get(path)! }), { code: "research.invalid_package" });
  }
  files.set("packages/twitter-ai-observation/daily-v1/research.json", "{}");
  await assert.rejects(readResearchLibrary(input), { code: "research.hash_mismatch" });
  files.set("sources.json", JSON.stringify({ sources: "invalid" }));
  await assert.rejects(readResearchLibrary(input), { code: "research.invalid_package", text_key: "common.error.invalid" });
});

function request(): PagesGenerationRecord {
  return { request_id: "request-123", project_id: "project-a", request_hash: "hash-a", status: "running", document_id: null, title: "观察文稿", instructions: "保留原始边界", error: null, updated_at: new Date().toISOString(), inputs: [{ entry_plugin_uuid: builtinPluginUuid("inbox"), entry_id: "entry-1", item_id: "item-1", revision: 2, title: "研究材料", body: "SUMMARY_EXPORT。原帖未核验。", url: "https://example.com/source", source_label: "研究库", captured_at: new Date().toISOString(), provenance: [{ usage: "BOUNDED" }] }] };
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
    assert.throws(() => store.completeGeneration(old, { type: "doc" }), { code: "pages.unavailable", text_key: "pages.error.generation-superseded" });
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
    await assert.rejects(generate(store, record), { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });
    assert.equal(store.generation(record.request_id)?.status, "failed");
    let calls = 0;
    const started = Promise.withResolvers<void>(), answer = Promise.withResolvers<string>();
    const first = generate(store, record, async input => {
      calls++;
      assert.equal(input.data, record.instructions);
      assert.deepEqual(input.materials, { source: "pages.generate-from-materials", title: record.title, inputs: record.inputs });
      assert.match(promptCallData(input).text, /SUMMARY_EXPORT/);
      started.resolve();
      return answer.promise;
    });
    await Promise.race([started.promise, first]);
    await assert.rejects(generate(store, record, async () => "duplicated"), { code: "pages.unavailable", text_key: "pages.error.generation-busy" });
    answer.resolve("# 观察\n\n有边界的内容。");
    const saved = await first;
    assert.match(JSON.stringify(saved.document.body), /原帖未核验/);
    store.update(saved.document.id, { title: "用户改过的标题" });
    const replay = await generate(store, record, async () => { calls++; return "should not run"; });
    assert.equal(calls, 1);
    assert.equal(replay.document.title, "用户改过的标题");
    const other = openPagesStore(home, "project-b");
    try {
      assert.equal(other.generations().items.length, 0, "another partition's library has none of its generations");
      assert.throws(() => other.get(saved.document.id), { code: "pages.not_found", text_key: "pages.error.not-found" });
    } finally { other.close(); }
    await assert.rejects(generate(store, { ...record, request_hash: "changed" }, async () => "text"), { code: "pages.invalid", text_key: "pages.error.generation-changed" });
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test("explicit auto admission separates positive, negative and review outcomes and dedupes Inbox", () => feedText(async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-loop-rules-"));
  const dbPath = join(home, "project.db"); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  const fixture = feedCaptureFixture(content => ({ status: content.includes("review-item") ? "needs_review" : "ok",
    suggested_behavior_ids: content.includes("admit-item") ? ["inbox.admit"] : ["feed.open"] }));
  try {
    const feed = createLocalFeedApplication(store.db, fixture.options);
    fixture.attach(feed, DEMO_PROJECT_ID);
    const source = (await createLocalFeedSourceService(store.db, DEMO_PROJECT_ID).register({ kind: "configured", integration_id: "research-library", values: { repository: "molis-ai/research-library", research_source: "twitter-ai-observation" } })).source;
    feed.outRules.create(DEMO_PROJECT_ID, { name: "语义筛选", match: { source_id: source.source_id }, judgment: fixture.reference, admission: "inbox" });
    const ids = ["admit-item", "leave-item", "review-item"].map(id => feed.ingestItem({ source, externalId: id, title: id, summary: "", occurredAt: new Date().toISOString(), attention: false }).item.item_id);
    await feed.flushPendingJudgments();
    const entries = feed.listInboxEntries(DEMO_PROJECT_ID).filter(entry => ids.includes(entry.subject_id) && entry.reason === "source_rule");
    assert.equal(entries.length, 2); assert.equal(entries.find(entry => entry.subject_id === ids[2])?.detail.needs_review, true);
    await feed.evaluateItems(DEMO_PROJECT_ID, ids);
    assert.equal(feed.listInboxEntries(DEMO_PROJECT_ID).filter(entry => ids.includes(entry.subject_id) && entry.reason === "source_rule").length, 2);
    const snapshot = feed.snapshot(DEMO_PROJECT_ID), context = feedInformationPlanContext({ sources: snapshot.sources, items: snapshot.feed_items,
      attention_entries: snapshot.attention_entries }, DEMO_PROJECT_ID, { prompt: "整理" });
    // An action naming another project's entries is not offered to run; the paid answer is kept and shown (spec slimming §5.4).
    const held = checkedFeedInformationPlan({ message: "ok", action: { kind: "draft_pages", entry_keys: [attentionEntryKey({ owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: "other-project" })], title: "t", instructions: "i" } }, context);
    assert.equal(held.action, null); assert.match(held.message, /^ok\n\n/);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
}));

test("Host uses configured model transport and never fabricates text on failure", async () => {
  const complete = hostCompleteText({ env: { MINIMAX_API_KEY: "test-key" }, resolveInference: async () => ({ completeTextResult: async (input: {model:string}) => { assert.equal(input.model, "MiniMax-M3"); return { value: "真实接口形状", configuredModel: input.model, state: "completed", run_ref: { kind: "run", id: "fixture", revision: 1 }, reportedModels: [], usage: [] }; } }) as never });
  assert.equal(await complete!("input"), "真实接口形状");
  const failed = hostCompleteText({ env: { MINIMAX_API_KEY: "test-key" }, resolveInference: async () => ({ completeTextResult: async () => { throw Object.assign(new Error("private error"), { status: 500 }); } }) as never });
  await assert.rejects(failed!("input"), (error: unknown) => {
    assert.partialDeepStrictEqual({ ...(error as object) }, { code: "model_provider.provider_failed", text_key: "common.error.model-unavailable", recovery: "retry", status: 500 });
    assert.doesNotMatch(String((error as Error).message), /private error/, "the provider's own words stay out of the failure");
    return true;
  });
  assert.equal(hostCompleteText({ env: {} }), undefined);
  assert.equal(typeof assistantModule("island").createAssistant, "function");
  const inboxClient = await import(inboxWorkbench.clientFactory!.href);
  assert.equal(typeof inboxClient.default, "function");
});

test("Multi-material document retains every source and a project-scoped return link", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-loop-multi-")); const store = openPagesStore(home, "project-a");
  try {
    const record = request();
    const multi = { ...record, inputs: [...record.inputs, { ...record.inputs[0]!, entry_id: "entry-2", item_id: "item-2", body: "第二个来源只支持有限推断", url: "https://example.com/second" }] };
    const result = await generate(store, multi, async input => {
      assert.equal(input.data, record.instructions);
      assert.deepEqual(input.materials, { source: "pages.generate-from-materials", title: record.title, inputs: multi.inputs });
      const prompt = promptCallData(input).text;
      assert.match(prompt, /第二个来源只支持有限推断/); return "两条材料支持范围不同。[材料 1][材料 2]";
    });
    const body = JSON.stringify(result.document.body);
    assert.match(body, /SUMMARY_EXPORT/); assert.match(body, /第二个来源只支持有限推断/);
    assert.match(body, new RegExp(String.raw`\/projects\/project-a\/\?openPlugin=${builtinPluginUuid("inbox")}&openItem=entry-1"`));
    assert.match(body, new RegExp(String.raw`\/projects\/project-a\/\?openPlugin=${builtinPluginUuid("inbox")}&openItem=entry-2"`));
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
    assert.equal(links[0]!.get("openPlugin"), builtinPluginUuid("inbox")); assert.equal(links[0]!.get("openItem"), "entry-1");
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test("a stored material returns to the provider named in its snapshot", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-loop-link-")); const store = openPagesStore(home, "project-a");
  try {
    const record = request();
    const input = { ...record.inputs[0]!, entry_plugin_uuid: builtinPluginUuid("pages"), entry_id: "note-1" };
    const result = await generate(store, { ...record, inputs: [input] }, async () => "材料支持这个结论。[材料 1]");
    assert.equal(store.generation(record.request_id)?.inputs[0]?.entry_plugin_uuid, input.entry_plugin_uuid);
    assert.ok(JSON.stringify(result.document.body).includes(`/projects/project-a/?openPlugin=${input.entry_plugin_uuid}&openItem=note-1`));
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test("an Inbox operation drains only its own queued event with its original caller", async () => {
  const directory = mkdtempSync(join(tmpdir(), "inbox-event-owner-"));
  const databasePath = join(directory, "project.db"); seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  const received: { id: string; actor: string | undefined }[] = [];
  const feed = createLocalFeedApplication(store.db, { inboxJudgment: async (entry, caller) => { received.push({ id: entry.entry_id, actor: caller?.actor_id }); } });
  try {
    const source = (await createLocalFeedSourceService(store.db, DEMO_PROJECT_ID).register({ kind: "configured", integration_id: "research-library", values: { repository: "fixture/events", research_source: "queue" } })).source;
    const create = (id: string) => feed.ingestItem({ source, externalId: id, title: id, summary: "材料", occurredAt: new Date().toISOString(), attention: false }).item;
    const background = feed.ensureInboxEntryForFeedItem(DEMO_PROJECT_ID, create("background").item_id, "manual").entry;
    const own = feed.ensureInboxEntryForFeedItem(DEMO_PROJECT_ID, create("own").item_id, "manual").entry;
    await feed.flushPendingInboxJudgments([own.entry_id], { actor_id: "workflow-user", project_id: "project", audience: "workflow", principal: { kind: "workflow", workflow_id: "workflow-user" }, permissions: [] });
    assert.deepEqual(received, [{ id: own.entry_id, actor: "workflow-user" }]);
    await feed.flushPendingJudgments();
    assert.deepEqual(received, [{ id: own.entry_id, actor: "workflow-user" }, { id: background.entry_id, actor: undefined }]);
    await feed.flushPendingJudgments();
    assert.equal(received.length, 2, "each event is judged once and other producers' events are preserved");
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
    const source = (await createLocalFeedSourceService(store.db, DEMO_PROJECT_ID).register({ kind: "configured", integration_id: "research-library", values: { repository: "fixture/receive", research_source: "queue" } })).source;
    const create = (id: string) => feed.ingestItem({ source, externalId: id, title: id, summary: "材料", occurredAt: new Date().toISOString(), attention: false }).item;
    // Only a message a capture rule judges is asked about; each rule is a question of its own.
    for (const contains of ["background", "工作流交来的内容"]) feed.outRules.create(DEMO_PROJECT_ID, { name: `判断 ${contains}`, match: { contains }, admission: "suggest", judgment: { capability_id: "fixture.judge", provider_id: "fixture" } });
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
    const received = { item_id: (await actions.invoke(caller, feedContentActions.receive, { title: "工作流交来的内容", body: "正文", request_id: "workflow:queue-test:1" }) as { subject: { id: string } }).subject.id };
    const ownEntry = feed.listInboxEntries(DEMO_PROJECT_ID).find(entry => entry.subject_id === received.item_id)!;
    assert.ok(ownEntry, "the delivery was admitted to the Inbox by the rule");
    assert.equal(feed.getFeedItem(DEMO_PROJECT_ID, received.item_id).source_label, "Workflows", "W4-6-05 a workflow audience files under Workflows");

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

test("decision 91: what another plugin hands Feed is stored whole, its Inbox entry names the rule by its whole name, and a Goal reads all of it", async () => {
  const directory = mkdtempSync(join(tmpdir(), "feed-whole-text-"));
  const databasePath = join(directory, "project.db"); seedDemoBoard(databasePath);
  const store = new LocalProjectDatabase(databasePath);
  const feed = createLocalFeedApplication(store.db);
  try {
    const source = (await createLocalFeedSourceService(store.db, DEMO_PROJECT_ID).register({ kind: "configured", integration_id: "research-library", values: { repository: "fixture/whole", research_source: "whole" } })).source;
    // Far beyond the old 300 / 2,000 caps, with emoji and more than one line; only the two ends are trimmed.
    const title = "交来的 " + "😀".repeat(2000) + "\n第二行", summary = "摘要 " + "尾".repeat(20_000) + "\n  第二行 😀", body = "正文 " + "文".repeat(50_000);
    const ruleName = "规则 " + "名".repeat(3000) + " 😀";
    feed.outRules.create(DEMO_PROJECT_ID, { name: ruleName, match: { contains: "交来的" }, admission: "inbox" });
    const item = feed.ingestItem({ source, externalId: "whole", title: `  ${title}  `, summary: `${summary}  `, body, occurredAt: new Date().toISOString(), attention: false }).item;
    const stored = feed.getFeedItem(DEMO_PROJECT_ID, item.item_id);
    assert.ok(stored.title === title && stored.summary === summary && stored.body === body, "title, summary and body are stored whole");
    const entry = feed.listInboxEntries(DEMO_PROJECT_ID).find(candidate => candidate.subject_id === item.item_id);
    assert.ok(entry && entry.detail.rule_name === ruleName, "the Inbox entry names the whole rule name");
    const context = feedItemContext(stored);
    assert.ok(context.includes(`Title: ${title}`) && context.includes(`Summary: ${summary}`) && context.includes(`Body:\n${body}`), "a Goal's context carries the whole item");
  } finally { store.close(); rmSync(directory, { recursive: true, force: true }); }
});

// 113-6 ③ C5 (replaces RAC-2186 / RAC-2275, which capped a generated document at 100,000 characters): the document the model wrote is
// kept however long it is; only an empty answer has nothing to keep.
test("C5 a generated document is kept however long it is; only an empty answer is refused", async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-pages-generation-length-"));
  const store = openPagesStore(home, "project-a");
  try {
    const long = await generate(store, { ...request(), request_id: "long-kept", request_hash: "hash-long" }, async () => "😀".repeat(100_001));
    assert.equal(long.document.title, "观察文稿");
    assert.equal(long.replayed, false);
    await assert.rejects(generate(store, { ...request(), request_id: "empty-refused", request_hash: "hash-empty" }, async () => "  "), { code: "pages.invalid", text_key: "pages.generate.empty-result" });
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

test("RAC-2409: the information planner sends feed titles, summaries, source names and the person's request whole to the model", () => {
  // Decision 91: what the model reads is the whole text (secrets redacted, C-02); nothing is cut to fit, the model has no limit of its own here.
  const title = "😀".repeat(5000) + "\n第二行", sourceName = "来源 " + "😀".repeat(3000), summary = "摘要 " + "尾".repeat(20_000) + "\n  第二行";
  const request = "整理  一下\n" + "请".repeat(10_000);
  const context = feedInformationPlanContext({ sources: [{ source_id: "s1", name: sourceName, enabled: true }],
    items: [{ item_id: "i1", source_id: "s1", title, summary }],
    attention_entries: [{ entry_id: "e1", subject_type: "feed_item", subject_id: "i1", status: "open" }] }, "project-a", { prompt: request });
  const call = feedInformationPlanPrompt(context, request);
  assert.equal(call.data, request);
  assert.deepEqual(call.materials, { source: "feed.information-plan", ...context });
  const shown = promptCallData(call).text;
  const fenced = extractFencedMaterials(shown);
  assert.ok(fenced, "feed information plan data fences untrusted Feed/Inbox context");
  assert.equal(shown, request + "\n" + fenced.block, "the whole request and exactly one project evidence block");
  const data = fenced.data as { sources: { name: string }[]; items: { title: string; summary: string }[]; inbox: { title: string }[] };
  assert.ok(data.items[0]!.title === title && data.inbox[0]!.title === title && data.sources[0]!.name === sourceName && data.items[0]!.summary === summary,
    "the prompt carries the whole feed title, the inbox entry's feed title, the source name and the summary");
  assert.deepEqual(checkedFeedInformationPlan({ message: "ok", action: null }, context).context, { project_id: "project-a", items: 1, inbox: 1 });
});

test("The plan can select a source and item beyond the initial page", () => {
  const sources = Array.from({ length: 45 }, (_, index) => ({ source_id: `s${index}`, name: `Source ${index}`, enabled: true }));
  const items = sources.map(source => ({ item_id: "item-" + source.source_id, source_id: source.source_id, title: source.name }));
  const last = items.at(-1)!;
  const context = feedInformationPlanContext({ sources, items, attention_entries: [] }, "project-a", { prompt: "Plan", selected_item_id: last.item_id });
  assert.equal(context.selected_item_id, last.item_id);
  assert.deepEqual(context.sources.map(source => source.source_id), sources.map(source => source.source_id));
});

test("BL-b44-information-plan-to-feed: an open Inbox entry gets its own item's title, and a plan is held to this project", () => feedText(() => {
  const context = feedInformationPlanContext({ sources: [{ source_id: "s1", name: "来源", enabled: true }], items: [{ item_id: "new", source_id: "s1", title: "新消息" }, { item_id: "old", source_id: "s1", title: "旧消息" }],
    attention_entries: [{ entry_id: "e-old", subject_type: "feed_item", subject_id: "old", status: "in_progress" }, { entry_id: "e-done", subject_type: "feed_item", subject_id: "new", status: "done" }] }, "project-a", { prompt: "整理" });
  const feedKey = (entry_id: string) => attentionEntryKey({ owner_plugin_uuid: FEED_PLUGIN_ID, entry_id });
  assert.deepEqual(context.inbox, [{ entry_key: feedKey("e-old"), item_id: "old", title: "旧消息" }], "only open entries, titled by their own item, named by Inbox's key");
  assert.equal(checkedFeedInformationPlan({ message: "m", action: { kind: "draft_pages", entry_keys: ["e-old"], title: "t", instructions: "i" } }, context).action, null, "a bare id is not a key");
  const untitled = { kind: "draft_pages" as const, entry_keys: [feedKey("e-old")], title: "", instructions: "i" };
  assert.deepEqual(checkedFeedInformationPlan({ message: "m", action: untitled }, context).action, untitled);
  // What is not this project's (a closed entry, a source that is not here) is not offered to run, and what the model said is still shown.
  for (const action of [{ kind: "draft_pages", entry_keys: [feedKey("e-done")], title: "t", instructions: "i" }, { kind: "configure_filter", source_id: "s9", sample_item_id: "new", name: "n", instructions: "i" },
    { kind: "configure_filter", source_id: "s1", sample_item_id: "new", name: "", instructions: "i" }] satisfies FeedInformationPlan["action"][]) {
    const plan = checkedFeedInformationPlan({ message: "m", action }, context);
    assert.equal(plan.action, null); assert.match(plan.message, /^m\n\n/);
  }
  // No length of the model's fields is capped: a rule name past the old 80 characters is offered as written.
  assert.equal(checkedFeedInformationPlan({ message: "m", action: { kind: "configure_filter", source_id: "s1", sample_item_id: "new", name: "名".repeat(81), instructions: "i" } }, context).action?.kind, "configure_filter");
}));

test("Feed planning reports the same model refusal before and during a call, before reading any material", async t => {
  const home = mkdtempSync(join(tmpdir(), "molis-plan-refusal-"));
  const dbPath = join(home, "project.db"); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  t.after(() => { store.close(); rmSync(home, { recursive: true, force: true }); });
  const feed = createLocalFeedApplication(store.db);
  const caller = { actor_id: "owner", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {} } as const;
  const inboxEntries = async () => assert.fail("a refused plan must not read the inbox");
  const missing = createFeedInformationPlanHandler(feed, DEMO_PROJECT_ID, { model: undefined, inboxEntries });
  const state = missing.availability!(caller);
  assert.ok(!state.available);
  assert.deepEqual([state.code, state.text_key], ["actions.model_required", "common.error.model-required"]);
  await assert.rejects(async () => missing.handle(caller, { prompt: "Filter updates" }),
    { code: "actions.model_required", text_key: "common.error.model-required", recovery: "open_model_settings" });

  const blocked = { available: false, code: "actions.input_too_large", kind: "too_large", reason: "Model input too large",
    text_key: "common.input-mismatch.too_long", text_args: { field: "prompt", limit: 20 } } as const;
  const plan = createFeedInformationPlanHandler(feed, DEMO_PROJECT_ID, { inboxEntries, model: {
    choices: () => [], availability: () => blocked, complete: async () => assert.fail("the model is unavailable"),
  } });
  assert.deepEqual(plan.availability!(caller), blocked);
  await assert.rejects(async () => plan.handle(caller, { prompt: "Filter updates" }),
    { code: blocked.code, kind: blocked.kind, text_key: blocked.text_key, text_args: blocked.text_args });
});

test("a writing proposal is offered to run only if Inbox's generation takes its input; one it would refuse keeps what the model said and offers nothing to run", () => feedText(async () => {
  const home = mkdtempSync(join(tmpdir(), "molis-plan-target-"));
  const dbPath = join(home, "project.db"); seedDemoBoard(dbPath); const store = new LocalProjectDatabase(dbPath);
  try {
    const feed = createLocalFeedApplication(store.db);
    let reply: unknown = null;
    let rawReply = "", lastPrompt = "";
    let truncated = false;
    const checked: unknown[] = [];
    let reachable = true, modelCurrent = true;
    let waitForTarget: (() => Promise<void>) | undefined;
    const handler = createFeedInformationPlanHandler(feed, DEMO_PROJECT_ID, {
      model: { availability: () => ({ available: true }), choices: () => [], complete: async prompt => {
        lastPrompt = promptCallData(prompt).text;
        return { text: rawReply, value: reply, ...(rawReply ? { json_invalid: true as const } : {}), ...(truncated ? { truncated: true as const } : {}), validateResult() {
          if (!modelCurrent) throw new ActionError("actions.forbidden", "model binding changed", { text_key: "" });
        } };
      } },
      inboxEntries: async () => [{ entry_id: "e1", subject_type: "feed_item", subject_id: "i1", status: "open" }] as never,
      // As the directory's check does: a target this caller can no longer reach (a withdrawn grant) is refused, then the target's own
      // input schema; nothing run.
      checkTarget: async (reference, input) => {
        assert.equal(reference.capability_id, FEED_PLAN_DRAFT_TARGET.capability_id); checked.push(input);
        await waitForTarget?.();
        if (!reachable) throw new ActionError("actions.forbidden", "not granted", { text_key: "" });
        assertActionInput(inboxActions.generatePages.action.input_schema, input);
      },
    });
    const caller = { actor_id: "owner", project_id: DEMO_PROJECT_ID, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [], beforeEffect: async () => {} } as const;
    await assert.rejects(async () => handler.handle(caller, { prompt: "  " }), { code: "actions.input_invalid", text_key: "feed.information-plan.prompt-required" });
    assert.equal(lastPrompt, "");
    reply = { message: "可以整理", action: { kind: "draft_pages", entry_keys: [attentionEntryKey({ owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: "e1" })], title: "周报", instructions: "按事实整理" } };
    const offered = await handler.handle(caller, { prompt: "整理" }) as FeedInformationPlan;
    assert.equal(offered.message, "可以整理");
    assert.equal(offered.action?.kind, "draft_pages");
    // Inbox's generation takes a title of any length (decision 91), so a long one is offered as the model wrote it.
    const longDraft = { kind: "draft_pages", entry_keys: [attentionEntryKey({ owner_plugin_uuid: FEED_PLUGIN_ID, entry_id: "e1" })], title: "长🟢".repeat(100) + "结尾", instructions: "按事实整理" };
    reply = { message: "可以整理", action: longDraft };
    const long = await handler.handle(caller, { prompt: "整理" }) as { action: unknown };
    assert.deepEqual(long.action, longDraft);
    reachable = false;
    const held = await handler.handle(caller, { prompt: "整理" }) as { action: unknown; message: string };
    assert.equal(held.action, null); assert.match(held.message, /^可以整理\n\n/);
    assert.equal(checked.length, 3);
    for (const change of ["cancel", "rebind"] as const) {
      const entered = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
      waitForTarget = () => { entered.resolve(); return resume.promise; };
      reachable = change === "rebind";
      const controller = new AbortController();
      const pending = handler.handle({ ...caller, signal: controller.signal },
        { prompt: "整理" });
      await entered.promise;
      if (change === "cancel") controller.abort();
      else modelCurrent = false;
      resume.resolve();
      await assert.rejects(Promise.resolve(pending), change === "cancel" ? { name: "AbortError" } : { code: "actions.forbidden" });
      modelCurrent = true;
      waitForTarget = undefined;
    }
    const source = (await createLocalFeedSourceService(store.db, DEMO_PROJECT_ID).register({ kind: "configured", integration_id: "research-library", values: { repository: "fixture/planner", research_source: "queue" } })).source;
    const oldestFirst = Array.from({ length: 225 }, (_, index) => feed.ingestItem({
      source, externalId: `plan-${index}`, title: `Article ${index}`, summary: "", attention: false,
      occurredAt: new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString(),
    }).item.item_id);
    assert.ok(feed.snapshot(DEMO_PROJECT_ID).next_cursor, "fixture spans multiple Feed pages");
    rawReply = "A note before the answer.\nThe exact paid response.\n追加の説明。";
    const incomplete = await handler.handle(caller, { prompt: "整理", selected_item_id: oldestFirst[0] }) as FeedInformationPlan;
    const modelContext = extractFencedMaterials(lastPrompt)?.data as { selected_item_id: string; items: { id: string; source_id: string }[] };
    assert.equal(modelContext.selected_item_id, oldestFirst[0]);
    assert.deepEqual(modelContext.items.filter(item => item.source_id === source.source_id).map(item => item.id), oldestFirst.reverse());
    assert.ok(incomplete.message.includes(rawReply));
    assert.equal(incomplete.action, null);
    assert.equal(incomplete.json_invalid, true);

    // P1-91: valid closed JSON with truncated: true preserves truncated, and blank invalid JSON preserves json_invalid (and truncated when set).
    rawReply = "";
    truncated = true;
    reply = { message: "Half plan", action: null };
    const cutValid = await handler.handle(caller, { prompt: "整理" }) as FeedInformationPlan;
    assert.equal(cutValid.truncated, true);
    assert.equal(cutValid.json_invalid, undefined);

    rawReply = "   ";
    truncated = true;
    const cutBlank = await handler.handle(caller, { prompt: "整理" }) as FeedInformationPlan;
    assert.equal(cutBlank.json_invalid, true);
    assert.equal(cutBlank.truncated, true);

    rawReply = "   ";
    truncated = false;
    const invalidBlank = await handler.handle(caller, { prompt: "整理" }) as FeedInformationPlan;
    assert.equal(invalidBlank.json_invalid, true);
    assert.equal(invalidBlank.truncated, undefined);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
}));

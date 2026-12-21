import { promptCallData, type PromptCall } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { readMaterialUploads } from "../apps/local-host/dist/material-extraction.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import { ownPartitionStores } from "@molis-ai/molis-work-plugin-sdk";
import type { PagesGenerationRecord, PagesInputSnapshot } from "@molis-ai/molis-work-plugin-pages/contract";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { createInboxActionHandlers, inboxActions, INBOX_ACTIONS, INBOX_ACTION_PERMISSIONS, type InboxActionEntry, type InboxPagesInput } from "@molis-ai/molis-work-plugin-inbox";
import { INBOX_PLUGIN_ID, createInboxPagesHandlers, inboxPagesRequestHash, recheckFeedSource } from "@molis-ai/molis-work-plugin-inbox";
import { createPagesActionHandlers, pagesActions, preparePagesImport, PAGES_ACTIONS } from "@molis-ai/molis-work-plugin-pages";
import { createFeedInboxHandlers, feedInboxActions } from "@molis-ai/molis-work-plugin-feed";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { createLocalFeedApplication } from "./fixtures/feed-library.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { createHomeOfferHandlers, homeOfferActions, type HomeActionOffers, type HomeOfferExecutionInput } from "../apps/local-host/dist/home-actions.js";
import { attentionEntryKey } from "@molis-ai/molis-work-contracts/platform/plugin-attention";

/** Every generation record the Pages store holds, read page by page. */
function allGenerations(store: { generations(request?: { cursor?: string | null }): Page<PagesGenerationRecord> }): PagesGenerationRecord[] {
  const records: PagesGenerationRecord[] = [];
  for (let cursor: string | null = null, first = true; first || cursor !== null; first = false) {
    const page = store.generations({ cursor });
    records.push(...page.items); cursor = page.next_cursor;
  }
  return records;
}

const generatedParagraphs = ["有边界的整理。[材料 1]", "補足。この資料だけでは結論は出せません。"];
const inboxId = "41df8c2c-f1c7-4cd6-8f20-e59848760bc1", pagesId = "94020ba8-1177-4976-a21a-f2ee58b702e2", feedId = "04e96c4f-993a-405f-8b01-d65d1b47ef51";
type Feed = ReturnType<typeof createLocalFeedApplication>;

/** A real Feed over a seeded project library, with one item from one source, for the recheck to go through Feed's own material action. */
async function realFeed(t: test.TestContext, home: string) {
  const path = join(home, "feed.sqlite"); seedDemoBoard(path);
  const library = new LocalProjectDatabase(path); t.after(() => library.close());
  const feed: Feed = createLocalFeedApplication(library.db), now = new Date().toISOString();
  const source = feed.sources.upsert({ project_id: DEMO_PROJECT_ID, source_id: "src-pages", kind: "workflow", definition_id: null, sync_kind: "manual",
    name: "Reading list", description: "", status: "active", enabled: true, origin: "molis_work", config: {}, schedule: { mode: "manual" },
    credential_ref: null, account_label: null, last_sync_at: null, last_outcome: null, last_error_code: null, imported_at: now, updated_at: now,
    item_count: 0, cursor: null } as never);
  const item = feed.ingestItem({ source, externalId: "pages-1", title: "原观察", summary: "s", occurredAt: now, attention: false } as never).item;
  return { feed, item_id: item.item_id };
}
function deferred() { let resolve = () => {}; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }
async function fixture(t: test.TestContext, options: { feed?: boolean } = {}) {
  const home = await mkdtemp(join(tmpdir(), "inbox-prepared-pages-")), store = openPagesStore(home, "project");
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const real = options.feed ? await realFeed(t, home) : undefined;
  const actions = new ActionService();
  let authorized = true, permitted = true, dispatches = 0, clock = 0;
  const prompts: PromptCall[] = [];
  const entry: InboxActionEntry = { entry_id: "entry", entry_key: attentionEntryKey({ owner_plugin_uuid: feedId, entry_id: "entry" }), owner_plugin_uuid: feedId, project_id: "board", subject_type: "feed_item", subject_id: "item",
    reason: "manual", status: "open", revision: 1, incarnation: "incarnation-1", detail: {}, created_at: "2026-09-26T00:00:00Z", updated_at: "2026-09-26T00:00:00Z", completed_at: null };
  const material: PagesInputSnapshot = { entry_plugin_uuid: INBOX_PLUGIN_ID, entry_id: entry.entry_key, item_id: "item", revision: 3, title: "原观察", body: "仅为作者自述，效果尚未复现。",
    url: "https://example.com/observation", source_label: "来源", captured_at: "initial", provenance: [{ scope: "summary" }] };
  let beforeRequest = async (guard?: () => Promise<void>) => { await guard?.(); };
  let beforeRead = async () => {};
  const caller: ActionCallContext = { actor_id: "owner", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "home:read", ...real ? ["feed:read"] : []],
    validate_permissions() { if (!permitted) throw new ActionError("actions.forbidden", "权限已撤销", { text_key: "" }); } };
  actions.registerProvider({ provider: { provider_id: pagesId, kind: "plugin", title: "Pages", project_id: "project" }, definitions: PAGES_ACTIONS,
    handlers: createPagesActionHandlers({ prepareImport: async (files, caller) => preparePagesImport(await readMaterialUploads(files.map(file => ({ file_name: file.name, data_base64: file.data })), { signal: caller.signal })),
      ...ownPartitionStores(run => run(store)), modelAvailability: () => ({ available: true }),
      async complete(prompt, options) { await beforeRequest(options.beforeDispatch); dispatches++; prompts.push(prompt); return { text: generatedParagraphs.join("\n\n"), validateResult: () => {} }; } }) });
  const notices: { keys: readonly string[]; statuses: string[] }[] = [];
  const pages = createInboxPagesHandlers({
    resultsChanged: keys => notices.push({ keys, statuses: allGenerations(store).map(record => record.status) }),
    async generation(request_id, current) { return (await actions.invoke(current, { ...pagesActions.generation, provider_id: pagesId }, { request_id }) as { record: ReturnType<typeof store.generation> }).record; },
    async generations(current) {
      const records: PagesGenerationRecord[] = [];
      for (let cursor: string | null = null, first = true; first || cursor !== null; first = false) {
        const page = await actions.invoke(current, { ...pagesActions.generations, provider_id: pagesId }, { cursor }) as Page<PagesGenerationRecord>;
        records.push(...page.items); cursor = page.next_cursor;
      }
      return records;
    },
    async readDocument(id, current) { return (await actions.invoke(current, { ...pagesActions.get, provider_id: pagesId }, { id }) as { document: ReturnType<typeof store.get> }).document; },
    async generate(input, current) { return await actions.invoke(current, { ...pagesActions.generate, provider_id: pagesId }, input) as { document: ReturnType<typeof store.get>; replayed: boolean }; },
    async readMaterial(id, current) { await current.validate_permissions?.(["inbox:read"]); assert.equal(id, entry.entry_key);
      await beforeRead();
      if (!authorized) throw new ActionError("actions.source_unavailable", "来源已断开", { text_key: "" });
      // As Inbox's own reader: a handled entry is not offered as material.
      if (entry.status !== "open" && entry.status !== "in_progress") throw new ActionError("actions.subject_unavailable", "事项已不在待处理列表中", { text_key: "" });
      return { ...structuredClone(material), captured_at: String(++clock) }; },
    async recheckSource(id, current) { await current.validate_permissions?.(["inbox:read"]); assert.equal(id, entry.entry_key);
      await beforeRead();
      // With a real Feed, the recheck is Inbox's own, through Feed's own material action; otherwise only the source's answer is played.
      if (real) return await recheckFeedSource(item_id => actions.invoke(current, { ...feedInboxActions.material, provider_id: feedId }, { item_id }), real.item_id);
      if (!authorized) throw new ActionError("actions.source_unavailable", "来源已断开", { text_key: "" }); },
  });
  // Inbox's generation reads the material again through Feed's `feed.items.material`, a required action. Without a real Feed, Feed only has
  // to be there: the material itself comes from `readMaterial` above.
  const material_handler = real
    ? createFeedInboxHandlers(real.feed, DEMO_PROJECT_ID, { hydrate: found => ({ ...found, body: "the body" }), authorize: async () => authorized ? { authorized: true } : { authorized: false, reason: "Source account disconnected", text_key: "feed.error.account-disconnected" } })
      .filter(handler => handler.capability_id === feedInboxActions.material.capability_id)
    : [{ ...feedInboxActions.material, handle: () => { throw new Error("unused"); } }];
  actions.registerProvider({ provider: { provider_id: feedId, kind: "plugin", title: "Feed", project_id: "project" }, definitions: [feedInboxActions.material],
    handlers: material_handler as never });
  const withdrawInbox = actions.registerProvider({ provider: { provider_id: inboxId, kind: "plugin", title: "Inbox", project_id: "project" }, definitions: INBOX_ACTIONS,
    handlers: createInboxActionHandlers({ ...pages, listEntries: () => ({ items: [entry], next_cursor: null }), entry: key => key === entry.entry_key ? entry : undefined, setStatus: () => { throw new Error("unused"); } }) });
  actions.registerProvider({ provider: { provider_id: "home", kind: "system", title: "Home", project_id: "project" }, definitions: Object.values(homeOfferActions), handlers: createHomeOfferHandlers(actions) });
  const request = { subject: { kind: "inbox_entry", id: entry.entry_key }, request_id: "来自首页的一次确认 / 📝" };
  const prepare = async () => await actions.invoke(caller, homeOfferActions.offers, request) as HomeActionOffers;
  const execute = (offer: HomeActionOffers["offers"][number]) => actions.invoke(caller, homeOfferActions.execute,
    { ...request, offer: Object.fromEntries(Object.entries(offer).filter(([key]) => key !== "availability")) } as unknown as HomeOfferExecutionInput);
  return { actions, store, caller, entry, material, prepare, execute, notices, withdrawInbox, feed: real,
    dispatches: () => dispatches, prompts, setAuthorized(value: boolean) { authorized = value; }, revoke() { permitted = false; },
    beforeRequest(callback: typeof beforeRequest) { beforeRequest = callback; },
    beforeRead(callback: typeof beforeRead) { beforeRead = callback; } };
}

test("Inbox declares and prepares its own stable Pages offer for Home without a model or business write", async t => {
  const f = await fixture(t), first = await f.prepare(), next = await f.prepare();
  assert.deepEqual(first.issues, []);
  const offer = first.offers.find(value => value.offer_id === "inbox.pages")!;
  assert.ok(offer); assert.deepEqual(offer.availability, { available: true }); assert.ok(offer.recommendation_key);
  assert.deepEqual(offer, next.offers.find(value => value.offer_id === "inbox.pages"), "read time does not change prepared input");
  const input = offer.input as InboxPagesInput;
  assert.match(input.request_id, /^[a-zA-Z0-9:_-]{8,128}$/);
  assert.equal(input.title, "");
  assert.equal(input.mode, "compose");
  assert.equal(input.instructions, "");
  assert.equal(JSON.stringify(input).includes(f.material.body), false);
  assert.equal(f.dispatches(), 0); assert.equal(allGenerations(f.store).length, 0);
  const unavailable = await f.actions.invoke({ ...f.caller, permissions: ["inbox:read", "home:read"] }, homeOfferActions.offers,
    { subject: { kind: "inbox_entry", id: f.entry.entry_key }, request_id: "no-grant" }) as HomeActionOffers;
  assert.equal(unavailable.offers.find(value => value.offer_id === "inbox.pages")!.availability.available, false);
  f.entry.status = "done"; assert.equal((await f.prepare()).offers.length, 0);
});

// Spec slimming §5.8 / §5.4: one machine, no version check, and a paid result is kept. A material edited after the offer was prepared, or
// while the request was being prepared, is generated from as it is then, and the generation records what it read.
test("a material edited after the offer was prepared still generates from the material as it is now", async t => {
  const f = await fixture(t), offer = (await f.prepare()).offers.find(value => value.offer_id === "inbox.pages")!;
  Object.assign(f.material, { body: "Changed source text" });
  await f.execute(offer);
  assert.equal(f.dispatches(), 1); assert.equal(f.store.list().length, 1);
  const document = f.store.get(f.store.list()[0]!.id);
  assert.equal(document.title, "");
  for (const paragraph of generatedParagraphs) assert.ok(JSON.stringify(document.body).includes(paragraph));
  assert.equal(f.store.generation((offer.input as InboxPagesInput).request_id)!.inputs[0]!.body, "Changed source text");
});

test("a material edited while the request is being prepared keeps the paid document", async t => {
  const f = await fixture(t), entered = deferred(), release = deferred();
  t.after(() => release.resolve());
  f.beforeRequest(async guard => { entered.resolve(); await release.promise; await guard!(); });
  const offer = (await f.prepare()).offers.find(value => value.offer_id === "inbox.pages")!;
  const pending = f.execute(offer);
  await entered.promise;
  Object.assign(f.material, { body: "Changed while credentials were prepared" });
  release.resolve(); await pending;
  assert.equal(f.dispatches(), 1); assert.equal(f.store.list().length, 1);
  assert.equal(allGenerations(f.store)[0]!.status, "completed");
});

test("an entry handled while the request is being prepared keeps the paid document: only the source and the call are checked again", async t => {
  const f = await fixture(t), entered = deferred(), release = deferred();
  t.after(() => release.resolve());
  f.beforeRequest(async guard => { entered.resolve(); await release.promise; await guard!(); });
  const offer = (await f.prepare()).offers.find(value => value.offer_id === "inbox.pages")!;
  const pending = f.execute(offer);
  await entered.promise;
  f.entry.status = "done"; f.entry.revision = 2;
  release.resolve(); await pending;
  assert.equal(f.dispatches(), 1); assert.equal(f.store.list().length, 1);
  assert.equal(allGenerations(f.store)[0]!.status, "completed");
});

// The recheck before the document is kept goes through Feed's own material action: Feed answers for the source before the item, so an item
// ignored meanwhile does not hide a source disconnected meanwhile (C-09), and an entry handled while the source still holds keeps the document.
test("C-09: an item ignored and its source disconnected while the request is prepared is refused by the real recheck, and nothing is written", async t => {
  const f = await fixture(t, { feed: true }), entered = deferred(), release = deferred();
  t.after(() => release.resolve());
  f.beforeRequest(async guard => { entered.resolve(); await release.promise; await guard!(); });
  const offer = (await f.prepare()).offers.find(value => value.offer_id === "inbox.pages")!;
  const pending = f.execute(offer), rejected = assert.rejects(pending, { code: "actions.source_unavailable" });
  await entered.promise;
  f.feed!.feed.setDisposition(DEMO_PROJECT_ID, f.feed!.item_id, "archived"); f.setAuthorized(false);
  release.resolve(); await rejected;
  assert.equal(f.dispatches(), 0); assert.equal(f.store.list().length, 0);
  assert.equal(allGenerations(f.store)[0]!.status, "running", "a refused call writes no bookkeeping either");
});

test("an entry handled while the request is prepared keeps the document through the real recheck, its source still allowed", async t => {
  const f = await fixture(t, { feed: true }), entered = deferred(), release = deferred();
  t.after(() => release.resolve());
  f.beforeRequest(async guard => { entered.resolve(); await release.promise; await guard!(); });
  const offer = (await f.prepare()).offers.find(value => value.offer_id === "inbox.pages")!;
  const pending = f.execute(offer);
  await entered.promise;
  f.entry.status = "done"; f.entry.revision = 2;
  f.feed!.feed.setDisposition(DEMO_PROJECT_ID, f.feed!.item_id, "archived");
  release.resolve(); await pending;
  assert.equal(f.dispatches(), 1); assert.equal(f.store.list().length, 1);
  assert.equal(allGenerations(f.store)[0]!.status, "completed");
});

for (const mode of ["source", "permission", "provider"] as const) test(`${mode} withdrawal during request preparation blocks Pages dispatch and later SQLite commit`, async t => {
  const f = await fixture(t), entered = deferred(), release = deferred();
  t.after(() => release.resolve());
  f.beforeRequest(async guard => { entered.resolve(); await release.promise; assert.equal(typeof guard, "function"); await guard!(); });
  const offer = (await f.prepare()).offers.find(value => value.offer_id === "inbox.pages")!;
  const pending = f.execute(offer), rejected = assert.rejects(pending, { code: { source: "actions.source_unavailable", permission: "actions.forbidden", provider: "actions.provider_changed" }[mode] });
  await entered.promise;
  if (mode === "source") f.setAuthorized(false);
  if (mode === "permission") f.revoke();
  if (mode === "provider") f.withdrawInbox();
  release.resolve(); await rejected;
  assert.equal(f.dispatches(), 0); assert.equal(f.store.list().length, 0);
  const record = allGenerations(f.store)[0]!;
  assert.equal(record.status, "running", "revoked invocation cannot mutate failure bookkeeping either");
  assert.deepEqual(f.notices, [], "withdrawal emits no Inbox refresh");
});

for (const mode of ["permission", "provider"] as const) test(`${mode} withdrawal inside asynchronous material authorization still blocks the nested Pages dispatch`, async t => {
  const f = await fixture(t), entered = deferred(), release = deferred();
  t.after(() => release.resolve());
  f.beforeRequest(async guard => {
    f.beforeRead(async () => { entered.resolve(); await release.promise; });
    await guard!();
  });
  const offer = (await f.prepare()).offers.find(value => value.offer_id === "inbox.pages")!;
  const pending = f.execute(offer), rejected = assert.rejects(pending, { code: mode === "permission" ? "actions.forbidden" : "actions.provider_changed" });
  await entered.promise;
  if (mode === "permission") f.revoke(); else f.withdrawInbox();
  release.resolve(); await rejected;
  assert.equal(f.dispatches(), 0); assert.equal(f.store.list().length, 0);
});

test("completed Inbox generation returns the currently edited original document without reading withdrawn materials or invoking the model again", async t => {
  const f = await fixture(t), offer = (await f.prepare()).offers.find(value => value.offer_id === "inbox.pages")!;
  await f.execute(offer);
  const input = offer.input as InboxPagesInput, record = f.store.generation(input.request_id)!;
  assert.equal(record.status, "completed"); assert.equal(record.request_hash, inboxPagesRequestHash(input));
  f.store.update(record.document_id!, { title: "用户编辑后的标题" }); f.setAuthorized(false);
  const replay = await f.actions.invoke(f.caller, inboxActions.generatePages, input) as { document: { title: string }; replayed: boolean };
  assert.equal(replay.replayed, true); assert.equal(replay.document.title, "用户编辑后的标题");
  assert.deepEqual(f.notices, [{ keys: [f.entry.entry_key], statuses: ["completed"] }], "only the committed document notifies its material, exactly once across replay");
  assert.equal(f.dispatches(), 1); assert.equal(f.store.list().length, 1);
});

test("113-6 a committed Pages failure refreshes its materials and the retry refreshes the completed document", async t => {
  const f = await fixture(t);
  const offer = (await f.prepare()).offers.find(value => value.offer_id === "inbox.pages")!;
  f.beforeRequest(async () => { throw new Error("fixture model unavailable"); });
  await assert.rejects(f.execute(offer), { message: "fixture model unavailable" });
  assert.deepEqual(f.notices, [{ keys: [f.entry.entry_key], statuses: ["failed"] }]);
  f.beforeRequest(async guard => { await guard?.(); });
  await f.execute(offer);
  assert.deepEqual(f.notices, [
    { keys: [f.entry.entry_key], statuses: ["failed"] }, { keys: [f.entry.entry_key], statuses: ["completed"] },
  ]);
});

// Decision 91: the plugin text model has no size limit of its own, so Pages takes every material whole, sends it whole and keeps it whole
// in the document. The one real limit is what one document can hold (MAX_BODY_CHARS, 1,500,000): materials past it are refused, with the
// reason, before the request is taken or the model is asked.
const material = (body: string) => ({ entry_plugin_uuid: INBOX_PLUGIN_ID, entry_id: "entry-1", item_id: "item-1", revision: 1, title: "材料 1", body, url: null,
  source_label: "来源", captured_at: "initial", provenance: [] });
const generationInput = (g: number, inputs: ReturnType<typeof material>[]) => ({ request_id: `rac-${g}`, request_hash: `rac-${g}`,
  title: "材料整理", instructions: "按要求整理。", inputs });

test("RAC-2280 materials of two-unit characters are taken as they came", async t => {
  const f = await fixture(t);
  const body = "# 原件\n\n**/*.ts\n  原话\n" + "😀".repeat(60_000);
  const made = await f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId }, generationInput(2280, [material(body)])) as { document: { title: string } };
  assert.equal(made.document.title, "材料整理", "the generation ran and saved its document");
  assert.ok(JSON.stringify(made.document).includes(JSON.stringify(body)), "literal appendix is not Markdown");
  assert.equal(f.store.generation("rac-2280")!.inputs[0]!.body, body, "and kept the material as it came");
});

test("RAC-2281 materials far past the old 100000-character and prompt budgets reach the model and the document whole", async t => {
  const f = await fixture(t);
  const inputs = [{ ...material(`第一段 "引号"  两个空格\n\n${"😀材料".repeat(80_000)}\n最后一行`), entry_id: "entry-a", item_id: "item-a" },
    { ...material("\"".repeat(150_000) + "乙".repeat(100_000)), entry_id: "entry-b", item_id: "item-b" }];
  const made = await f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId }, generationInput(2281, inputs)) as { document: { body: unknown } };
  assert.equal(f.dispatches(), 1);
  assert.equal(f.prompts[0]!.data, generationInput(2281, inputs).instructions);
  assert.deepEqual(f.prompts[0]!.materials, { source: "pages.generate-from-materials", title: "材料整理", inputs });
  assert.ok(promptCallData(f.prompts[0]!).text.includes(JSON.stringify(inputs)), "the prompt carries every material whole");
  assert.deepEqual(f.store.generation("rac-2281")!.inputs.map(item => item.body), inputs.map(item => item.body), "the record keeps them whole");
  assert.ok(JSON.stringify(made.document.body).includes("😀材料".repeat(80_000)), "and so does the document");
});

test("RAC-2282 materials one document cannot hold are refused with the reason, before the request is taken, and nothing is recorded", async t => {
  const f = await fixture(t);
  await assert.rejects(f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId },
    generationInput(2282, [material("a".repeat(800_000)), material("b".repeat(800_000))])),
    { code: "pages.body_too_large", text_key: "pages.error.materials-too-large" });
  await assert.rejects(f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId },
    generationInput(9282, [material("文".repeat(1_499_990))])), { code: "pages.body_too_large" });
  assert.equal(allGenerations(f.store).length, 0, "nothing of a refused generation is recorded");
  assert.equal(f.dispatches(), 0, "and the model is never asked");
});

test("RAC-2289 a failed request with a long stored snapshot is taken over and generates from that snapshot", async t => {
  const f = await fixture(t);
  // A failed attempt keeps its snapshot: beginGeneration reuses it for the same request_id and request_hash, and the prompt is built from it.
  const long = material("\"".repeat(100_000) + "😀".repeat(50_000));
  const record = { request_id: "rac-2289-failed", request_hash: "rac-2289", project_id: "project", status: "running" as const, document_id: null,
    error: null, updated_at: new Date().toISOString(), title: "材料整理", instructions: "按要求整理。", inputs: [long] };
  f.store.failGeneration(f.store.beginGeneration(record), "模型端口拒绝");
  await f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId },
    { request_id: record.request_id, request_hash: record.request_hash, title: "材料整理", instructions: "按要求整理。", inputs: [material("短材料")] });
  assert.equal(f.dispatches(), 1, "the model is asked once");
  assert.equal(f.prompts[0]!.data, record.instructions);
  assert.deepEqual(f.prompts[0]!.materials, { source: "pages.generate-from-materials", title: record.title, inputs: [long] });
  assert.ok(promptCallData(f.prompts[0]!).text.includes(JSON.stringify([long])), "with the stored snapshot, whole");
  assert.equal(f.store.generation(record.request_id)!.status, "completed");
});

test("RAC-2289 a completed request still replays without a prompt, even when the retry carries long materials", async t => {
  const f = await fixture(t);
  const first = await f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId }, generationInput(2289, [material("短材料")])) as { document: { id: string }; replayed: boolean };
  assert.equal(first.replayed, false);
  const stored = f.store.generation("rac-2289");
  const replay = await f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId },
    generationInput(2289, [material("\"".repeat(100_000))])) as { document: { id: string }; replayed: boolean };
  assert.equal(replay.replayed, true, "the completed generation is replayed");
  assert.equal(replay.document.id, first.document.id, "with its document, not a new one");
  assert.equal(f.dispatches(), 1, "and no prompt is sent for the replay");
  assert.deepEqual(f.store.generation("rac-2289"), stored, "the completed record is unchanged");
});

test("RAC-2288 ordinary materials still generate the document", async t => {
  const f = await fixture(t);
  const inputs = [{ ...material("甲".repeat(3_000)), entry_id: "entry-a", item_id: "item-a" }, { ...material("乙".repeat(3_000)), entry_id: "entry-b", item_id: "item-b" }];
  const made = await f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId }, generationInput(2288, inputs)) as { document: { title: string } };
  assert.equal(made.document.title, "材料整理");
  assert.equal(f.store.generation("rac-2288")!.status, "completed");
});

test("RAC-2405 a completed generation replays without checking the materials the retry carries", async t => {
  const f = await fixture(t);
  // A completed record, written the way the store writes one; a prompt for it would carry its own snapshot, but a replay carries none.
  // The replay sends no prompt, so neither the stored snapshot nor the retry's materials are checked on the way to the stored document.
  const record = { request_id: "rac-2405-done", request_hash: "rac-2405", project_id: "project", status: "running" as const,
    document_id: null, error: null, updated_at: new Date().toISOString(), title: "材料整理", instructions: "按要求整理。", inputs: [material("\"".repeat(100_000))] };
  const document = f.store.completeGeneration(f.store.beginGeneration(record), { type: "doc", content: [] });
  const stored = f.store.generation(record.request_id);
  const replay = await f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId },
    { request_id: record.request_id, request_hash: record.request_hash, title: "材料整理", instructions: "按要求整理。", inputs: [material("短材料")] }) as { document: { id: string }; replayed: boolean };
  assert.equal(replay.replayed, true, "the completed generation is replayed");
  assert.equal(replay.document.id, document.id, "with its own document");
  assert.equal(f.dispatches(), 0, "no prompt is sent for a replay");
  assert.deepEqual(f.store.generation(record.request_id), stored, "and the completed record is unchanged");
});

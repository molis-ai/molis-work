import { readMaterialUploads } from "../apps/local-host/dist/material-documents.js";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionService } from "@molis-ai/molis-work-kernel";
import { ActionError, type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PagesGenerationRecord, PagesInputSnapshot } from "@molis-ai/molis-work-plugin-pages/contract";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { createInboxActionHandlers, inboxActions, INBOX_ACTIONS, INBOX_ACTION_PERMISSIONS, type InboxActionEntry, type InboxPagesInput } from "@molis-ai/molis-work-plugin-inbox";
import { createInboxPagesHandlers, inboxPagesRequestHash, recheckFeedSource } from "@molis-ai/molis-work-plugin-inbox";
import { createPagesActionHandlers, ownPagesStores, pagesActions, preparePagesImport, PAGES_ACTIONS } from "@molis-ai/molis-work-plugin-pages";
import { createFeedInboxHandlers, feedInboxActions } from "@molis-ai/molis-work-plugin-feed";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host";
import { createLocalFeedApplication } from "./fixtures/feed-library.js";
import { openPagesStore } from "./fixtures/plugin-home-stores.js";
import { createHomeOfferHandlers, homeOfferActions, type HomeActionOffers, type HomeOfferExecutionInput } from "../apps/local-host/dist/home-offer-actions.js";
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
  const entry: InboxActionEntry = { entry_id: "entry", entry_key: attentionEntryKey({ owner_plugin_uuid: feedId, entry_id: "entry" }), owner_plugin_uuid: feedId, project_id: "board", subject_type: "feed_item", subject_id: "item",
    reason: "manual", status: "open", revision: 1, incarnation: "incarnation-1", detail: {}, created_at: "2026-09-26T00:00:00Z", updated_at: "2026-09-26T00:00:00Z", completed_at: null };
  const material: PagesInputSnapshot = { entry_id: entry.entry_key, item_id: "item", revision: 3, title: "原观察", body: "仅为作者自述，效果尚未复现。",
    url: "https://example.com/observation", source_label: "来源", captured_at: "initial", provenance: [{ scope: "summary" }] };
  let beforeRequest = async (guard?: () => Promise<void>) => { await guard?.(); };
  let beforeRead = async () => {};
  const caller: ActionCallContext = { actor_id: "owner", project_id: "project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: [...INBOX_ACTION_PERMISSIONS, "home:read", ...real ? ["feed:read"] : []],
    validate_permissions() { if (!permitted) throw new ActionError("actions.forbidden", "权限已撤销"); } };
  actions.registerProvider({ provider: { provider_id: pagesId, kind: "plugin", title: "Pages", project_id: "project" }, definitions: PAGES_ACTIONS,
    handlers: createPagesActionHandlers({ prepareImport: async (files, caller) => preparePagesImport(await readMaterialUploads(files.map(file => ({ file_name: file.name, data_base64: file.data })), { signal: caller.signal })),
      ...ownPagesStores(run => run(store)), modelAvailability: () => ({ available: true }),
      async complete(_prompt, options) { await beforeRequest(options.beforeDispatch); dispatches++; return { text: "有边界的整理。[材料 1]", validateResult: () => {} }; } }) });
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
      if (!authorized) throw new ActionError("actions.source_unavailable", "来源已断开");
      // As Inbox's own reader: a handled entry is not offered as material.
      if (entry.status !== "open" && entry.status !== "in_progress") throw new ActionError("actions.subject_unavailable", "事项已不在待处理列表中");
      return { ...structuredClone(material), captured_at: String(++clock) }; },
    async recheckSource(id, current) { await current.validate_permissions?.(["inbox:read"]); assert.equal(id, entry.entry_key);
      await beforeRead();
      // With a real Feed, the recheck is Inbox's own, through Feed's own material action; otherwise only the source's answer is played.
      if (real) return await recheckFeedSource(item_id => actions.invoke(current, { ...feedInboxActions.material, provider_id: feedId }, { item_id }), real.item_id);
      if (!authorized) throw new ActionError("actions.source_unavailable", "来源已断开"); },
  });
  // Inbox's generation reads the material again through Feed's `feed.items.material`, a required action. Without a real Feed, Feed only has
  // to be there: the material itself comes from `readMaterial` above.
  const material_handler = real
    ? createFeedInboxHandlers(real.feed, DEMO_PROJECT_ID, { hydrate: found => ({ ...found, body: "the body" }), authorize: async () => authorized ? { authorized: true } : { authorized: false, reason: "连接已断开" } })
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
    dispatches: () => dispatches, setAuthorized(value: boolean) { authorized = value; }, revoke() { permitted = false; },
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
  const pending = f.execute(offer), rejected = assert.rejects(pending);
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
  const pending = f.execute(offer), rejected = assert.rejects(pending);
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
  await assert.rejects(f.execute(offer));
  assert.deepEqual(f.notices, [{ keys: [f.entry.entry_key], statuses: ["failed"] }]);
  f.beforeRequest(async guard => { await guard?.(); });
  await f.execute(offer);
  assert.deepEqual(f.notices, [
    { keys: [f.entry.entry_key], statuses: ["failed"] }, { keys: [f.entry.entry_key], statuses: ["completed"] },
  ]);
});

// T-252: the whole limit on the materials one generation adopts counts characters, as the action's schemas and the model port do,
// not UTF-16 units: an emoji is one character and two units.
test("RAC-2280 materials of 120000 UTF-16 units but 60000 characters (all emoji) are accepted", async t => {
  const f = await fixture(t);
  const body = "😀".repeat(60_000);
  assert.equal(body.length, 120_000, "2 units a character: the old unit-counted check refused this");
  const made = await f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId },
    { request_id: "rac-2280-materials", request_hash: "rac-2280", title: "材料整理", instructions: "按要求整理。",
      inputs: [{ entry_id: "entry-1", item_id: "item-1", revision: 1, title: "材料 1", body, url: null, source_label: "来源", captured_at: "initial", provenance: [] }] }) as { document: { title: string } };
  assert.equal(made.document.title, "材料整理", "the generation ran and saved its document");
  assert.equal(f.store.generation("rac-2280-materials")!.inputs[0]!.body.length, 120_000, "and kept the material as it came");
});

test("RAC-2281 materials of 100001 characters are refused, and exactly 100000 are accepted", async t => {
  const f = await fixture(t);
  const materials = (body: string) => ({ request_id: `rac-2281-${body.length}`, request_hash: "rac-2281", title: "材料整理", instructions: "按要求整理。",
    inputs: [{ entry_id: "entry-1", item_id: "item-1", revision: 1, title: "材料 1", body, url: null, source_label: "来源", captured_at: "initial", provenance: [] }] });
  await assert.rejects(f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId }, materials("a".repeat(100_001))),
    { code: "pages.invalid", message: /材料过长/ }, "one character over the limit is refused");
  const made = await f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId }, materials("a".repeat(100_000))) as { document: { title: string } };
  assert.equal(made.document.title, "材料整理", "exactly the limit is accepted");
  // Exactly 100,000 characters of two-unit characters: 200,000 units, so the middle band is counted, and the count is at the limit.
  const twoUnits = await f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId }, materials("😀".repeat(100_000))) as { document: { title: string } };
  assert.equal(twoUnits.document.title, "材料整理", "exactly 100000 two-unit characters are accepted");
});

test("RAC-2282 materials over 200000 UTF-16 units are refused before any character count of them", async t => {
  const f = await fixture(t);
  const body = "a".repeat(200_001);
  await assert.rejects(f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId },
    { request_id: "rac-2282-materials", request_hash: "rac-2282", title: "材料整理", instructions: "按要求整理。",
      inputs: [{ entry_id: "entry-1", item_id: "item-1", revision: 1, title: "材料 1", body, url: null, source_label: "来源", captured_at: "initial", provenance: [] }] }),
    { code: "pages.invalid", message: /材料过长/ });
  assert.equal(allGenerations(f.store).length, 0, "nothing of a refused generation is recorded");
});

// T-254: what the model port measures is the whole prompt, in characters. The materials' JSON sits inside it, so its length is
// checked here, before the request is taken and a generation record is written (the Host's own refusal used to come one step late).
const material = (body: string) => ({ entry_id: "entry-1", item_id: "item-1", revision: 1, title: "材料 1", body, url: null,
  source_label: "来源", captured_at: "initial", provenance: [] });
const generationInput = (g: number, inputs: ReturnType<typeof material>[]) => ({ request_id: `rac-${g}`, request_hash: `rac-${g}`,
  title: "材料整理", instructions: "按要求整理。", inputs });

test("RAC-2285 materials whose JSON exceeds the prompt budget are refused before the request is taken, and nothing is recorded", async t => {
  const f = await fixture(t), body = "\"".repeat(100_000), json = JSON.stringify([material(body)]);
  assert.ok(json.length > 175_700 && json.length < 351_400, "each quote costs two characters in JSON: inside the band that is counted");
  await assert.rejects(f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId }, generationInput(2285, [material(body)])),
    { code: "pages.invalid", message: /材料过长/ });
  assert.equal(allGenerations(f.store).length, 0, "nothing of a refused generation is recorded");
  assert.equal(f.dispatches(), 0, "and the model is never asked");
});

test("RAC-2286 exactly the prompt budget of materials JSON is accepted and one more character is refused", async t => {
  const f = await fixture(t), overhead = JSON.stringify([material("")]).length;
  // The bodies are held to 100,000 characters by the check above this one: reach the JSON budget with quotes, two characters each in JSON.
  const body = (quotes: number) => "\"".repeat(quotes) + "a".repeat(100_000 - quotes);
  const quotes = 175_700 - overhead - 100_000;
  assert.equal(JSON.stringify([material(body(quotes))]).length, 175_700, "the materials JSON is exactly the budget");
  const made = await f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId }, generationInput(2286, [material(body(quotes))])) as { document: { title: string } };
  assert.equal(made.document.title, "材料整理", "exactly the budget is accepted");
  assert.equal(f.store.generation("rac-2286")!.status, "completed");
  assert.equal(JSON.stringify([material(body(quotes + 1))]).length, 175_701, "one more quote is one more JSON character");
  await assert.rejects(f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId },
    { ...generationInput(2286, [material(body(quotes + 1))]), request_id: "rac-2286-over", request_hash: "rac-2286-over" }),
    { code: "pages.invalid", message: /材料过长/ }, "one character over the budget is refused");
  assert.equal(allGenerations(f.store).length, 1, "and the refused one leaves no record");
});

test("RAC-2287 materials JSON over the budget in units but under it in characters (all emoji) is accepted", async t => {
  const f = await fixture(t), body = "😀".repeat(100_000), json = JSON.stringify([material(body)]);
  assert.ok(json.length > 175_700, "units alone would refuse it");
  assert.ok([...json].length < 175_700, "its characters are under the budget");
  const made = await f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId }, generationInput(2287, [material(body)])) as { document: { title: string } };
  assert.equal(made.document.title, "材料整理", "the generation ran, counted in characters as the Host counts");
});

test("RAC-2289 a failed request whose stored snapshot is over the JSON budget is refused before it is taken over, and its record is not rewritten", async t => {
  const f = await fixture(t);
  // A failed attempt keeps its snapshot: beginGeneration reuses it for the same request_id and request_hash, and the prompt is built from
  // that snapshot, not from the shorter materials this retry carries.
  const record = { request_id: "rac-2289-failed", request_hash: "rac-2289", project_id: "project", status: "running" as const, document_id: null,
    error: null, updated_at: new Date().toISOString(), title: "材料整理", instructions: "按要求整理。", inputs: [material("\"".repeat(100_000))] };
  f.store.failGeneration(f.store.beginGeneration(record), "模型端口拒绝");
  const before = f.store.generation(record.request_id);
  assert.ok(JSON.stringify(before!.inputs).length > 175_700, "the stored snapshot alone is over the budget");
  await assert.rejects(f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId },
    { request_id: record.request_id, request_hash: record.request_hash, title: "材料整理", instructions: "按要求整理。", inputs: [material("短材料")] }),
    { code: "pages.invalid", message: /材料过长/ }, "refused before the request is taken over");
  assert.deepEqual(f.store.generation(record.request_id), before, "the earlier failed record is as it was");
  assert.equal(f.dispatches(), 0, "the model is never asked");
  assert.equal(f.store.list().length, 0, "and no document is written");
});

test("RAC-2289 a completed request still replays without a prompt, even when the retry carries materials over the budget", async t => {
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

test("RAC-2288 ordinary materials well under the budget still generate the document", async t => {
  const f = await fixture(t);
  const inputs = [{ ...material("甲".repeat(3_000)), entry_id: "entry-a", item_id: "item-a" }, { ...material("乙".repeat(3_000)), entry_id: "entry-b", item_id: "item-b" }];
  const made = await f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId }, generationInput(2288, inputs)) as { document: { title: string } };
  assert.equal(made.document.title, "材料整理");
  assert.equal(f.store.generation("rac-2288")!.status, "completed");
});

// T-274: the budget in characters, at the boundary, on materials that hold two-unit characters: 175,700 code points pass even
// though their UTF-16 units are over the budget, and one more code point is refused. 175_700 is the value of the file-internal
// PAGES_MATERIALS_JSON_MAX_CHARS (plugins/native/pages/src/actions.ts:38), written here because the constant is not exported.
test("RAC-2405 materials JSON at the code-point budget with two-unit characters is accepted, and one more code point is refused", async t => {
  const f = await fixture(t), overhead = JSON.stringify([material("")]).length;
  // A 100,000-character body (the limit the action checks first): mostly `"` (two JSON characters each) and `😀` (two UTF-16 units, one code point).
  const body = (quotes: number) => "\"".repeat(quotes) + "😀".repeat(1_000) + "a".repeat(100_000 - quotes - 1_000);
  const quotes = 175_700 - overhead - 100_000;
  const exact = [material(body(quotes))], over = [material(body(quotes + 1))];
  const json = JSON.stringify(exact);
  assert.equal([...json].length, 175_700, "exactly the budget in code points");
  assert.ok(json.length > 175_700, "and its UTF-16 units are over the budget");
  const made = await f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId }, generationInput(2405, exact)) as { document: { title: string } };
  assert.equal(made.document.title, "材料整理", "the boundary in code points is accepted");
  assert.equal([...JSON.stringify(over)].length, 175_701, "one more quote is one more code point");
  await assert.rejects(f.actions.invoke(f.caller, { ...pagesActions.generate, provider_id: pagesId },
    { ...generationInput(2405, over), request_id: "rac-2405-over", request_hash: "rac-2405-over" }),
    { code: "pages.invalid", message: /材料过长/ }, "one code point over the budget is refused");
  assert.equal(allGenerations(f.store).length, 1, "the refused one leaves no record");
});

test("RAC-2405 a completed generation replays without checking the materials the retry carries", async t => {
  const f = await fixture(t);
  // A completed record, written the way the store writes one; a prompt for it would carry its own snapshot, but a replay carries none.
  // Its stored snapshot is over the JSON budget, as a record completed before the budget existed could be: the replay sends no prompt,
  // so neither that snapshot nor the retry's materials may be length-checked on the way to the stored document.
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

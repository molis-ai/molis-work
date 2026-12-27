import assert from "node:assert/strict";
import test from "node:test";
import { isDirectoryListSource } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { installTextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { createFeedContentHandlers, feedManifest, type FeedSourceRecord } from "@molis-ai/molis-work-plugin-feed";
import { feedDirectoryListAction } from "../plugins/native/feed/dist/content-actions.js";
import { createDemoFeedApplication } from "./fixtures/feed-assembly.js";

test("Feed lists the five newest active articles per source, in source order, and counts only offered rows", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en"), shippedPagePack("feed", "en")] }));
  const home = mkdtempSync(join(tmpdir(), "feed-directory-")), file = join(home, "board.db");
  seedDemoBoard(file);
  const db = new LocalProjectDatabase(file);
  t.after(() => { db.close(); rmSync(home, { recursive: true, force: true }); });
  const feed = createDemoFeedApplication(db.db), project_id = DEMO_PROJECT_ID;
  const at = (day: number) => "2026-12-" + String(day).padStart(2, "0") + "T12:00:00Z";
  const addSource = (name: string, day: number) => feed.sources.upsert({
    project_id, source_id: "source-" + name, name, kind: "workflow", sync_kind: "manual", definition_id: null, origin: "molis_work",
    description: "", config: {}, schedule: { mode: "manual" }, enabled: true, status: "active", account_label: null, credential_ref: null,
    last_sync_at: null, last_error_code: null, last_outcome: null, imported_at: at(day), updated_at: at(day), item_count: 0, cursor: null,
  });
  const alpha = addSource("Alpha", 1), zulu = addSource("Zulu", 3);
  addSource("Empty", 2);
  const add = (source: FeedSourceRecord, day: number, title: string) => feed.ingestItem({ source, externalId: String(day), title,
    summary: "", occurredAt: at(day), sourceUpdatedAt: at(day), attention: false }).item.item_id;
  const ids = new Map([3, 6, 4, 1, 5, 2].map(day => [day, add(zulu, day, "News " + day)]));
  feed.setDisposition(project_id, add(zulu, 7, "Archived"), "archived");
  const untitled = add(alpha, 8, "");
  const handlers = createFeedContentHandlers(feed, project_id, () => assert.fail("The directory needs no article body"));
  const id = feedManifest.plugin_uuid, provider = { provider_id: id, plugin_id: id, kind: "plugin" as const, title: feedManifest.name };
  const source = feedManifest.actions!.find(entry => isDirectoryListSource(entry.action))!;
  const handler = handlers.find(entry => entry.capability_id === source.capability_id)!;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id, audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: source.action.permissions },
    plugins: [{ id, actions: [{ ...source, provider, availability: { available: true } }],
    invoke: (_reference, input, caller) => handler.handle({ ...caller, beforeEffect: async () => {} }, input) }],
  });
  const list = (limit: number) => boundActions.invoke(feedDirectoryListAction, { limit });
  const first = { title: "Zulu", rows: [6, 5, 4, 3, 2].map(day => ({ id: ids.get(day), title: "News " + day })) };
  const { tools, ...sample } = await list(10);
  assert.deepEqual(tools?.add, { target: "view", id: "all", panel: "choose", label: { key: "feed.ui.add-source" } });
  assert.deepEqual(tools?.filters?.map(field => [field.id, field.choices[0]?.value]),
    [["status", "all"], ["source", "all"], ["time", "all"], ["order", "newest"]]);
  assert.deepEqual(sample, { sections: [first, { title: "Alpha", rows: [{ id: untitled, title: "Untitled message" }] }], more: 0 });
  assert.deepEqual(await list(5), { sections: [first], more: 1, tools });
  const query = (search: string, filters: { id: string; value: string }[] = [], limit = 10) =>
    boundActions.invoke(feedDirectoryListAction, { search, filters, limit });
  const oldest = { id: ids.get(1), title: "News 1" };
  assert.deepEqual((await query("nEws 1")).sections, [{ title: "Zulu", rows: [oldest] }]);
  assert.deepEqual(await query("zulu", [{ id: "order", value: "oldest" }], 1),
    { sections: [{ title: "Zulu", rows: [oldest] }], more: 5, tools });
  assert.deepEqual((await query("News", [{ id: "source", value: alpha.source_id }])).sections, []);
  feed.markRead(project_id, ids.get(1)!);
  assert.deepEqual((await query("News 1", [{ id: "status", value: "unread" }])).sections, []);
  const reading = await boundActions.invoke(feedDirectoryListAction, { limit: 10, opened: ids.get(1)!,
    search: "News 1", filters: [{ id: "status", value: "unread" }] });
  assert.deepEqual(reading.sections, [{ title: "Zulu", rows: [{ ...oldest, retained: true }] }]);
  feed.setDisposition(project_id, ids.get(1)!, "saved");
  assert.deepEqual((await query("", [{ id: "status", value: "saved" }])).sections, [{ title: "Zulu", rows: [oldest] }]);

  await t.test("retiring a source preserves only the history the person kept, in Other", async () => {
    const kept = addSource("Archive", 9), removed = addSource("Discard", 9);
    const saved = add(kept, 9, "Invoice copy"), second = add(kept, 8, "Invoice draft");
    feed.setDisposition(project_id, saved, "saved");
    feed.setDisposition(project_id, add(kept, 7, "Invoice rejected"), "archived");
    add(removed, 9, "Invoice removed");
    feed.sources.retire(project_id, kept.source_id, "retain_history");
    feed.sources.retire(project_id, removed.source_id, "delete_local_history");
    const other = { key: "feed.ui.other-sources" };
    const copy = { id: saved, title: "Invoice copy" }, draft = { id: second, title: "Invoice draft" };
    const all = await query("Invoice");
    assert.deepEqual(all.sections, [{ title_text: other, rows: [copy, draft] }]);
    const choices = all.tools?.filters?.find(field => field.id === "source")?.choices;
    assert.deepEqual(choices?.at(-1), { value: "other", label: other });
    assert.ok(!choices?.some(choice => choice.value === kept.source_id || choice.value === removed.source_id));
    const filters = [{ id: "source", value: "other" }];
    const clipped = await query("", filters, 1);
    assert.equal(clipped.more, 1);
    assert.deepEqual(clipped.sections, [{ title_text: other, rows: [copy] }]);
    assert.deepEqual((await query("Invoice", [{ id: "status", value: "saved" }])).sections,
      [{ title_text: other, rows: [copy] }]);
    feed.markRead(project_id, saved);
    assert.deepEqual((await query("", [...filters, { id: "status", value: "unread" }])).sections,
      [{ title_text: other, rows: [draft] }]);
    assert.deepEqual((await query("Invoice", [{ id: "source", value: alpha.source_id }])).sections, []);

    // The live source and the two retained articles share the workbench's 60-row limit.
    const live = addSource("Receipts", 10);
    for (let i = 0; i < 59; i++) feed.ingestItem({ source: live, externalId: "receipt-" + i,
      title: "Invoice " + i, summary: "", occurredAt: at(10), sourceUpdatedAt: at(10), attention: false });
    const page = await query("Invoice", [], 60);
    assert.equal(page.more, 1);
    assert.equal(new Set(page.sections.flatMap(section => section.rows.map(row => row.id))).size, 60);
    assert.deepEqual(page.sections.at(-1), { title_text: other, rows: [copy] });
  });

  for (const crossSource of [false, true]) {
    await t.test(`a new article in ${crossSource ? "an earlier" : "the same"} source keeps the last opened row without counting it as unread`, async () => {
      const search = crossSource ? "Bulletin" : "Dispatch", day = crossSource ? 13 : 10;
      const last = add(crossSource ? alpha : zulu, day, search + " 1");
      const first = add(zulu, day + 1, search + " 2");
      const unread = (opened?: string) => boundActions.invoke(feedDirectoryListAction, {
        search, limit: 2, filters: [{ id: "status", value: "unread" }], ...(opened && { opened }),
      });
      assert.deepEqual((await unread()).sections.flatMap(section => section.rows.map(row => row.id)), [first, last]);
      feed.markRead(project_id, last);
      assert.equal((await unread(last)).more, 0);
      const incoming = add(zulu, day + 2, search + " 3");
      const refreshed = await unread(last);
      const latest = { id: incoming, title: search + " 3" };
      const reading = { id: last, title: search + " 1", retained: true };
      assert.deepEqual(refreshed.sections, crossSource
        ? [{ title: "Zulu", rows: [latest] }, { title: "Alpha", rows: [reading] }]
        : [{ title: "Zulu", rows: [latest, reading] }]);
      assert.equal(refreshed.more, 1, "only the other unread article is outside the two available rows");
      const single = await boundActions.invoke(feedDirectoryListAction, {
        search, limit: 1, opened: last, filters: [{ id: "status", value: "unread" }],
      });
      assert.deepEqual(single.sections, [{ title: crossSource ? "Alpha" : "Zulu", rows: [reading] }]);
      assert.equal(single.more, 2);
      const narrowed = await boundActions.invoke(feedDirectoryListAction, {
        search: search + " 3", limit: 1, opened: last, filters: [{ id: "status", value: "unread" }],
      });
      assert.deepEqual(narrowed.sections, [{ title: "Zulu", rows: [latest] }]);
      assert.equal(narrowed.more, 0, "the current article cannot bypass the other filters");
      const left = await unread();
      assert.deepEqual(left.sections, [{ title: "Zulu", rows: [latest, { id: first, title: search + " 2" }] }]);
      assert.equal(left.more, 0);
      feed.setDisposition(project_id, last, "archived");
      assert.deepEqual(await unread(last), left, "an archived article can no longer be retained");
    });
  }
});

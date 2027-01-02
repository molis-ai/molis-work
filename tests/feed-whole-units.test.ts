import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { type ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SourcePullMaterial, SourcePullRequest } from "@molis-ai/molis-work-contracts/platform/plugin-source-pull";
import { DEMO_PROJECT_ID, LocalProjectDatabase, seedDemoBoard } from "@molis-ai/molis-work-app-local-host/testing";
import { createFeedContentHandlers, FEED_PLUGIN_ID, feedContentActions, feedManifest } from "@molis-ai/molis-work-plugin-feed";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { FEED_ACTION_PERMISSIONS } from "./fixtures/feed-permissions.js";
import { createLocalFeedApplication, createLocalFeedSourceService, listTestFeedSourceCatalog } from "./fixtures/feed-library.js";
import { withMaterials, completedSourcePull, createTestSourcePull } from "./fixtures/source-pull.js";

// BL-975: titles and source material previews are stored whole. Feed's summaries (hand-in 240, synced 320,
// error 400) are cut at whole characters. A 🟢 (two UTF-16 units) on the boundary is kept whole or dropped whole;
// nothing saved or read back carries half of it (SQLite would store the lone half as U+FFFD).
const GREEN = "🟢";
const whole = (text: string, label: string) => {
  assert.ok(text.isWellFormed(), `${label} has no lone half of a character`);
  assert.ok(!text.includes("�"), `${label} was not stored with a replacement for half a character`);
};

test("BL-975 hand-in capture: the title is stored whole; a 🟢 across the summary preview limit is dropped whole, one inside is kept", async t => {
  const home = await mkdtemp(join(tmpdir(), "feed-whole-units-"));
  const dbPath = join(home, "project.sqlite");
  seedDemoBoard(dbPath, "a");
  const store = new LocalProjectDatabase(dbPath);
  t.after(async () => { store.close(); await rm(home, { recursive: true, force: true }); });
  const feed = createLocalFeedApplication(store.db);
  const handler = createFeedContentHandlers(feed, "a", async item => item)
    .find(binding => binding.capability_id === feedContentActions.receive.capability_id)!;
  const permissions = [...new Set([...Object.values(feedContentActions).flatMap(definition => definition.action.permissions), ...FEED_ACTION_PERMISSIONS])];
  const caller: ActionCallContext = { actor_id: "owner", project_id: "a", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions };
  const declared = feedManifest.actions!.find(entry => entry.capability_id === feedContentActions.receive.capability_id)!;
  const { boundActions: person } = createIsolatedPluginHarness({
    defaultCaller: caller,
    plugins: [{
      id: FEED_PLUGIN_ID,
      actions: [{ ...declared, provider: { provider_id: FEED_PLUGIN_ID, plugin_id: FEED_PLUGIN_ID, kind: "plugin", title: feedManifest.name, project_id: "a" }, availability: { available: true } }],
      invoke: (_reference, input, who) => handler.handle({ ...who, beforeEffect: async () => {} }, input),
    }],
  });
  const stored = (id: string) => feed.getFeedItem("a", id);

  const across = await person.invoke(feedContentActions.receive, { request_id: "bl975-across", title: `${"a".repeat(299)}${GREEN}z`, body: `${"b".repeat(239)}${GREEN}tail` });
  const acrossItem = stored(across.subject.id);
  assert.equal(acrossItem.title, `${"a".repeat(299)}${GREEN}z`, "the title is stored as handed over");
  assert.equal(across.title, acrossItem.title, "the action answers with the title it saved");
  assert.equal(acrossItem.summary, "b".repeat(239), "the 🟢 that would end at unit 241 is dropped whole");
  whole(acrossItem.title, "title"); whole(acrossItem.summary, "summary");

  const inside = await person.invoke(feedContentActions.receive, { request_id: "bl975-inside", title: `${"a".repeat(298)}${GREEN}z`, body: `${"b".repeat(238)}${GREEN}tail` });
  const insideItem = stored(inside.subject.id);
  assert.equal(insideItem.title, `${"a".repeat(298)}${GREEN}z`);
  assert.equal(insideItem.summary, `${"b".repeat(238)}${GREEN}`, "a 🟢 that ends on unit 240 is kept whole");

  const plain = await person.invoke(feedContentActions.receive, { request_id: "bl975-plain", title: "  普通标题  ", body: "一条  普通的\n消息" });
  const plainItem = stored(plain.subject.id);
  assert.equal(plainItem.title, "普通标题");
  assert.equal(plainItem.summary, "一条 普通的 消息");
  assert.equal(plainItem.body, "一条  普通的\n消息", "the body is kept as given");
});

test("BL-975 source sync: title and material preview stay whole, the summary keeps whole characters at 320 units and the preview never becomes the body", async () => {
  const directory = mkdtempSync(join(tmpdir(), "feed-whole-units-sync-"));
  try {
    const databasePath = join(directory, "molis-work.sqlite");
    seedDemoBoard(databasePath);
    const store = new LocalProjectDatabase(databasePath);
    try {
      const material = (request: SourcePullRequest, n: number, title: string, preview: string): SourcePullMaterial => ({
        id: `material:bl975-${n}`, candidate_id: `candidate:bl975-${n}`, canonical_url: `https://example.com/bl975-${n}`,
        title, source_name: "Example", preview, content_ref: `molis-work-evidence/sha256/${String(n).repeat(64)}`,
        content_hash: `sha256:${String(n).repeat(64)}`, content_type: "text/plain", character_count: preview.length,
        captured_at: `2026-11-21T08:0${n}:00.000Z`, content_available: true,
        provenance: { operationId: request.operation_id, providerId: "rss", providerVersion: "1.0.0", bindingRevision: 1,
          retrievedAt: "2026-11-21T08:00:00.000Z", matchedLaneIds: ["intent:exact"], rankProfile: "feed-v1", transportProfileFingerprint: `sha256:${"b".repeat(64)}` },
      });
      const acrossPreview = `${"p".repeat(319)}${GREEN}${"q".repeat(1_278)}${GREEN}`;
      const insidePreview = `${"p".repeat(318)}${GREEN}${"q".repeat(1_278)}${GREEN}x`;
      const service = createLocalFeedSourceService(store.db, DEMO_PROJECT_ID, () => {
        const client = createTestSourcePull();
        return withMaterials(client, (request, options) => completedSourcePull(client, request, options, [
          material(request, 1, `${"t".repeat(299)}${GREEN}`, acrossPreview),
          material(request, 2, `${"t".repeat(298)}${GREEN}x`, insidePreview),
          material(request, 3, "普通标题", "普通 的\n预览"),
        ]));
      });
      const source = (await service.register({ kind: "configured", integration_id: "custom-rss", preset_id: listTestFeedSourceCatalog()[0]!.id, values: {} })).source;
      assert.equal((await service.sync(source.source_id, { idempotencyKey: "bl975-sync-0001" })).created, 3);
      const items = createLocalFeedApplication(store.db).snapshot(DEMO_PROJECT_ID).feed_items;
      const read = (url: string, preview: string) => {
        const item = createLocalFeedApplication(store.db).getFeedItem(DEMO_PROJECT_ID, items.find(row => row.url === url)!.item_id);
        assert.equal(item.body, null, "a preview must not shadow the retained article on read");
        assert.deepEqual(item.materials.map(material => material.preview), [preview]);
        whole(item.materials[0]!.preview, "material preview");
        return item;
      };

      const across = read("https://example.com/bl975-1", acrossPreview);
      assert.equal(across.title, `${"t".repeat(299)}${GREEN}`);
      assert.equal(across.summary, "p".repeat(319));
      assert.equal(across.body, null);
      assert.equal(across.materials[0]!.preview, acrossPreview);
      for (const [label, text] of [["title", across.title], ["summary", across.summary], ["preview", across.materials[0]!.preview]] as const) whole(text, label);

      const inside = read("https://example.com/bl975-2", insidePreview);
      assert.equal(inside.title, `${"t".repeat(298)}${GREEN}x`);
      assert.equal(inside.summary, `${"p".repeat(318)}${GREEN}`);
      assert.equal(inside.body, null);
      assert.equal(inside.materials[0]!.preview, insidePreview);

      const plain = read("https://example.com/bl975-3", "普通 的\n预览");
      assert.equal(plain.title, "普通标题");
      assert.equal(plain.summary, "普通 的 预览");
      assert.equal(plain.body, null);
      assert.equal(plain.materials[0]!.preview, "普通 的\n预览");
    } finally {
      store.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});


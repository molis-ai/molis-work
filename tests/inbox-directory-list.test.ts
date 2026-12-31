import assert from "node:assert/strict";
import test from "node:test";
import { isDirectoryListSource } from "@molis-ai/molis-work-contracts/platform/workbench-directory";
import { LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { createIsolatedPluginHarness } from "@molis-ai/molis-work-test-kit";
import { installTextForTest, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { shippedPagePack } from "./fixtures/page-text-packs.js";
import type { PluginStartContext } from "@molis-ai/molis-work-contracts/platform/plugin";
import { createInboxPlugin, inboxManifest } from "@molis-ai/molis-work-plugin-inbox";
import { inboxDirectoryListAction } from "../plugins/native/inbox/dist/content-actions.js";
import { FEED_PLUGIN_ID } from "../plugins/native/inbox/dist/identity.js";

test("Inbox names open and in-progress entries across pages in time order, without priority or activity marks", async t => {
  t.after(installTextForTest({ locale: "en", packs: [shippedPagePack("workbench", "en"), shippedPagePack("inbox", "en")] }));
  const entry = (entry_id: string, status: string, day: number, subject_type = "feed_item") => ({
    owner_plugin_uuid: FEED_PLUGIN_ID, entry_id, subject_type, subject_id: "object-" + entry_id, status,
    reason: subject_type === "source_fault" ? "source_fault" : "manual", detail: {},
    updated_at: "2026-12-0" + day + "T10:00:00Z",
  });
  let unavailableOn: "first" | "middle" | "last" | undefined;
  const asked = new Set<boolean>();
  const attention = { listWaiting: ({ cursor, active = false }: { cursor: string | null; active?: boolean }) => {
    asked.add(active);
    const page = cursor ?? "first";
    const next_cursor = page === "first" ? "middle" : page === "middle" ? "last" : null;
    if (unavailableOn === page) return { items: [], unavailable: [FEED_PLUGIN_ID], next_cursor };
    if (page === "first") return { items: [entry("fault", "in_progress", 1, "source_fault"), entry("closed", "done", 5)], next_cursor };
    if (page === "middle") return { items: [entry("missing", "open", 2)], next_cursor };
    return { items: [entry("new", "open", 3), entry("hidden", "dismissed", 4)], next_cursor };
  } };
  const requested: string[][] = [];
  const directory = { async invoke({ capability_id }: { capability_id: string }, input: { item_ids?: string[]; source_ids?: string[] }) {
    assert.equal(capability_id, "feed.briefs.read");
    if (input.item_ids) {
      requested.push(input.item_ids);
      const names = [{ item_id: "object-new", title: "Morning mail", source_label: "Library", summary: "Secret summary" }, { item_id: "object-closed", title: "Afternoon mail", source_kind: "configured" },
        { item_id: "object-hidden", title: "Ignored news" }];
      return { items: names.filter(item => input.item_ids!.includes(item.item_id)), sources: [] };
    }
    assert.deepEqual(input.source_ids, ["object-fault"]);
    return { items: [], sources: [{ source_id: "object-fault", name: "Team news" }] };
  } };
  const plugin = await createInboxPlugin().start({ project_id: "project", services: { database: { journal: {} }, scenes: {}, judgments: {},
    attention, actions: { availability: () => ({ available: true }), directory } } } as unknown as PluginStartContext);
  const handlers = plugin.actions!;
  const id = inboxManifest.plugin_uuid, provider = { provider_id: id, plugin_id: id, kind: "plugin" as const, title: inboxManifest.name };
  const source = inboxManifest.actions!.find(entry => isDirectoryListSource(entry.action))!;
  const handler = handlers.find(entry => entry.capability_id === source.capability_id)!;
  const { boundActions } = createIsolatedPluginHarness({
    defaultCaller: { actor_id: LOCAL_PERSON_ACTOR_ID, project_id: "isolated-test-project", audience: "user", principal: { kind: "human", entry: "workbench" }, permissions: source.action.permissions },
    plugins: [{ id, actions: [{ ...source, provider, availability: { available: true } }],
    invoke: (_reference, input, caller) => handler.handle({ ...caller, beforeEffect: async () => {} }, input) }],
  });
  const list = (limit: number) => boundActions.invoke(inboxDirectoryListAction, { limit });
  const { tools, ...result } = await list(10);
  assert.deepEqual(requested, [["object-new", "object-missing"]]);
  assert.deepEqual([...asked], [true], "the open entries are asked for without those already handled");
  assert.equal(tools?.add?.target, "intake");
  assert.equal(tools?.add?.id, "inbox");
  assert.deepEqual(tools?.filters?.[0]?.choices.map(choice => choice.value), ["open", "done", "dismissed", "all"]);
  assert.deepEqual(result, { sections: [{ rows: [
    { id: FEED_PLUGIN_ID + ":new", title: "Morning mail" },
    { id: FEED_PLUGIN_ID + ":missing", title: "Original Feed item unavailable" },
    { id: FEED_PLUGIN_ID + ":fault", title: "Source “Team news” needs attention" },
  ] }], more: 0 });
  const filter = (value: string, search = "") =>
    boundActions.invoke(inboxDirectoryListAction, { limit: 10, search, filters: [{ id: "status", value }] });
  const done = { id: FEED_PLUGIN_ID + ":closed", title: "Afternoon mail" };
  assert.deepEqual((await filter("done")).sections, [{ rows: [done] }]);
  assert.deepEqual((await filter("done", uiText.text("inbox.ui.other-source"))).sections, [{ rows: [done] }]);
  assert.deepEqual((await filter("done", "configured")).sections, []);
  assert.deepEqual((await filter("dismissed")).sections, [{ rows: [{ id: FEED_PLUGIN_ID + ":hidden", title: "Ignored news" }] }]);
  assert.deepEqual((await filter("all", "MAIL")).sections, [{ rows: [done, { id: FEED_PLUGIN_ID + ":new", title: "Morning mail" }] }]);
  assert.deepEqual((await filter("open", "Afternoon")).sections, []);

  const morning = { id: FEED_PLUGIN_ID + ":new", title: "Morning mail" };
  assert.deepEqual((await filter("open", "library")).sections, [{ rows: [morning] }]);
  assert.deepEqual((await filter("open", "Added manually")).sections, [{ rows: [
    morning, { id: FEED_PLUGIN_ID + ":missing", title: "Original Feed item unavailable" },
  ] }]);
  assert.deepEqual((await filter("all", "Secret summary")).sections, []);

  await t.test("a missing first page cannot prove a search empty, and a retry recovers the match", async () => {
    unavailableOn = "first";
    await assert.rejects(filter("done", "Afternoon"), { code: "actions.service_unavailable" });
    const partial = await filter("all", "mail");
    assert.equal(partial.partial, true);
    assert.deepEqual(partial.sections, [{ rows: [morning] }]);
    unavailableOn = undefined;
    const recovered = await filter("all", "mail");
    assert.equal(recovered.partial, undefined);
    assert.deepEqual(recovered.sections, [{ rows: [done, morning] }]);
    assert.deepEqual((await filter("done", "Afternoon")).sections, [{ rows: [done] }]);
  });
  await t.test("a failed middle page leaves matches on both sides readable, without promising completeness", async () => {
    unavailableOn = "middle";
    const partial = await filter("all", "mail");
    assert.equal(partial.partial, true);
    assert.deepEqual(partial.sections, [{ rows: [done, morning] }]);
    unavailableOn = undefined;
    const complete = await filter("open", "unavailable");
    assert.equal(complete.partial, undefined);
    assert.deepEqual(complete.sections, [{ rows: [{ id: FEED_PLUGIN_ID + ":missing", title: "Original Feed item unavailable" }] }]);
  });
  await t.test("a missing last page also differs from a complete search with no matches", async () => {
    unavailableOn = "last";
    await assert.rejects(filter("dismissed", "news"), { code: "actions.service_unavailable" });
    unavailableOn = undefined;
    assert.deepEqual((await filter("dismissed", "Morning")).sections, []);
  });
});

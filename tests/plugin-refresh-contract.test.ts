import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { defineSearchEntriesAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_TABLE_SQL } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { manifestAdvisories, parsePluginManifest, parsePluginPackageManifest, type InvalidateTarget, type ManifestAdvisory, type PluginRefreshPolicy, type RefreshEvent, type UiPluginClientHost } from "@molis-ai/molis-work-plugin-sdk";
import { createTextReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { DECLARATION_PLUGIN_ID, declarationManifest } from "./fixtures/declaration-manifest.js";

// SLIM-20 / C-11. Adding either key to the public SDK type makes this constraint fail at compile time.
type MustBeAbsent<Keys extends never> = Keys;
export type InvalidationScopeComesFromTheCaller = MustBeAbsent<Extract<"plugin_uuid" | "partition_id", keyof InvalidateTarget>>;

// SLIM-20: both the subscription and its handler are required on the public refresh port.
type WithRefreshHandler<Args extends [handler: (event: RefreshEvent) => void | Promise<void>]> = Args;
export type RequiredRefreshRegistration = WithRefreshHandler<Parameters<UiPluginClientHost["onRefresh"]>>;

const kinds = [{ kind: "note", title: "Note", surface: "notes" }];
const indexNotes = defineSearchEntriesAction("notes.index", 1, kinds, "Notes", []);
const saveNote = {
  capability_id: "notes.save", version: 1, operation: "command",
  action: {
    kind: "operation", effect: "local_write", scope: "project", subject_kinds: ["note"], audiences: ["user"], permissions: [],
    title: "Save", description: "Save the note", input_schema: { type: "object" }, output_schema: { type: "object" },
  },
};
const view = { view_id: "notes", slot: "stage", title: "Notes" };
const contributions = [`${DECLARATION_PLUGIN_ID}.notes`];

test("SLIM-20 C1 parses refresh declarations on views and aggregate slices through the public SDK", () => {
  const refresh: PluginRefreshPolicy = {
    action: "notes.refresh", revalidate_on_visible: true, revalidate_on_focus: false, triggers: ["host.workspace.changed"],
  };
  const input = declarationManifest({
    permissions: ["notes:read", "notes:write"].map(permission => ({ permission, reason: "Store notes" })),
    databases: { partition: { version: 1, schema: OVERVIEW_TABLE_SQL, read_permission: "notes:read", write_permission: "notes:write" } },
    overview_projection: { kinds: ["task"], refresh },
    ui: { contributions, views: [{ ...view, refresh, keep_alive: true, deep_link_aliases: ["notebook", "recent-notes"] }] },
    home: { refresh }, mainline: { events_action: "notes.events", tasks_action: "notes.tasks", refresh },
    badges: { query_action: "notes.unread", refresh },
    search: { sources: [{ kinds, list_action: "notes.index", query_action: "notes.find", refresh }] },
    actions: [
      { ...indexNotes, action: { ...indexNotes.action, search_source: { kinds, refresh } } },
      { ...saveNote, action: { ...saveNote.action, invalidates: ["view:notes", "home", "search"] } },
    ],
  });
  assert.deepEqual(parsePluginManifest(input), input);
});

test("SLIM-20 C1 clamps only overflowing intervals and preserves the authored manifest and adjacent sources", () => {
  const ceiling = 2 ** 31 - 1;
  const oversized = Object.freeze({ interval_ms: ceiling + 123, action: "notes.refresh" });
  const capped = { interval_ms: ceiling, action: "notes.refresh" };
  const parsed = parsePluginManifest(declarationManifest({
    ui: { contributions, views: [{ ...view, refresh: oversized, deep_link_aliases: ["recent-notes"] }] },
    home: { refresh: oversized }, mainline: { refresh: { interval_ms: 0 } }, badges: { refresh: { interval_ms: 1 } },
    search: { sources: [{ kinds, refresh: oversized }, { kinds, refresh: { interval_ms: ceiling } }, { kinds }] },
    actions: [{ ...indexNotes, action: { ...indexNotes.action, search_source: { kinds, refresh: oversized } } }],
  }));
  assert.deepEqual(parsed.ui.views?.[0]?.refresh, capped);
  assert.deepEqual(parsed.ui.views?.[0]?.deep_link_aliases, ["recent-notes"]);
  assert.deepEqual(parsed.home?.refresh, capped);
  assert.equal(parsed.mainline?.refresh?.interval_ms, 0);
  assert.equal(parsed.badges?.refresh?.interval_ms, 1);
  assert.deepEqual(parsed.search?.sources, [{ kinds, refresh: capped }, { kinds, refresh: { interval_ms: ceiling } }, { kinds }]);
  assert.deepEqual(parsed.actions?.[0]?.action.search_source, { kinds, refresh: capped });
  assert.equal(oversized.interval_ms, ceiling + 123);
});

test("SLIM-20 C1 preserves omitted command invalidation and an explicit empty list as distinct declarations", () => {
  const parsed = parsePluginManifest(declarationManifest({ actions: [
    saveNote, { ...saveNote, capability_id: "notes.draft", action: { ...saveNote.action, invalidates: [] } },
  ] }));
  assert.ok(parsed.actions);
  assert.equal(Object.hasOwn(parsed.actions[0]!.action, "invalidates"), false);
  assert.deepEqual(parsed.actions[1]!.action.invalidates, []);
  assert.equal(Object.hasOwn(parsed, "home"), false);
});

test("SLIM-20 C1 an unusable refresh option leaves the source, its sibling and development-only references readable", () => {
  const source = { kinds, owner_data: { labels: ["alpha", "beta"] } };
  const other = { kinds, refresh: { action: "notes.not-yet-implemented" } };
  const parsed = parsePluginManifest(declarationManifest({ search: { sources: [
    { ...source, refresh: { interval_ms: "soon", triggers: ["notes.not-yet-subscribed"], revalidate_on_visible: true } }, other,
  ] } }));
  assert.deepEqual(parsed.search?.sources, [
    { ...source, refresh: { triggers: ["notes.not-yet-subscribed"], revalidate_on_visible: true } }, other,
  ]);
});

test("SLIM-20 C1 package verification sees the authored interval for every code package kind", () => {
  for (const kind of ["native", "app", "integration"]) {
    const input = declarationManifest({ kind, home: { refresh: { interval_ms: 3_000_000_000 } } });
    assert.equal(parsePluginPackageManifest(input).home?.refresh?.interval_ms, 3_000_000_000);
    assert.equal(parsePluginManifest(input).home?.refresh?.interval_ms, 2_147_483_647);
  }
});

const locations = (notes: readonly ManifestAdvisory[]) => notes.map(({ code, path }) => [code, path]);
const sources = new Map([
  ["index.mjs", "export const save = ctx => ctx.services?.ui?.invalidate?.();"],
  ["client.mjs", "export const changed = host => host.invalidate({topics: ['self']});"],
]);

test("SLIM-20 K1 reports authored invalidation topics while the effective manifest keeps only recognized topics", () => {
  const input = declarationManifest({ actions: [
    { ...indexNotes, action: { ...indexNotes.action, invalidates: [] } },
    { ...saveNote, action: { ...saveNote.action, invalidates: ["home", "overveiw", "view:notes", "search"] } },
    { ...saveNote, capability_id: "notes.clear", action: { ...saveNote.action, invalidates: ["missing"] } },
  ] });
  const authored = parsePluginPackageManifest(input);
  assert.deepEqual(locations(manifestAdvisories(authored)), [
    ["query-invalidates", "actions[0].action.invalidates"],
    ["unknown-invalidate-topic", "actions[1].action.invalidates[1]"],
    ["unknown-invalidate-topic", "actions[2].action.invalidates[0]"],
  ]);
  assert.deepEqual(parsePluginManifest(input).actions?.map(action => action.action.invalidates), [[], ["home", "view:notes", "search"], []]);
  assert.deepEqual(authored.actions?.[1]?.action.invalidates, ["home", "overveiw", "view:notes", "search"]);
  assert.deepEqual(manifestAdvisories(parsePluginManifest(declarationManifest({ actions: [
    saveNote, indexNotes, { ...saveNote, capability_id: "notes.draft", action: { ...saveNote.action, invalidates: [] } },
  ] }))), []);
});

test("SLIM-20 K1 checks the policy where each view or aggregate declares it", () => {
  const external = "4d58cf59-d69d-4fb8-8bfe-246a66520f93";
  const subscribed = `${external}.changed`;
  const bad = { action: "external.refresh", triggers: [subscribed, "host.review.settled", "notes.unheard"], interval_ms: 999 };
  const good = { action: saveNote.capability_id, triggers: [subscribed, "host.review.settled"], interval_ms: 1000 };
  const parts = (refresh: PluginRefreshPolicy) => ({
    capabilities: { provides: [], consumes: ["external.refresh"] },
    events: { publishes: [], subscribes: [{ event_type_id: subscribed, type_version: 1, from_plugin_ids: [external] }] },
    permissions: ["notes:read", "notes:write"].map(permission => ({ permission, reason: "Store notes" })),
    databases: { partition: { version: 1, schema: OVERVIEW_TABLE_SQL, read_permission: "notes:read", write_permission: "notes:write" } },
    home: { refresh }, overview_projection: { kinds: ["task"], refresh }, mainline: { refresh }, badges: { refresh },
    ui: { contributions, views: [{ ...view, refresh }] }, search: { sources: [{ kinds }, { kinds, refresh }] },
    actions: [saveNote, { ...indexNotes, action: { ...indexNotes.action, search_source: { kinds, refresh } } }],
  });
  const parsed = parsePluginManifest(declarationManifest(parts(bad)));
  const notes = locations(manifestAdvisories(parsed));
  // Every policy gets the same references checked, including the action form of a search source.
  const paths = ["ui.views[0]", "home", "overview_projection", "mainline", "badges", "search.sources[1]", "actions[1].action.search_source"];
  const expected = paths.flatMap(path => [
    ["undeclared-refresh-action", path + ".refresh.action"], ["unsubscribed-trigger", path + ".refresh.triggers[2]"],
    ["short-refresh-interval", path + ".refresh.interval_ms"],
  ]);
  assert.deepEqual(notes.sort(), expected.sort());
  assert.equal(parsed.home?.refresh?.interval_ms, 999);
  assert.deepEqual(manifestAdvisories(parsePluginManifest(declarationManifest(parts(good))), sources), []);
  assert.deepEqual(manifestAdvisories(parsePluginManifest(declarationManifest({ home: {} }))), []);
});

test("SLIM-20 K1 checks direct invalidate calls only when there is code and no receiving surface", () => {
  const empty = parsePluginManifest(declarationManifest({ ui: { contributions } }));
  assert.deepEqual(manifestAdvisories(empty), []);
  assert.deepEqual(locations(manifestAdvisories(empty, sources)), [
    ["invalidate-without-receiver", "index.mjs"], ["invalidate-without-receiver", "client.mjs"],
  ]);
  assert.deepEqual(manifestAdvisories(empty, new Map([
    ["client.ts", "/* host.invalidate() */ const help = 'services.ui.invalidate()'; // host.invalidate()\noutputs.invalidate(); host.revalidate();"],
    ["README.md", "host.invalidate()"],
  ])), []);
  for (const receiver of [{ ui: { contributions, views: [view] } }, { home: {} }, { mainline: {} }, { badges: {} },
    { search: { sources: [{ kinds }] } }, { actions: [indexNotes] }]) {
    assert.deepEqual(manifestAdvisories(parsePluginManifest(declarationManifest(receiver)), sources), []);
  }
});

test("SLIM-20 K1 author notes resolve through the platform language packs", () => {
  const notes = [
    ...manifestAdvisories(declarationManifest({ actions: [{ ...indexNotes, action: { ...indexNotes.action, invalidates: ["unlisted"] } }],
      home: { refresh: { action: "notes.missing", triggers: ["notes.unheard"], interval_ms: 1 } } })),
    ...manifestAdvisories(declarationManifest(), sources),
  ];
  for (const locale of ["zh", "en", "ja"]) {
    const pack: UiLocalePack = JSON.parse(readFileSync(new URL(`../apps/workbench/resources/locales/${locale}.json`, import.meta.url), "utf8"));
    const reader = createTextReader({ packs: [pack], locale, problem: problem => assert.fail(problem.code) });
    for (const { message } of notes) {
      const text = reader.text(message);
      assert.ok(text);
      assert.equal(text, pack.messages[message.key]);
    }
  }
});

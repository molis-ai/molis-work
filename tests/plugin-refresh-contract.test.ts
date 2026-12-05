import assert from "node:assert/strict";
import test from "node:test";
import { defineSearchEntriesAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { OVERVIEW_TABLE_SQL } from "@molis-ai/molis-work-contracts/platform/plugin";
import { parsePluginManifest, parsePluginPackageManifest, type InvalidateTarget, type PluginRefreshPolicy } from "@molis-ai/molis-work-plugin-sdk";
import { DECLARATION_PLUGIN_ID, declarationManifest } from "./fixtures/declaration-manifest.js";

// SLIM-20 / C-11. Adding either key to the public SDK type makes this constraint fail at compile time.
type MustBeAbsent<Keys extends never> = Keys;
export type InvalidationScopeComesFromTheCaller = MustBeAbsent<Extract<"plugin_uuid" | "partition_id", keyof InvalidateTarget>>;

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
    databases: { partition: { store_name: "notes", version: 1, schema: OVERVIEW_TABLE_SQL, read_permission: "notes:read", write_permission: "notes:write" } },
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

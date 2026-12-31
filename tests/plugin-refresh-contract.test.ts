import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { defineSearchEntriesAction } from "@molis-ai/molis-work-contracts/platform/actions";
import { contributionPolicies } from "@molis-ai/molis-work-contracts/platform/plugin";
import { PLUGIN_CONTRIBUTION_POINTS, isInvalidateTopic } from "@molis-ai/molis-work-contracts/platform/refresh";
import { OVERVIEW_TABLE_SQL } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import { manifestAdvisories, parsePluginManifest, parsePluginPackageManifest, type InvalidateTarget, type ManifestAdvisory, type PluginRefreshPolicy, type RefreshEvent, type UiPluginClientHost } from "@molis-ai/molis-work-plugin-sdk";
import { createTextReader } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createOpenRecordHandler } from "@molis-ai/molis-work-plugin-sdk/open-record";
import { refreshOnDelivery } from "../apps/local-host/dist/plugin-route-operations.js";
import { DECLARATION_PLUGIN_ID, declarationManifest } from "./fixtures/declaration-manifest.js";

// SLIM-20 / C-11. Adding either key to the public SDK type makes this constraint fail at compile time.
type MustBeAbsent<Keys extends never> = Keys;
export type InvalidationScopeComesFromTheCaller = MustBeAbsent<Extract<"plugin_uuid" | "partition_id", keyof InvalidateTarget>>;
// Decision 88 / D10: `refreshShell` is removed from `UiPageView`; plugins refresh via `invalidate(target)` and `onRefresh`.
export type RefreshShellRemovedFromUiPageView = MustBeAbsent<Extract<"refreshShell", keyof UiPluginClientHost["view"]>>;

// SLIM-20: both the subscription and its handler are required on the public refresh port.
type WithRefreshHandler<Args extends [handler: (event: RefreshEvent) => void | Promise<void>]> = Args;
export type RequiredRefreshRegistration = WithRefreshHandler<Parameters<UiPluginClientHost["onRefresh"]>>;

const kinds = [{ kind: "note", title: "Note", surface: DECLARATION_PLUGIN_ID }];
const indexNotes = defineSearchEntriesAction("notes.index", kinds, "Notes", []);
const saveNote = {
  capability_id: "notes.save", operation: "command",
  action: {
    kind: "operation", effect: "local_write", scope: "project", subject_kinds: ["note"], audiences: ["user"], permissions: [],
    title: "Save", description: "Save the note", input_schema: { type: "object", properties: { id: { type: "string" } } }, output_schema: { type: "object" },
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
    ui: { contributions, views: [{ ...view, refresh, keep_alive: true, deep_link_aliases: ["notebook", "recent-notes"],
      record_kinds: ["note"], embeddable: true }] },
    home: { refresh }, mainline: { refresh }, badges: { refresh },
    actions: [
      { ...indexNotes, action: { ...indexNotes.action, search_source: { kinds, refresh } } },
      { ...saveNote, action: { ...saveNote.action, invalidates: ["view:notes", "home", "search"] } },
    ],
  });
  assert.deepEqual(parsePluginManifest(input), input);
});

test("SLIM-20 C1 clamps overflowing intervals, drops non-positive/non-finite intervals, and preserves the authored manifest and adjacent sources", () => {
  const ceiling = 2 ** 31 - 1;
  const oversized = Object.freeze({ interval_ms: ceiling + 123, action: "notes.refresh" });
  const capped = { interval_ms: ceiling, action: "notes.refresh" };
  const parsed = parsePluginManifest(declarationManifest({
    ui: { contributions, views: [{ ...view, refresh: oversized, deep_link_aliases: ["recent-notes"] }] },
    home: { refresh: oversized }, mainline: { refresh: { interval_ms: 0 } }, badges: { refresh: { interval_ms: 1 } },
    actions: [{ ...indexNotes, action: { ...indexNotes.action, search_source: { kinds, refresh: oversized } } }],
  }));
  assert.deepEqual(parsed.ui.views?.[0]?.refresh, capped);
  assert.deepEqual(parsed.ui.views?.[0]?.deep_link_aliases, ["recent-notes"]);
  assert.deepEqual(parsed.home?.refresh, capped);
  // Non-positive intervals (0, negative, -Infinity, NaN) are dropped so browser setInterval never tight-loops (P1-19).
  assert.equal(parsed.mainline?.refresh?.interval_ms, undefined);
  assert.equal(parsed.badges?.refresh?.interval_ms, 1);
  assert.deepEqual(parsed.actions?.[0]?.action.search_source, { kinds, refresh: capped });
  assert.equal(oversized.interval_ms, ceiling + 123);
  for (const bad of [-1, Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, Number.NaN]) {
    const check = parsePluginManifest(declarationManifest({ mainline: { refresh: { interval_ms: bad } } }));
    assert.equal(check.mainline?.refresh?.interval_ms, undefined);
  }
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
  const listing = (search_source: object, capability_id = indexNotes.capability_id) =>
    ({ ...indexNotes, capability_id, action: { ...indexNotes.action, search_source } });
  const parsed = parsePluginManifest(declarationManifest({ actions: [
    listing({ ...source, refresh: { interval_ms: "soon", triggers: ["notes.not-yet-subscribed"], revalidate_on_visible: true } }),
    listing(other, "notes.index.other"),
  ] }));
  assert.deepEqual(parsed.actions?.map(definition => definition.action.search_source), [
    { ...source, refresh: { triggers: ["notes.not-yet-subscribed"], revalidate_on_visible: true } }, other,
  ]);
});

test("SLIM-20 C1 package verification sees the authored interval and runtime clamps it", () => {
  const input = declarationManifest({ home: { refresh: { interval_ms: 3_000_000_000 } } });
  assert.equal(parsePluginPackageManifest(input).home?.refresh?.interval_ms, 3_000_000_000);
  assert.equal(parsePluginManifest(input).home?.refresh?.interval_ms, 2_147_483_647);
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
    capabilities: { provides: [] },
    events: { publishes: [], subscribes: [{ event_type_id: subscribed, type_version: 1, from_plugin_ids: [external] }] },
    permissions: ["notes:read", "notes:write"].map(permission => ({ permission, reason: "Store notes" })),
    databases: { partition: { version: 1, schema: OVERVIEW_TABLE_SQL, read_permission: "notes:read", write_permission: "notes:write" } },
    home: { refresh }, overview_projection: { kinds: ["task"], refresh }, mainline: { refresh }, badges: { refresh },
    ui: { contributions, views: [{ ...view, refresh }] },
    actions: [saveNote, { ...indexNotes, action: { ...indexNotes.action, search_source: { kinds, refresh } } }],
  });
  const parsed = parsePluginManifest(declarationManifest(parts(bad)));
  const notes = locations(manifestAdvisories(parsed));
  // Every policy gets the same references checked, including the action form of a search source.
  const paths = ["ui.views[0]", "home", "overview_projection", "mainline", "badges", "actions[1].action.search_source"];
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
    { actions: [indexNotes] }]) {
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

test("SLIM-20 C3 one list of contribution points drives the topics and every surface a Manifest opts into", () => {
  const topics = PLUGIN_CONTRIBUTION_POINTS.flatMap(point => point.topic ? [point.topic] : []);
  for (const topic of ["self", ...topics, "view:notes"]) assert.equal(isInvalidateTopic(topic), true, topic);
  for (const topic of ["view:", "overveiw", "", 1]) assert.equal(isInvalidateTopic(topic), false, String(topic));
  const refresh = { revalidate_on_visible: true };
  const manifest = parsePluginManifest(declarationManifest({
    permissions: ["notes:read", "notes:write"].map(permission => ({ permission, reason: "Store notes" })),
    databases: { partition: { version: 1, schema: OVERVIEW_TABLE_SQL, read_permission: "notes:read", write_permission: "notes:write" } },
    ui: { contributions, views: [{ ...view, refresh }] }, home: {}, overview_projection: { kinds: ["task"], refresh }, mainline: { refresh },
    actions: [saveNote, { ...indexNotes, action: { ...indexNotes.action, search_source: { kinds, refresh } } }],
  }));
  assert.deepEqual(contributionPolicies(manifest).map(({ point, topic, path, refresh: policy }) => [point, topic, path, Boolean(policy)]), [
    ["home", "home", "home", false],
    ["search", "search", "actions[1].action.search_source", true],
    ["overview", "overview", "overview_projection", true],
    ["mainline", "mainline", "mainline", true],
    ["views", "view:notes", "ui.views[0]", true],
  ]);
  // An authored Manifest of the wrong shape is read, never thrown on.
  assert.deepEqual(contributionPolicies({ ui: { views: [null, { view_id: 3 }] }, actions: "x", home: [] }), []);
});

test("SLIM-20 C3 taking part is declared on an action: the removed block pointers are no longer read", () => {
  assert.throws(() => parsePluginManifest(declarationManifest({ search: { sources: [{ kinds, list_action: indexNotes.capability_id }] }, actions: [indexNotes] })),
    { code: "plugin.manifest_invalid", details: { reason: "unknown_field", field: "search" } }, "a removed block is refused by name");
  const parsed = parsePluginManifest(declarationManifest({
    mainline: { events_action: "notes.events", tasks_action: "notes.tasks" }, badges: { query_action: "notes.unread" }, actions: [indexNotes],
  }));
  assert.deepEqual(contributionPolicies(parsed).map(policy => policy.point), ["search", "mainline", "badges"]);
  assert.deepEqual(parsed.actions?.[0]?.action.search_source, indexNotes.action.search_source);
});

test("SLIM-20 C3 view fields for the shell's directory drop an unusable value and keep the view", () => {
  const parsed = parsePluginManifest(declarationManifest({ ui: { contributions: [...contributions, `${DECLARATION_PLUGIN_ID}.side`], views: [
    { ...view, record_kinds: ["note", 7], embeddable: "yes", keys: 4 },
    { ...view, view_id: "side", slot: "side", title: "Side", record_kinds: ["memo"], embeddable: true, keys: "Mod+Shift+N" },
  ] } }));
  const [first, second] = parsed.ui.views ?? [];
  assert.deepEqual(first?.record_kinds, ["note"]);
  assert.equal(Object.hasOwn(first ?? {}, "embeddable"), false);
  assert.equal(Object.hasOwn(first ?? {}, "keys"), false);
  assert.deepEqual([second?.record_kinds, second?.embeddable, second?.keys], [["memo"], true, "Mod+Shift+N"]);
});

test("SLIM-20 C3 open-record reaches one page handler, and only a shown record counts", async () => {
  const page = new AbortController();
  const records = createOpenRecordHandler(page.signal);
  const request = { kind: "note", id: "n1", text: "quartz", reason: "search" } as const;
  assert.equal(await records.receive(request), false, "no handler");
  const seen: string[] = [];
  let firstSignal: AbortSignal | undefined;
  records.onOpenRecord((asked, signal) => { firstSignal = signal; seen.push(`first:${asked.id}`); return true; });
  assert.equal(await records.receive(request), true);
  const off = records.onOpenRecord(asked => { seen.push(`second:${asked.reason}`); return false; });
  assert.equal(firstSignal?.aborted, true, "a later handler replaces the earlier one");
  assert.equal(await records.receive({ ...request, reason: "restore" }), false, "the page may decline");
  off();
  records.onOpenRecord(() => { throw new Error("broken page"); });
  assert.equal(await records.receive(request), false, "a throw reads as not shown");
  records.onOpenRecord(() => true);
  page.abort();
  assert.equal(await records.receive(request), false, "nothing after the page's port is gone");
  assert.deepEqual(seen, ["first:n1", "second:restore"]);
});

test("120-3: a conversation that moved on refreshes its receiver's view for the one object it was about; another event still names none", async () => {
  const told: InvalidateTarget[] = [], pages = { refreshOwner: () => ({ owner: {} }), events: { invalidate: (_owner: unknown, target: InvalidateTarget) => { told.push(target); } } };
  const manifest = { plugin_uuid: DECLARATION_PLUGIN_ID, ui: { views: [{ ...view, refresh: { triggers: ["host.assistant.work.changed", "host.workspace.changed"] } }] } };
  const { onEvent } = refreshOnDelivery({} as never, manifest as never, {} as never, "p1", pages as never);
  const hear = (event_type_id: string, payload: object) => onEvent!({ event_type_id, payload } as never, { beforeEffect() {}, signal: new AbortController().signal } as never);
  await hear("host.assistant.work.changed", { work_id: "w1", subject: { kind: "note", id: "n1" } });
  await hear("host.workspace.changed", { workspace_id: "ws", cause: "agent-change" });
  await hear("host.assistant.work.changed", { work_id: "w2" });
  assert.deepEqual(told, [{ topics: ["view:notes"], subjects: [{ kind: "note", id: "n1" }] }, { topics: ["view:notes"] }, { topics: ["view:notes"] }], "a conversation the plugin's own time opened names no object: the view is read again");
  // A project without a Home shows no pages: a plugin that hears an event only to read its views again still starts, and answers it.
  const alone = refreshOnDelivery({} as never, manifest as never, {} as never, "p1");
  await alone.onEvent!({ event_type_id: "host.assistant.work.changed", payload: { work_id: "w1", subject: { kind: "note", id: "n1" } } } as never, { beforeEffect() {}, signal: new AbortController().signal } as never);
  assert.equal(told.length, 3);
});
